import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';

const today = new Date().toISOString().slice(0, 10);
const daysAgo = days => new Date(Date.parse(today + 'T00:00:00Z') - days * 86_400_000).toISOString().slice(0, 10);

function open(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Demo' }).id;
  return { store, account: store.account, patient };
}

test('summarizes aging, unallocated credit and pending insurance with the account', t => {
  const { store, account, patient } = open(t);
  const charge = (amountCents, days) => account.add(patient, { kind: 'debit', label: 'Prestazione ' + days, amountCents, date: daysAgo(days) });
  const old = charge(4000, 120);
  charge(3000, 75);
  charge(2000, 45);
  const recent = charge(1000, 10);
  assert.deepEqual(account.get(patient).summary, undefined);
  // Un pagamento non imputato copre prima gli addebiti più vecchi; un pagamento imputato riduce quell'addebito.
  account.add(patient, { kind: 'payment', label: 'Acconto', amountCents: 5000, date: daysAgo(5), method: 'cash' });
  const imputed = account.add(patient, { kind: 'payment', label: 'Saldo visita', amountCents: 400, date: daysAgo(5), method: 'card' });
  account.allocations.apply(patient, { paymentId: imputed.id, debitId: recent.id, amountCents: 400, expectedCents: 0 });
  let { summary, balanceCents } = account.get(patient, { includeSummary: true });
  assert.equal(balanceCents, 4600);
  assert.deepEqual(summary.aging, { days0to30: 600, days31to60: 2000, days61to90: 2000, days90plus: 0 });
  assert.equal(summary.unallocatedCents, 5000);
  assert.deepEqual(summary.unallocated.map(item => [item.label, item.openCents, item.method]), [['Acconto', 5000, 'cash']]);
  assert.equal(summary.insurancePendingCents, 0);
  assert.equal(Object.values(summary.aging).reduce((a, b) => a + b, 0), balanceCents);

  // Pratica inviata: la stima conta come quota attesa finché non è pagata.
  const coverage = store.insurance.add(patient, { insurer: 'Demo', coverageBps: 5000, validFrom: daysAgo(200) });
  const claim = store.insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [old.id] });
  store.insurance.changeClaimStatus(patient, claim, { action: 'send', version: 1 });
  ({ summary } = account.get(patient, { includeSummary: true }));
  assert.equal(summary.insurancePendingCents, 2000);
  store.insurance.changeClaimStatus(patient, claim, { action: 'pay', version: 2, paidCents: 2000, date: today });
  ({ summary } = account.get(patient, { includeSummary: true }));
  assert.equal(summary.insurancePendingCents, 0);
  assert.equal(Object.values(summary.aging).reduce((a, b) => a + b, 0), 2600);
});

test('leaves reversed entries and their reversals out of the summary', t => {
  const { account, patient } = open(t);
  const debit = account.add(patient, { kind: 'debit', label: 'Visita', amountCents: 2000, date: daysAgo(3) });
  account.add(patient, { kind: 'payment', label: 'Pagamento', amountCents: 2500, date: daysAgo(2), method: 'cash' });
  account.reverse(patient, debit.id, { note: 'Errore', date: today });
  const { summary, balanceCents } = account.get(patient, { includeSummary: true });
  assert.equal(balanceCents, -2500);
  assert.deepEqual(summary.aging, { days0to30: 0, days31to60: 0, days61to90: 0, days90plus: 0 });
  // L'addebito stornato e il suo storno si compensano: resta il solo pagamento.
  assert.equal(summary.unallocatedCents, 2500);
  assert.deepEqual(summary.unallocated.map(item => item.label), ['Pagamento']);
});
