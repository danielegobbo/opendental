import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { apiRule, defaultGroups } from '../auth/permissions.mjs';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { addDays, today, zonedMinute } from '../agenda/public/studio-zone.mjs';

const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';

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
  const request = async (path, { method = 'GET', body } = {}) => {
    const response = await fetch(base + path, {
      method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };
  return { store, request };
}

test('referrers in Tables and structured referrals on the patient record, with slip data and merge', async t => {
  const { store, request } = await setup(t);
  const patient = store.patientRegistry.register({ firstName: 'Ines', lastName: 'Inviata', birthDate: '1980-02-03' });
  const twin = store.patientRegistry.register({ firstName: 'Ines', lastName: 'Inviata', birthDate: '1980-02-03', duplicateIds: [patient.id] });

  assert.equal((await request('/api/tables/referrers', { method: 'PUT', body: { lastName: ' ' } })).status, 400);
  assert.equal((await request('/api/tables/referrers', { method: 'PUT', body: { lastName: 'Bianchi', email: 'non-valida' } })).status, 400);
  let referrers = (await request('/api/tables/referrers', { method: 'PUT',
    body: { lastName: 'Bianchi', firstName: 'Lia', specialty: 'Ortodonzia', phone: '+39 000 0000', email: 'lia@example.test' } })).data.referrers;
  assert.equal(referrers.length, 1);
  const [doctor] = referrers;
  assert.equal(doctor.active, true);
  referrers = (await request('/api/tables/referrers', { method: 'PUT', body: { lastName: 'Verdi', isDoctor: false } })).data.referrers;
  const lab = referrers.find(item => item.lastName === 'Verdi');
  assert.equal(lab.isDoctor, false);
  // Versione superata: rifiutata.
  assert.equal((await request('/api/tables/referrers', { method: 'PUT', body: { ...lab, version: 9 } })).status, 409);
  assert.deepEqual((await request('/api/patients/options')).data.referrers.map(item => item.lastName), ['Bianchi', 'Verdi']);

  const base = '/api/patients/' + patient.id + '/referrals';
  assert.equal((await request(base, { method: 'POST', body: { direction: 'sideways', referrerId: doctor.id, date: '2026-12-01' } })).status, 400);
  assert.equal((await request(base, { method: 'POST', body: { direction: 'from', referrerId: doctor.id, date: '2026-02-30' } })).status, 400);
  assert.equal((await request(base, { method: 'POST', body: { direction: 'from', referrerId: doctor.id, date: '2026-12-01', procedureId: id } })).status, 400);
  let created = await request(base, { method: 'POST', body: { direction: 'from', referrerId: doctor.id, date: '2026-12-01', note: 'Valutazione ortodontica' } });
  assert.equal(created.status, 201);
  created = await request(base, { method: 'POST', body: { direction: 'to', referrerId: lab.id, date: '2026-12-02', status: 'in-progress' } });
  const rows = created.data.referrals;
  assert.deepEqual(rows.map(row => [row.direction, row.referrer.name, row.position, row.status]),
    [['from', 'Bianchi Lia', 0, 'open'], ['to', 'Verdi', 1, 'in-progress']]);

  // Riordino e cambio di stato con la versione corrente.
  const [first, second] = rows;
  assert.equal((await request(base + '/' + first.id, { method: 'PATCH', body: { ...first, version: 5 } })).status, 409);
  const moved = await request(base + '/' + first.id, { method: 'PATCH',
    body: { direction: 'from', referrerId: doctor.id, date: first.date, status: 'closed', note: first.note, position: 5, version: first.version } });
  assert.equal(moved.status, 200);
  assert.deepEqual(moved.data.referrals.map(row => row.id), [second.id, first.id]);
  assert.equal(moved.data.referrals[1].status, 'closed');

  // Un referente disattivato resta sulle righe esistenti ma non si sceglie per un invio nuovo.
  await request('/api/tables/referrers', { method: 'PUT', body: { ...lab, active: false } });
  assert.equal((await request(base, { method: 'POST', body: { direction: 'to', referrerId: lab.id, date: '2026-12-03' } })).status, 400);
  assert.deepEqual((await request('/api/patients/options')).data.referrers.map(item => item.lastName), ['Bianchi']);

  const slip = await request(base + '/' + first.id + '/slip');
  assert.equal(slip.status, 200);
  assert.equal(slip.data.referrer.email, 'lia@example.test');
  assert.equal(slip.data.patient.lastName, 'Inviata');
  assert.equal(slip.data.referral.note, 'Valutazione ortodontica');
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(slip.data.date));

  const removed = await request(base + '/' + second.id, { method: 'DELETE', body: { version: second.version } });
  assert.deepEqual(removed.data.referrals.map(row => row.id), [first.id]);

  // L'unione delle schede sposta gli invii nella destinazione.
  const twinBase = '/api/patients/' + twin.id + '/referrals';
  await request(twinBase, { method: 'POST', body: { direction: 'custom', referrerId: doctor.id, date: '2026-11-30' } });
  const preview = (await request('/api/patients/' + twin.id + '/merge?into=' + patient.id)).data;
  assert.equal(preview.moved.patient_referrals, 1);
  const merged = await request('/api/patients/' + twin.id + '/merge', { method: 'POST',
    body: { targetId: patient.id, version: preview.source.version, targetVersion: preview.target.version } });
  assert.equal(merged.status, 200, JSON.stringify(merged.data));
  assert.equal(store.referrals.list(patient.id).length, 2);
  assert.equal(store.referrals.list(twin.id).length, 0);
});

