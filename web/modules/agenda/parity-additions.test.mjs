import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';
import { studioFromEnv } from '../account/fatturapa.mjs';

// Funzioni aggiunte per la parità: dati sintetici, stessa forma dei test del server.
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
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body),
    });
    const isJson = response.headers.get('content-type')?.startsWith('application/json');
    return { status: response.status, data: isJson ? await response.json() : Buffer.from(await response.arrayBuffer()) };
  };
  return { store, request };
}

const startMinute = Date.parse('2027-01-11T09:00:00Z') / 60_000;

test('searches patients by birth date and keeps the referral source in the registration', async context => {
  const { request } = await setup(context);
  const created = await request('/api/patients', { method: 'POST', body: {
    firstName: 'Ada', lastName: 'Fittizia', birthDate: '1990-03-07', referralSource: 'Medico di famiglia' } });
  assert.equal(created.status, 201);
  const id = created.data.patient.id;
  for (const query of ['07/03/1990', '7.3.1990', '1990-03-07']) {
    const found = await request('/api/patients?q=' + encodeURIComponent(query));
    assert.deepEqual(found.data.patients.map(patient => patient.id), [id], query);
  }
  assert.equal((await request('/api/patients?q=' + encodeURIComponent('31/02/1990'))).data.patients.length, 0);
  const profile = await request('/api/patients/' + id + '?include=registration');
  assert.equal(profile.data.patient.referralSource, 'Medico di famiglia');
  assert.equal(profile.data.balanceCents, 0);
  const tooLong = await request('/api/patients/' + id, { method: 'PATCH', body: { version: 1, referralSource: 'x'.repeat(81) } });
  assert.equal(tooLong.status, 400);
});

test('shows the account balance in the patient summary', async context => {
  const { request } = await setup(context);
  const { data } = await request('/api/patients', { method: 'POST', body: { firstName: 'Bea', lastName: 'Fittizia' } });
  const id = data.patient.id;
  const debit = await request('/api/patients/' + id + '/account', { method: 'POST', body: {
    kind: 'debit', amountCents: 12_000, date: '2026-01-10', label: 'Visita fittizia' } });
  assert.equal(debit.status, 201);
  const profile = await request('/api/patients/' + id + '?include=registration');
  assert.equal(profile.data.balanceCents, 12_000);
});

test('stores appointment notes and records the exit from the waiting room', async context => {
  const { request } = await setup(context);
  const { data } = await request('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Fittizia' } });
  const created = await request('/api/agenda', { method: 'POST', body: {
    operatoryId: 'chair-a', startMinute, pattern: 'XXXX', patientId: data.patient.id, note: '  Portare le radiografie  ' } });
  assert.equal(created.status, 201);
  let appointment = created.data.appointment;
  assert.equal(appointment.note, 'Portare le radiografie');
  const moved = await request('/api/agenda/' + appointment.id, { method: 'PATCH', body: {
    operatoryId: 'chair-a', startMinute, version: appointment.version, note: '' } });
  assert.equal(moved.status, 200);
  assert.equal(Object.hasOwn(moved.data.appointment, 'note'), false);
  assert.equal((await request('/api/agenda/' + appointment.id, { method: 'PATCH', body: {
    operatoryId: 'chair-a', startMinute, version: moved.data.appointment.version, note: 'a\u0007' } })).status, 400);
  appointment = moved.data.appointment;

  const arrival = status => request('/api/agenda/' + appointment.id + '/arrival', { method: 'PATCH', body: { version: appointment.version, status } });
  assert.equal((await arrival('left')).status, 409, 'l’uscita richiede l’accomodamento');
  for (const status of ['arrived', 'seated', 'left']) {
    const changed = await arrival(status);
    assert.equal(changed.status, 200, status);
    appointment = { ...appointment, version: changed.data.version };
  }
  const queue = await request('/api/agenda/arrivals?date=2027-01-11');
  assert.equal(queue.data.entries.length, 0, 'chi è uscito lascia la sala d’attesa');
  const day = await request('/api/agenda?date=2027-01-11&include=arrivals');
  assert.equal(day.data.appointments.find(item => item.id === appointment.id).arrivalStatus, 'left');
  const back = await arrival('seated');
  assert.equal(back.status, 200);
  assert.equal((await request('/api/agenda/arrivals?date=2027-01-11')).data.entries.length, 1);
});

