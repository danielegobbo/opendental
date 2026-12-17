import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAgendaStore } from './store.mjs';
import { createAgendaServer } from './server.mjs';
import { addDays, today, zonedMinute } from './public/studio-zone.mjs';

function setup(t, filename) {
  const store = createAgendaStore(filename);
  t.after(() => store.close());
  const { timeZone } = store.studio.settings.get();
  const now = today(timeZone);
  let date = addDays(now, 1);
  while (new Date(date).getUTCDay() % 6 === 0) date = addDays(date, 1);
  const patient = firstName => store.patients.create({ firstName, lastName: 'Prova' }).id;
  const start = zonedMinute(date, 9 * 60, timeZone);
  return { store, now, date, start, patient };
}

function family({ store, patient, now, date, start }) {
  const patientIds = ['Ada', 'Bea', 'Cleo', 'Dina'].map(patient);
  const [first, second, archived, later] = patientIds;
  const home = store.patientHouseholds;
  home.create(first);
  for (const id of patientIds.slice(1)) home.change(first, { action: 'add', memberId: id, version: home.get(first).version });
  const recalls = patientIds.map((id, index) => store.recalls.addRecall(id, { title: 'Igiene',
    dueDate: addDays(now, index === 3 ? 31 : index === 1 ? 30 : -1), duration: index === 1 ? 45 : 20 }));
  store.patientRegistry.changeStatus(archived, store.patientRegistry.get(archived).version, true);
  return { first, second, archived, later, recalls, input: { patientIds: [first, second], date,
    operatoryIds: ['chair-a', 'chair-b'], notBefore: start } };
}

const visit = (patientId, startMinute, overrides) => ({
  patientId, startMinute, operatoryId: 'chair-a', status: 'scheduled', pattern: 'XXXX', ...overrides,
});

test('il tracker usa i giorni dello studio, il residuo, l’operatore e l’ultimo contatto reale', t => {
  const { store, now, patient } = setup(t);
  const plans = ['Ada', 'Bea', 'Cleo', 'Dina'].map(name => {
    const patientId = patient(name);
    const plan = store.treatment.create(patientId, { title: 'Cure dimostrative', lines: [
      { code: 'DEMO-IGIENE', quantity: 1, priority: 'normal' }, { code: 'DEMO-VISITA', quantity: 2, priority: 'normal' },
    ] });
    store.treatment.accept(patientId, { planId: plan.id, version: plan.version });
    return plan;
  });
  const [plan, scheduled, archived, deceased] = plans;
  const providerId = store.availability.addProvider('Dentista Prova').id;
  const start = zonedMinute(addDays(now, -1), 540, store.studio.settings.get().timeZone);
  store.availability.addWindow({ kind: 'shift', providerId, operatoryId: null,
    startMinute: start, endMinute: start + 60, reason: '', blocking: 1 });
  const done = store.save(visit(plan.patientId, start, { providerId }), { planId: plan.id }).appointment;
  const [, remaining] = store.treatment.list(plan.patientId)[0].lines;
  store.workflow.complete(done.id, done.version, [0]);
  const open = store.save(visit(scheduled.patientId, start + 60), { planId: scheduled.id }).appointment;
  store.patientRegistry.changeStatus(archived.patientId, store.patientRegistry.get(archived.patientId).version, true);
  store.patientRegistry.update(deceased.patientId, store.patientRegistry.get(deceased.patientId).version, { deceasedOn: now });
  store.recalls.addCommunication(plan.patientId, { channel: 'phone', outcome: 'reached' });
  const [row] = store.planned({ providerId });
  assert.equal(row.id, plan.id);
  assert.equal(row.daysSinceAcceptance, 0);
  assert.equal(row.remainingCents, remaining.totalCents);
  assert.ok(row.lastContactAt);
  assert.deepEqual(store.planned({ minDays: 1 }), []);
  assert.deepEqual(store.planned().map(item => item.id), [plan.id]);
  store.save({ id: open.id, version: open.version, status: 'broken' });
  assert.deepEqual(new Set(store.planned().map(item => item.id)), new Set([plan.id, scheduled.id]));
});

