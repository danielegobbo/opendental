import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { createLocalAuth, hashLocalPassword } from '../auth/local.mjs';
import { apiRule } from '../auth/permissions.mjs';

// Attività, messaggi e avvisi con utenti veri: permessi, persone assegnabili, sessione e registro.
const password = 'Password sintetica 1';
const id = '00000000-0000-4000-8000-000000000000';

test('deleting, lists, reading and messages have their own rules', () => {
  const rule = (path, method) => { const { permission, functions } = apiRule(path, method); return [permission, ...functions]; };
  assert.deepEqual(rule('/api/tasks/' + id, 'DELETE'), ['tasks:write', 'tasks:manage']);
  assert.deepEqual(rule('/api/tasks/lists', 'POST'), ['tasks:manage']);
  assert.deepEqual(rule('/api/tasks/' + id + '/read', 'POST'), ['tasks:read']);
  assert.deepEqual(rule('/api/tasks/lists/' + id + '/subscription', 'PUT'), ['tasks:read']);
  assert.deepEqual(rule('/api/tasks/options', 'GET'), ['tasks:read']);
  assert.deepEqual(rule('/api/staff-messages', 'POST'), ['intercom:write']);
  assert.deepEqual(rule('/api/staff-messages/' + id, 'PATCH'), ['intercom:read']);
});

test('people, alerts and private messages follow the account, and polling neither logs nor extends the session', async t => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  const passwordHash = await hashLocalPassword(password);
  store.access.importAccounts([['ada', 'Ada', 'reception'], ['bea', 'Bea', 'clinico'], ['conti', 'Conti', 'contabilita']]
    .map(([username, name, role]) => ({ username, name, roles: [role], passwordHash })));
  let clock = Date.now();
  const localAuth = createLocalAuth(store.access.directory, { sessionBackend: store.sessions, now: () => clock, idleTimeout: 600_000 });
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function login(username) {
    const response = await fetch(origin + '/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify({ username, password }) });
    const cookie = response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    return async (path, method = 'GET', body) => {
      const reply = await fetch(origin + path, { method, headers: { Cookie: cookie, Origin: origin, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
      return { status: reply.status, headers: reply.headers, data: await reply.json().catch(() => null) };
    };
  }
  const [ada, bea, conti] = [await login('ada'), await login('bea'), await login('conti')];

  // Si assegna solo a chi può consultare le attività.
  const { data: options } = await ada('/api/tasks/options');
  assert.deepEqual(options.people.map(person => person.name).sort(), ['Ada', 'Bea']);
  assert.equal((await conti('/api/tasks/options')).status, 403);
  assert.deepEqual((await conti('/api/staff-messages/options')).data.people.map(person => person.name).sort(), ['Ada', 'Bea', 'Conti']);

  const { data: { task } } = await ada('/api/tasks', 'POST', { title: 'Preparare il vassoio', assigneeId: 'local:bea' });
  const alerts = (await bea('/api/staff-alerts')).data;
  assert.deepEqual([alerts.freshTasks.map(item => item.title), alerts.tasks.fresh], [['Preparare il vassoio'], 1]);
  const counted = (await conti('/api/staff-alerts')).data;
  assert.deepEqual([counted.tasks, counted.messages], [undefined, []], 'only what the role allows');
  assert.equal((await bea('/api/tasks/' + task.id + '/read', 'POST', {})).status, 200);
  assert.equal((await bea('/api/staff-alerts')).data.tasks.fresh, 0);
  assert.deepEqual(store.audit.export({ operation: 'definitions:read' }).events ?? store.audit.export({ operation: 'definitions:read' }), []);

  const { data: { message } } = await ada('/api/staff-messages', 'POST', { to: { kind: 'user', id: 'local:bea' }, text: 'Vieni?' });
  assert.equal((await conti('/api/staff-messages')).data.messages.length, 0);
  assert.equal((await conti('/api/staff-messages/' + message.id, 'PATCH', {})).status, 404);
  assert.equal((await bea('/api/staff-messages/' + message.id, 'PATCH', {})).data.message.ackedBy, 'Bea');
  assert.ok((await ada('/api/staff-alerts')).data.lastConfirmation);

  // Un allegato si scarica soltanto.
  await ada('/api/tasks/' + task.id + '/files', 'POST', { name: 'Nota d’ordine.pdf', contentBase64: Buffer.from('%PDF-1.4').toString('base64') });
  const { data: { files: [file] } } = await ada('/api/tasks/' + task.id);
  assert.match((await ada('/api/tasks/' + task.id + '/files/' + file.id)).headers.get('content-disposition'), /^attachment; filename\*=UTF-8''Nota%20d/);

  // Il controllo periodico non rinnova la sessione: dopo dieci minuti senza altre richieste l'accesso scade.
  clock += 400_000;
  assert.equal((await ada('/api/staff-alerts')).status, 200);
  assert.equal((await bea('/api/tasks')).status, 200);
  clock += 400_000;
  assert.equal((await ada('/api/staff-alerts')).status, 401);
  assert.equal((await bea('/api/staff-alerts')).status, 200);
});