test('keeps a list of medications in use with stop and resume', async context => {
  const { request } = await setup(context);
  const { data } = await request('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Fittizia' } });
  const path = '/api/patients/' + data.patient.id + '/clinical/medications';
  const added = await request(path, { method: 'POST', body: { name: 'Farmaco fittizio', dosage: '1 compressa al giorno', startedOn: '2026-01-05' } });
  assert.equal(added.status, 201);
  const [medication] = added.data.medications;
  assert.deepEqual({ name: medication.name, status: medication.status, startedOn: medication.startedOn },
    { name: 'Farmaco fittizio', status: 'active', startedOn: '2026-01-05' });
  assert.equal((await request(path, { method: 'POST', body: { name: '' } })).status, 400);
  assert.equal((await request(path, { method: 'POST', body: { name: 'Futuro', startedOn: '2099-01-01' } })).status, 400);
  const stopped = await request(path + '/' + medication.id, { method: 'PATCH', body: {
    action: 'stop', version: medication.version, date: '2026-02-01', reason: 'Terapia conclusa' } });
  assert.equal(stopped.status, 200);
  assert.deepEqual(stopped.data.medications[0], { ...medication, status: 'stopped', stoppedOn: '2026-02-01', stopReason: 'Terapia conclusa',
    version: 2 });
  assert.equal((await request(path + '/' + medication.id, { method: 'PATCH', body: { action: 'stop', version: 2 } })).status, 409);
  const resumed = await request(path + '/' + medication.id, { method: 'PATCH', body: { action: 'resume', version: 2 } });
  assert.equal(resumed.data.medications[0].status, 'active');
});

test('uses configurable payment methods and adjustment types in accounts and reports', async context => {
  const { store, request } = await setup(context);
  const { definitions } = store.studio;
  assert.deepEqual(definitions.list('payment-method').map(item => item.id), ['cash', 'card', 'transfer', 'check', 'other']);
  const voucher = definitions.save('payment-method', { name: 'Buono welfare', position: 6 });
  const cheque = definitions.get('payment-method', 'check');
  definitions.save('payment-method', { ...cheque, active: false });
  assert.throws(() => definitions.save('payment-method', { name: 'contanti', position: 7 }), { status: 409 });
  assert.throws(() => definitions.save('other', { name: 'X', position: 1 }), TypeError);
  const { data: account } = await request('/api/account/definitions');
  assert.equal(account.paymentMethods.find(item => item.id === voucher).name, 'Buono welfare');
  assert.equal(account.adjustmentTypes[0].id, 'courtesy');

  const { data } = await request('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Fittizia' } });
  const path = '/api/patients/' + data.patient.id + '/account';
  const pay = method => request(path, { method: 'POST', body: { kind: 'payment', amountCents: 5_000, date: '2026-03-02', label: 'Incasso', method } });
  assert.equal((await pay(voucher)).status, 201);
  assert.equal((await pay('check')).status, 400, 'un metodo disattivato non si usa per nuovi incassi');
  const adjustment = await request(path, { method: 'POST', body: {
    kind: 'adjustment', amountCents: 1_000, date: '2026-03-02', label: 'Sconto', note: 'Cortesia', adjustmentType: 'courtesy' } });
  assert.equal(adjustment.status, 201);
  assert.ok(adjustment.data.entries.some(entry => entry.adjustmentType === 'courtesy'));
  assert.equal((await request(path, { method: 'POST', body: {
    kind: 'payment', amountCents: 1_000, date: '2026-03-02', label: 'X', adjustmentType: 'courtesy' } })).status, 400);

  const report = store.reports.run('payments', { from: '2026-03-01', to: '2026-03-31' });
  assert.deepEqual(report.rows.map(row => row.method), ['Contanti', 'Carta', 'Bonifico', 'Altro', 'Buono welfare']);
  assert.equal(report.rows.at(-1).receivedCents, 5_000);
});

test('keeps studio details for letters and the FatturaPA issuer', async context => {
  const { store, request } = await setup(context);
  const { profile } = store.studio;
  const fallback = studioFromEnv({});
  assert.deepEqual(profile.invoiceIssuer(fallback), { ...fallback, currency: 'EUR' }, 'senza partita IVA vale la configurazione del server');
  assert.throws(() => profile.save({ ...profile.get(), vatNumber: '123' }), TypeError);
  assert.throws(() => profile.save({ ...profile.get(), province: 'Roma' }), TypeError);
  const saved = profile.save({ ...profile.get(), name: 'Studio Fittizio Rossi', street: 'Via Immaginaria 3', postalCode: '00199',
    city: 'Roma', province: 'rm', phone: '06 000000', vatNumber: '12345678901' });
  assert.equal(saved.province, 'RM');
  assert.throws(() => profile.save({ ...saved, version: 1 }), { status: 409 });
  const issuer = profile.invoiceIssuer(fallback);
  assert.deepEqual([issuer.demo, issuer.vatNumber, issuer.name, issuer.street], [false, '12345678901', 'Studio Fittizio Rossi', 'Via Immaginaria 3']);

  const { data } = await request('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Fittizia' } });
  const letter = await request('/api/patients/' + data.patient.id + '/letters?template=attendance');
  assert.equal(letter.status, 200);
  assert.equal(letter.data.paragraphs[0], 'Studio Fittizio Rossi · Via Immaginaria 3 00199 Roma (RM) · 06 000000');
});
