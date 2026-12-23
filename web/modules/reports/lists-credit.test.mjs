import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { addDays } from '../agenda/public/studio-zone.mjs';
import { claimAgeBucket, claimDays } from './outstanding-claims.mjs';

const today = new Date().toISOString().slice(0, 10);
const ago = days => addDays(today, -days);
const actor = { actor: { sub: 'capo', roles: ['amministratore'] }, source: 'local' };

function open(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  t.after(() => store.close());
  const person = (firstName, profile = {}) => store.patientRegistry.register({ firstName, lastName: 'Sintetico', birthDate: '1980-01-01', ...profile });
  const { account, insurance, reports } = store;
  const move = (patient, kind, amountCents, date, details = {}) =>
    account.add(patient.id, { kind, amountCents, date, label: 'Prova', ...details });
  const charge = (person, amountCents, date = ago(3)) => account.recordCompletedCharge(person.id,
    { code: 'DEMO-VISITA', label: 'Visita', date, quantity: 1, unitCents: amountCents });
  const cover = (person, insurer = 'Fondo Prova', dates = {}) => insurance.add(person.id, { insurer, policy: 'POL-1',
    coverageBps: 8000, validFrom: ago(100), ...dates });
  return { store, person, account, insurance, reports, move, charge, cover };
}

test('patient aging applies credits oldest first and filters registry data and provider scope', t => {
  const { store, person, account, reports, move } = open(t);
  const asOf = '2026-03-31';
  const type = store.studio.definitions.save('billing-type', { name: 'Fondo sintetico', position: 3 });
  const own = store.availability.addProvider('Rossi').id;
  const other = store.availability.addProvider('Verdi').id;
  const ada = person('Ada', { billingTypeId: type, primaryProviderId: own, address: 'Via Prova 1' });
  const bea = person('Bea', { primaryProviderId: other });
  const archived = person('Carla', { primaryProviderId: own, billingTypeId: type, address: 'Via Prova 2' });
  const withoutAddress = person('Dina', { primaryProviderId: own, billingTypeId: type });
  store.patientRegistry.setStatus(archived.id, archived.version, 'archived');
  move(ada, 'debit', 6000, '2025-11-30');
  move(ada, 'debit', 4000, '2026-03-01');
  move(ada, 'payment', 2500, '2026-03-12');
  move(ada, 'payment', 2000, '2026-04-01');
  const reversed = move(ada, 'debit', 900, '2026-03-15');
  account.reverse(ada.id, reversed.id, { date: '2026-03-17', note: 'Prova' });
  move(bea, 'payment', 1300, '2026-03-01');
  move(archived, 'debit', 800, '2026-02-01');
  move(withoutAddress, 'debit', 700, '2026-03-01');
  const filters = values => reports.run('patient-aging', { asOf, values });
  const result = filters({ billingType: [type], excludeArchived: ['1'], requireAddress: ['1'], minAge: ['days90plus'] });
  assert.deepEqual(result.rows.map(row => [row.patientId, row.days90plus, row.days0to30, row.totalCents]), [[ada.id, 3500, 4000, 7500]]);
  assert.deepEqual(filters({ creditsOnly: ['1'] }).rows.map(row => [row.patientId, row.totalCents]), [[bea.id, -1300]]);
  assert.deepEqual(reports.run('patient-aging', { asOf, providers: [own], values: { providers: [other], excludeArchived: ['1'] } })
    .rows.map(row => row.patientId), [ada.id, withoutAddress.id]);
  assert.equal(reports.run('aging', { asOf }).totals.totalCents, 9000);
});

test('unallocated credit agrees with analytics as of the selected date, including advance payments', t => {
  const { person, account, reports, move } = open(t);
  const ada = person('Ada');
  const asOf = '2026-03-31';
  const prepay = move(ada, 'payment', 5000, '2026-03-01', { prepayment: true, method: 'cash' });
  move(ada, 'payment', 1200, '2026-03-02', { method: 'card' });
  const debit = move(ada, 'debit', 2000, '2026-04-01');
  account.allocations.apply(ada.id, { paymentId: prepay.id, debitId: debit.id, amountCents: 2000, expectedCents: 0 });
  const voided = move(ada, 'payment', 1500, '2026-03-02', { method: 'card' });
  account.reverse(ada.id, voided.id, { date: '2026-03-10', note: 'Prova' });
  const report = reports.run('unearned-income', { asOf, values: { group: ['entry'] } });
  assert.deepEqual(report.rows.map(row => [row.credit, row.method, row.prepayment]), [[5000, 'Contanti', true], [1200, 'Carta', false]]);
  assert.deepEqual(report.totals, { credit: 6200, prepaymentCents: 5000 });
  const grouped = reports.run('unearned-income', { asOf: '2026-04-01' });
  assert.deepEqual(grouped.rows.map(row => [row.credit, row.prepaymentCents, row.prepayment, row.method]), [[4200, 3000, null, 'Misti']]);
  assert.equal(-reports.run('patient-aging', { asOf: '2026-04-01', values: { creditsOnly: ['1'] } }).totals.totalCents, grouped.totals.credit);
});

