import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { addDays, today as studioToday } from '../agenda/public/studio-zone.mjs';
import { createLocalAuth, hashLocalPassword, readAccounts } from './local.mjs';
import { allPermissions, apiRule, defaultGroups, missingPermission, permissionsFor } from './permissions.mjs';
import { base32Decode, totpCode } from './totp.mjs';

// Solo dati e credenziali sintetiche.
const adminPassword = 'Synthetic admin password 1';
const receptionPassword = 'Synthetic reception password 2';
let hashes;
async function accountFile() {
  hashes ??= { admin: await hashLocalPassword(adminPassword), reception: await hashLocalPassword(receptionPassword) };
  return [
    { username: 'admin-demo', name: 'Admin demo', roles: ['amministratore'], passwordHash: hashes.admin },
    { username: 'reception-demo', name: 'Reception demo', roles: ['reception'], passwordHash: hashes.reception },
  ];
}

async function start(context, { store, accounts, now } = {}) {
  store ??= createAgendaStore();
  store.access.importAccounts(readAccounts(accounts ?? await accountFile()));
  const localAuth = createLocalAuth(store.access.directory, { sessionBackend: store.sessions, ...(now && { now }) });
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function call(path, { cookie, method = 'GET', body, headers = {} } = {}) {
    const response = await fetch(origin + path, {
      method, redirect: 'manual',
      headers: { Origin: origin, ...(cookie && { Cookie: cookie }), ...(body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    const data = text && response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null;
    return { status: response.status, headers: response.headers, text, data, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const login = (username, password, extra = {}) => call('/auth/login', { method: 'POST', body: { username, password, ...extra } });
  return { store, origin, call, login };
}

const byName = (view, username) => view.users.find(user => user.username === username);
const patchUser = (call, cookie, user, change) => call('/api/tables/users/' + user.id, { cookie, method: 'PATCH',
  body: { version: user.version, name: user.name, groups: user.groups, active: true, ...change } });

test('the default groups keep exactly the permissions of the previous roles', () => {
  // Ogni funzione appartiene al modulo di chi poteva già modificarlo: nessuno perde né guadagna operazioni.
  // Unione ed eliminazione delle schede sono permessi distinti, riservati all'amministratore.
  // Il clinico prenota e sposta le visite; disdette, eliminazioni e prenotazioni online non gli spettano.
  // Il magazzino è un modulo nuovo: fornitori e attrezzature restano a contabilità e amministratore, gli ordini anche alla reception.
  for (const [id, { permissions }] of defaultGroups) {
    for (const permission of permissions) assert.ok(allPermissions.includes(permission), id + ' ' + permission);
    for (const module of new Set(permissions.filter(item => item.endsWith(':write')).map(item => item.split(':')[0]))) {
      if (module === 'inventory' || id === 'clinico' && module === 'agenda') continue;
      for (const item of allPermissions.filter(entry => entry.startsWith(module + ':') && !['patients:merge', 'patients:delete'].includes(entry))) {
        assert.ok(permissions.includes(item), id + ' must keep ' + item);
      }
    }
    const exports = ['reports:read', 'exchange:read', 'audit:read', 'tables:read'].some(item => permissions.includes(item));
    assert.equal(permissions.includes('data:export'), exports, id + ' data:export');
  }
  assert.deepEqual(permissionsFor(['clinico']).filter(item => item.startsWith('account')), []);
  assert.deepEqual(permissionsFor(['clinico']).filter(item => item.startsWith('agenda:')), ['agenda:read', 'agenda:write', 'agenda:create', 'agenda:edit']);
  const inventory = group => permissionsFor([group]).filter(item => item.startsWith('inventory:')).map(item => item.slice('inventory:'.length));
  assert.deepEqual([inventory('clinico'), inventory('reception'), inventory('esportazione')], [['read', 'write'], ['read', 'write', 'order'], []]);
  for (const group of ['contabilita', 'amministratore']) assert.equal(inventory(group).length, allPermissions.filter(item => item.startsWith('inventory:')).length);
  assert.deepEqual(apiRule('/api/agenda/00000000-0000-4000-8000-000000000000', 'DELETE').functions, ['agenda:delete']);
  // Sconto, aggiornamento onorari e modifica della voce richiedono solo treatment:write; accettare richiede treatment:accept.
  const treatmentRule = apiRule('/api/patients/00000000-0000-4000-8000-000000000000/treatment', 'PATCH');
  assert.equal(treatmentRule.permission, 'treatment:write');
  for (const action of ['revise', 'discount', 'update-fees', 'edit-line', 'header', 'snapshot']) assert.deepEqual(treatmentRule.requirements({ action }), []);
  assert.deepEqual(treatmentRule.requirements({ action: 'email' }), ['messages:send']);
  // Preautorizzazioni: consultazione con insurance:read, richiesta e risposta con insurance:write.
  const preauths = '/api/patients/00000000-0000-4000-8000-000000000000/insurance/preauths';
  assert.equal(apiRule(preauths, 'GET').permission, 'insurance:read');
  assert.equal(apiRule(preauths, 'POST').permission, 'insurance:write');
  assert.equal(apiRule(preauths + '/00000000-0000-4000-8000-000000000000', 'PATCH').permission, 'insurance:write');
  assert.deepEqual(treatmentRule.requirements({ action: 'accept' }), ['treatment:accept']);
  const today = '2026-12-10';
  assert.equal(missingPermission([{ permission: 'account:past', date: today }], { permissions: [], today }), null);
  assert.deepEqual(missingPermission([{ permission: 'account:past', date: '2026-12-01' }],
    { permissions: ['account:past'], limits: { 'account:past': 5 }, today }), { permission: 'account:past', days: 5 });
});

test('the accounts file is imported once and never reactivates users or restores old passwords', async context => {
  const { store, call, login } = await start(context);
  const admin = await login('admin-demo', adminPassword);
  assert.equal(admin.status, 204);
  const view = (await call('/api/tables/users', { cookie: admin.cookie })).data;
  assert.equal(view.users.length, 2);
  const reception = byName(view, 'reception-demo');
  assert.equal((await patchUser(call, admin.cookie, reception, { active: false })).status, 200);
  // Nuova apertura con lo stesso file: vale l'archivio, l'utente resta disattivato.
  assert.deepEqual(store.access.importAccounts(readAccounts(await accountFile())), { imported: 0, ignored: [] });
  assert.equal(store.access.users.get(reception.id).active, false);
  assert.equal((await login('reception-demo', receptionPassword)).status, 401);
  const text = (await call('/api/tables/users', { cookie: admin.cookie })).text;
  assert.doesNotMatch(text, /passwordHash|password_hash|totpSecret|[a-f0-9]{32}:[a-f0-9]{128}/);
});

test('a provisional password must be changed first and is never returned or audited', async context => {
  const { store, call, login } = await start(context);
  const admin = await login('admin-demo', adminPassword);
  const provisional = 'Provisional synthetic secret 9';
  const chosen = 'Chosen synthetic password 7';
  const created = await call('/api/tables/users', { cookie: admin.cookie, method: 'POST',
    body: { username: 'Clinico-Nuovo', name: 'Clinico nuovo', groups: ['clinico'], password: provisional } });
  assert.equal(created.status, 201);
  assert.ok(!created.text.includes(provisional));
  assert.equal((await call('/api/tables/users', { cookie: admin.cookie, method: 'POST',
    body: { username: 'clinico-nuovo', name: 'Doppio', groups: [], password: provisional } })).status, 409);
  assert.equal((await call('/api/tables/users', { cookie: admin.cookie, method: 'POST',
    body: { username: 'debole', name: 'Debole', groups: [], password: 'aaaaaaaaaaaaaaaaaaaa' } })).status, 400);

  const user = await login('clinico-nuovo', provisional);
  assert.equal(user.status, 204);
  const session = (await call('/api/session', { cookie: user.cookie })).data;
  assert.equal(session.setup, 'password');
  assert.deepEqual(session.permissions, []);
  const blocked = await call('/api/patients', { cookie: user.cookie });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.setupRequired, 'password');
  assert.equal((await call('/', { cookie: user.cookie })).headers.get('location'), '/profile');
  assert.equal((await call('/api/profile/password', { cookie: user.cookie, method: 'POST',
    body: { currentPassword: 'Wrong synthetic password 0', newPassword: chosen } })).status, 403);
  const changed = await call('/api/profile/password', { cookie: user.cookie, method: 'POST',
    body: { currentPassword: provisional, newPassword: chosen } });
  assert.equal(changed.status, 200);
  assert.notEqual(changed.cookie, user.cookie);
  assert.equal((await call('/api/session', { cookie: user.cookie })).status, 401, 'the old cookie is replaced');
  const ready = (await call('/api/session', { cookie: changed.cookie })).data;
  assert.equal(ready.setup, undefined);
  assert.ok(ready.permissions.includes('clinical:write'));
  assert.equal((await login('clinico-nuovo', provisional)).status, 401);

  const audit = JSON.stringify(store.audit.latest());
  assert.ok(!audit.includes(provisional) && !audit.includes(chosen));
  assert.ok(store.audit.latest().some(event => event.operation === 'users:manage' && event.changes?.username?.[1] === 'clinico-nuovo'));
  assert.ok(store.audit.latest().some(event => event.operation === 'profile:write' && event.changes?.password));
});

test('blocks privilege escalation, self changes, the last administrator and access by other users', async context => {
  const { call, login } = await start(context);
  const admin = await login('admin-demo', adminPassword);
  const reception = await login('reception-demo', receptionPassword);
  // Chi non ha il permesso non vede né modifica utenti e gruppi.
  assert.equal((await call('/api/tables/users', { cookie: reception.cookie })).status, 403);
  assert.equal((await call('/api/tables/groups', { cookie: reception.cookie, method: 'POST',
    body: { name: 'Tutto', permissions: allPermissions } })).status, 403);
  const view = (await call('/api/tables/users', { cookie: admin.cookie })).data;
  const self = byName(view, 'admin-demo');
  // Nessuno aumenta i propri permessi, né con i propri gruppi né con quelli del proprio gruppo.
  assert.equal((await patchUser(call, admin.cookie, self, { groups: ['amministratore', 'clinico'] })).status, 403);
  const group = view.groups.find(item => item.id === 'amministratore');
  const editGroup = permissions => call('/api/tables/groups/amministratore', { cookie: admin.cookie, method: 'PATCH',
    body: { version: group.version, permissions } });
  assert.equal((await editGroup([...group.permissions.filter(item => item !== 'definitions:read'), 'clinical:read'])).status, 403);
  assert.equal((await editGroup(group.permissions.filter(item => item !== 'users:manage' && item !== 'definitions:read'))).status, 409);
  assert.equal((await patchUser(call, admin.cookie, self, { active: false })).status, 403);
  assert.equal((await call('/api/tables/users/' + self.id + '/password', { cookie: admin.cookie, method: 'POST',
    body: { version: self.version, password: 'Another synthetic password 3' } })).status, 403);
  // Ultimo amministratore: togliersi il gruppo lascerebbe lo studio senza chi gestisce gli accessi.
  assert.equal((await patchUser(call, admin.cookie, self, { groups: [] })).status, 409);
  const after = (await call('/api/tables/users', { cookie: admin.cookie })).data;
  assert.deepEqual(byName(after, 'admin-demo').groups, ['amministratore']);
  // I gruppi degli altri si gestiscono, con i controlli sui permessi.
  assert.equal((await call('/api/tables/groups', { cookie: admin.cookie, method: 'POST',
    body: { name: 'Cassa', permissions: ['patients:read', 'account:read', 'account:write', 'account:past'], limits: { 'account:past': 7 } } })).status, 201);
  assert.equal((await call('/api/tables/groups', { cookie: admin.cookie, method: 'POST', body: { name: 'cassa', permissions: [] } })).status, 409);
  assert.equal((await call('/api/tables/groups', { cookie: admin.cookie, method: 'POST', body: { name: 'Falso', permissions: ['users:manage'] } })).status, 400);
  assert.equal((await call('/api/tables/groups/reception', { cookie: admin.cookie, method: 'DELETE', body: { version: 1 } })).status, 409);
  // Con un secondo amministratore il primo può lasciare il ruolo; il secondo non può riprendersi da solo i permessi tolti.
  const second = await call('/api/tables/users', { cookie: admin.cookie, method: 'POST',
    body: { username: 'admin-due', name: 'Admin due', groups: ['amministratore'], password: 'Provisional synthetic admin 6' } });
  assert.equal(second.status, 201);
  assert.equal((await patchUser(call, admin.cookie, byName(after, 'admin-demo'), { groups: ['reception'] })).status, 403, 'reception is not a subset');
  assert.equal((await patchUser(call, admin.cookie, byName(after, 'admin-demo'), { groups: [] })).status, 200);
  assert.equal((await call('/api/tables/users', { cookie: admin.cookie })).status, 403);
});

test('group changes apply at once to open sessions, with before and after in the audit', async context => {
  const { store, call, login } = await start(context);
  const admin = await login('admin-demo', adminPassword);
  const reception = await login('reception-demo', receptionPassword);
  const { data: { patient } } = await call('/api/patients', { cookie: reception.cookie, method: 'POST', body: { firstName: 'Ada', lastName: 'Demo' } });
  const { data: { appointment } } = await call('/api/agenda', { cookie: reception.cookie, method: 'POST',
    body: { patientId: patient.id, operatoryId: 'chair-a', startMinute: (Math.floor(Date.now() / 300_000) + 2016) * 5, pattern: 'XX' } });
  const group = (await call('/api/tables/groups', { cookie: admin.cookie })).data.groups.find(item => item.id === 'reception');
  assert.equal((await call('/api/tables/groups/reception', { cookie: admin.cookie, method: 'PATCH',
    body: { version: group.version, permissions: group.permissions.filter(item => item !== 'agenda:delete' && item !== 'definitions:read') } })).status, 200);
  const event = store.audit.latest().find(item => item.operation === 'users:manage' && item.targetId === 'reception');
  assert.match(event.changes.agenda[0], /delete/);
  assert.doesNotMatch(event.changes.agenda[1], /delete/);
  assert.equal((await call('/api/agenda/' + appointment.id, { cookie: reception.cookie, method: 'DELETE', body: { version: appointment.version } })).status, 403);
  assert.deepEqual(store.audit.latest()[0].changes, { permesso: [null, 'agenda:delete'] });
  assert.ok(!(await call('/api/session', { cookie: reception.cookie })).data.permissions.includes('agenda:delete'));
  // La disdetta resta consentita: è una funzione distinta.
  assert.equal((await call('/api/agenda/' + appointment.id, { cookie: reception.cookie, method: 'PATCH',
    body: { version: appointment.version, status: 'broken' } })).status, 200);
  const current = (await call('/api/tables/groups', { cookie: admin.cookie })).data.groups.find(item => item.id === 'reception');
  assert.equal(current.customized, true);
  assert.equal((await call('/api/tables/groups/reception/restore', { cookie: admin.cookie, method: 'POST', body: { version: current.version } })).status, 200);
  assert.ok((await call('/api/session', { cookie: reception.cookie })).data.permissions.includes('agenda:delete'));
});

test('limits corrections of past days and keeps API tokens within the creator permissions', async context => {
  const { store, call, login } = await start(context);
  const admin = await login('admin-demo', adminPassword);
  const { data } = await call('/api/tables/groups', { cookie: admin.cookie, method: 'POST', body: {
    name: 'Cassa', permissions: ['patients:read', 'account:read', 'account:write', 'account:past', 'tables:read', 'tables:write', 'tables:tokens'],
    limits: { 'account:past': 7 } } });
  const cassa = data.groups.find(item => item.name === 'Cassa');
  assert.equal((await call('/api/tables/users', { cookie: admin.cookie, method: 'POST',
    body: { username: 'cassa-demo', name: 'Cassa demo', groups: [cassa.id], password: 'Provisional synthetic cash 4' } })).status, 201);
  const first = await login('cassa-demo', 'Provisional synthetic cash 4');
  const { cookie } = await call('/api/profile/password', { cookie: first.cookie, method: 'POST',
    body: { currentPassword: 'Provisional synthetic cash 4', newPassword: 'Chosen synthetic cash pass 5' } });
  const patient = store.patientRegistry.register({ firstName: 'Ada', lastName: 'Demo' });
  const today = studioToday('Europe/Rome');
  const pay = date => call('/api/patients/' + patient.id + '/account', { cookie, method: 'POST',
    body: { kind: 'payment', amountCents: 1000, date, label: 'Acconto' } });
  const old = await pay(addDays(today, -30));
  assert.equal(old.status, 403);
  assert.match(old.data.error, /7 giorni/);
  assert.equal((await pay(addDays(today, -3))).status, 201);
  assert.equal((await pay(today)).status, 201);
  const entry = store.account.get(patient.id).entries[0];
  // Lo storno di un pagamento richiede il permesso di annullare pagamenti, che il gruppo non ha.
  assert.equal((await call('/api/patients/' + patient.id + '/account/entries/' + entry.id + '/reverse', { cookie, method: 'POST',
    body: { note: 'Errore' } })).status, 403);
  assert.equal(store.account.get(patient.id).entries.length, 2);

  // Chi gestisce i token senza gestire gli accessi non crea un token più potente di sé.
  assert.equal((await call('/api/tables/api-tokens', { cookie, method: 'POST', body: { name: 'Sistema', roles: ['clinico'], days: 1 } })).status, 403);
  const tokens = await call('/api/tables/api-tokens', { cookie: admin.cookie });
  assert.ok(tokens.data.roles.includes('reception') && !tokens.data.roles.includes('amministratore') && !tokens.data.roles.includes(cassa.id));
  const created = await call('/api/tables/api-tokens', { cookie: admin.cookie, method: 'POST', body: { name: 'Sistema', roles: ['reception'], days: 1 } });
  assert.equal(created.status, 201);
  const bearer = { Authorization: 'Bearer ' + created.data.created.token };
  assert.equal((await call('/api/patients', { headers: bearer })).status, 200);
  assert.equal((await call('/api/timeclock', { headers: bearer })).status, 403, 'a token never punches');
  // Anche se il gruppo del token riceve un permesso di amministrazione, il token non lo usa.
  const reception = (await call('/api/tables/groups', { cookie: admin.cookie })).data.groups.find(item => item.id === 'reception');
  assert.equal((await call('/api/tables/groups/reception', { cookie: admin.cookie, method: 'PATCH',
    body: { version: reception.version, permissions: [...reception.permissions.filter(item => item !== 'definitions:read'), 'audit:read'] } })).status, 200);
  assert.equal((await call('/api/audit', { headers: bearer })).status, 403);
  assert.equal((await call('/api/tables/users', { headers: bearer })).status, 403);
});

test('disabled users lose open sessions and failed logins look the same for unknown, disabled and wrong passwords', async context => {
  const { call, login } = await start(context);
  const admin = await login('admin-demo', adminPassword);
  const reception = await login('reception-demo', receptionPassword);
  assert.equal((await call('/api/patients', { cookie: reception.cookie })).status, 200);
  const view = (await call('/api/tables/users', { cookie: admin.cookie })).data;
  const user = byName(view, 'reception-demo');
  assert.equal(user.sessions, 1);
  await patchUser(call, admin.cookie, user, { active: false });
  assert.equal((await call('/api/patients', { cookie: reception.cookie })).status, 401);
  const timed = async (username, password) => {
    const started = performance.now();
    const response = await login(username, password);
    return { status: response.status, body: response.data, ms: performance.now() - started };
  };
  const results = [await timed('nessuno-demo', 'Synthetic wrong password 0'), await timed('reception-demo', receptionPassword),
    await timed('admin-demo', 'Synthetic wrong password 0')];
  for (const result of results) {
    assert.equal(result.status, 401);
    assert.deepEqual(result.body, { error: 'Nome utente o password non validi.' });
  }
  // Ogni caso calcola la stessa derivazione della password: nessuna risposta è molto più rapida delle altre.
  const slowest = Math.max(...results.map(result => result.ms));
  for (const result of results) assert.ok(result.ms > slowest / 4, JSON.stringify(results));
});

test('two servers on the same database share attempt limits, used TOTP steps and pending logins', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'odw-shared-'));
  const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
  const accounts = [...await accountFile(), { username: 'clinico-demo', name: 'Clinico demo', roles: ['clinico'],
    passwordHash: hashes.reception, totpSecret: secret }];
  const file = join(directory, 'agenda.sqlite');
  const first = await start(context, { store: createAgendaStore(file), accounts });
  const second = await start(context, { store: createAgendaStore(file), accounts });
  context.after(() => rm(directory, { recursive: true, force: true }));
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.equal((await (attempt % 2 ? first : second).login('reception-demo', 'Synthetic wrong password 0')).status, 401);
  }
  assert.equal((await first.login('reception-demo', receptionPassword)).status, 429);
  assert.equal((await second.login('reception-demo', receptionPassword)).status, 429);

  const code = totpCode(base32Decode(secret), Math.floor(Date.now() / 30_000));
  assert.equal((await first.login('clinico-demo', receptionPassword, { code })).status, 204);
  assert.equal((await second.login('clinico-demo', receptionPassword, { code })).status, 401, 'a code used on one server is used on both');

  // Passaggio intermedio del login OIDC: iniziato da un processo, si conclude una sola volta in tutto l'archivio.
  const [one, two] = [first.store.sessions.state, second.store.sessions.state];
  assert.ok(one.pending.add('login-key', { state: 's' }, { now: Date.now(), lifetime: 60_000, capacity: 10 }));
  assert.equal(two.pending.claim('login-key').state, 's');
  assert.equal(one.pending.claim('login-key'), null);
  assert.equal(two.pending.finish('login-key'), true);
  assert.equal(one.pending.finish('login-key'), false);
  // Le righe scadute spariscono al primo inserimento successivo.
  assert.ok(one.pending.add('old', {}, { now: Date.now() - 120_000, lifetime: 60_000, capacity: 10 }));
  assert.ok(two.pending.add('new', {}, { now: Date.now(), lifetime: 60_000, capacity: 10 }));
  assert.equal(one.pending.claim('old'), null);
});

test('two-step verification is enabled and disabled from the profile with fresh codes', async context => {
  let now = Date.parse('2026-12-10T09:00:00Z');
  const { store, call, login } = await start(context, { now: () => now });
  let { cookie } = await login('reception-demo', receptionPassword);
  const totp = (body, current = cookie) => call('/api/profile/totp', { cookie: current, method: 'POST', body });
  assert.equal((await totp({ action: 'start', currentPassword: 'Wrong synthetic password 0' })).status, 403);
  const started = (await totp({ action: 'start', currentPassword: receptionPassword })).data;
  assert.match(started.uri, /^otpauth:\/\/totp\//);
  const code = () => totpCode(base32Decode(started.secret), Math.floor(now / 30_000));
  assert.equal((await totp({ action: 'confirm', code: '000000' })).status, 403);
  const confirmed = await totp({ action: 'confirm', code: code() });
  assert.equal(confirmed.status, 200);
  ({ cookie } = confirmed);
  assert.equal((await call('/api/profile', { cookie })).data.totp, true);
  now += 30_000;
  assert.equal((await login('reception-demo', receptionPassword)).data.mfaRequired, true);
  now += 30_000;
  assert.equal((await totp({ action: 'disable', currentPassword: receptionPassword, code: '123456' })).status, 403);
  assert.equal((await totp({ action: 'disable', currentPassword: receptionPassword, code: code() })).status, 200);
  assert.ok(store.audit.latest().some(event => event.operation === 'profile:write' && event.changes?.totp?.[1] === false));
});

test('with two-step verification on, a code is spent once and is needed to change the password', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'odw-mfa-'));
  const file = join(directory, 'agenda.sqlite');
  let now = Date.parse('2026-12-10T09:00:00Z');
  const { store, call, login } = await start(context, { store: createAgendaStore(file), now: () => now });
  context.after(() => rm(directory, { recursive: true, force: true }));
  let { cookie } = await login('reception-demo', receptionPassword);
  const totp = body => call('/api/profile/totp', { cookie, method: 'POST', body });
  const password = (currentPassword, newPassword, code) => call('/api/profile/password', { cookie, method: 'POST', body: { currentPassword, newPassword, code } });
  const { secret } = (await totp({ action: 'start', currentPassword: receptionPassword })).data;
  const code = () => totpCode(base32Decode(secret), Math.floor(now / 30_000));
  const used = code();
  ({ cookie } = await totp({ action: 'confirm', code: used }));

  // Il codice di attivazione è speso anche per l'accesso, e il segreto non compare tra i codici usati.
  const enter = (value, secretWord = receptionPassword) => login('reception-demo', secretWord, { code: value });
  assert.equal((await enter(used)).status, 401);
  const db = new DatabaseSync(file, { readOnly: true });
  const keys = db.prepare('SELECT username FROM auth_totp_steps').all().map(row => row.username);
  db.close();
  assert.ok(keys.includes('reception-demo'));
  assert.ok(keys.every(key => !key.includes(secret)));

  // Con la verifica attiva la sola password non basta a cambiarla.
  const next = 'Another synthetic password 7';
  now += 60_000;
  assert.equal((await password(receptionPassword, next)).status, 403);
  assert.equal((await password(receptionPassword, next, '000000')).status, 403);
  const changed = await password(receptionPassword, next, code());
  assert.equal(changed.status, 200);

  // Una password provvisoria si cambia con il solo codice già usato per entrare.
  const access = store.access.directory;
  const stale = access.find('reception-demo');
  const user = store.access.users.list('local').find(item => item.username === 'reception-demo');
  const admin = await login('admin-demo', adminPassword);
  const provisional = 'Provisional synthetic password 9';
  assert.equal((await call('/api/tables/users/' + user.id + '/password', { cookie: admin.cookie, method: 'POST',
    body: { version: user.version, password: provisional } })).status, 200);
  now += 60_000;
  const entered = await enter(code(), provisional);
  assert.equal(entered.status, 204);
  ({ cookie } = entered);
  assert.equal((await password(provisional, receptionPassword)).status, 200);

  // Credenziali superate, segreto sostituito o scaduto: l'attivazione non si salva.
  assert.equal(access.startTotp(stale, secret, now + 600_000), false);
  const current = access.find('reception-demo');
  assert.equal(access.startTotp(current, 'A'.repeat(32), now + 600_000), true);
  assert.equal(access.saveTotp(current, 'B'.repeat(32), { now }), false);
  assert.equal(access.saveTotp(current, 'A'.repeat(32), { now: now + 600_000 }), false);
  assert.equal(access.saveTotp(current, 'A'.repeat(32), { now }), true);
});

