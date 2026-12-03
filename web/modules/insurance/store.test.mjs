import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { attachPatientStore } from '../patients/store.mjs';
import { attachInsuranceStore } from './store.mjs';

const demo = { insurer: ' Assicurazione Fittizia ', coverageBps: 5000, validFrom: '2024-02-29' };

function openInsurance(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const patients = attachPatientStore(db);
  const first = patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const second = patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  return { store: attachInsuranceStore(db), first, second };
}

test('stores coverage for one patient and returns null for an unknown or other patient coverage', t => {
  const { store, first, second } = openInsurance(t);
  const entry = store.add(first, demo);
  assert.deepEqual(entry, {
    id: entry.id, insurer: 'Assicurazione Fittizia', policy: '', coverageBps: 5000,
    limitCents: null, validFrom: '2024-02-29', validTo: null, createdAt: entry.createdAt,
  });
  assert.deepEqual(store.list(first), [entry]);
  assert.deepEqual(store.list(second), []);
  const input = { coverageId: entry.id, date: '2024-02-29', totalCents: 5000 };
  assert.equal(store.estimate(second, input), null);
  assert.equal(store.estimate(first, { ...input, coverageId: 'unknown' }), null);
  assert.throws(() => store.add('unknown', demo), /FOREIGN KEY constraint failed/);
});

test('includes coverage boundaries and rejects out-of-period estimates', t => {
  const { store, first } = openInsurance(t);
  const { id } = store.add(first, { ...demo, validTo: '2024-03-01', policy: ' POL-DEMO-1 ' });
  assert.equal(store.list(first)[0].policy, 'POL-DEMO-1');
  const input = { coverageId: id, date: '2024-02-29', totalCents: 5000 };
  const expected = { totalCents: 5000, insuranceCents: 2500, patientCents: 2500 };
  assert.deepEqual(store.estimate(first, input), expected);
  assert.deepEqual(store.estimate(first, { ...input, date: '2024-03-01' }), expected);
  assert.throws(() => store.estimate(first, { ...input, date: '2024-02-28' }), /non è valida/);
  assert.throws(() => store.estimate(first, { ...input, date: '2024-03-02' }), /non è valida/);
});

test('rounds a half cent up exactly before applying the optional cap', t => {
  const { store, first } = openInsurance(t);
  const full = store.add(first, demo);
  const cap = store.add(first, { ...demo, limitCents: 1 });
  const zero = store.add(first, { ...demo, limitCents: 0 });
  const input = { coverageId: full.id, date: '2099-12-31', totalCents: 3 };
  assert.deepEqual(store.estimate(first, input), { totalCents: 3, insuranceCents: 2, patientCents: 1 });
  assert.deepEqual(store.estimate(first, { ...input, coverageId: cap.id }), { totalCents: 3, insuranceCents: 1, patientCents: 2 });
  assert.deepEqual(store.estimate(first, { ...input, coverageId: zero.id }), { totalCents: 3, insuranceCents: 0, patientCents: 3 });
  assert.deepEqual(store.estimate(first, { ...input, totalCents: Number.MAX_SAFE_INTEGER }), {
    totalCents: 9007199254740991, insuranceCents: 4503599627370496, patientCents: 4503599627370495,
  });
});

test('rejects invalid policies, dates, rates and amounts', t => {
  const { store, first } = openInsurance(t);
  for (const invalid of [
    { insurer: ' ' }, { policy: 'x'.repeat(81) }, { policy: null },
    { coverageBps: -1 }, { coverageBps: 10001 }, { coverageBps: '5000' }, { coverageBps: 12.5 },
    { limitCents: -1 }, { validFrom: '2023-02-29' }, { validTo: '2024-02-28' }, { validTo: '2100-01-01' },
  ]) {
    assert.throws(() => store.add(first, { ...demo, ...invalid }), TypeError);
  }
  assert.deepEqual(store.list(first), []);
  const { id } = store.add(first, { ...demo, coverageBps: 0 });
  const input = { coverageId: id, date: '2024-02-29', totalCents: 10 };
  assert.throws(() => store.estimate(first, { ...input, totalCents: 0.1 }), TypeError);
  assert.throws(() => store.estimate(first, { ...input, date: '2024-2-29' }), TypeError);
  assert.deepEqual(store.estimate(first, input), { totalCents: 10, insuranceCents: 0, patientCents: 10 });
});