test('discount plans: percent or fee schedule, one plan per period, shown in the profile', async t => {
  const { store, request } = await setup(t);
  const patient = store.patientRegistry.register({ firstName: 'Dora', lastName: 'Sconto' });
  assert.equal((await request('/api/tables/discount-plans', { method: 'PUT', body: { name: 'Errato', kind: 'percent', percent: 120 } })).status, 400);
  assert.equal((await request('/api/tables/discount-plans', { method: 'PUT', body: { name: 'Errato', kind: 'fee-schedule', feeScheduleId: id } })).status, 400);
  // Nella demo senza accesso i listini si modificano solo con tables:fees: il listino si crea dall'archivio.
  store.account.feeSchedules.save({ name: 'Convenzioni' });
  const scheduleId = store.account.feeSchedules.list().find(item => item.name === 'Convenzioni').id;
  let plans = (await request('/api/tables/discount-plans', { method: 'PUT', body: { name: 'Dipendenti', kind: 'percent', percent: 15 } })).data.plans;
  plans = (await request('/api/tables/discount-plans', { method: 'PUT', body: { name: 'Convenzione', kind: 'fee-schedule', feeScheduleId: scheduleId, note: 'Aziendale' } })).data.plans;
  const percent = plans.find(item => item.name === 'Dipendenti');
  const listed = plans.find(item => item.name === 'Convenzione');
  assert.equal(percent.percent, 15);
  assert.equal(listed.feeScheduleName, 'Convenzioni');

  const date = today(store.studio.settings.get().timeZone);
  const base = '/api/patients/' + patient.id + '/discount-plans';
  assert.equal((await request(base, { method: 'POST', body: { planId: percent.id, startDate: date, endDate: addDays(date, -1) } })).status, 400);
  const assigned = await request(base, { method: 'POST', body: { planId: percent.id, startDate: addDays(date, -10) } });
  assert.equal(assigned.status, 201);
  // Un secondo piano nello stesso periodo è rifiutato.
  assert.equal((await request(base, { method: 'POST', body: { planId: listed.id, startDate: addDays(date, 5) } })).status, 409);
  let profile = (await request('/api/patients/' + patient.id + '?include=registration')).data;
  assert.equal(profile.discountPlan.planName, 'Dipendenti');
  assert.equal(profile.discountPlan.current, true);

  const [assignment] = assigned.data.assignments;
  assert.equal((await request(base + '/' + assignment.id, { method: 'DELETE', body: { version: 9 } })).status, 409);
  await request(base + '/' + assignment.id, { method: 'DELETE', body: { version: assignment.version } });
  // Un piano disattivato non si assegna più.
  await request('/api/tables/discount-plans', { method: 'PUT', body: { ...percent, active: false } });
  assert.equal((await request(base, { method: 'POST', body: { planId: percent.id, startDate: date } })).status, 400);
  assert.deepEqual((await request('/api/patients/options')).data.discountPlans.map(item => item.name), ['Convenzione']);
  const future = await request(base, { method: 'POST', body: { planId: listed.id, startDate: addDays(date, 3), endDate: addDays(date, 30) } });
  assert.equal(future.data.assignments[0].current, false);
  profile = (await request('/api/patients/' + patient.id + '?include=registration')).data;
  assert.equal(profile.discountPlan, null);
});