test('OIDC people are listed, mapped from provider groups and blocked without passwords', async context => {
  const store = createAgendaStore();
  const people = new Map([['admin', { sub: 'oidc-admin', name: 'Admin IdP', roles: ['amministratore'] }],
    ['staff', { sub: 'oidc-staff', name: 'Staff IdP', roles: ['segreteria'] }]]);
  for (const person of people.values()) store.access.recordPerson(person);
  const oidc = {
    session: request => people.get(request.headers.cookie?.replace(/^test-session=/, '')) ?? null,
    begin() {}, callback() {}, logout() {}, sessionScope: '__Host-odw-session',
  };
  const publicOrigin = 'https://studio.example.test';
  const server = createAgendaServer(store, { oidc, publicOrigin });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  // fetch non permette di indicare l'host dell'origine pubblica: si usa node:http.
  const call = (path, role, { method = 'GET', body } = {}) => new Promise((resolve, reject) => {
    const payload = body && JSON.stringify(body);
    const outgoing = httpRequest({ host: '127.0.0.1', port: server.address().port, path, method, headers: {
      Host: 'studio.example.test', Origin: publicOrigin, Cookie: 'test-session=' + role,
      ...(payload && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }) } }, async response => {
      const chunks = [];
      for await (const chunk of response) chunks.push(chunk);
      const text = Buffer.concat(chunks).toString('utf8');
      resolve({ status: response.statusCode, data: text ? JSON.parse(text) : null });
    });
    outgoing.on('error', reject);
    outgoing.end(payload);
  });
  assert.equal((await call('/api/patients', 'staff')).status, 403);
  const view = (await call('/api/tables/users', 'admin')).data;
  assert.deepEqual(view.users.map(user => user.name).sort(), ['Admin IdP', 'Staff IdP']);
  assert.equal((await call('/api/tables/users', 'admin', { method: 'POST', body: { username: 'x' } })).status, 409);
  // Il gruppo del provider diventa Reception; un identificativo di gruppo dell'app nel token non vale da solo.
  assert.equal((await call('/api/tables/provider-groups', 'admin', { method: 'PUT', body: { name: 'segreteria', groups: ['reception'] } })).status, 200);
  assert.equal((await call('/api/patients', 'staff')).status, 200);
  const custom = (await call('/api/tables/groups', 'admin', { method: 'POST', body: { name: 'Solo cartella', permissions: ['clinical:read', 'patients:read'] } })).data;
  people.get('staff').roles = [custom.groups.find(group => group.name === 'Solo cartella').id];
  assert.equal((await call('/api/patients', 'staff')).status, 403);
  people.get('staff').roles = ['segreteria'];
  // La mappa non può togliere all'unico amministratore la gestione degli accessi.
  assert.equal((await call('/api/tables/provider-groups', 'admin', { method: 'PUT', body: { name: 'amministratore', groups: [] } })).status, 409);
  const staff = view.users.find(user => user.name === 'Staff IdP');
  assert.equal((await call('/api/tables/users/' + staff.id, 'admin', { method: 'PATCH', body: { version: staff.version, active: false } })).status, 200);
  assert.equal((await call('/api/patients', 'staff')).status, 401);
  assert.throws(() => store.access.recordPerson(people.get('staff')), /sospeso/);
});