test('receivables match ledger balances for every day across reversals and household transfers', t => {
  const { store, person, account, reports, move } = open(t);
  const ada = person('Ada');
  const bea = person('Bea');
  const home = store.patientHouseholds.create(ada.id);
  store.patientHouseholds.change(ada.id, { action: 'add', memberId: bea.id, version: home.version });
  const from = '2026-03-01';
  const to = '2026-03-04';
  move(ada, 'payment', 5000, '2026-02-28');
  const reversed = move(bea, 'debit', 4000, '2026-02-28');
  move(bea, 'debit', 6000, from);
  move(bea, 'payment', 1000, from);
  move(bea, 'adjustment', 400, from, { note: 'Riduzione' });
  move(bea, 'refund', 200, from, { note: 'Restituzione' });
  const transfer = account.transfer(ada.id, { toPatientId: bea.id, amountCents: 2000, date: '2026-03-02', note: 'Nucleo' });
  account.reverse(ada.id, transfer.out.id, { date: '2026-03-03', note: 'Annullato' });
  account.reverse(bea.id, reversed.id, { date: '2026-03-03', note: 'Annullato' });
  const report = reports.run('receivables-breakdown', { from, to });
  assert.deepEqual(report.totals, { productionCents: 6000, adjustmentCents: -400, incomeCents: 1000, refundCents: 200,
    reversalCents: -4000, transferCents: 0, changeCents: 800, openingCents: -1000, balanceCents: -200 });
  assert.deepEqual(report.rows.map(row => row.balanceCents), [3800, 3800, -200, -200]);
  for (const row of report.rows) {
    assert.equal(row.balanceCents, [ada.id, bea.id].reduce((sum, id) => sum + account.statement(id, { from, to: row.date }).closingCents, 0));
  }
});