test('cerca fasce consecutive su più poltrone e collega anche la prenotazione singola', t => {
  const fixture = setup(t);
  const { store, start, patient } = fixture;
  const { first, second, archived, recalls, input } = family(fixture);
  assert.deepEqual(store.recallBooking.candidates(first, recalls[0].id).map(row => row.patientId), [first, second]);
  assert.throws(() => store.recallBooking.proposal({ ...input, patientIds: [first, archived] }), { status: 409 });
  const blocker = patient('Elsa');
  store.save(visit(blocker, start + 20, { pattern: 'X'.repeat(9) }));
  const slots = store.recallBooking.proposal(input);
  assert.deepEqual(slots.map(row => [row.operatoryId, row.startMinute, row.duration]),
    [['chair-a', start, 20], ['chair-b', start + 20, 45]]);
  const result = store.recallBooking.book({ ...input, expectedSlots: slots });
  assert.deepEqual(result.map(row => row.recallId), recalls.slice(0, 2).map(row => row.id));
  assert.deepEqual(store.recallBooking.candidates(first, recalls[0].id), []);
  store.save({ id: result[0].id, version: 1, status: 'broken' });
  assert.equal(store.recallBooking.single(visit(first, start + 90), recalls[0].id, 1).appointment.recallId, recalls[0].id);
  assert.throws(() => store.recallBooking.single(visit(first, start + 120), recalls[0].id, 1), { status: 409 });
});

test('annulla la prima visita e il suo collegamento se fallisce la seconda scrittura', t => {
  const folder = mkdtempSync(join(tmpdir(), 'agenda-nucleo-'));
  const filename = join(folder, 'agenda.sqlite');
  const fixture = setup(t, filename);
  const { first, second, recalls, input } = family(fixture);
  const { store } = fixture;
  const db = new DatabaseSync(filename);
  t.after(() => { db.close(); rmSync(folder, { recursive: true }); });
  db.exec(`CREATE TRIGGER verifica_rollback BEFORE INSERT ON appointment_recalls
    WHEN NEW.recall_id = '${recalls[1].id}' BEGIN SELECT RAISE(ABORT, 'prova rollback'); END`);
  assert.throws(() => store.recallBooking.book(input), /prova rollback/);
  assert.deepEqual(store.listByPatient(first), []);
  assert.deepEqual(store.listByPatient(second), []);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM appointment_recalls').get().count, 0);
});

test('le API controllano i permessi e rispondono 409 se una proposta viene occupata', async t => {
  const fixture = setup(t);
  const { store, start, patient } = fixture;
  const { first, second, archived, input } = family(fixture);
  const server = createAgendaServer(store, { localAuth: { session: request => {
    const role = request.headers.cookie.slice(5);
    return { sub: role, name: 'Verifica', roles: [role] };
  } } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, role, body) => {
    const response = await fetch(origin + path, { method: body ? 'POST' : 'GET',
      headers: { origin, cookie: 'demo=' + role, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  assert.equal((await request('/api/agenda/planned', 'reception')).status, 403);
  assert.deepEqual(await request('/api/agenda/planned?minDays=0', 'clinico'), { status: 200, data: { plans: [] } });
  assert.equal((await request('/api/agenda/planned?minDays=-1', 'clinico')).status, 400);
  const path = '/api/agenda/household-recall';
  assert.equal((await request(path, 'clinico', input)).status, 403);
  assert.equal((await request(path, 'reception', { ...input, patientIds: [first, archived] })).status, 409);
  const expectedSlots = store.recallBooking.proposal(input);
  store.save(visit(patient('Elsa'), start + 20));
  assert.equal((await request(path, 'reception', { ...input, expectedSlots })).status, 409);
  assert.deepEqual(store.listByPatient(first), []);
  assert.deepEqual(store.listByPatient(second), []);
  const booked = await request(path, 'reception', input);
  assert.equal(booked.status, 201);
  assert.equal(booked.data.appointments.length, 2);
  assert.equal((await request(path, 'reception', input)).status, 409);
});
