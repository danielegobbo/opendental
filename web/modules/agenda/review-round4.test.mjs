import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Difetti confermati della terza revisione con lista fissa (10 dicembre 2026): dati sintetici.
function open(t, options) {
  const store = createAgendaStore(':memory:', options);
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  return { store, patient };
}

const pending = (store, patient) => store.recalls.get(patient).recalls.filter(item => item.status === 'pending');

test('voiding a chart procedure undoes the recall its rule created', t => {
  const { store, patient } = open(t);
  store.recalls.rules.save({ code: 'DEMO-IGIENE', title: 'Igiene', intervalMonths: 6 });
  const { id } = store.clinical.addProcedure(patient, { code: 'DEMO-IGIENE', date: '2026-03-10' });
  assert.deepEqual(pending(store, patient).map(item => item.dueDate), ['2026-09-10']);
  assert.equal(store.clinical.voidProcedure(patient, id, { reason: 'Inserita per errore' }), 'voided');
  assert.deepEqual(pending(store, patient), []);
  assert.equal(store.recalls.get(patient).recalls[0].status, 'cancelled');
});

test('voiding the procedure that moved a recall restores the earlier due date or the previous procedure', t => {
  const { store, patient } = open(t);
  store.recalls.rules.save({ code: 'DEMO-IGIENE', title: 'Igiene', intervalMonths: 6 });
  store.recalls.addRecall(patient, { dueDate: '2026-05-01', title: 'Igiene' });
  const first = store.clinical.addProcedure(patient, { code: 'DEMO-IGIENE', date: '2026-02-01' });
  const second = store.clinical.addProcedure(patient, { code: 'DEMO-IGIENE', date: '2026-04-01' });
  assert.deepEqual(pending(store, patient).map(item => item.dueDate), ['2026-10-01']);
  const [rule] = store.recalls.rules.list();
  store.recalls.rules.save({ ...rule, title: 'Nuova igiene', intervalMonths: 12 });
  store.clinical.voidProcedure(patient, second.id, { reason: 'Data sbagliata' });
  assert.deepEqual(pending(store, patient).map(item => item.dueDate), ['2026-08-01'], 'falls back to the remaining procedure');
  store.clinical.voidProcedure(patient, first.id, { reason: 'Paziente sbagliato' });
  assert.deepEqual(pending(store, patient).map(item => item.dueDate), ['2026-05-01'], 'back to the manual date');
});

test('a manual reschedule is kept when a procedure is voided later', t => {
  const { store, patient } = open(t);
  store.recalls.rules.save({ code: 'DEMO-IGIENE', title: 'Igiene', intervalMonths: 6 });
  const procedure = store.clinical.addProcedure(patient, { code: 'DEMO-IGIENE', date: '2026-03-10' });
  const [recall] = pending(store, patient);
  store.recalls.transitionRecall(patient, recall.id, { dueDate: '2026-12-01', version: recall.version });
  const later = store.clinical.addProcedure(patient, { code: 'DEMO-IGIENE', date: '2026-08-01' });
  store.clinical.voidProcedure(patient, later.id, { reason: 'Inserita per errore' });
  assert.deepEqual(pending(store, patient).map(item => item.dueDate), ['2026-12-01']);
  store.clinical.voidProcedure(patient, procedure.id, { reason: 'Inserita per errore' });
  assert.deepEqual(pending(store, patient).map(item => item.dueDate), ['2026-12-01']);
});

test('aging at a past date keeps credit later applied to newer charges', t => {
  const { store, patient } = open(t);
  store.account.add(patient, { kind: 'debit', amountCents: 5000, date: '2026-01-10', label: 'Visita' });
  const payment = store.account.add(patient, { kind: 'payment', amountCents: 5000, date: '2026-01-15', label: 'Acconto', method: 'cash' });
  const later = store.account.add(patient, { kind: 'debit', amountCents: 5000, date: '2026-03-01', label: 'Igiene' });
  store.account.allocations.apply(patient, { paymentId: payment.id, debitId: later.id, amountCents: 5000, expectedCents: 0 });
  const report = store.reports.run('aging', { asOf: '2026-02-01' });
  assert.equal(report.totals.totalCents, 0);
});

test('the payment plan start date is the studio day', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-09T23:30:00Z') });
  const { store, patient } = open(t, { defaultTimeZone: 'Europe/Rome' });
  const today = '2026-12-10';
  store.account.paymentPlans.create(patient, { totalCents: 30000, installments: 3, firstDue: today });
  assert.equal(store.account.paymentPlans.list(patient)[0].startDate, today);
});

test('importing a procedure with a recall rule warns in the preview', t => {
  const { store, patient } = open(t);
  store.recalls.rules.save({ code: 'DEMO-VISITA', title: 'Controllo', intervalMonths: 12 });
  const options = { operatoryIds: ['chair-a'], findProcedure: code => store.account.findActiveProcedure(code), patientName: 'Ana Demo' };
  const preview = store.exchange.preview(patient, {
    schema: 'opendental-web.patient-exchange', version: 1, exportedAt: '2026-06-01T08:00:00.000Z', subjectId: patient,
    appointments: [], procedures: [{ id: '00000000-0000-4000-8000-000000000001', code: 'DEMO-VISITA', tooth: '', date: '2026-05-02' }],
  }, options);
  assert.ok(preview.warnings.includes('Le prestazioni importate possono creare o posticipare richiami automatici.'));
  assert.equal('recallRules' in preview, false);
});

test('invalid plan actions, recall-rule paths and unversioned deletions answer 400', async t => {
  const store = createAgendaStore();
  const server = createAgendaServer(store, { localAuth: { session: () => ({ sub: 'admin', name: 'Admin', roles: ['amministratore', 'clinico', 'reception'] }) } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const base = 'http://127.0.0.1:' + server.address().port;
  const send = (path, method, body) => fetch(base + path, {
    method, headers: { 'Content-Type': 'application/json', Origin: base }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal((await send('/api/patients/' + patient + '/treatment', 'PATCH', { action: 'cancel', planId: 'x', version: 1 })).status, 400);
  assert.equal((await send('/api/tables/recall-rules/%E0', 'DELETE', { version: 1 })).status, 400);
  store.recalls.rules.save({ code: 'DEMO-IGIENE', title: 'Igiene', intervalMonths: 6 });
  assert.equal((await send('/api/tables/recall-rules/DEMO-IGIENE', 'DELETE', {})).status, 400);
  assert.equal((await send('/api/tables/agenda/windows/00000000-0000-4000-8000-000000000009', 'DELETE')).status, 400);
});
