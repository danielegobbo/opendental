import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { addDays, today, zonedMinute } from './public/studio-zone.mjs';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

const zone = 'Europe/Rome';
function setup(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: zone });
  t.after(() => store.close());
  const day = today(zone);
  const register = extra => store.patientRegistry.register({ firstName: 'Ada', lastName: 'Prova', birthDate: '1980-01-01', phone: '', ...extra });
  const patient = register();
  const addCoverage = (patientId, extra) => store.insurance.add(patientId, {
    insurer: 'Fondo sintetico', policy: 'Dimostrazione', coverageBps: 5000, validFrom: addDays(day, -100), ...extra,
  }).id;
  const visit = (patientId, date, minute = 540) => ({
    patientId, startMinute: zonedMinute(date, minute, zone), operatoryId: 'chair-a', pattern: 'XXXX', status: 'scheduled',
  });
  return { store, day, patient, addCoverage, register, visit };
}

test('sceglie le coperture in ordine di priorità, valida le modifiche e conserva i riferimenti nella fusione', t => {
  const { store, day, patient, addCoverage, register, visit } = setup(t);
  const duplicate = register({ duplicateIds: [patient.id] });
  const secondary = addCoverage(duplicate.id, { ordinal: 2 });
  const expired = addCoverage(duplicate.id, { validTo: addDays(day, -1) });
  const primary = addCoverage(duplicate.id, { ordinal: 1 });
  const other = addCoverage(patient.id);
  const read = appointment => store.appointmentInsurance.decorate([appointment])[0].insurance;
  const { appointment } = store.save(visit(duplicate.id, day));
  assert.deepEqual([read(appointment).primary.id, read(appointment).secondary.id], [primary, secondary]);
  const change = { id: appointment.id, version: appointment.version };
  for (const id of [expired, other, secondary]) {
    assert.throws(() => store.save(change, { insuranceSelection: { primaryId: id, secondaryId: secondary } }), { status: 400 });
  }
  assert.equal(store.get(appointment.id).version, appointment.version);
  const updated = store.save(change, { insuranceSelection: { primaryId: secondary, secondaryId: null } }).appointment;
  assert.equal(read(updated).secondary, null);
  assert.equal(store.save(change, { insuranceSelection: { primaryId: null, secondaryId: null } }).stale, true);
  store.insurance.recordVerification({ coverageId: secondary, version: 1, status: 'verified', note: 'Controllo sintetico' }, 'prova');
  store.patientMerge.merge(duplicate.id, store.patientRegistry.get(duplicate.id).version,
    patient.id, store.patientRegistry.get(patient.id).version, { name: 'Prova' });
  const merged = store.get(appointment.id);
  assert.equal(merged.patientId, patient.id);
  assert.equal(read(merged).primary.id, secondary);
  assert.equal(read(merged).primary.verificationStatus, 'verified');
  assert.equal(store.insurance.verificationHistory(secondary)[0].note, 'Controllo sintetico');
  assert.equal(store.remove(merged.id, merged.version).removed, true);
});

test('usa la soglia inclusiva di 90 giorni, esclude le visite chiuse e registra lo storico con la versione', t => {
  const { store, day, patient, addCoverage, visit } = setup(t);
  const coverageId = addCoverage(patient.id);
  const open = store.save(visit(patient.id, day)).appointment;
  const broken = store.save(visit(patient.id, day, 600)).appointment;
  store.save({ id: broken.id, version: broken.version, status: 'broken' });
  const completed = store.save(visit(patient.id, day, 660)).appointment;
  store.workflow.complete(completed.id, completed.version, [], [{ code: 'DEMO-VISITA', quantity: 1 }]);
  const ids = (days, from) => store.appointmentInsurance.worklist(days, from).map(item => item.id);
  assert.deepEqual(ids(7, day), [open.id]);
  const first = store.insurance.recordVerification({ coverageId, version: 1, status: 'verified' }, 'prova');
  assert.equal(first.verifiedOn, day);
  const edge = addDays(day, 90);
  store.save(visit(patient.id, edge));
  const late = store.save(visit(patient.id, addDays(edge, 1))).appointment;
  assert.deepEqual(ids(1, edge), []);
  assert.deepEqual(ids(1, addDays(edge, 1)), [late.id]);
  assert.throws(() => store.insurance.recordVerification({ coverageId, version: 1, status: 'invalid' }), { status: 409 });
  store.insurance.recordVerification({ coverageId, version: 2, status: 'invalid', note: ' Da aggiornare ' }, 'prova');
  assert.deepEqual(ids(7, day), [open.id]);
  assert.deepEqual(store.insurance.verificationHistory(coverageId).map(({ version, status, note }) =>
    [version, status, note]), [[3, 'invalid', 'Da aggiornare'], [2, 'verified', '']]);
});

test('le API omettono le coperture senza lettura e richiedono i permessi di scrittura', async t => {
  const { store, day, patient, addCoverage, visit } = setup(t);
  const coverageId = addCoverage(patient.id);
  const server = createAgendaServer(store, { localAuth: { session: request => {
    const roles = request.headers.cookie.split('=')[1].split('+');
    return { sub: 'local:verifica', name: 'Prova', roles };
  } } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, roles, method = 'GET', body) => {
    const response = await fetch(origin + path, { method, headers: {
      origin, cookie: 'demo=' + roles, 'Content-Type': 'application/json',
    }, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const both = 'reception+contabilita';
  const schedule = '/api/agenda';
  const verification = schedule + '/insurance-verification';
  const selection = { primaryId: coverageId, secondaryId: null };
  const booking = visit(patient.id, day);
  assert.equal((await request(schedule, 'reception', 'POST', { ...booking, insurance: selection })).status, 403);
  const created = await request(schedule + '?include=insurance', both, 'POST', { ...booking, insurance: selection });
  assert.equal(created.status, 201);
  const { appointment } = created.data;
  assert.equal(appointment.insurance.primary.id, coverageId);
  const detail = schedule + '/' + appointment.id;
  assert.equal((await request(detail, both)).data.appointment.insurance, undefined);
  assert.equal((await request(detail + '?include=insurance', 'reception')).data.appointment.insurance, undefined);
  assert.equal((await request(schedule + '?date=' + day + '&include=insurance', 'reception')).data.appointments[0].insurance, undefined);
  assert.equal((await request(detail, 'reception', 'PATCH', {
    ...booking, version: appointment.version, insurance: selection,
  })).status, 403);
  assert.equal((await request(verification, 'reception')).status, 403);
  assert.equal((await request(verification, 'contabilita')).status, 403);
  assert.equal((await request(verification + '?days=0', both)).status, 400);
  assert.equal((await request(verification, both)).data.appointments[0].id, appointment.id);
  const record = { coverageId, version: 1, status: 'verified', note: 'Conferma sintetica' };
  assert.equal((await request(verification, 'reception', 'POST', record)).status, 403);
  assert.equal((await request(verification, 'contabilita', 'POST', record)).status, 200);
  assert.equal((await request(verification, both, 'POST', record)).status, 409);
  assert.deepEqual((await request(verification, both)).data.appointments, []);
  const history = await request('/api/patients/' + patient.id + '/insurance?include=verification', 'contabilita');
  assert.equal(history.data.coverages[0].history[0].actor, 'local:verifica');
});
