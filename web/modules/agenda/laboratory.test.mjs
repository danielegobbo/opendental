import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../auth/local.mjs';
import { labBadgeText, labIsLate } from './public/agenda-lab.mjs';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

const date = '2027-03-01';
const start = Math.floor(Date.parse(date + 'T09:00:00Z') / 60_000);

async function listen(context, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

function seed(context) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  context.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Lia', lastName: 'Laboratorio' }).id;
  const visit = store.save({ patientId: patient, patientName: 'Lia Laboratorio', status: 'scheduled', pattern: 'XXXXXX',
    operatoryId: 'chair-a', startMinute: start }).appointment;
  const other = store.save({ patientId: patient, patientName: 'Lia Laboratorio', status: 'scheduled', pattern: 'XXXXXX',
    operatoryId: 'chair-b', startMinute: start + 60 }).appointment;
  return { store, patient, visit, other };
}

test('the store decorates appointments with the latest non-cancelled lab case', async context => {
  const { store, patient, visit, other } = seed(context);
  const older = store.laboratory.add(patient, { lab: 'Lab Vecchio', work: 'Prova', dueDate: '2027-03-10', appointmentId: visit.id }, 'test');
  assert.equal(store.laboratory.change(patient, older, { version: 1, status: 'sent', note: '' }, 'test'), 'updated');
  await new Promise(resolve => setTimeout(resolve, 5));
  const latest = store.laboratory.add(patient, { lab: 'Lab Nuovo', work: 'Corona', dueDate: '2027-03-02', appointmentId: visit.id }, 'test');
  await new Promise(resolve => setTimeout(resolve, 5));
  const cancelled = store.laboratory.add(patient, { lab: 'Lab Annullato', work: 'Ponte', appointmentId: visit.id }, 'test');
  assert.equal(store.laboratory.change(patient, cancelled, { version: 1, status: 'cancelled', note: 'Annullato dal paziente' }, 'test'), 'updated');
  store.laboratory.add(patient, { lab: 'Lab Senza Visita', work: 'Igiene' }, 'test');

  const decorated = store.laboratory.decorate(store.list(start, start + 120));
  const first = decorated.find(item => item.id === visit.id);
  assert.deepEqual(first.lab, { status: 'draft', dueDate: '2027-03-02', lab: 'Lab Nuovo', work: 'Corona' });
  assert.equal(latest, store.laboratory.list(patient).find(item => item.lab === 'Lab Nuovo').id);
  assert.equal('lab' in decorated.find(item => item.id === other.id), false);
});

test('GET /api/agenda includes lab only with include=lab and clinical:read', async context => {
  const { store, patient, visit } = seed(context);
  const older = store.laboratory.add(patient, { lab: 'Lab Vecchio', work: 'Prova', dueDate: '2027-03-10', appointmentId: visit.id }, 'test');
  assert.equal(store.laboratory.change(patient, older, { version: 1, status: 'sent', note: '' }, 'test'), 'updated');
  await new Promise(resolve => setTimeout(resolve, 5));
  const newest = store.laboratory.add(patient, { lab: 'Lab Nuovo', work: 'Corona', dueDate: '2027-03-02', appointmentId: visit.id }, 'test');
  const cancelled = store.laboratory.add(patient, { lab: 'Lab Annullato', work: 'Ponte', appointmentId: visit.id }, 'test');
  assert.equal(store.laboratory.change(patient, cancelled, { version: 1, status: 'cancelled', note: 'Annullato dal paziente' }, 'test'), 'updated');

  const demoOrigin = await listen(context, createAgendaServer(store));
  const plain = await (await fetch(demoOrigin + '/api/agenda?date=' + date)).json();
  assert.equal('lab' in plain.appointments.find(item => item.id === visit.id), false);
  const withLab = await (await fetch(demoOrigin + '/api/agenda?date=' + date + '&include=lab')).json();
  assert.deepEqual(withLab.appointments.find(item => item.id === visit.id).lab,
    { status: 'draft', dueDate: '2027-03-02', lab: 'Lab Nuovo', work: 'Corona' });
  assert.ok(newest);

  const password = 'Synthetic laboratory password';
  const accounts = [
    { username: 'reception-demo', name: 'Reception demo', roles: ['reception'], passwordHash: await hashLocalPassword(password) },
    { username: 'clinico-demo', name: 'Clinico demo', roles: ['clinico'], passwordHash: await hashLocalPassword(password) },
  ];
  const authOrigin = await listen(context, createAgendaServer(store, {
    localAuth: createLocalAuth(accounts, { sessionBackend: store.sessions }),
  }));
  async function login(username) {
    const response = await fetch(authOrigin + '/auth/login', { method: 'POST', redirect: 'manual',
      headers: { Origin: authOrigin, 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
    assert.equal(response.status, 204);
    return response.headers.get('set-cookie').split(';')[0];
  }
  const reception = await login('reception-demo');
  const receptionAgenda = await (await fetch(authOrigin + '/api/agenda?date=' + date + '&include=lab',
    { headers: { Cookie: reception } })).json();
  assert.equal('lab' in receptionAgenda.appointments.find(item => item.id === visit.id), false);

  const clinician = await login('clinico-demo');
  const clinicianAgenda = await (await fetch(authOrigin + '/api/agenda?date=' + date + '&include=lab',
    { headers: { Cookie: clinician } })).json();
  assert.deepEqual(clinicianAgenda.appointments.find(item => item.id === visit.id).lab,
    { status: 'draft', dueDate: '2027-03-02', lab: 'Lab Nuovo', work: 'Corona' });
});

test('the lab badge is late for a due date after the visit or an unreceived case on a past or today visit', () => {
  const appointment = { startMinute: start };
  assert.equal(labIsLate({ status: 'sent', dueDate: '2027-03-01' }, appointment, '2027-03-01'), true);
  assert.equal(labIsLate({ status: 'received', dueDate: '2027-03-05' }, appointment, '2027-03-01'), true);
  assert.equal(labIsLate({ status: 'received', dueDate: '2027-03-01' }, appointment, '2027-03-01'), false);
  assert.equal(labIsLate({ status: 'completed', dueDate: '2027-02-28' }, appointment, '2027-03-01'), false);
  assert.equal(labIsLate({ status: 'sent', dueDate: '2027-02-28' }, appointment, '2027-02-28'), false);
  assert.equal(labIsLate({ status: 'sent', dueDate: '2027-02-28' }, appointment, '2027-03-01'), true);
  assert.equal(labBadgeText({ status: 'received', dueDate: '2027-03-01' }, appointment, '2027-03-01'), 'LAB');
  assert.equal(labBadgeText({ status: 'received', dueDate: '2027-03-05' }, appointment, '2027-03-01'), 'LAB in ritardo');
});
