import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { addPinboardItem, pinboardItem } from './public/agenda-pinboard.mjs';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Fase 4 del piano dell'Agenda: copia della struttura dell'appuntamento (pinboard, C01 e C02).
async function setup(context) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, { method = 'GET', body } = {}) => {
    const response = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const nine = Math.floor(Date.parse('2027-03-01T09:00:00Z') / 60_000);
  const { patient } = (await request('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Copia' } })).data;
  return { store, request, nine, patient };
}

test('copies the appointment structure to a new visit for the same patient', async context => {
  const { store, request, nine, patient } = await setup(context);
  const { id: providerId } = store.availability.addProvider('Dott. Copia');
  const { id: hygienistId } = store.availability.addProvider('Igienista Copia');
  store.availability.saveProvider({ ...store.availability.providers().find(item => item.id === hygienistId), role: 'hygienist' });
  for (const id of [providerId, hygienistId]) {
    store.availability.addWindow({ kind: 'shift', providerId: id, operatoryId: null, startMinute: nine, endMinute: nine + 2880, reason: '', blocking: 1 });
  }
  const type = store.studio.appointmentTypes.save({ name: 'Igiene', minutes: 30, color: '#2f6f9f' });
  const source = (await request('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: nine, pattern: '/XXXX/', providerId, hygienistId, typeId: type.id,
    note: 'Portare le radiografie', isHygiene: true, isNewPatient: true, color: '#AA3366', timeLocked: true, requestedArrival: nine - 10,
  } })).data.appointment;

  const tomorrow = nine + 1440;
  const copied = await request('/api/agenda', { method: 'POST', body: { copyOf: source.id, operatoryId: 'chair-b', startMinute: tomorrow } });
  assert.equal(copied.status, 201, JSON.stringify(copied.data));
  const visit = copied.data.appointment;
  assert.notEqual(visit.id, source.id);
  assert.deepEqual(
    [visit.patientId, visit.operatoryId, visit.startMinute, visit.pattern, visit.providerId, visit.hygienistId, visit.typeId, visit.note,
      visit.isHygiene, visit.isNewPatient, visit.color, visit.requestedArrival, visit.timeLocked],
    [patient.id, 'chair-b', tomorrow, '/XXXX/', providerId, hygienistId, type.id, 'Portare le radiografie', true, true, '#aa3366', tomorrow - 10, undefined]);
  assert.deepEqual([copied.data.planLinked, copied.data.planSkipped], [false, false]);
  // L'originale non cambia.
  assert.equal(store.get(source.id).startMinute, nine);
  // La copia segue le stesse regole della prenotazione: sovrapposizione rifiutata.
  const overlap = await request('/api/agenda', { method: 'POST', body: { copyOf: source.id, operatoryId: 'chair-b', startMinute: tomorrow + 10 } });
  assert.equal(overlap.status, 409);
});

test('the copy takes the treatment plan only when it is not booked in another open visit', async context => {
  const { store, request, nine, patient } = await setup(context);
  const plan = store.treatment.create(patient.id, { title: 'Restauri', lines: [{ code: 'DEMO-RESTAURO', tooth: '16', priority: 'normal', quantity: 1 }] });
  store.treatment.accept(patient.id, { planId: plan.id, version: 1 });
  const source = (await request('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: nine, pattern: 'XX', planId: plan.id } })).data.appointment;
  assert.equal(store.workflow.detail(source.id).planId, plan.id);

  const busy = await request('/api/agenda', { method: 'POST', body: { copyOf: source.id, operatoryId: 'chair-a', startMinute: nine + 60 } });
  assert.equal(busy.status, 201, JSON.stringify(busy.data));
  assert.deepEqual([busy.data.planLinked, busy.data.planSkipped], [false, true]);
  assert.equal(store.workflow.detail(busy.data.appointment.id).planId, null);

  // Disdetta l'originale, il piano si libera e la copia successiva lo prende.
  await request('/api/agenda/' + source.id, { method: 'PATCH', body: { version: store.get(source.id).version, status: 'broken' } });
  await request('/api/agenda/' + busy.data.appointment.id, { method: 'DELETE', body: { version: busy.data.appointment.version } });
  const free = await request('/api/agenda', { method: 'POST', body: { copyOf: source.id, operatoryId: 'chair-a', startMinute: nine + 120 } });
  assert.equal(free.status, 201, JSON.stringify(free.data));
  assert.deepEqual([free.data.planLinked, free.data.planSkipped], [true, false]);
  assert.equal(store.workflow.detail(free.data.appointment.id).planId, plan.id);
});

test('a copy request names only chair and time and a known appointment', async context => {
  const { request, nine, patient } = await setup(context);
  const source = (await request('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: nine, pattern: 'XX' } })).data.appointment;
  const extra = await request('/api/agenda', { method: 'POST', body: { copyOf: source.id, operatoryId: 'chair-b', startMinute: nine, pattern: 'XXXX' } });
  assert.equal(extra.status, 400);
  const invalid = await request('/api/agenda', { method: 'POST', body: { copyOf: 'non-valido', operatoryId: 'chair-b', startMinute: nine } });
  assert.equal(invalid.status, 400);
  const missing = await request('/api/agenda', { method: 'POST', body: {
    copyOf: '00000000-0000-4000-8000-000000000000', operatoryId: 'chair-b', startMinute: nine } });
  assert.equal(missing.status, 404);
});

test('pinboard items are unique per visit and kind, newest first, at most 20', () => {
  const visit = id => ({ id, version: 2, patientName: 'Ada Copia', pattern: '/XX/' });
  assert.deepEqual(pinboardItem('copy', visit('a')),
    { key: 'copy:a', kind: 'copy', appointmentId: 'a', version: 2, patientName: 'Ada Copia', minutes: 20 });
  assert.equal(pinboardItem('reschedule', visit('a')).pattern, '/XX/');
  let items = addPinboardItem([], pinboardItem('copy', visit('a')));
  items = addPinboardItem(items, pinboardItem('reschedule', visit('a')));
  items = addPinboardItem(items, pinboardItem('copy', visit('a')));
  assert.deepEqual(items.map(item => item.key), ['copy:a', 'reschedule:a']);
  for (let index = 0; index < 18; index++) items = addPinboardItem(items, pinboardItem('copy', visit('v' + index)));
  assert.equal(items.length, 20);
  assert.equal(addPinboardItem(items, pinboardItem('copy', visit('extra'))), null);
  assert.equal(addPinboardItem(items, pinboardItem('copy', visit('a'))).length, 20);
});
