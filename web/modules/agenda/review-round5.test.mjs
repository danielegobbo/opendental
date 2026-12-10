import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { fatturaPaXml, studioFromEnv } from '../account/fatturapa.mjs';
import { createLocalAuth, hashLocalPassword } from '../auth/local.mjs';
import { base32Decode, totpCode } from '../auth/totp.mjs';
import { addDays } from './public/studio-zone.mjs';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Difetti confermati della quarta revisione con lista fissa (10 dicembre 2026): dati sintetici.
function open(t, options) {
  const store = createAgendaStore(':memory:', options);
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  return { store, patient };
}

async function listen(t, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

test('a procedure recorded by visit completion can be voided until it is charged', t => {
  const { store, patient } = open(t, { defaultTimeZone: 'UTC' });
  const plan = store.treatment.create(patient, { title: 'Restauri', lines: [
    { code: 'DEMO-RESTAURO', tooth: '16', priority: 'normal', quantity: 1 },
    { code: 'DEMO-RESTAURO', tooth: '26', priority: 'normal', quantity: 1 },
  ] });
  store.treatment.accept(patient, { planId: plan.id, version: 1 });
  const start = Date.parse('2026-03-02T09:00:00Z') / 60_000;
  const visit = store.save({ patientId: patient, patientName: 'Ana Demo', status: 'scheduled', pattern: 'XXXX',
    operatoryId: 'chair-a', startMinute: start }).appointment;
  const linked = store.workflow.assign(visit.id, visit.version, plan.id);
  store.workflow.complete(visit.id, linked.version, [0, 1]);
  const byTooth = tooth => store.clinical.get(patient).procedures.find(item => item.tooth === tooth);
  assert.equal(byTooth('16').voidable, true);
  assert.equal(store.workflow.pendingCharges(patient).length, 2);

  assert.equal(store.clinical.voidProcedure(patient, byTooth('16').id, { reason: 'Dente sbagliato' }, { name: 'Dr. Demo' }), 'voided');
  assert.equal(byTooth('16').voidReason, 'Dente sbagliato');
  assert.equal(byTooth('16').voidable, undefined);
  assert.deepEqual(store.workflow.pendingCharges(patient).map(item => item.label).length, 1, 'the pending charge is gone');
  const progress = store.treatment.list(patient)[0];
  assert.deepEqual(progress.lines.map(line => Boolean(line.completed)), [false, true], 'the plan line is to be done again');

  const [remaining] = store.workflow.pendingCharges(patient);
  store.workflow.charge(patient, remaining.id);
  assert.equal(byTooth('26').voidable, undefined);
  assert.equal(store.clinical.voidProcedure(patient, byTooth('26').id, { reason: 'Tardi' }), 'charged');
});

test('SMS reminders respect the consent and death recorded in the patient file', async t => {
  const store = createAgendaStore();
  t.after(() => store.close());
  const origin = await listen(t, createAgendaServer(store, { reminderSender: async () => {} }));
  const request = async (path, method = 'GET', body) => {
    const response = await fetch(origin + path, { method, headers: { 'Content-Type': 'application/json', Origin: origin },
      ...(body && { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json().catch(() => null) };
  };
  const startMinute = Math.floor(Date.now() / 60_000) + 180;
  const book = async (patient, minute) => (await request('/api/agenda', 'POST',
    { patientId: patient.id, operatoryId: 'chair-a', startMinute: minute, pattern: 'XX' })).data.appointment;

  const refused = (await request('/api/patients', 'POST', { firstName: 'Bea', lastName: 'Demo', phone: '+12025550101', consentSms: 'no' })).data.patient;
  const refusedVisit = await book(refused, startMinute);
  const denied = await request('/api/agenda/' + refusedVisit.id + '/reminder', 'PUT', { leadHours: 1, consent: true });
  assert.equal(denied.status, 409);
  assert.match(denied.data.error, /consenso/);

  const agreed = (await request('/api/patients', 'POST', { firstName: 'Cid', lastName: 'Demo', phone: '+12025550102', consentSms: 'yes' })).data.patient;
  const agreedVisit = await book(agreed, startMinute + 30);
  assert.equal((await request('/api/agenda/' + agreedVisit.id + '/reminder', 'PUT', { leadHours: 1, consent: true })).status, 200);
  assert.equal((await request('/api/patients/' + agreed.id, 'PATCH', { version: 1, consentSms: 'no' })).status, 200);
  const sent = [];
  await store.reminders.deliver(async item => sent.push(item), startMinute - 30);
  assert.deepEqual(sent, [], 'a consent withdrawn after scheduling stops the reminder');
});

test('claim payments cover the claim charges and follow-ups use the studio date', t => {
  const { store, patient } = open(t, { defaultTimeZone: 'Pacific/Kiritimati' });
  const charge = (amountCents, date) => store.account.add(patient, { kind: 'debit', amountCents, date, label: 'Prestazione' });
  const coverage = store.insurance.add(patient, { insurer: 'Demo', coverageBps: 8000, validFrom: '2026-01-01' });
  const first = charge(4000, '2026-03-10');
  const second = charge(6000, '2026-03-11');
  const claim = store.insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [first.id, second.id] });
  store.insurance.changeClaimStatus(patient, claim, { action: 'send', version: 1 });
  store.insurance.changeClaimStatus(patient, claim, { action: 'pay', version: 2, paidCents: 5000, date: '2026-04-01' });
  const { paymentEntryId } = store.insurance.listClaims(patient).find(item => item.id === claim);
  const allocations = store.account.allocations.list(patient).filter(item => item.paymentId === paymentEntryId);
  assert.deepEqual(allocations.map(({ debitId, amountCents }) => [debitId, amountCents]).sort(),
    [[first.id, 4000], [second.id, 1000]].sort());

  const other = store.insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [charge(1000, '2026-03-12').id] });
  store.insurance.changeClaimStatus(patient, other, { action: 'send', version: 1 });
  const studioToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Kiritimati' }).format(Date.now());
  assert.throws(() => store.insurance.changeClaimStatus(patient, other,
    { action: 'schedule-followup', version: 2, dueDate: addDays(studioToday, -1), note: 'Demo' }), /oggi o successiva/);
  store.insurance.changeClaimStatus(patient, other, { action: 'schedule-followup', version: 2, dueDate: studioToday, note: 'Demo' });
});

