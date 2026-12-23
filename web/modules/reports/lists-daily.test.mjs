import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';

// Dati sintetici: report giornalieri e controlli.
const march = { from: '2026-03-01', to: '2026-03-31' };
function open(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'Europe/Rome' });
  t.after(() => store.close());
  const [rossi, verdi] = ['Dott. Rossi', 'Dott. Verdi'].map(name => store.availability.addProvider(name).id);
  store.carriers.save({ code: 'FONDO', name: 'Fondo Demo', address: 'Via Fondo 1, Milano' });
  const { id: patient } = store.patientRegistry.register({ firstName: 'Ada', lastName: 'Sintetica', birthDate: '1980-01-01', address: 'Via Prova 1', postalCode: '20100', city: 'Milano' }, { name: 'Prova' });
  const entry = body => store.account.add(patient, { label: 'Voce', date: '2026-03-10', ...body });
  const run = (type, values = {}, extra = {}) => store.reports.run(type, { ...march, values: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, [value].flat()])), ...extra });
  const pay = (payment, debit, amountCents) => store.account.allocations.apply(patient, { paymentId: payment.id, debitId: debit.id, amountCents, expectedCents: 0 });
  const done = body => store.clinical.addProcedure(patient, { code: 'DEMO-VISITA', label: 'Visita', date: '2026-03-02', tooth: '16', surfaces: '', quantity: 1, status: 'done', ...body });
  return { store, rossi, verdi, patient, entry, run, pay, done };
}
// Pratica inviata su un addebito, con la quota attesa dell'80%.
function claimed({ store, patient }, amountCents, providerId) {
  const coverage = store.insurance.add(patient, { insurer: 'Fondo Demo', policy: 'POL-1', coverageBps: 8000, validFrom: '2026-01-01' });
  const debit = store.account.recordCompletedCharge(patient, { code: 'DEMO-VISITA', label: 'Visita', date: '2026-03-02', quantity: 1, unitCents: amountCents });
  if (providerId) store.account.update(patient, debit.id, { version: 1, providerId });
  const claim = store.insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [debit.id] });
  store.insurance.changeClaimStatus(patient, claim, { action: 'send', version: 1 });
  return { debit, claim };
}

test('adjustments keep their sign, type, provider and note', t => {
  const { rossi, verdi, entry, run } = open(t);
  const charge = entry({ kind: 'debit', amountCents: 10_000, providerId: rossi });
  entry({ kind: 'adjustment', amountCents: 1_000, note: 'Sconto', relatedEntryId: charge.id });
  entry({ kind: 'adjustment', direction: 'charge', amountCents: 300, note: 'Spese', providerId: verdi });
  const report = run('adjustments');
  assert.deepEqual(report.rows.map(row => [row.provider, row.note, row.amountCents]), [['Dott. Rossi', 'Sconto', -1_000], ['Dott. Verdi', 'Spese', 300]]);
  assert.equal(report.totals.amountCents, -700);
  assert.equal(run('adjustments', { kind: 'none' }).count, 2);
  assert.equal(run('adjustments', { providers: verdi }).count, 1);
  assert.equal(run('adjustments', {}, { providers: [rossi] }).count, 1);
  assert.ok(!run('adjustments', {}, { providers: [rossi] }).filters.some(filter => filter.key === 'providers'));
  assert.throws(() => run('adjustments', { kind: 'boh' }), /Filtro del report non valido/);
});

test('payments are listed with method, receipt and provider, and grouped without counting a payment twice', t => {
  const { rossi, verdi, patient, entry, run, pay } = open(t);
  const debits = [rossi, verdi].map(providerId => entry({ kind: 'debit', amountCents: 10_000, providerId }));
  const payment = entry({ kind: 'payment', amountCents: 25_000, method: 'cash' });
  for (const debit of debits) pay(payment, debit, 10_000);
  const list = run('payment-list');
  assert.deepEqual(list.rows.map(row => [row.provider, row.method, row.amountCents]).sort(), [['Dott. Rossi', 'Contanti', 10_000], ['Dott. Verdi', 'Contanti', 10_000], ['Incassi non imputati', 'Contanti', 5_000]]);
  assert.ok(list.rows.every(row => /^R-2026-/.test(row.receipt)));
  const byMethod = run('payment-list', { group: 'method' });
  assert.deepEqual(byMethod.rows, [{ method: 'Contanti', amountCents: 25_000, count: 1 }]);
  assert.deepEqual([run('payment-list', { group: 'provider' }).rows.length, run('payment-list', { group: 'provider' }).totals.count], [3, 1]);
  assert.equal(run('payment-list', { group: 'patient' }).rows[0].patientId, patient);
  assert.equal(run('payment-list', { method: 'card' }).count, 0);
  assert.equal(run('payment-list', { source: 'insurance' }).count, 0);
  assert.equal(run('payment-list', {}, { providers: [rossi] }).totals.amountCents, 10_000);
});

