import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { attachPatientStore } from '../patients/store.mjs';
import { attachAccountStore } from './store.mjs';

const debit = { kind: 'debit', amountCents: 1089, date: '2024-02-29', label: ' Visita di prova ' };

function openAccounts(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const patients = attachPatientStore(db);
  const first = patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const second = patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  return { accounts: attachAccountStore(db), first, second, db };
}

test('records independent entries and an exact balance belonging to one patient', t => {
  const { accounts, first, second } = openAccounts(t);
  const charge = accounts.add(first, debit);
  const payment = accounts.add(first, { ...debit, kind: 'payment', amountCents: 300, label: 'Pagamento simulato' });
  assert.equal(charge.label, 'Visita di prova');
  assert.notEqual(payment.id, charge.id);
  assert.deepEqual(accounts.get(first), { entries: [payment, charge], balanceCents: 789 });
  assert.deepEqual(accounts.get(second), { entries: [], balanceCents: 0 });
  assert.throws(() => accounts.add('unknown', debit), /FOREIGN KEY constraint failed/);
});

test('rejects invalid entries without altering the patient balance', t => {
  const { accounts, first } = openAccounts(t);
  for (const invalid of [
    { kind: 'other' }, { amountCents: 0 }, { amountCents: -1 }, { amountCents: 0.1 },
    { amountCents: Number.MAX_SAFE_INTEGER + 1 }, { date: '2023-02-29' },
    { date: '9999-12-31' }, { date: '0000-01-01' }, { label: ' ' }, { label: 'x'.repeat(121) },
  ]) {
    assert.throws(() => accounts.add(first, { ...debit, ...invalid }), TypeError);
  }
  assert.deepEqual(accounts.get(first), { entries: [], balanceCents: 0 });
});

test('rejects a balance outside the safe range and permits credit balances', t => {
  const { accounts, first } = openAccounts(t);
  const max = Number.MAX_SAFE_INTEGER;
  accounts.add(first, { ...debit, amountCents: max });
  assert.throws(() => accounts.add(first, debit), TypeError);
  assert.equal(accounts.get(first).balanceCents, max);
  accounts.add(first, { ...debit, kind: 'payment', amountCents: max });
  accounts.add(first, { ...debit, kind: 'payment', amountCents: 2 });
  assert.equal(accounts.get(first).balanceCents, -2);
  assert.equal(accounts.get(first).entries.length, 3);
});

test('preserves older account entries and prices each catalog debit from the current SQLite tariff', t => {
  const { accounts, first, db } = openAccounts(t);
  const manual = accounts.add(first, debit);
  db.exec('ALTER TABLE account_entries DROP COLUMN procedure_code');
  db.exec('ALTER TABLE account_procedure_prices DROP COLUMN active');
  db.exec('ALTER TABLE account_procedure_prices DROP COLUMN version');
  const migratedAccounts = attachAccountStore(db);
  assert.deepEqual(migratedAccounts.get(first).entries, [manual]);

  const visit = { kind: 'debit', date: debit.date, amountCents: 4000, procedureCode: 'DEMO-VISITA' };
  const booked = migratedAccounts.add(first, visit);
  assert.equal(booked.label, 'Visita');
  assert.equal(booked.procedureCode, visit.procedureCode);
  db.exec("UPDATE account_procedure_prices SET price_cents = 4500 WHERE code = 'DEMO-VISITA'");
  const reopened = attachAccountStore(db);
  assert.equal(reopened.listProcedures().find(item => item.code === visit.procedureCode).priceCents, 4500);
  assert.throws(() => reopened.add(first, visit), { status: 409 });
  reopened.removeProcedure(visit.procedureCode, 1);
  assert.ok(!attachAccountStore(db).listProcedures().some(item => item.code === visit.procedureCode));
  assert.deepEqual(reopened.get(first), { entries: [booked, manual], balanceCents: 5089 });
});