test('configurable summary fields, recall grid with the next booked visit', async t => {
  const { store, request } = await setup(t);
  const patient = store.patientRegistry.register({ firstName: 'Rita', lastName: 'Richiamo', phone: '+39 000 1111' });
  let settings = (await request('/api/tables/patient-summary')).data;
  assert.equal(settings.fields[0], 'patientNumber');
  assert.ok(settings.available.includes('consents'));
  assert.equal((await request('/api/tables/patient-summary', { method: 'PUT', body: { fields: ['phone', 'phone'], version: settings.version } })).status, 400);
  assert.equal((await request('/api/tables/patient-summary', { method: 'PUT', body: { fields: ['unknown'], version: settings.version } })).status, 400);
  settings = (await request('/api/tables/patient-summary', { method: 'PUT', body: { fields: ['phone', 'birthDate'], version: settings.version } })).data;
  assert.deepEqual(settings.fields, ['phone', 'birthDate']);
  assert.equal((await request('/api/tables/patient-summary', { method: 'PUT', body: { fields: [], version: 1 } })).status, 409);

  const { timeZone } = store.studio.settings.get();
  const date = addDays(today(timeZone), 14);
  store.recalls.addRecall(patient.id, { title: 'Igiene', dueDate: date, intervalMonths: 6 });
  store.recalls.addRecall(patient.id, { title: 'Controllo', dueDate: addDays(date, 30) });
  const [hygiene] = store.recalls.get(patient.id).recalls;
  const startMinute = zonedMinute(date, 9 * 60, timeZone);
  store.recallBooking.single({ patientId: patient.id, startMinute, operatoryId: 'chair-a', status: 'scheduled', pattern: 'XXXX' }, hygiene.id, 1);

  const profile = (await request('/api/patients/' + patient.id + '?include=registration')).data;
  assert.deepEqual(profile.summaryFields, ['phone', 'birthDate']);
  assert.deepEqual(profile.recalls.map(row => [row.title, row.appointmentStartMinute]), [['Igiene', startMinute], ['Controllo', undefined]]);
});

