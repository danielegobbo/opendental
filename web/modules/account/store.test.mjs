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
  return { accounts: attachAccountStore(db), first, second };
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
