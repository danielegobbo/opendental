import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';

function open(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  t.after(() => store.close());
  const patient = store.patientRegistry.register({ firstName: 'Olga', lastName: 'Ortodonzia', birthDate: '2010-01-01' }).id;
  return { store, ortho: store.account.orthoCases, account: store.account, patient };
}
const today = () => new Date().toISOString().slice(0, 10);
const plan = { feeCents: 300000, insuranceCents: 100000, bandingCents: 50000, visitCents: 40000, debondCents: 30000,
  bandingDate: '2024-03-01', expectedDebondDate: '2026-03-01', note: 'Apparecchio fisso' };

test('creates one active ortho case and validates its amounts and dates', t => {
  const { ortho, patient } = open(t);
  assert.throws(() => ortho.create(patient, { ...plan, insuranceCents: 400000 }), /assicurazione/);
  assert.throws(() => ortho.create(patient, { ...plan, bandingCents: 200000, debondCents: 200000 }), /superano/);
  assert.throws(() => ortho.create(patient, { ...plan, visitCents: 0 }), /visita/);
  assert.throws(() => ortho.create(patient, { ...plan, expectedDebondDate: '2023-01-01' }), /precede/);
  ortho.create(patient, plan);
  assert.throws(() => ortho.create(patient, plan), { status: 409 });
  const [item] = ortho.list(patient);
  // Visite: (3000 - 500 - 300) / 400 = 5,5 → 6 visite, l'ultima ridotta.
  assert.deepEqual([item.active, item.patientCents, item.plannedVisits, item.remainingCents], [true, 200000, 6, 300000]);
});

test('charges banding, visits up to their budget and closes the case with the debond', t => {
  const { ortho, account, patient } = open(t);
  const id = ortho.create(patient, plan);
  ortho.charge(patient, id, { kind: 'banding', date: today() });
  assert.throws(() => ortho.charge(patient, id, { kind: 'banding', date: today() }), /già stato addebitato/);
  assert.throws(() => ortho.charge(patient, id, { kind: 'visit', date: '2024-01-01' }), /precede il bandaggio/);
  for (let index = 0; index < 6; index += 1) ortho.charge(patient, id, { kind: 'visit', date: today() });
  assert.throws(() => ortho.charge(patient, id, { kind: 'visit', date: today() }), /raggiunto/);
  let [item] = ortho.list(patient);
  assert.deepEqual([item.visitsCharged, item.chargedCents, item.charges.at(-1).amountCents, item.charges.at(-1).label],
    [6, 270000, 20000, 'Ortodonzia: visita 6']);
  // Uno storno esclude l'addebito dal caso: la visita si può addebitare di nuovo.
  const last = item.charges.at(-1);
  account.reverse(patient, last.entryId, { note: 'Errore', date: today() });
  assert.equal(ortho.list(patient)[0].visitsCharged, 5);
  ortho.charge(patient, id, { kind: 'visit', date: today() });
  const closed = ortho.charge(patient, id, { kind: 'debond', date: today() }).case;
  assert.deepEqual([closed.active, closed.debondDate, closed.remainingCents, closed.debondCharged], [false, today(), 0, true]);
  assert.throws(() => ortho.charge(patient, id, { kind: 'visit', date: today() }), /non è attivo/);
  assert.equal(account.get(patient).balanceCents, 300000);
  [item] = ortho.list(patient);
  assert.equal(item.patientChargedCents, 200000);
});

test('a transferred case skips the banding; changes keep the version', t => {
  const { ortho, patient } = open(t);
  const id = ortho.create(patient, { ...plan, isTransfer: true });
  assert.throws(() => ortho.charge(patient, id, { kind: 'banding', date: today() }), /trasferito/);
  assert.throws(() => ortho.change(patient, id, { version: 9, insuranceCents: 0 }), { status: 409 });
  const changed = ortho.change(patient, id, { version: 1, insuranceCents: 50000, active: false });
  assert.deepEqual([changed.insuranceCents, changed.active, changed.version], [50000, false, 2]);
  ortho.create(patient, plan);
  assert.throws(() => ortho.change(patient, id, { version: 2, active: true }), /già un caso/);
});

test('serves ortho cases with the account permission', async t => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  const localAuth = { session: request => ({
    sub: 'synthetic', name: 'Operatore fittizio', roles: [request.headers.cookie === 'account=1' ? 'contabilita' : 'reception'],
  }) };
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const send = (method, path, body, accounting = true) => fetch(origin + path, {
    method, headers: { Origin: origin, Cookie: accounting ? 'account=1' : '', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const patient = store.patientRegistry.register({ firstName: 'Pia', lastName: 'Ortodonzia', birthDate: '2010-01-01' });
  const base = '/api/patients/' + patient.id + '/account/ortho-cases';
  assert.equal((await send('POST', base, plan, false)).status, 403);
  const created = await send('POST', base, plan);
  assert.equal(created.status, 201);
  const [item] = (await created.json()).cases;
  const charged = await send('POST', base + '/' + item.id + '/charges', { kind: 'banding', date: today() });
  assert.equal(charged.status, 201);
  assert.equal((await charged.json()).account.balanceCents, 50000);
  assert.equal((await send('PATCH', base + '/' + item.id, { version: 1, note: 'Controllo' })).status, 200);
});