test('records payment methods, receipts, adjustments, refunds, reversals and statements', async t => {
  const { createAgendaStore } = await import('../agenda/store.mjs');
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const debit = store.account.add(patient, { kind: 'debit', amountCents: 10000, date: '2026-03-01', label: 'Visita' });
  assert.equal('subtype' in debit, false, 'legacy shape unchanged');
  const pay = store.account.add(patient, { kind: 'payment', amountCents: 4000, date: '2026-03-02', label: 'Acconto', method: 'card' });
  assert.equal(pay.method, 'card');
  assert.equal(pay.receiptNumber, 'R-2026-00001');
  assert.equal(store.account.add(patient, { kind: 'payment', amountCents: 1000, date: '2026-03-03', label: 'Saldo' }).receiptNumber, 'R-2026-00002');
  assert.throws(() => store.account.add(patient, { kind: 'payment', amountCents: 1, date: '2026-03-03', label: 'X', method: 'crypto' }), TypeError);
  assert.throws(() => store.account.add(patient, { kind: 'adjustment', amountCents: 500, date: '2026-03-04', label: 'Sconto' }), /motivazione/);
  const adjustment = store.account.add(patient, { kind: 'adjustment', amountCents: 500, date: '2026-03-04', label: 'Sconto', note: 'Fedeltà' });
  assert.deepEqual([adjustment.kind, adjustment.subtype, adjustment.receiptNumber], ['payment', 'adjustment', undefined]);
  const refund = store.account.add(patient, { kind: 'refund', amountCents: 200, date: '2026-03-05', label: 'Rimborso', note: 'Errore cassa', method: 'cash' });
  assert.deepEqual([refund.kind, refund.subtype], ['debit', 'refund']);
  assert.equal(store.account.get(patient).balanceCents, 10000 - 4000 - 1000 - 500 + 200);

  assert.throws(() => store.account.reverse(patient, debit.id, {}), /motivazione/);
  const reversal = store.account.reverse(patient, debit.id, { note: 'Registrato per errore', date: '2026-03-06' });
  assert.deepEqual([reversal.kind, reversal.subtype, reversal.reversesId, reversal.label], ['payment', 'adjustment', debit.id, 'Storno: Visita']);
  assert.throws(() => store.account.reverse(patient, debit.id, { note: 'Di nuovo', date: '2026-03-06' }), /già stato stornato/);
  assert.throws(() => store.account.reverse(patient, reversal.id, { note: 'No', date: '2026-03-06' }), /non può essere stornato/);
  assert.equal(store.account.get(patient).entries.find(entry => entry.id === debit.id).reversedBy, reversal.id);

  const statement = store.account.statement(patient, { from: '2026-03-03', to: '2026-03-06' });
  assert.equal(statement.openingCents, 6000);
  assert.equal(statement.entries.length, 4);
  assert.equal(statement.closingCents, store.account.get(patient).balanceCents);
  assert.equal(statement.entries.at(-1).balanceCents, statement.closingCents);
  assert.equal(statement.openingCents + statement.chargesCents - statement.creditsCents, statement.closingCents);

  const daily = store.reports.get({ from: '2026-03-01', to: '2026-03-06' });
  assert.equal(String(daily.totals.receivedCents), '4800', 'adjustments are not receipts, refunds reduce them');
  assert.equal(String(daily.totals.billedCents), '0', 'refunds and reversed charges are not production');
});

test('builds payment plan schedules and tracks installments with later payments', async t => {
  const { schedule } = await import('./payment-plans.mjs');
  assert.deepEqual(schedule({ totalCents: 1000, installments: 3, firstDue: '2026-01-31' }, 400, '2026-03-15').map(item => [item.dueDate, item.amountCents, item.paidCents, item.status]),
    [['2026-01-31', 333, 333, 'paid'], ['2026-02-28', 333, 67, 'overdue'], ['2026-03-31', 334, 0, 'due']]);
  const { createAgendaStore } = await import('../agenda/store.mjs');
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const today = new Date().toISOString().slice(0, 10);
  store.account.add(patient, { kind: 'payment', amountCents: 999, date: '2026-01-01', label: 'Prima del piano' });
  assert.throws(() => store.account.paymentPlans.create(patient, { totalCents: 30000, installments: 1, firstDue: today }), /rate/);
  store.account.paymentPlans.create(patient, { totalCents: 30000, installments: 3, firstDue: today, note: 'Protesi' });
  assert.throws(() => store.account.paymentPlans.create(patient, { totalCents: 100, installments: 2, firstDue: today }), /già un piano/);
  store.account.add(patient, { kind: 'payment', amountCents: 12000, date: today, label: 'Rata' });
  store.account.add(patient, { kind: 'adjustment', amountCents: 5000, date: today, label: 'Sconto', note: 'Non è un incasso' });
  const [plan] = store.account.paymentPlans.list(patient);
  assert.deepEqual([plan.paidCents, plan.remainingCents, plan.schedule[0].status, plan.schedule[1].status], [12000, 18000, 'paid', 'partial']);
  assert.equal(store.account.paymentPlans.close(patient, plan.id, 9), 'stale');
  assert.equal(store.account.paymentPlans.close(patient, plan.id, 1), 'closed');
  assert.equal(store.account.paymentPlans.list(patient)[0].status, 'closed');
});

test('numbers invoices per year, bills each debit once and frees debits after a void', async t => {
  const { createAgendaStore } = await import('../agenda/store.mjs');
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const other = store.patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  const debit = (amountCents, date) => store.account.add(patient, { kind: 'debit', amountCents, date, label: 'Visita' });
  debit(4000, '2026-03-01');
  debit(6000, '2026-03-02');
  const [first, second] = store.account.invoices.list(patient).invoiceable;
  assert.throws(() => store.account.invoices.create(patient, { entryIds: [first.id], date: '2026-02-01' }), /precedere/);
  assert.throws(() => store.account.invoices.create(other, { entryIds: [first.id], date: '2026-03-05' }), /già fatturato/);
  assert.equal(store.account.invoices.create(patient, { entryIds: [first.id, second.id], date: '2026-03-05', holderTaxCode: 'dmoana90a01h501x' }), 'F-2026-00001');
  let { invoices, invoiceable } = store.account.invoices.list(patient);
  assert.deepEqual([invoices[0].totalCents, invoices[0].holderName, invoices[0].holderTaxCode, invoices[0].lines.length, invoiceable.length],
    [10000, 'Ana Demo', 'DMOANA90A01H501X', 2, 0]);
  assert.throws(() => store.account.invoices.create(patient, { entryIds: [first.id], date: '2026-03-06' }), /già fatturato/);
  assert.throws(() => store.account.invoices.void(patient, invoices[0].id, { version: 1 }), /motivo/);
  assert.equal(store.account.invoices.void(patient, invoices[0].id, { version: 1, reason: 'Intestatario errato' }), 'voided');
  assert.equal(store.account.invoices.create(patient, { entryIds: [first.id], date: '2026-03-06' }), 'F-2026-00002');
  ({ invoices, invoiceable } = store.account.invoices.list(patient));
  assert.deepEqual([invoices.length, invoices.find(item => item.number === 'F-2026-00001').voidReason, invoiceable.map(item => item.amountCents)],
    [2, 'Intestatario errato', [6000]]);
});