test('recovers an account from the file only on explicit request', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'odw-recover-'));
  const database = join(directory, 'agenda.sqlite');
  const accountsPath = join(directory, 'accounts.json');
  await writeFile(accountsPath, JSON.stringify(await accountFile()));
  const store = createAgendaStore(database);
  store.access.importAccounts(readAccounts(await accountFile()));
  const actor = { sub: 'local:reception-demo', roles: ['amministratore'] };
  const reception = store.access.users.list('local').find(user => user.username === 'reception-demo');
  store.access.users.update(reception.id, { version: reception.version, name: reception.name, groups: ['amministratore'], active: true },
    { actor: { sub: 'local:admin-demo', roles: ['amministratore'] }, source: 'local', scope: 'odw-local-session' });
  const admin = store.access.users.list('local').find(user => user.username === 'admin-demo');
  store.access.users.update(admin.id, { version: admin.version, name: admin.name, groups: admin.groups, active: false },
    { actor, source: 'local', scope: 'odw-local-session' });
  store.close();
  const script = fileURLToPath(new URL('./recover-account.mjs', import.meta.url));
  const run = promisify(execFile);
  const env = { ...process.env, AGENDA_DB: database, OPENDENTAL_LOCAL_ACCOUNTS: accountsPath };
  assert.match((await run(process.execPath, [script, 'admin-demo'], { env })).stdout, /ripristinato/);
  const reopened = createAgendaStore(database);
  context.after(() => { reopened.close(); return rm(directory, { recursive: true, force: true }); });
  const recovered = reopened.access.users.get(admin.id);
  assert.equal(recovered.active, true);
  assert.equal(recovered.mustChangePassword, true);
  assert.equal(reopened.audit.latest()[0].operation, 'users:recover');
  await assert.rejects(run(process.execPath, [script, 'nessuno'], { env }));
});

test('gives studio groups the separate document permissions once', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'odw-groups-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'agenda.sqlite');
  createAgendaStore(path).close();
  const edit = sql => {
    const db = new DatabaseSync(path);
    db.exec(sql);
    db.close();
  };
  const reopened = () => {
    const store = createAgendaStore(path);
    const groups = Object.fromEntries(store.access.groups.list().map(group => [group.id, group.permissions]));
    store.close();
    return groups;
  };
  edit(`DELETE FROM auth_settings WHERE key = 'documents-permissions';
    INSERT INTO auth_groups (id, name, granted) VALUES ('g1', 'Assistenti', '["documents:read","documents:write"]'), ('g2', 'Altri', '["patients:read"]')`);
  assert.deepEqual([reopened().g1, reopened().g2], [['documents:read', 'documents:write', 'documents:create', 'documents:export'], ['patients:read']]);
  edit(`UPDATE auth_groups SET granted = '["documents:read"]' WHERE id = 'g1'`);
  assert.deepEqual(reopened().g1, ['documents:read'], 'una revoca successiva resta');
});
