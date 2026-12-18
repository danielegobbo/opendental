import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { addDays, today } from '../agenda/public/studio-zone.mjs';
import { planCampaign } from '../recalls/campaign.mjs';
import { translate } from '../agenda/public/i18n.mjs';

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
    const response = await fetch(base + path, {
      method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };
  return { store, request };
}

test('discount plan applies to proposed prices: percent and dedicated fee schedule, only while current', async t => {
  const { store, request } = await setup(t);
  const date = today('UTC');
  store.account.createProcedure({ code: 'PZP-1', label: 'Igiene sintetica', priceCents: 10000 });
  const patient = store.patientRegistry.register({ firstName: 'Dina', lastName: 'Sconto', birthDate: '1980-01-01' });
  const plain = store.patientRegistry.register({ firstName: 'Ezio', lastName: 'Pieno', birthDate: '1980-01-01' });
  const plans = (await request('/api/tables/discount-plans', { method: 'PUT', body: { name: 'Dipendenti', kind: 'percent', percent: 15 } })).data.plans;
  const base = '/api/patients/' + patient.id + '/discount-plans';
  const assigned = await request(base, { method: 'POST', body: { planId: plans[0].id, startDate: addDays(date, -1) } });
  assert.equal(assigned.status, 201);

  const resolve = id => store.account.feeSchedules.resolve('PZP-1', { patientId: id });
  assert.deepEqual([resolve(patient.id).priceCents, resolve(patient.id).listPriceCents, resolve(patient.id).discountPlanName], [8500, 10000, 'Dipendenti']);
  assert.equal(resolve(plain.id).priceCents, 10000);
  assert.equal(resolve(plain.id).discountPlanId, undefined);
  // Data anteriore all'inizio del piano: prezzo pieno.
  assert.equal(store.account.feeSchedules.resolve('PZP-1', { patientId: patient.id, date: addDays(date, -5) }).priceCents, 10000);
  // Prezzi proposti in Contabilità e Piano di cura, con il piano indicato.
  const account = (await request('/api/patients/' + patient.id + '/account?include=procedures')).data;
  assert.equal(account.procedures.find(item => item.code === 'PZP-1').priceCents, 8500);
  assert.equal(account.feeSchedule.discountPlan.name, 'Dipendenti');
  // L'addebito al prezzo scontato è accettato.
  assert.equal((await request('/api/patients/' + patient.id + '/account', { method: 'POST',
    body: { kind: 'debit', procedureCode: 'PZP-1', amountCents: 8500, date, label: '' } })).status, 201);

  // Piano con listino dedicato: prezzo del listino, o quello pieno se il listino non ha la prestazione.
  const schedule = store.account.feeSchedules.save({ name: 'Convenzione' });
  const scheduleId = typeof schedule === 'string' ? schedule : schedule.id;
  store.account.feeSchedules.setPrices(scheduleId, { prices: [{ code: 'PZP-1', priceCents: 7000 }],
    version: store.account.feeSchedules.get(scheduleId).version });
  const listed = (await request('/api/tables/discount-plans', { method: 'PUT', body: { name: 'Convenzione', kind: 'fee-schedule', feeScheduleId: scheduleId } })).data.plans;
  const other = store.patientRegistry.register({ firstName: 'Fede', lastName: 'Listino', birthDate: '1980-01-01' });
  await request('/api/patients/' + other.id + '/discount-plans', { method: 'POST',
    body: { planId: listed.find(plan => plan.name === 'Convenzione').id, startDate: date } });
  assert.equal(resolve(other.id).priceCents, 7000);
  assert.equal(resolve(other.id).discountPlanName, 'Convenzione');
  // Piano disattivato: nessuno sconto.
  await request('/api/tables/discount-plans', { method: 'PUT', body: { ...plans[0], active: false } });
  assert.equal(resolve(patient.id).priceCents, 10000);
});