test('receipt numbers keep counting after 99999 in the same year', t => {
  const { accounts, first, db } = openAccounts(t);
  const payment = { kind: 'payment', amountCents: 100, date: '2026-04-01', label: 'Incasso', method: 'cash' };
  const added = accounts.add(first, payment);
  db.prepare('UPDATE account_entries SET receipt_number = ? WHERE id = ?').run('R-2026-99999', added.id ?? added.entries?.at(-1)?.id);
  const next = accounts.add(first, payment);
  const numbers = accounts.get(first).entries.map(entry => entry.receiptNumber).filter(Boolean).sort();
  assert.deepEqual(numbers, ['R-2026-100000', 'R-2026-99999']);
  accounts.add(first, payment);
  assert.ok(accounts.get(first).entries.some(entry => entry.receiptNumber === 'R-2026-100001'));
  assert.ok(next);
});

test('a reversal releases its allocations and reversed entries cannot be allocated again', t => {
  const { accounts, first } = openAccounts(t);
  const charge = accounts.add(first, { ...debit, date: '2026-03-01' });
  const payment = accounts.add(first, { kind: 'payment', amountCents: 500, date: '2026-03-02', label: 'Acconto' });
  accounts.allocations.apply(first, { paymentId: payment.id, debitId: charge.id, amountCents: 500, expectedCents: 0 });
  assert.equal(accounts.allocations.list(first).length, 1);
  const reversal = accounts.reverse(first, payment.id, { note: 'Pagamento errato', date: '2026-03-03' });
  assert.deepEqual(accounts.allocations.list(first), []);
  for (const paymentId of [payment.id, reversal.id]) {
    assert.throws(() => accounts.allocations.apply(first, { paymentId, debitId: charge.id, amountCents: 100, expectedCents: 0 }),
      error => error.status === 409 || error.status === 404);
  }
  const other = accounts.add(first, { kind: 'payment', amountCents: 300, date: '2026-03-04', label: 'Saldo' });
  accounts.reverse(first, charge.id, { note: 'Addebito errato', date: '2026-03-05' });
  assert.throws(() => accounts.allocations.apply(first, { paymentId: other.id, debitId: charge.id, amountCents: 100, expectedCents: 0 }),
    error => error.status === 409);
});

test('invoices keep the yearly numbering chronological and void them with their own credit note number', async t => {
  const { createAgendaStore } = await import('../agenda/store.mjs');
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patientRegistry.register({ firstName: 'Ana', lastName: 'Demo' }).id;
  for (const date of ['2026-01-10', '2026-01-11', '2026-01-12']) {
    store.account.add(patient, { kind: 'debit', amountCents: 5000, date, label: 'Visita' });
  }
  const [one, two, three] = store.account.invoices.list(patient).invoiceable;
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  assert.throws(() => store.account.invoices.create(patient, { entryIds: [one.id], date: tomorrow }), /futura/);
  assert.equal(store.account.invoices.create(patient, { entryIds: [two.id], date: '2026-02-10' }), 'F-2026-00001');
  assert.throws(() => store.account.invoices.create(patient, { entryIds: [one.id], date: '2026-02-09' }),
    error => error.status === 409 && /F-2026-00001/.test(error.message));
  assert.equal(store.account.invoices.create(patient, { entryIds: [one.id], date: '2026-02-10' }), 'F-2026-00002');
  assert.equal(store.account.invoices.create(patient, { entryIds: [three.id], date: '2026-02-11' }), 'F-2026-00003');
  const year = new Date().toISOString().slice(0, 4);
  for (const [number, credit] of [['F-2026-00001', 1], ['F-2026-00003', 2]]) {
    const invoice = store.account.invoices.list(patient).invoices.find(item => item.number === number);
    assert.equal(store.account.invoices.void(patient, invoice.id, { reason: 'Prova', version: invoice.version }), 'voided');
    assert.equal(store.account.invoices.get(patient, invoice.id).creditNumber, `NC-${year}-0000${credit}`);
  }
  assert.equal(store.account.invoices.list(patient).invoices.find(item => item.number === 'F-2026-00002').creditNumber, undefined);
});
