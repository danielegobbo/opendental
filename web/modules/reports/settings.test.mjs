import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { periodRange } from '../agenda/public/reports.mjs';
import { standardReports } from './settings.mjs';
import { groupReports, scopedProduction } from './routes.mjs';

// Dati sintetici. L'utente della sessione cambia con l'intestazione x-user: `sub|ruolo,ruolo`.
async function start(context) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'Europe/Rome' });
  const localAuth = { session: request => {
    const [sub, roles] = (request.headers['x-user'] ?? '').split('|');
    return sub ? { sub, name: 'Verifica ' + sub, roles: roles.split(',') } : null;
  } };
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const call = async (user, path, { method = 'GET', body } = {}) => {
    const response = await fetch(origin + path, { method, headers: { Origin: origin, 'x-user': user, ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, text, data: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
  };
  return { store, call };
}
const actor = { actor: { sub: 'capo', roles: ['amministratore'] }, source: 'local' };
const range = '&from=2026-03-01&to=2026-03-31';

// Due operatori con una prestazione addebitata ciascuno.
function production(store) {
  const [rossi, verdi] = ['Dott. Rossi', 'Dott. Verdi'].map(name => store.availability.addProvider(name).id);
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Sintetica' }).id;
  for (const [providerId, code] of [[rossi, 'IGI'], [verdi, 'COR']]) {
    store.account.createProcedure({ code, label: 'Prestazione ' + code, priceCents: 10000 });
    store.clinical.addProcedure(patient, { code, label: 'Prestazione ' + code, date: '2026-03-02', tooth: '16', surfaces: '', quantity: 1, status: 'done', providerId });
  }
  return { rossi, verdi, patient };
}
// Gruppo che legge i report senza vedere tutti gli operatori né comporre report.
const limitedGroup = store => store.access.groups.create(
  { name: 'Solo propri', permissions: ['patients:read', 'clinical:read', 'account:read', 'reports:read'] }, actor).after;

test('quick periods cover whole weeks, months and years', () => {
  const at = period => Object.values(periodRange(period, '2026-03-01'));
  assert.deepEqual(at('today'), ['2026-03-01', '2026-03-01']);
  assert.deepEqual(at('yesterday'), ['2026-02-28', '2026-02-28']);
  assert.deepEqual(at('week'), ['2026-02-23', '2026-03-01']);
  assert.deepEqual(at('last-week'), ['2026-02-16', '2026-02-22']);
  assert.deepEqual(at('month'), ['2026-03-01', '2026-03-31']);
  assert.deepEqual(at('last-month'), ['2026-02-01', '2026-02-28']);
  assert.deepEqual(at('year'), ['2026-01-01', '2026-12-31']);
  assert.deepEqual(at('last-year'), ['2025-01-01', '2025-12-31']);
  assert.deepEqual(Object.values(periodRange('last-month', '2026-01-15')), ['2025-12-01', '2025-12-31']);
  assert.deepEqual(Object.values(periodRange('month-to-date', '2026-03-15')), ['2026-03-01', '2026-03-15']);
});

test('the studio renames, orders, hides and restricts reports; the administrator cannot widen their own access', async context => {
  const { store, call } = await start(context);
  const admin = 'capo|amministratore';
  const view = (await call(admin, '/api/tables/reports')).data;
  assert.deepEqual([view.reports.length, view.reports[0].id, view.canGroups], [standardReports.size, 'daily', true]);
  assert.deepEqual(view.groups.map(group => group.id), ['contabilita']);
  const change = edit => {
    const reports = structuredClone(view.reports).map(({ label, ...item }) => item);
    edit(reports);
    return { version: view.version, reports, defaults: { ...view.defaults, report: 'aging', period: 'last-month', orientation: 'landscape', agingNames: true } };
  };
  const find = (reports, id) => reports.find(item => item.id === id);
  const body = change(reports => {
    reports.unshift(reports.pop());
    find(reports, 'aging').name = '  Crediti aperti ';
    find(reports, 'recalls').hidden = true;
    find(reports, 'payments').denied = ['contabilita'];
  });
  const saved = await call(admin, '/api/tables/reports', { method: 'PUT', body });
  assert.equal(saved.status, 200, saved.text);
  assert.equal((await call(admin, '/api/tables/reports', { method: 'PUT', body })).status, 409);
  const accountant = 'conti|contabilita';
  const options = (await call(accountant, '/api/reports/options')).data;
  const ids = options.reports.map(report => report.id);
  assert.equal(ids[0], 'custom');
  assert.equal(find(options.reports, 'aging').name, 'Crediti aperti');
  assert.ok(!ids.includes('recalls') && !ids.includes('payments'));
  assert.deepEqual(options.defaults, { report: 'aging', period: 'last-month', orientation: 'landscape' });
  // Nascosto non è vietato: solo il gruppo escluso è respinto, anche per il CSV.
  assert.equal((await call(accountant, '/api/reports?type=recalls' + range)).status, 200);
  for (const path of ['/api/reports?type=payments', '/api/reports.csv?type=payments']) {
    const refused = await call(accountant, path + range);
    assert.deepEqual([refused.status, refused.data.error], [403, 'Il tuo gruppo non può aprire questo report.']);
  }
  // I nomi nei crediti compaiono solo con l'impostazione dello studio.
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Sintetica' }).id;
  store.account.add(patient, { kind: 'debit', amountCents: 5000, date: '2026-03-02', label: 'Visita' });
  const [row] = (await call(accountant, '/api/reports?type=aging&asOf=2026-03-31')).data.rows;
  assert.deepEqual([row.patient, row.patientId], ['Sintetica Ada', patient]);

  for (const edit of [reports => reports.pop(), reports => { find(reports, 'aging').hidden = true; }, reports => { reports[0].name = 'x'.repeat(81); },
    reports => { reports[0].denied = ['a', 'a']; }]) assert.equal((await call(admin, '/api/tables/reports', { method: 'PUT', body: { ...change(edit), version: 2 } })).status, 400);
  assert.equal((await call(accountant, '/api/tables/reports')).status, 403);
  // Chi modifica le Tabelle e legge i report non si riapre un report vietato al proprio gruppo.
  const both = 'doppio|amministratore,contabilita';
  const reopened = change(() => {});
  const refused = await call(both, '/api/tables/reports', { method: 'PUT', body: { ...reopened, version: 2 } });
  assert.deepEqual([refused.status, refused.data.error], [403, 'Non puoi aumentare i tuoi permessi: chiedi a un altro amministratore.']);
  assert.equal(store.reports.settings.defaults().version, 2);
  assert.equal((await call(admin, '/api/tables/reports', { method: 'PUT', body: { ...reopened, version: 2 } })).status, 200);
  assert.equal((await call(accountant, '/api/reports?type=payments' + range)).status, 200);
});

test('one group that allows a report is enough, and only groups that read reports count', () => {
  const settings = [{ id: 'daily', denied: ['a'] }, { id: 'aging', denied: [] }];
  const groups = [{ id: 'a', permissions: ['reports:read'] }, { id: 'b', permissions: ['reports:read'] }, { id: 'c', permissions: ['patients:read'] }];
  assert.deepEqual([...groupReports(settings, ['a'], groups)], ['aging']);
  assert.deepEqual([...groupReports(settings, ['a', 'c'], groups)], ['aging']);
  assert.deepEqual([...groupReports(settings, ['a', 'b'], groups)], ['daily', 'aging']);
  assert.deepEqual([...groupReports(settings, ['c'], groups)], []);
});

test('without the dedicated permission a person sees only the production of their own provider', async context => {
  const { store, call } = await start(context);
  const { rossi, verdi, patient } = production(store);
  store.account.add(patient, { kind: 'debit', amountCents: 7000, date: '2026-03-03', label: 'Visita' });
  const group = limitedGroup(store);
  store.access.users.create({ username: 'rossi', name: 'Rossi', groups: [group.id], providerId: rossi }, 'synthetic-hash', actor);
  const user = store.access.users.list('local').find(item => item.username === 'rossi');
  const own = user.sub + '|' + group.id;
  const alone = 'senza|' + group.id;
  const all = 'conti|contabilita,clinico';

  const options = (await call(own, '/api/reports/options')).data;
  assert.deepEqual(options.scope, { all: false, provider: 'Dott. Rossi' });
  for (const id of ['daily', 'custom', 'payments']) {
    assert.ok(!options.reports.some(report => report.id === id), id);
    assert.equal((await call(own, '/api/reports?type=' + id + range + '&group=day&metric=billedCents')).status, 403, id);
  }
  // Il filtro per un altro operatore non ha effetto: resta il proprio.
  for (const filter of ['', '&provider=' + verdi, '&provider=unassigned']) {
    const report = (await call(own, '/api/reports?type=production&include=providers' + range + filter)).data;
    assert.deepEqual([report.rows.map(row => row.code), report.providers.map(item => item.id)], [['IGI'], [rossi]]);
    const providers = (await call(own, '/api/reports?type=providers' + range + filter)).data;
    assert.deepEqual(providers.rows.map(row => row.provider), ['Dott. Rossi']);
    assert.equal(providers.totals.billedCents, providers.rows[0].billedCents);
    assert.doesNotMatch((await call(own, '/api/reports?type=operatories&include=providers' + range + filter)).text, /Verdi/);
  }
  assert.equal((await call(all, '/api/reports?type=production' + range)).data.rows.length, 3);
  const definition = { dataset: 'procedures', columns: ['code', 'provider'] };
  assert.equal((await call(own, '/api/reports/builder/run', { method: 'POST', body: { definition } })).status, 403);
  const report = store.reports.builder.create({ name: 'Prestazioni', definition, released: true }, { sub: 'conti', name: 'Conti' }, ['clinical:read', 'patients:read', 'tables:write']);
  const rows = async who => (await call(who, '/api/reports/builder/run', { method: 'POST', body: { reportId: report.id } })).data;
  assert.deepEqual((await rows(own)).rows.map(row => row.code), ['IGI']);
  assert.equal((await rows(own)).matched, 1);
  assert.deepEqual((await rows(alone)).rows, []);
  assert.equal((await rows(all)).rows.length, 2);
  assert.deepEqual((await rows(all)).patientIds, [patient, patient]);
  // I movimenti contabili non hanno un operatore: servono i dati di tutti.
  assert.ok(!(await call(own, '/api/reports/builder')).data.datasets.some(set => set.id === 'entries'));

  const refused = await call(alone, '/api/reports?type=providers' + range);
  assert.deepEqual([refused.status, refused.data.error], [403, 'Il tuo utente non è collegato a un operatore e non può vedere la produzione degli altri.']);
  assert.equal((await call(alone, '/api/reports?type=recalls' + range)).status, 200);
  const day = (await call(own, '/api/agenda/production?date=2026-03-02')).data;
  assert.ok(day.providers.every(row => row.providerId === rossi));
  assert.deepEqual((await call(alone, '/api/agenda/production?date=2026-03-02')).data.providers, []);
  assert.ok((await call(all, '/api/agenda/production?date=2026-03-02')).data.providers.length >= 2);
});

test('the daily production keeps only the own row and its totals', () => {
  const row = (providerId, cents) => ({ providerId, scheduledCents: cents, completedCents: 1, goalCents: 2, productionCents: cents + 1 });
  const report = { providers: [row('a', 10), row('b', 20), row(null, 5)], totals: { productionCents: 38 } };
  assert.equal(scopedProduction(report, { all: true }), report);
  assert.deepEqual(scopedProduction(report, { all: false, providerId: 'b' }).totals, { scheduledCents: 20, completedCents: 1, goalCents: 2, productionCents: 21 });
  assert.deepEqual(scopedProduction(report, { all: false, providerId: null }).providers, []);
});

test('approved reports run with other filter values but the same columns; favourites belong to each person', async context => {
  const { store, call } = await start(context);
  const accountant = 'conti|contabilita';
  const group = limitedGroup(store);
  const reader = 'lettore|' + group.id;
  for (const [firstName, lastName] of [['Ada', 'Bianchi'], ['Ugo', 'Neri']]) store.patients.create({ firstName, lastName });
  const definition = { dataset: 'patients', columns: ['lastName'], filters: [{ column: 'lastName', op: 'contains', value: 'bianchi' }] };
  const created = await call(accountant, '/api/reports/builder', { method: 'POST', body: { name: 'Pazienti per cognome', definition } });
  assert.deepEqual([created.status, created.data.released], [201, false]);
  const { id } = created.data;
  const run = body => call(reader, '/api/reports/builder/run', { method: 'POST', body });
  assert.deepEqual((await call(reader, '/api/reports/builder')).data.reports, []);
  assert.equal((await run({ reportId: id })).status, 404);
  assert.equal((await call(reader, '/api/reports/builder/' + id)).status, 404);
  assert.equal((await call(accountant, '/api/reports/builder/' + id, { method: 'PUT', body: { name: 'Pazienti per cognome', definition, version: 1, released: true } })).status, 200);
  assert.deepEqual((await run({ reportId: id })).data.rows, [{ lastName: 'Bianchi' }]);
  assert.deepEqual((await run({ reportId: id, values: ['neri'] })).data.rows, [{ lastName: 'Neri' }]);
  assert.equal((await run({ reportId: id, values: [] })).status, 400);
  assert.equal((await run({ definition })).status, 403);
  for (const [path, method] of [['', 'POST'], ['/' + id, 'PUT'], ['/' + id, 'DELETE'], ['/' + id + '/duplicate', 'POST']]) {
    assert.equal((await call(reader, '/api/reports/builder' + path, { method, body: { name: 'x', definition, version: 2 } })).status, 403, method + path);
  }
  // Senza il permesso di esportare il CSV è respinto anche per un report approvato.
  assert.equal((await call(reader, '/api/reports/builder/run.csv', { method: 'POST', body: { reportId: id } })).status, 403);
  assert.equal((await call(accountant, '/api/reports/builder/run.csv', { method: 'POST', body: { reportId: id } })).status, 200);

  const star = (user, report, selected = true) => call(user, '/api/reports/favorites', { method: 'PUT', body: { report, selected } });
  assert.equal((await star(reader, 'aging')).status, 200);
  assert.deepEqual((await star(reader, id)).data.favorites.map(item => [item.id, item.saved ?? false]), [['aging', false], [id, true]]);
  assert.deepEqual((await call(accountant, '/api/reports/options')).data.favorites, []);
  assert.deepEqual((await star(reader, 'aging', false)).data.favorites.map(item => item.id), [id]);
  assert.equal((await star(reader, 'boh')).status, 400);
  // Un preferito eliminato non compare più.
  assert.equal((await call(accountant, '/api/reports/builder/' + id, { method: 'DELETE', body: { version: 2 } })).status, 200);
  assert.deepEqual((await call(reader, '/api/reports/options')).data.favorites, []);
});

test('groups that already read reports keep every provider and the builder after the upgrade, once', async context => {
  const folder = await mkdtemp(join(tmpdir(), 'odw-reports-'));
  context.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'agenda.sqlite');
  createAgendaStore(path).close();
  const edit = sql => { const db = new DatabaseSync(path); db.exec(sql); db.close(); };
  const permissions = () => { const store = createAgendaStore(path); const found = store.access.groups.list(); store.close(); return id => found.find(group => group.id === id).permissions; };
  edit(`DELETE FROM auth_settings WHERE key = 'reports-permissions';
    INSERT INTO auth_groups (id, name, granted) VALUES ('g1', 'Soci', '["reports:read"]'), ('g2', 'Altri', '["patients:read"]');
    UPDATE auth_groups SET granted = '["reports:read"]' WHERE id = 'clinico'`);
  const after = permissions();
  assert.deepEqual([after('g1'), after('g2')], [['reports:read', 'reports:all-providers', 'reports:build'], ['patients:read']]);
  for (const id of ['clinico', 'contabilita']) assert.ok(after(id).includes('reports:all-providers') && after(id).includes('reports:build'), id);
  edit(`UPDATE auth_groups SET granted = '["reports:read"]' WHERE id = 'g1'`);
  assert.deepEqual(permissions()('g1'), ['reports:read']);
});