test('class, credit type and site from Definitions; search by billing type, site, class and invoice number', async t => {
  const { store, request } = await setup(t);
  const definitions = store.studio.definitions;
  assert.deepEqual(definitions.list('patient-class').map(item => item.id), ['adult', 'pediatric', 'orthodontic', 'special-needs']);
  const north = definitions.save('studio-site', { name: 'Sede nord', position: 2 });
  const created = await request('/api/patients?include=registration', { method: 'POST', body: { firstName: 'Gino', lastName: 'Sede',
    birthDate: '2015-01-01', patientClassId: 'pediatric', creditTypeId: 'prepay', siteId: north, billingTypeId: 'insurance' } });
  assert.equal(created.status, 201);
  const patient = created.data.patient;
  assert.deepEqual([patient.patientClassId, patient.creditTypeId, patient.siteId], ['pediatric', 'prepay', north]);
  assert.equal((await request('/api/patients', { method: 'POST', body: { firstName: 'X', lastName: 'Y', siteId: 'def-nope' } })).status, 400);
  assert.equal((await request('/api/patients', { method: 'POST', body: { firstName: 'X', lastName: 'Y', creditTypeId: 'nope' } })).status, 400);
  // Voce disattivata: resta sulla scheda che la usa, non si assegna a una nuova.
  definitions.save('studio-site', { ...definitions.get('studio-site', north), active: false });
  const full = (await request('/api/patients/' + patient.id + '?include=registration')).data.patient;
  assert.equal((await request('/api/patients/' + patient.id, { method: 'PATCH', body: { ...full, city: 'Rovigo', version: full.version } })).status, 200);
  assert.equal((await request('/api/patients', { method: 'POST', body: { firstName: 'X', lastName: 'Y', siteId: north } })).status, 400);
  const other = store.patientRegistry.register({ firstName: 'Lia', lastName: 'Sede', birthDate: '1990-01-01' });

  const search = async parameters => (await request('/api/patients?' + new URLSearchParams({ q: '', status: 'all', ...parameters }))).data.patients.map(item => item.id);
  assert.deepEqual(await search({ siteId: north }), [patient.id]);
  assert.deepEqual(await search({ billingTypeId: 'insurance' }), [patient.id]);
  assert.deepEqual(await search({ patientClassId: 'pediatric' }), [patient.id]);
  store.account.add(other.id, { kind: 'debit', amountCents: 9000, date: '2026-03-01', label: 'Corona' });
  const [entry] = store.account.invoices.list(other.id).invoiceable;
  store.account.invoices.create(other.id, { entryIds: [entry.id], date: '2026-03-02' });
  const [invoice] = store.account.invoices.list(other.id).invoices;
  assert.deepEqual(await search({ invoice: invoice.number.toLowerCase() }), [other.id]);
  assert.deepEqual(await search({ invoice: 'NON-ESISTE' }), []);
});

test('scheduling restriction blocks new appointments; message opt-outs stop recalls, reminders and booking links', async t => {
  const { store, request } = await setup(t);
  const patient = store.patientRegistry.register({ firstName: 'Ilda', lastName: 'Limite', birthDate: '1980-01-01', phone: '+393330000001',
    email: 'ilda@example.test', schedulingRestricted: 'yes', messageOptOuts: ['recall', 'reminder', 'booking'] });
  assert.equal(patient.schedulingRestricted, 'yes');
  assert.equal(patient.messageOptOuts, 'recall,reminder,booking');
  assert.throws(() => store.patientRegistry.register({ firstName: 'X', lastName: 'Y', messageOptOuts: ['spam'] }), /categorie/);
  const start = Math.floor(Date.parse(addDays(today('UTC'), 2) + 'T09:00:00Z') / 60_000);
  const booking = { patientId: patient.id, patientName: 'Ilda Limite', status: 'scheduled', pattern: 'XX', operatoryId: 'chair-a', startMinute: start };
  assert.throws(() => store.save(booking), /limitata/);
  // Togliendo la limitazione si prenota; i promemoria restano rifiutati.
  const current = store.patientRegistry.get(patient.id);
  store.patientRegistry.update(patient.id, current.version, { schedulingRestricted: '' });
  const { appointment } = store.save(booking);
  assert.ok(appointment.id);
  assert.throws(() => store.reminders.configure(appointment.id, 60, 'it-IT', Math.floor(Date.now() / 60_000)), /rifiutato i promemoria/);

  // Campagna dei richiami: il paziente è escluso con il motivo.
  const plan = planCampaign([{ id: 'r1', patientId: patient.id, firstName: 'Ilda', lastName: 'Limite', title: 'Igiene', dueDate: '2026-12-01' }],
    id => store.patientRegistry.get(id), { today: '2026-12-18', channel: 'sms', message: () => 'x' });
  assert.deepEqual(plan.skipped.map(item => item.reason), ['opted-out']);

  // Link di prenotazione: rifiutato prima dell'invio.
  const link = await request('/api/patients/' + patient.id + '/booking-link', { method: 'POST', body: { channel: 'sms' } });
  assert.equal(link.status, 409);
  assert.match(link.data.error, /rifiutato i link di prenotazione/);
});