test('insurance aging matches outstanding totals and the day bands follow studio dates', t => {
  const { person, insurance, reports, charge, cover } = open(t);
  const ada = person('Ada');
  const bea = person('Bea');
  const first = cover(ada);
  const second = cover(bea, 'Altro Fondo');
  for (const [who, coverage, amount, send] of [[ada, first, 10_000, true], [ada, first, 5000, false], [bea, second, 7500, true]]) {
    const id = insurance.createClaim(who.id, { coverageId: coverage.id, entryIds: [charge(who, amount).id] });
    if (send) insurance.changeClaimStatus(who.id, id, { action: 'send', version: 1 });
  }
  const report = reports.run('insurance-aging');
  const outstanding = reports.run('outstanding-claims');
  assert.deepEqual(report.rows.map(row => [row.insurer, row.claims, row.days0to30]), [['Altro Fondo', 1, 6000], ['Fondo Prova', 1, 8000]]);
  assert.equal(report.totals.claims, outstanding.claims);
  for (const key of ['estimateCents', 'days0to30', 'days31to60', 'days61to90', 'days90plus']) assert.equal(report.totals[key], outstanding.totals[key]);
  const clock = { dateOfTime: time => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Rome' }).format(time) };
  assert.equal(claimDays(clock, '2026-03-31', '2026-02-28T23:30:00Z'), 30);
  assert.deepEqual([0, 30, 31, 60, 61, 90, 91].map(claimAgeBucket),
    ['days0to30', 'days0to30', 'days31to60', 'days31to60', 'days61to90', 'days61to90', 'days90plus']);
});

test('insurance overpayment includes the unallocated part even when the amount is below the claim fee', t => {
  const { person, account, insurance, reports, charge, cover, move } = open(t);
  const ada = person('Ada');
  const entry = charge(ada, 10_000);
  const payment = move(ada, 'payment', 8000, ago(2));
  account.allocations.apply(ada.id, { paymentId: payment.id, debitId: entry.id, amountCents: 8000, expectedCents: 0 });
  const id = insurance.createClaim(ada.id, { coverageId: cover(ada).id, entryIds: [entry.id] });
  insurance.changeClaimStatus(ada.id, id, { action: 'send', version: 1 });
  insurance.changeClaimStatus(ada.id, id, { action: 'pay', version: 2, paidCents: 5000, date: today });
  const report = reports.run('insurance-overpaid', { from: today, to: today });
  assert.deepEqual(report.rows.map(row => [row.claimId, row.feeCents, row.paidCents, row.excessCents, row.credit]), [[id, 10_000, 5000, 0, 3000]]);
  assert.deepEqual(reports.run('insurance-overpaid', { from: ago(1), to: ago(1) }).rows, []);
});

test('payment plans show the same interest, paid amount and residual as the account and filter overdue plans', t => {
  const { person, account, reports, move } = open(t);
  const ada = person('Ada');
  const bea = person('Bea');
  const plans = account.paymentPlans;
  plans.create(ada.id, { totalCents: 10_000, installments: 2, firstDue: ago(10), aprBasisPoints: 1200 });
  const closed = plans.create(bea.id, { totalCents: 4500, installments: 2, firstDue: today });
  plans.close(bea.id, closed, 1);
  move(ada, 'payment', 2500, today);
  const [direct] = plans.list(ada.id, today);
  const report = reports.run('payment-plans', { values: { overdueOnly: ['1'], status: ['active'] } });
  assert.deepEqual(report.rows.map(row => [row.patientId, row.totalCents, row.interestCents, row.paidCents, row.overdueCents, row.remainingCents, row.nextDue]),
    [[ada.id, 10_150, 150, 2500, 2575, 7650, direct.schedule[1].dueDate]]);
  assert.deepEqual(reports.run('payment-plans', { values: { status: ['closed'] } }).rows.map(row => [row.patientId, row.nextDue]), [[bea.id, null]]);
});

test('presentation reports use presenter, execution date, and booked and executed amounts without double counting', t => {
  const { store, person, reports } = open(t);
  const ada = person('Ada');
  const bea = person('Bea');
  const rossi = store.availability.addProvider('Rossi').id;
  const verdi = store.availability.addProvider('Verdi').id;
  store.account.createProcedure({ code: 'PROVA-RE', label: 'Visita sintetica', priceCents: 4000 });
  const day = '2026-03-12';
  const makePlan = (patient, presenterId, status, presentedOn, quantity) => {
    const plan = store.treatment.create(patient.id, { title: 'Piano sintetico', lines: [{ code: 'PROVA-RE', priority: 'normal', quantity }] });
    assert.equal(store.treatment.header(patient.id, { planId: plan.id, version: 1, presenterId, presentedOn, note: '' }), 'revised');
    if (status === 'accepted') assert.equal(store.treatment.accept(patient.id, { planId: plan.id, version: 2 }), 'accepted');
    else assert.equal(store.treatment.decline(patient.id, { planId: plan.id, version: 2, reason: 'Prova' }), 'declined');
    return plan;
  };
  const accepted = makePlan(ada, rossi, 'accepted', '2026-03-02', 2);
  makePlan(bea, verdi, 'declined', '2026-03-04', 1);
  makePlan(bea, rossi, 'declined', '2026-02-27', 1);
  const start = Date.parse(day + 'T09:00:00Z') / 60_000;
  store.availability.addWindow({ kind: 'shift', providerId: verdi, startMinute: start - 60, endMinute: start + 480, operatoryId: null, reason: '', blocking: 0 });
  const visit = store.save({ patientId: ada.id, patientName: 'Ada Sintetico', status: 'scheduled', pattern: 'XXXX',
    operatoryId: 'chair-a', startMinute: start, providerId: verdi }).appointment;
  const linked = store.workflow.assign(visit.id, visit.version, accepted.id);
  store.workflow.complete(visit.id, linked.version, [0]);
  const range = { from: '2026-03-01', to: '2026-03-31' };
  const details = reports.run('presented-treatment', { ...range, providers: [rossi], values: { providers: [verdi] } });
  assert.deepEqual(details.rows.map(row => [row.patientId, row.presenter, row.amountCents, row.date]), [[ada.id, 'Rossi', 8000, day]]);
  assert.deepEqual(reports.run('presented-treatment', { ...range, providers: [verdi] }).rows, []);
  assert.deepEqual(reports.run('presented-treatment', { ...range, values: { group: ['1'] } }).rows, [{ presenter: 'Rossi', quantity: 2, amountCents: 8000 }]);
  const stats = reports.run('treatment-presentation', range);
  assert.deepEqual(stats.rows.map(row => [row.presenter, row.presented, row.accepted, row.declined, row.amountCents, row.bookedCents, row.doneCents]),
    [['Rossi', 1, 1, 0, 8000, 8000, 8000], ['Verdi', 1, 0, 1, 4000, 0, 0]]);
  assert.deepEqual([stats.totals.bookedPercent, stats.totals.donePercent], [66.7, 66.7]);
  assert.equal(reports.run('treatment-presentation', { ...range, to: '2026-03-10', providers: [rossi] }).totals.doneCents, 0);
});

test('the batch and work routes enforce permissions, versions, per-patient outcomes and audit', async t => {
  const { store, person, insurance, reports, charge, cover } = open(t);
  const ada = person('Ada');
  const bea = person('Bea');
  const old = cover(ada, 'Fondo Uno', { validTo: ago(6) });
  const recent = cover(ada, 'Fondo Due', { validFrom: ago(5) });
  const beaOld = cover(bea, 'Fondo Uno', { validTo: ago(6) });
  const beaNew = cover(bea, 'Fondo Due', { validFrom: ago(5) });
  charge(ada, 4000, ago(8));
  charge(ada, 3000, ago(2));
  const reader = store.access.groups.create({ name: 'Legge pratiche', permissions: ['insurance:read'] }, actor).after;
  const worker = store.access.users.create({ username: 'verifica', name: 'Addetta Prova', groups: ['contabilita'] }, 'synthetic-hash', actor).after;
  const custom = store.studio.definitions.save('claim-work-status', { name: 'In verifica', position: 3 });
  const server = createAgendaServer(store, { localAuth: { session(request) {
    const restricted = request.headers['x-read-only'] === '1';
    return { sub: restricted ? 'lettore' : 'conti', name: 'Prova', roles: [restricted ? reader.id : 'contabilita'] };
  } } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const call = async (tail, method, body, readOnly = false) => {
    const response = await fetch(origin + '/api/insurance/claims' + tail, { method,
      headers: { Origin: origin, 'Content-Type': 'application/json', 'x-read-only': readOnly ? '1' : '0' },
      ...(body && { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  };
  const indexed = reports.run('unclaimed-procedures', { from: ago(10), to: today }).rows;
  assert.deepEqual(indexed.map(row => row.coverageId), [old.id, recent.id]);
  const items = indexed.map(row => ({ patientId: row.patientId, coverageId: row.coverageId, entryId: row.id }));
  const retryEntry = charge(bea, 2500, ago(8));
  items.push({ patientId: bea.id, coverageId: beaOld.id, entryId: retryEntry.id },
    { patientId: bea.id, coverageId: beaNew.id, entryId: randomUUID() });
  assert.equal((await call('/batch', 'POST', { items }, true)).status, 403);
  const batch = await call('/batch', 'POST', { items });
  assert.equal(batch.status, 200);
  const [created, failed] = batch.data.results;
  assert.equal(created.patientId, ada.id);
  assert.equal(created.claimIds.length, 2);
  assert.equal(failed.patientId, bea.id);
  assert.match(failed.error, /dati di un addebito/);
  assert.deepEqual(insurance.listClaims(bea.id), []);
  assert.deepEqual(reports.run('unclaimed-procedures', { from: ago(10), to: today }).rows.map(row => row.id), [retryEntry.id]);
  assert.equal((await call('/batch', 'POST', { items })).data.results.every(row => row.error), true);
  const [first, second] = created.claimIds;
  assert.deepEqual(insurance.listClaims(ada.id).map(row => row.status), ['draft', 'draft']);
  const update = { items: created.claimIds.map(id => ({ id, version: 1 })), assigneeId: worker.id, statusId: custom };
  assert.equal((await call('/work', 'PUT', update, true)).status, 403);
  assert.deepEqual((await call('/work', 'PUT', update)).data.changed.map(row => [row.id, row.version]), [[first, 2], [second, 2]]);
  const conflict = { items: [{ id: first, version: 2 }, { id: second, version: 1 }], assigneeId: null };
  assert.equal((await call('/work', 'PUT', conflict)).status, 409);
  const records = (await call('', 'GET')).data;
  assert.equal(records.workUsers.find(user => user.id === worker.id).name, 'Addetta Prova');
  assert.equal(records.claims.find(claim => claim.id === first).assigneeId, worker.id);
  const audit = store.audit.latest().find(event => event.targetId === first && event.changes?.statusId);
  assert.deepEqual(audit.changes, { assigneeId: [null, worker.id], statusId: [null, custom] });
  insurance.changeClaimStatus(ada.id, first, { action: 'send', version: 2 });
  insurance.changeClaimStatus(ada.id, first, { action: 'schedule-followup', version: 3, dueDate: today, note: 'Prova' });
  const report = reports.run('claim-work', { values: { status: ['sent'], insurer: ['Fondo Uno'], assignee: [worker.id], workStatus: [custom] } });
  assert.equal(report.open, 'claim');
  assert.deepEqual(report.rows.map(row => [row.claimId, row.lastFollowup, row.workStatus, row.assignee, row.ageDays]),
    [[first, today, 'In verifica', 'Addetta Prova', 0]]);
  const cleared = await call('/work', 'PUT', { items: [{ id: first, version: 4 }], assigneeId: null });
  assert.deepEqual(cleared.data.changed, [{ id: first, assigneeId: null, statusId: custom, version: 5 }]);
  const asset = await fetch(origin + '/report-claims.mjs');
  assert.equal(asset.status, 200);
  assert.match(await asset.text(), /export function renderReportClaims/);
  assert.equal(store.audit.latest().some(event => event.status === 403 && event.operation === 'insurance:write'), true);
});
