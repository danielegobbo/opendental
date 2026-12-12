import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';
import { createReminderSender } from './reminders.mjs';
import { createLocalAuth, hashLocalPassword } from '../auth/local.mjs';

// Correzioni dei difetti segnalati dalla revisione a tre con la lista fissa (9 dicembre 2026).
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
    const response = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  return { store, request };
}

test('plan estimate with a single coverage applies the per-code percentages of the plan lines', context => {
  const store = createAgendaStore();
  context.after(() => store.close());
  const patientId = store.patients.create({ firstName: 'Ada', lastName: 'Demo' }).id;
  const coverage = store.insurance.add(patientId, { insurer: 'Demo', validFrom: '2026-01-01', coverageBps: 5000,
    codeRules: [{ code: 'DEMO-RESTAURO', coverageBps: 8000 }] });
  const lines = [{ code: 'DEMO-RESTAURO', amountCents: 10000 }, { code: 'ALTRO', amountCents: 10000 }];
  const estimate = store.insurance.estimate(patientId, { coverageId: coverage.id, date: '2026-06-01', totalCents: 20000, lines });
  assert.deepEqual(estimate, { totalCents: 20000, insuranceCents: 13000, patientCents: 7000 });
  assert.equal(store.insurance.estimate(patientId, { coverageId: coverage.id, date: '2026-06-01', totalCents: 20000 }).insuranceCents, 10000);
  assert.throws(() => store.insurance.estimate(patientId, { coverageId: coverage.id, date: '2026-06-01', totalCents: 1, lines }), TypeError);
});

test('invoice for another holder uses that holder address, never the patient one', async context => {
  const { request } = await setup(context);
  const { data: { patient } } = await request('/api/patients', { method: 'POST', body: { firstName: 'Ana', lastName: 'Demo' } });
  const account = '/api/patients/' + patient.id + '/account';
  const charge = async () => (await request(account, { method: 'POST', body: { kind: 'debit', amountCents: 5000, date: '2026-03-01', label: 'Visita' } }))
    .data.entries.find(entry => entry.kind === 'debit' && !entry.invoiced && entry.label === 'Visita');
  const first = await charge();
  const other = await request(account + '/invoices', { method: 'POST', body: { entryIds: [first.id], date: '2026-03-02', holderName: 'Bruno Genitore' } });
  assert.equal(other.status, 201);
  const [withoutAddress] = other.data.invoices;
  assert.equal(withoutAddress.holderName, 'Bruno Genitore');
  assert.ok(!withoutAddress.holderStreet && !withoutAddress.holderAddress);
  const ledger = (await request(account)).data.entries.filter(entry => entry.kind === 'debit');
  const second = (await request(account, { method: 'POST', body: { kind: 'debit', amountCents: 3000, date: '2026-03-03', label: 'Igiene' } }))
    .data.entries.find(entry => entry.label === 'Igiene');
  assert.ok(ledger.length >= 1);
  const given = await request(account + '/invoices', { method: 'POST', body: { entryIds: [second.id], date: '2026-03-04', holderName: 'Bruno Genitore',
    holderStreet: 'Via Fittizia 2', holderPostalCode: '00100', holderCity: 'Roma', holderCountry: 'it' } });
  const invoice = given.data.invoices.find(item => item.date === '2026-03-04');
  assert.deepEqual([invoice.holderStreet, invoice.holderPostalCode, invoice.holderCity, invoice.holderCountry], ['Via Fittizia 2', '00100', 'Roma', 'IT']);
  assert.equal(invoice.holderAddress, 'Via Fittizia 2 00100 Roma');
});

