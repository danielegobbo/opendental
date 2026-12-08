import assert from 'node:assert/strict';
import test from 'node:test';
import { comparisonCsv, comparisonRows, precedingPeriod } from '../agenda/public/reports.mjs';

test('compares periods with the same inclusive UTC length over leap days and year changes', () => {
  assert.deepEqual(precedingPeriod({ from: '2024-03-01', to: '2024-03-02' }), { from: '2024-02-28', to: '2024-02-29' });
  assert.deepEqual(precedingPeriod({ from: '2025-01-01', to: '2025-01-03' }), { from: '2024-12-29', to: '2024-12-31' });
  assert.equal(precedingPeriod({ from: '2000-01-01', to: '2000-01-10' }), null);
});

test('uses exact integer cents and exports signed decimal values in separate spreadsheet columns', () => {
  const base = { scheduled: 0, broken: 0, procedures: 0, receivedCents: '0', billedCents: '0', outstandingCents: '0' };
  const current = { from: '2026-05-02', to: '2026-05-02', totals: { ...base, receivedCents: '9007199254740993123', billedCents: '1' } };
  const previous = { from: '2026-05-01', to: '2026-05-01', totals: { ...base, receivedCents: '9007199254740993122', billedCents: '4' } };
  assert.equal(comparisonRows(current, previous).find(row => row.field === 'receivedCents').delta, 1n);
  assert.match(comparisonCsv(current, previous), /Incassato;90071992547409931,23;90071992547409931,22;0,01;/);
  assert.match(comparisonCsv(current, previous), /Addebitato;0,01;0,04;-0,03;2026-05-02;2026-05-02;2026-05-01;2026-05-01/);
});