test('contact languages in Definitions: fixed entries, non-Portuguese languages get the Italian text', async t => {
  const { store, request } = await setup(t);
  const definitions = store.studio.definitions;
  const languages = definitions.list('patient-language', { includeInactive: true });
  assert.deepEqual(languages.filter(item => item.active).map(item => item.id), ['it-IT', 'pt-PT', 'pt-AO']);
  assert.throws(() => definitions.save('patient-language', { name: 'Klingon', position: 20 }), /non si aggiungono/);
  assert.throws(() => definitions.remove('patient-language', 'pt-PT', 1), /non si può eliminare/);
  assert.equal((await request('/api/patients', { method: 'POST', body: { firstName: 'X', lastName: 'Y', preferredLanguage: 'en-GB' } })).status, 400);
  const english = definitions.get('patient-language', 'en-GB');
  definitions.save('patient-language', { ...english, active: true });
  const created = await request('/api/patients?include=registration', { method: 'POST', body: { firstName: 'John', lastName: 'Lingua', preferredLanguage: 'en-GB' } });
  assert.equal(created.status, 201);
  assert.equal(created.data.patient.preferredLanguage, 'en-GB');
  assert.equal(translate('en-GB', 'Prenotazione online'), 'Prenotazione online');
  assert.notEqual(translate('pt-PT', 'Prenotazione online'), 'Prenotazione online');
});

test('additional fields shown in Accounting and Treatment plan locations', async t => {
  const { store, request } = await setup(t);
  const fields = (await request('/api/tables/patient-fields', { method: 'PUT', body: { name: 'Convenzione aziendale', type: 'text',
    locations: ['account', 'treatment', 'ortho'] } })).data.fields;
  assert.deepEqual(fields[0].locations, ['account', 'treatment', 'ortho']);
  const patient = store.patientRegistry.register({ firstName: 'Olga', lastName: 'Luoghi', birthDate: '1980-01-01' });
  await request('/api/patients/' + patient.id + '/fields', { method: 'PUT', body: { values: { [fields[0].id]: 'ACME' } } });
  const account = (await request('/api/patients/' + patient.id + '/account?include=procedures')).data;
  assert.deepEqual(account.patientFields, [{ name: 'Convenzione aziendale', type: 'text', value: 'ACME' }]);
  const treatment = (await request('/api/patients/' + patient.id + '/treatment?include=catalog')).data;
  assert.deepEqual(treatment.patientFields, [{ name: 'Convenzione aziendale', type: 'text', value: 'ACME' }]);
  assert.equal((await request('/api/patients/' + patient.id + '/fields?location=treatment')).data.fields.length, 1);
  assert.deepEqual((await request('/api/patients/' + patient.id + '/ortho-chart')).data.patientFields, [{ name: 'Convenzione aziendale', type: 'text', value: 'ACME' }]);
  assert.equal((await request('/api/patients/' + patient.id + '?include=registration')).data.fields.length, 0);
});