test('deleting the rescheduled appointment returns the broken visit to the unscheduled list; audit by patient covers appointments', async context => {
  const { store, request } = await setup(context);
  const { data: { patient } } = await request('/api/patients', { method: 'POST', body: { firstName: 'Ugo', lastName: 'Demo' } });
  const startMinute = Math.floor(Date.parse('2027-02-01T09:00:00Z') / 60_000);
  const { data: { appointment } } = await request('/api/agenda', { method: 'POST', body: { patientId: patient.id, operatoryId: 'chair-a', startMinute, pattern: 'XXXX' } });
  const broken = await request('/api/agenda/' + appointment.id, { method: 'PATCH', body: { status: 'broken', version: appointment.version } });
  const moved = await request('/api/agenda/' + appointment.id + '/reschedule', { method: 'POST', body: {
    version: broken.data.appointment.version, operatoryId: 'chair-b', startMinute: startMinute + 1440 } });
  assert.equal(moved.status, 201);
  assert.deepEqual((await request('/api/agenda/unscheduled')).data.appointments, []);
  const removed = await request('/api/agenda/' + moved.data.appointment.id, { method: 'DELETE', body: { version: moved.data.appointment.version } });
  assert.equal(removed.status, 200);
  assert.deepEqual((await request('/api/agenda/unscheduled')).data.appointments.map(item => item.id), [appointment.id]);

  const events = store.audit.page({ targetId: patient.id }).events;
  const operations = events.map(event => event.operation);
  assert.equal(operations.filter(operation => operation === 'agenda:write').length, 4, 'create, cancel, reschedule and delete are found by patient');
});

test('a patient still waiting after local midnight stays in the waiting room until seated', context => {
  const store = createAgendaStore();
  context.after(() => store.close());
  const patientId = store.patients.create({ firstName: 'Ivo', lastName: 'Demo' }).id;
  const dayStart = Math.floor(Date.parse('2027-03-02T00:00:00Z') / 60_000);
  const { appointment } = store.save({ patientId, patientName: 'Ivo Demo', operatoryId: 'chair-a', startMinute: dayStart - 30, pattern: 'XXXX', status: 'scheduled' });
  const arrived = store.arrivals.update(appointment.id, appointment.version, 'arrived');
  assert.deepEqual(store.arrivals.list(dayStart, dayStart + 1440).map(item => item.id), [appointment.id]);
  store.arrivals.update(appointment.id, arrived.version, 'seated');
  assert.deepEqual(store.arrivals.list(dayStart, dayStart + 1440), []);
  assert.deepEqual(store.arrivals.list(dayStart - 1440, dayStart).map(item => item.id), [appointment.id]);
});

test('failed logins from one address do not lock the same user from another address', async () => {
  const password = 'Synthetic test password';
  const auth = createLocalAuth([{ username: 'demo-user', name: 'Demo', roles: ['reception'], passwordHash: await hashLocalPassword(password) }]);
  const attempt = async (address, value) => {
    try {
      await auth.login({ socket: { remoteAddress: address }, headers: {} }, { writeHead: () => ({ end() {} }), setHeader() {} }, { username: 'demo-user', password: value });
      return 204;
    } catch (error) {
      return error.status;
    }
  };
  for (let index = 0; index < 5; index++) assert.equal(await attempt('192.0.2.10', 'wrong'), 401);
  assert.equal(await attempt('192.0.2.10', 'wrong'), 429);
  assert.equal(await attempt('192.0.2.20', 'wrong'), 401);
});

test('SMS reminders explain the missing settings instead of failing on an invalid URL', () => {
  // Senza origine pubblica il promemoria parte senza link di conferma.
  assert.equal(createReminderSender({ endpoint: 'https://sms.example.test/send', key: 'k' }).withLink, false);
  assert.throws(() => createReminderSender({ endpoint: 'https://sms.example.test/send', key: 'k', publicOrigin: 'http://studio.example.test' }), /OPENDENTAL_PUBLIC_ORIGIN/);
  assert.throws(() => createReminderSender({ key: 'k', publicOrigin: 'https://studio.example.test' }), /AGENDA_SMS_ENDPOINT/);
  assert.equal(typeof createReminderSender({ endpoint: 'https://sms.example.test/send', key: 'k', publicOrigin: 'https://studio.example.test' }), 'function');
});

test('lock date and invoice field errors are translated into Portuguese', async () => {
  const { translateError } = await import('./public/i18n.mjs');
  assert.equal(translateError('pt-PT', 'Il periodo contabile è chiuso fino al 2026-03-31: registra il movimento con una data successiva.'),
    'O período contabilístico está fechado até 2026-03-31: registe o movimento com uma data posterior.');
  assert.match(translateError('pt-PT', 'Il pagamento è nel periodo contabile chiuso fino al 2026-03-31: l’imputazione non si può modificare.'), /^O pagamento está/);
  assert.equal(translateError('pt-PT', 'CAP: valore non valido (massimo 10 caratteri).'), 'Código postal: valor inválido (máximo de 10 caracteres).');
});