test('deletes only records without linked data and changes status in bulk after a preview', async t => {
  const { store, request } = await setup(t);
  const empty = store.patientRegistry.register({ firstName: 'Ugo', lastName: 'Vuoto' });
  const busy = store.patientRegistry.register({ firstName: 'Pia', lastName: 'Piena' });
  store.patientAlerts.add(busy.id, { text: 'Avviso di prova' }, 'test');

  const blocked = await request('/api/patients/' + busy.id + '/deletion');
  assert.deepEqual(blocked.data, { blockers: [{ table: 'patient_alerts', column: 'patient_id', count: 1 }], canDelete: false });
  const refused = await request('/api/patients/' + busy.id + '/deletion', { method: 'DELETE', body: { version: store.patientRegistry.get(busy.id).version } });
  assert.equal(refused.status, 409);
  assert.equal(refused.data.blockers[0].table, 'patient_alerts');

  assert.equal((await request('/api/patients/' + empty.id + '/deletion')).data.canDelete, true);
  assert.equal((await request('/api/patients/' + empty.id + '/deletion', { method: 'DELETE', body: { version: 99 } })).status, 409);
  const deleted = await request('/api/patients/' + empty.id + '/deletion', { method: 'DELETE', body: { version: store.patientRegistry.get(empty.id).version } });
  assert.equal(deleted.status, 200);
  assert.equal(store.patientRegistry.get(empty.id), null);
  assert.equal((await request('/api/patients/' + empty.id + '?include=registration')).status, 404);
  const event = store.audit.latest().find(item => item.operation === 'patients:delete' && item.status === 200);
  assert.equal(event.targetId, empty.id);
  assert.deepEqual(event.changes, { patient: ['Ugo Vuoto', null] });

  // Cambio di stato in blocco: anteprima, poi applicazione ai soli pazienti ancora idonei.
  const timeZone = store.studio.settings.get().timeZone;
  const since = addDays(today(timeZone), 1);
  const visited = store.patientRegistry.register({ firstName: 'Vito', lastName: 'Visitato' });
  store.save({ patientId: visited.id, patientName: 'Vito Visitato', startMinute: zonedMinute(addDays(since, 3), 10 * 60, timeZone),
    operatoryId: 'chair-a', status: 'scheduled', pattern: 'XXXX' });
  assert.equal((await request('/api/patients/status-tool', { method: 'POST', body: { action: 'preview', since: 'ieri' } })).status, 400);
  const preview = await request('/api/patients/status-tool', { method: 'POST', body: { action: 'preview', since } });
  assert.deepEqual(preview.data.patients.map(row => row.lastName), ['Piena']);
  assert.equal((await request('/api/patients/status-tool', { method: 'POST', body: { action: 'apply', since, status: 'deleted', ids: [busy.id] } })).status, 400);
  const applied = await request('/api/patients/status-tool', { method: 'POST',
    body: { action: 'apply', since, status: 'inactive', ids: [busy.id, visited.id] } });
  assert.deepEqual(applied.data.changed, [busy.id]);
  assert.deepEqual(applied.data.skipped.map(row => row.id), [visited.id]);
  assert.equal(store.patientRegistry.get(busy.id).inactive, true);
  assert.equal(store.patientRegistry.get(visited.id).inactive, false);
});

test('new routes have permission rules; deletion and bulk status need their function permissions', () => {
  const patient = '/api/patients/' + id;
  assert.equal(apiRule(patient + '/referrals', 'POST').permission, 'patients:write');
  assert.equal(apiRule(patient + '/referrals/' + other + '/slip', 'GET').permission, 'patients:read');
  assert.equal(apiRule(patient + '/discount-plans/' + other, 'DELETE').permission, 'patients:write');
  assert.equal(apiRule(patient + '/deletion', 'GET').permission, 'patients:read');
  assert.equal(apiRule(patient + '/deletion', 'DELETE').permission, 'patients:delete');
  assert.equal(apiRule('/api/patients/status-tool', 'POST').permission, 'patients:write');
  assert.deepEqual(apiRule('/api/patients/status-tool', 'POST').requirements({ action: 'apply' }), ['patients:archive']);
  assert.deepEqual(apiRule('/api/patients/status-tool', 'POST').requirements({ action: 'preview' }), []);
  for (const path of ['/api/tables/referrers', '/api/tables/discount-plans', '/api/tables/patient-summary']) {
    assert.equal(apiRule(path, 'GET').permission, 'tables:read');
    assert.equal(apiRule(path, 'PUT').permission, 'tables:write');
  }
  assert.equal(defaultGroups.get('reception').permissions.includes('patients:delete'), false);
  assert.equal(defaultGroups.get('amministratore').permissions.includes('patients:delete'), true);
});
