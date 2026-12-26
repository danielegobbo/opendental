import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaStore } from './store.mjs';
import { createAgendaServer } from './server.mjs';
import { addDays, today, zonedMinute } from './public/studio-zone.mjs';

// E01: visite pianificate senza orario, prenotate dal pinboard con piano di cura e struttura conservati.
async function setup(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  t.after(() => store.close());
  const server = createAgendaServer(store, { localAuth: { session: request => {
    const role = request.headers.cookie.slice(5);
    return { sub: role, name: 'Verifica ' + role, roles: role.split('+') };
  } } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, role, method = 'GET', body) => {
    const response = await fetch(origin + path, { method,
      headers: { origin, cookie: 'demo=' + role, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  let date = addDays(today('UTC'), 1);
  while (new Date(date).getUTCDay() % 6 === 0) date = addDays(date, 1);
  const patientId = store.patients.create({ firstName: 'Pia', lastName: 'Pianificata' }).id;
  const plan = store.treatment.create(patientId, { title: 'Cure pianificate', lines: [{ code: 'DEMO-VISITA', quantity: 1, priority: 'normal' }] });
  store.treatment.accept(patientId, { planId: plan.id, version: plan.version });
  return { store, request, patientId, planId: plan.id, start: zonedMinute(date, 9 * 60, 'UTC') };
}

test('plans a visit without a time, books it from the pinboard with its plan and keeps it once', async t => {
  const { store, request, patientId, planId, start } = await setup(t);
  const path = '/api/agenda/planned-visits';
  const body = { patientId, planId, pattern: '/XXX/', note: 'Seconda seduta', isHygiene: true, color: '#AA3300' };

  assert.equal((await request(path, 'contabilita', 'POST', body)).status, 403, 'contabilita cannot create appointments');
  assert.equal((await request(path, 'reception', 'POST', body)).status, 403, 'reception cannot link a treatment plan');
  assert.equal((await request(path, 'reception+clinico', 'POST', { ...body, startMinute: start })).status, 400);
  assert.equal((await request(path, 'reception+clinico', 'POST', { ...body, pattern: 'X'.repeat(109) })).status, 400);
  const other = store.patients.create({ firstName: 'Altro', lastName: 'Paziente' }).id;
  assert.equal((await request(path, 'reception+clinico', 'POST', { ...body, patientId: other })).status, 400, 'plan of another patient');

  const created = await request(path, 'reception+clinico', 'POST', body);
  assert.equal(created.status, 201);
  const { visit } = created.data;
  assert.deepEqual([visit.pattern, visit.minutes, visit.note, visit.isHygiene, visit.color, visit.planId, visit.planTitle, visit.patientName],
    ['/XXX/', 25, 'Seconda seduta', true, '#aa3300', planId, 'Cure pianificate', 'Pia Pianificata']);
  assert.equal(visit.createdBy, 'Verifica reception+clinico');
  // Reception legge l'elenco dello studio; il filtro per paziente esclude gli altri.
  assert.deepEqual((await request(path, 'reception')).data.visits.map(item => item.id), [visit.id]);
  assert.deepEqual((await request(path + '?patientId=' + other, 'reception')).data.visits, []);

  // Il corpo indica solo poltrona e ora; la versione deve essere quella letta.
  const book = { plannedVisitId: visit.id, plannedVersion: visit.version, operatoryId: 'chair-a', startMinute: start };
  assert.equal((await request('/api/agenda', 'reception+clinico', 'POST', { ...book, note: 'altro' })).status, 400);
  assert.equal((await request('/api/agenda', 'reception+clinico', 'POST', { ...book, plannedVersion: 2 })).status, 409);
  const booked = await request('/api/agenda', 'reception+clinico', 'POST', book);
  assert.equal(booked.status, 201);
  assert.equal(booked.data.planLinked, true);
  const appointment = store.get(booked.data.appointment.id);
  assert.deepEqual([appointment.pattern, appointment.note, appointment.isHygiene, appointment.color, appointment.patientId],
    ['/XXX/', 'Seconda seduta', true, '#aa3300', patientId]);
  assert.equal(store.workflow.detail(appointment.id).planId, planId);
  assert.equal(store.plannedVisits.get(visit.id).appointmentId, appointment.id);
  assert.deepEqual(store.plannedVisits.list(), []);
  assert.equal((await request('/api/agenda', 'reception+clinico', 'POST', { ...book, startMinute: start + 60 })).status, 409, 'booked once');
});

test('a planned visit is removed with its version and a busy plan stays with the open visit', async t => {
  const { store, request, patientId, planId, start } = await setup(t);
  const path = '/api/agenda/planned-visits';
  const { visit } = (await request(path, 'reception+clinico', 'POST', { patientId, planId, pattern: 'XXXX' })).data;
  const { visit: second } = (await request(path, 'reception', 'POST', { patientId, pattern: 'XX' })).data;
  assert.equal(second.planId, undefined);

  // Il piano è già collegato a un'altra visita aperta: la prenotazione riesce senza piano.
  store.save({ patientId, operatoryId: 'chair-b', startMinute: start + 120, status: 'scheduled', pattern: 'XX' }, { planId });
  const booked = await request('/api/agenda', 'reception+clinico', 'POST',
    { plannedVisitId: visit.id, plannedVersion: visit.version, operatoryId: 'chair-a', startMinute: start });
  assert.equal(booked.status, 201);
  assert.deepEqual([booked.data.planLinked, booked.data.planSkipped], [false, true]);

  // Una prenotazione sovrapposta non segna la pianificata.
  const overlap = await request('/api/agenda', 'reception', 'POST',
    { plannedVisitId: second.id, plannedVersion: second.version, operatoryId: 'chair-a', startMinute: start });
  assert.equal(overlap.status, 409);
  assert.equal(store.plannedVisits.get(second.id).scheduledAt, undefined);

  assert.equal((await request(path + '/' + second.id, 'contabilita', 'PATCH', { removed: true, version: second.version })).status, 403);
  assert.equal((await request(path + '/' + second.id, 'reception', 'PATCH', { removed: true, version: 9 })).status, 409);
  const removed = await request(path + '/' + second.id, 'reception', 'PATCH', { removed: true, version: second.version });
  assert.equal(removed.status, 200);
  assert.ok(removed.data.visit.removedAt);
  assert.deepEqual(store.plannedVisits.list(), []);

  // La fusione dei pazienti sposta anche le visite pianificate.
  const register = extra => store.patientRegistry.register({ firstName: 'Ugo', lastName: 'Unione', birthDate: '1980-01-01', phone: '', ...extra });
  const main = register();
  const duplicate = register({ duplicateIds: [main.id] });
  const kept = store.plannedVisits.create({ patientId: duplicate.id, fields: { pattern: 'XXX' } }, 'prova');
  store.patientMerge.merge(duplicate.id, store.patientRegistry.get(duplicate.id).version, main.id,
    store.patientRegistry.get(main.id).version, { name: 'Test' });
  assert.equal(store.plannedVisits.get(kept.id).patientId, main.id);
});