test('procedures show their price; grouping gives quantity, average price and total', t => {
  const { store, rossi, verdi, done, run } = open(t);
  store.account.createProcedure({ code: 'IGI', label: 'Igiene', priceCents: 8_000 });
  done({ code: 'IGI', label: 'Igiene', providerId: rossi });
  done({ code: 'IGI', label: 'Igiene', providerId: verdi, tooth: '17' });
  done({ status: 'planned', providerId: rossi, tooth: '18' });
  const report = run('procedure-list');
  assert.deepEqual([report.count, report.totals.quantity, report.totals.amountCents], [2, 2, 16_000]);
  const [group] = run('procedure-list', { group: 'code' }).rows;
  assert.deepEqual([group.code, group.quantity, group.averageCents, group.amountCents], ['IGI', 2, 8_000, 16_000]);
  assert.equal(run('procedure-list', { code: 'igiène' }).count, 2);
  assert.equal(run('procedure-list', { category: 'none' }).count + run('procedure-list').rows.filter(row => row.category).length, 2);
  assert.equal(run('procedure-list', { providers: rossi }).count, 1);
});

test('incomplete notes: missing, unsigned and complete', t => {
  const { store, patient, rossi, done, run } = open(t);
  done({ providerId: rossi });
  done({ tooth: '17', note: 'Nota breve' });
  done({ tooth: '18' });
  const states = () => run('incomplete-notes').rows.map(row => [row.tooth, row.state]);
  assert.deepEqual(states(), [['16', 'Nota mancante'], ['18', 'Nota mancante']]);
  const linked = store.clinical.get(patient).procedures.find(item => item.tooth === '18');
  store.clinical.addNote(patient, { text: 'Nota collegata', procedures: [{ id: linked.id }] }, { sub: 'a', name: 'A' });
  assert.deepEqual(states(), [['16', 'Nota mancante'], ['18', 'Nota da firmare']]);
  assert.equal(run('incomplete-notes', { state: 'unsigned' }).count, 1);
  const [note] = store.clinical.get(patient).notes;
  store.clinical.validateNote(patient, note.id, { sub: 'b', name: 'B' });
  assert.deepEqual(states(), [['16', 'Nota mancante']]);
  assert.equal(run('incomplete-notes', {}, { providers: [rossi] }).count, 1);
});

test('the patient portion leaves out what the carrier paid or is expected to pay', t => {
  const context = open(t);
  const { store, rossi, patient, entry, run, pay } = context;
  const { debit, claim } = claimed(context, 10_000, rossi);
  let [row] = run('patient-portion').rows;
  assert.deepEqual([row.feeCents, row.expectedCents, row.portionCents, row.dueCents, row.provider], [10_000, 8_000, 2_000, 2_000, 'Dott. Rossi']);
  pay(entry({ kind: 'payment', amountCents: 500, method: 'cash' }), debit, 500);
  [row] = run('patient-portion').rows;
  assert.deepEqual([row.patientCents, row.dueCents], [500, 1_500]);
  assert.equal(run('patient-portion', { minimum: '16' }).count, 0);
  // La compagnia paga meno del previsto: la differenza torna al paziente.
  store.insurance.payments.create({ carrierName: 'Fondo Demo', amountCents: 6_000, receivedOn: '2026-03-20', method: 'transfer', groupId: 'default', claims: [{ claimId: claim, version: 2, paidCents: 6_000 }] }, 'Prova');
  [row] = run('patient-portion').rows;
  assert.deepEqual([row.insuranceCents, row.expectedCents, row.dueCents], [6_000, 0, 3_500]);
  const manual = entry({ kind: 'debit', amountCents: 700 });
  assert.equal(run('patient-portion').count, 2);
  assert.equal(run('patient-portion', { insured: '1' }).count, 1);
  store.account.reverse(patient, manual.id, { date: '2026-03-21', note: 'Errore' });
  assert.equal(run('patient-portion').count, 1);
});

test('an overpaid procedure and a claim without a carrier payment are reported until they are fixed', t => {
  const context = open(t);
  const { store, patient, entry, run, pay } = context;
  const { debit, claim } = claimed(context, 10_000);
  pay(entry({ kind: 'payment', amountCents: 5_000, method: 'cash' }), debit, 5_000);
  assert.equal(run('overpaid-procedures').count, 0);
  store.insurance.changeClaimStatus(patient, claim, { action: 'pay', version: 2, paidCents: 8_000, date: '2026-03-20' });
  const [row] = run('overpaid-procedures').rows;
  assert.deepEqual([row.feeCents, row.patientCents, row.insuranceCents, row.overCents], [10_000, 5_000, 5_000, 3_000]);
  const report = run('unfinalized-payments', {}, { to: '2026-12-31' });
  assert.deepEqual(report.rows.map(item => [item.kind, item.claimId, item.patientId, item.differenceCents]), [['Pratica senza pagamento della compagnia', claim, patient, 8_000]]);
  assert.equal(run('unfinalized-payments', { kind: 'payment' }, { to: '2026-12-31' }).count, 0);
});

test('the builder shows the name of the payment method', t => {
  const { store, entry } = open(t);
  entry({ kind: 'payment', amountCents: 1_000, method: 'cash' });
  const permissions = ['account:read', 'patients:read', 'reports:all-providers'];
  const definition = { dataset: 'entries', columns: ['method'], filters: [{ column: 'method', op: 'contains', value: 'contanti' }] };
  const { readDefinition } = store.reports.builder;
  assert.deepEqual(store.reports.builder.run(readDefinition ? readDefinition(definition, permissions) : { ...definition, groupBy: null, sort: [], limit: 500 }, { all: true }).rows, [{ method: 'Contanti' }]);
});
