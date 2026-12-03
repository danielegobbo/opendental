import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

async function setup(context) {
  const store = createAgendaStore();
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  return async (path = '', { method = 'GET', body, headers = {} } = {}) => {
    const response = await fetch(base + path, {
      method,
      headers: { ...(body && { 'Content-Type': 'application/json' }), ...headers },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
}

const day = '2027-01-11';
const baseMinute = Date.parse(day + 'T09:00:00Z') / 60_000;
const patientDetails = { firstName: 'Álvaro', lastName: 'Demo', birthDate: '2000-02-29', phone: '12345' };
const visit = { operatoryId: 'chair-a', startMinute: baseMinute, pattern: 'XXXX' };
const agenda = '/api/agenda';

async function registerPatient(request, body = patientDetails) {
  const created = await request('/api/patients', { method: 'POST', body });
  assert.equal(created.status, 201);
  return created.data.patient;
}

test('registers, searches and links only the selected patient across agenda and profile', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const other = await registerPatient(request, { ...patientDetails, phone: '98765' });
  assert.notEqual(patient.id, other.id);
  const result = await request('/api/patients?q=' + encodeURIComponent('álvaro demo'));
  assert.deepEqual(new Set(result.data.patients.map(item => item.id)), new Set([patient.id, other.id]));
  assert.equal((await request('/api/patients?q=98765')).data.patients[0].id, other.id);
  assert.equal((await request(agenda, { method: 'POST', body: { ...visit, patientName: 'Libero' } })).status, 400);
  const first = await request(agenda, { method: 'POST', body: { ...visit, patientId: patient.id, patientName: 'Ignorato' } });
  assert.equal(first.status, 201);
  assert.equal(first.data.appointment.patientId, patient.id);
  assert.equal(first.data.appointment.patientName, 'Álvaro Demo');
  assert.equal((await request(agenda + '?date=' + day)).data.appointments[0].patientId, patient.id);
  const assigned = await request('/api/patients/' + patient.id);
  assert.deepEqual(assigned.data, { patient, appointments: [first.data.appointment] });
  assert.deepEqual((await request('/api/patients/' + other.id)).data.appointments, []);
  assert.equal((await request('/api/patients', { method: 'POST', body: { ...patientDetails, firstName: '' } })).status, 400);
});

test('creates, lists, moves, cancels and deletes a booking through HTTP', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const details = { ...visit, patientId: patient.id };
  const added = await request(agenda, { method: 'POST', body: details });
  assert.equal(added.status, 201);
  const { appointment } = added.data;
  assert.equal(appointment.version, 1);
  assert.equal((await request(agenda + '?date=' + day)).data.appointments[0].id, appointment.id);
  const path = agenda + '/' + appointment.id;
  const newTime = baseMinute + 24 * 60;
  const moved = await request(path, { method: 'PATCH', body: { version: 1, startMinute: newTime, operatoryId: 'chair-b' } });
  assert.equal(moved.status, 200);
  assert.equal(moved.data.appointment.version, 2);
  assert.equal(moved.data.appointment.patientId, patient.id);
  assert.equal((await request(agenda + '?date=' + day)).data.appointments.length, 0);
  assert.equal((await request(agenda + '?date=2027-01-12')).data.appointments[0].startMinute, newTime);
  assert.equal((await request(path, { method: 'DELETE', body: { version: 1 } })).status, 409);
  const broken = await request(path, { method: 'PATCH', body: { version: 2, status: 'broken' } });
  assert.equal(broken.data.appointment.status, 'broken');
  assert.equal((await request(path, { method: 'PATCH', body: { version: 3, startMinute: newTime, operatoryId: 'chair-a' } })).status, 409);
  assert.equal((await request(path, { method: 'DELETE', body: { version: 3 } })).data.removed, true);
  assert.equal((await request(agenda + '?date=2027-01-12')).data.appointments.length, 0);
});

test('rejects concurrent collision and lets a disdetta free the chair', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const details = { ...visit, patientId: patient.id };
  const [first, second] = await Promise.all([
    request(agenda, { method: 'POST', body: details }),
    request(agenda, { method: 'POST', body: { ...details, startMinute: baseMinute + 5 } }),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [201, 409]);
  const booking = [first, second].find(item => item.status === 201).data.appointment;
  const conflict = [first, second].find(item => item.status === 409);
  assert.deepEqual(conflict.data.conflicts, [{ kind: 'appointment', id: booking.id }]);
  assert.equal((await request(agenda + '/' + booking.id, { method: 'PATCH', body: { version: 1, status: 'broken' } })).status, 200);
  assert.equal((await request(agenda, { method: 'POST', body: details })).status, 201);
});

test('validates input and rejects cross-origin writes', async context => {
  const request = await setup(context);
  const patient = await registerPatient(request);
  const details = { ...visit, patientId: patient.id };
  assert.equal((await request(agenda + '?date=2027-02-29')).status, 400);
  assert.equal((await request(agenda, { method: 'POST', body: { ...details, operatoryId: 'missing' } })).status, 400);
  assert.equal((await request(agenda, { method: 'POST', body: { ...details, pattern: 'wrong' } })).status, 400);
  assert.equal((await request(agenda, { method: 'POST', body: details, headers: { Origin: 'https://example.test' } })).status, 403);
  assert.equal((await request(agenda, { method: 'POST', body: details, headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.deepEqual((await request(agenda + '?date=' + day)).data.appointments, []);
});
