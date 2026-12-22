import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { createLocalAuth, hashLocalPassword } from '../auth/local.mjs';
import { cardsCsv } from './routes.mjs';

// Regola di accesso: ognuno timbra e vede solo le proprie ore; chi ha il permesso dedicato vede e corregge quelle di tutti.
const password = 'Password sintetica 1';

test('people see and punch only their own hours; the dedicated permission reads and corrects everybody', async t => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  const passwordHash = await hashLocalPassword(password);
  store.access.importAccounts([['ada', 'Ada', 'amministratore'], ['bea', 'Bea', 'clinico'], ['conti', 'Conti', 'contabilita'], ['esp', 'Esp', 'esportazione']]
    .map(([username, name, role]) => ({ username, name, roles: [role], passwordHash })));
  const server = createAgendaServer(store, { localAuth: createLocalAuth(store.access.directory, { sessionBackend: store.sessions }) });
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
      const raw = await reply.text();
      return { status: reply.status, headers: reply.headers, raw, data: raw.startsWith('{') ? JSON.parse(raw) : null };
    };
  }
  const [ada, bea, conti, esp] = [await login('ada'), await login('bea'), await login('conti'), await login('esp')];

  assert.equal((await bea('/api/timeclock/punch', 'POST', { action: 'in' })).data.state, 'in');
  assert.equal((await bea('/api/timeclock/punch', 'POST', { action: 'in' })).status, 409);
  assert.equal((await bea('/api/staff-alerts')).data.clock, 'in');
  assert.equal((await esp('/api/timeclock')).status, 403, 'no timeclock permission');
  // Il parametro «person» non apre il cartellino di un altro.
  const own = (await conti('/api/timeclock?person=local:bea')).data;
  assert.deepEqual([own.person.name, own.state, own.card.days.flatMap(day => day.events)], ['Conti', 'home', []]);

  const mine = (await bea('/api/timeclock')).data.card.days.flatMap(day => day.events)[0];
  assert.equal((await conti('/api/timeclock/notes/' + mine.id, 'PATCH', { version: mine.version, note: 'altrui' })).status, 404);
  assert.equal((await bea('/api/timeclock/notes/' + mine.id, 'PATCH', { version: mine.version, note: 'Arrivata prima' })).status, 200);

  const change = { version: mine.version + 1, startMinute: mine.startMinute - 60, why: 'Dimenticata' };
  for (const [path, method, body] of [['card?person=local:bea', 'GET'], ['card?person=local:conti', 'GET'], ['staff', 'GET'], ['staff.csv', 'GET'], ['events/' + mine.id, 'PATCH', change],
    ['events', 'POST', { ...change, personId: 'local:conti' }], ['events/' + mine.id, 'DELETE', change], ['adjustments', 'POST', {}], ['settings', 'PUT', {}], ['rules', 'PUT', {}], ['periods', 'POST', {}]]) {
    assert.equal((await conti('/api/timeclock/' + path, method, body)).status, 403, method + ' ' + path);
  }
  assert.deepEqual((await bea('/api/timeclock/day')).data.actual, [], 'colleagues’ presence is not shown');

  assert.equal((await ada('/api/timeclock/events/' + mine.id, 'PATCH', { ...change, why: ' ' })).status, 400, 'a correction needs a reason');
  assert.equal((await ada('/api/timeclock/events/' + mine.id, 'PATCH', change)).status, 200);
  const seen = (await bea('/api/timeclock?from=2000-01-01&to=2000-01-02')).data;
  assert.deepEqual(seen.history, []);
  const date = new Date(change.startMinute * 60_000).toISOString().slice(0, 10);
  const { history, card } = (await bea('/api/timeclock?date=' + date)).data;
  assert.deepEqual([history[0].author, history[0].action, history[0].reason], ['Ada', 'corrected', 'Dimenticata']);
  assert.equal(card.days.flatMap(day => day.events)[0].enteredStart, mine.enteredStart, 'the punched time is kept');

  const staff = (await ada('/api/timeclock/staff')).data;
  assert.deepEqual(staff.people.map(person => person.name), ['Ada', 'Bea', 'Conti'], 'only who can punch');
  assert.equal((await ada('/api/timeclock/card?person=local:nessuno')).status, 404);
  assert.equal((await ada('/api/timeclock/day?date=' + new Date(mine.startMinute * 60_000).toISOString().slice(0, 10))).data.manage, true);
  const csv = await ada('/api/timeclock/staff.csv');
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.match(csv.raw, /;Bea;/);

  // Il registro dice chi e cosa, senza il testo della nota.
  const log = store.audit.export({ category: 'timeclock' });
  const entries = JSON.stringify(log);
  assert.match(entries, /timeclock:manage/);
  assert.doesNotMatch(entries, /Arrivata prima/);
});

test('the payroll export keeps names that look like formulas as text', () => {
  const csv = cardsCsv([{ name: '=SOMMA(A1)', rule: { payrollId: '007' }, totals: { regular: 450, overtime: 30, open: 0, leaveTypes: { ferie: 240 } } }],
    { from: '2026-12-01', to: '2026-12-31', leaveTypes: [{ id: 'ferie', name: 'Ferie' }], translate: value => value });
  assert.equal(csv.split('\r\n')[1], "007;'=SOMMA(A1);2026-12-01;2026-12-31;7,50;0,50;4,00;0");
});