test('a credit note carries the studio date of the cancellation', t => {
  const { store } = open(t, { defaultTimeZone: 'Pacific/Kiritimati' });
  const studioToday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Kiritimati' }).format(Date.now());
  const patient = store.patientRegistry.register({ firstName: 'Eva', lastName: 'Demo', address: 'Via Roma 1', postalCode: '20100',
    city: 'Milano', country: 'IT' }).id;
  const entry = store.account.add(patient, { kind: 'debit', amountCents: 5000, date: '2026-03-02', label: 'Visita' });
  store.account.invoices.create(patient, { entryIds: [entry.id], date: '2026-03-02', holderTaxCode: 'DMOANA90A01F205X' });
  const [invoice] = store.account.invoices.list(patient).invoices;
  assert.equal(store.account.invoices.void(patient, invoice.id, { reason: 'Intestatario errato', version: invoice.version }), 'voided');
  const voided = store.account.invoices.get(patient, invoice.id);
  assert.equal(voided.creditDate, studioToday);
  const studio = studioFromEnv({});
  assert.match(fatturaPaXml(voided, studio, { credit: true }), new RegExp('<Data>' + studioToday + '</Data>'));
});

test('a stored local session follows the current accounts file and a used TOTP code survives a restart', async t => {
  const password = 'Synthetic test password';
  const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
  const hash = await hashLocalPassword(password);
  const account = { username: 'clinico-demo', name: 'Clinico demo', roles: ['clinico'], passwordHash: hash, totpSecret: secret };
  const store = createAgendaStore();
  t.after(() => store.close());
  const start = async accounts => listen(t, createAgendaServer(store,
    { localAuth: createLocalAuth(accounts, { sessionBackend: store.sessions }) }));
  const first = await start([account]);
  const code = totpCode(base32Decode(secret), Math.floor(Date.now() / 30_000));
  const login = origin => fetch(origin + '/auth/login', { method: 'POST', redirect: 'manual',
    headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'clinico-demo', password, code }) });
  const signedIn = await login(first);
  assert.equal(signedIn.status, 204);
  const cookie = signedIn.headers.get('set-cookie').split(';')[0];
  const session = origin => fetch(origin + '/api/session', { headers: { Cookie: cookie } });

  // Dopo un riavvio con un ruolo diverso la sessione usa il ruolo attuale; il codice già usato resta non valido.
  const changed = await start([{ ...account, name: 'Clinico rinominato', roles: ['reception'] }]);
  assert.equal((await login(changed)).status, 401, 'the used TOTP code is not accepted again after a restart');
  const current = await session(changed);
  assert.equal(current.status, 200);
  const { user } = await current.json();
  assert.equal(user.name, 'Clinico rinominato');
  assert.deepEqual(user.roles, ['reception']);
  assert.equal('credential' in user, false);

  // Con la password cambiata nel file la sessione decade; con l'account rimosso pure.
  const other = await start([{ ...account, passwordHash: await hashLocalPassword('Another synthetic password') }]);
  assert.equal((await session(other)).status, 401);
  const removed = await start([{ ...account, username: 'reception-demo' }]);
  assert.equal((await session(removed)).status, 401);
});
