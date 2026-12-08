import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';
import { analyticsCsv } from './analytics.mjs';

function open(t) {
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const other = store.patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  return { store, patient, other };
}

const range = { from: '2026-01-01', to: '2026-12-31' };

test('aggregates production by procedure code including manual charges', t => {
  const { store, patient } = open(t);
  store.account.add(patient, { kind: 'debit', amountCents: 6000, date: '2026-03-01', procedureCode: 'DEMO-RESTAURO' });
  store.account.add(patient, { kind: 'debit', amountCents: 6000, date: '2026-03-02', procedureCode: 'DEMO-RESTAURO' });
  store.account.add(patient, { kind: 'debit', amountCents: 1234, date: '2026-03-02', label: 'Materiale' });
  store.account.add(patient, { kind: 'debit', amountCents: 6000, date: '2025-12-31', procedureCode: 'DEMO-RESTAURO' });
  store.clinical.addProcedure(patient, { code: 'DEMO-VISITA', date: '2026-03-01' });
  const report = store.reports.run('production', range);
  assert.deepEqual(report.rows.map(row => [row.code, row.procedures, row.charges, row.billedCents]),
    [['DEMO-RESTAURO', 0, 2, 12000], ['—', 0, 1, 1234], ['DEMO-VISITA', 1, 0, 0]]);
  assert.deepEqual(report.totals, { procedures: 1, charges: 3, billedCents: 13234 });
  assert.equal(report.rows[1].label, 'Addebiti manuali');
});

test('splits receivables by age, applies unallocated credit to the oldest debit and hides names', t => {
  const { store, patient, other } = open(t);
  const old = store.account.add(patient, { kind: 'debit', amountCents: 10000, date: '2026-01-01', label: 'Vecchio' });
  store.account.add(patient, { kind: 'debit', amountCents: 5000, date: '2026-05-20', label: 'Recente' });
  store.account.add(patient, { kind: 'debit', amountCents: 2000, date: '2026-04-15', label: 'Medio' });
  store.account.add(patient, { kind: 'payment', amountCents: 3000, date: '2026-05-25', label: 'Acconto' });
  store.account.add(other, { kind: 'debit', amountCents: 1000, date: '2026-05-31', label: 'Saldato' });
  store.account.add(other, { kind: 'payment', amountCents: 1000, date: '2026-05-31', label: 'Saldo' });
  const report = store.reports.run('aging', { asOf: '2026-06-01' });
  assert.equal(report.rows.length, 1);
  assert.deepEqual(report.rows[0], {
    patient: patient.slice(0, 8), days0to30: 5000, days31to60: 2000, days61to90: 0, days90plus: 7000, totalCents: 14000,
  });
  assert.equal(report.totals.totalCents, 14000);
  assert.ok(!JSON.stringify(report).includes('Ana'));
  // Alla data precedente l'acconto il credito non c'è ancora.
  assert.equal(store.reports.run('aging', { asOf: '2026-05-24' }).rows[0].days90plus, 10000);
  assert.ok(old.id);
  assert.throws(() => store.reports.run('aging', { asOf: '2026-02-30' }), TypeError);
});

test('counts operatory load, recalls, new patients and insurance claims', t => {
  const { store, patient } = open(t);
  const start = Date.parse('2026-03-02T09:00:00Z') / 60_000;
  const visit = { operatoryId: 'chair-a', patientId: patient, patientName: 'Ana Demo', status: 'scheduled' };
  store.save({ ...visit, startMinute: start, pattern: 'XXXX' });
  const { appointment } = store.save({ ...visit, startMinute: start + 60, pattern: 'XX' });
  store.save({ id: appointment.id, version: 1, status: 'broken' });
  const operatories = store.reports.run('operatories', range);
  assert.deepEqual(operatories.rows[0], {
    operatoryId: 'chair-a', provider: '—', scheduled: 1, completed: 0, broken: 1, minutes: 20, brokenPercent: 50,
  });

  store.recalls.addRecall(patient, { title: 'Igiene', dueDate: '2026-02-10' });
  store.recalls.addRecall(patient, { title: 'Controllo', dueDate: '2026-02-20' });
  const recalls = store.reports.run('recalls', range);
  assert.equal(recalls.rows[0].month, '2026-02');
  assert.equal(recalls.rows[0].due, 2);
  assert.equal(recalls.rows[0].overdue + recalls.rows[0].pending, 2);
  assert.equal(recalls.totals.completedPercent, 0);

  const today = new Date().toISOString().slice(0, 10);
  const patients = store.reports.run('patients', { from: today, to: today });
  assert.equal(patients.totals.created >= 0, true);

  const claims = store.reports.run('claims', range);
  assert.equal(claims.rows.length, 5);
  assert.equal(claims.totals.count, 0);
  assert.throws(() => store.reports.run('boh', range), /Tipo di report/);
  assert.throws(() => store.reports.run('production', { from: '2026-01-01', to: '2027-06-01' }), /366/);
});

test('writes CSV for integrations and spreadsheets with totals', () => {
  const report = {
    columns: [{ key: 'code', label: 'Codice', kind: 'text' }, { key: 'billedCents', label: 'Addebitato', kind: 'cents' },
      { key: 'rate', label: 'Quota', kind: 'percent' }],
    rows: [{ code: 'A;B', billedCents: 1234, rate: 12.5 }],
    totals: { billedCents: 1234, rate: null },
  };
  assert.equal(analyticsCsv(report), 'code,billedCents,rate\r\nA;B,1234,12.5\r\nTotale,1234,\r\n');
  assert.equal(analyticsCsv(report, { spreadsheet: true }),
    '﻿Codice;Addebitato (EUR);Quota\r\n"A;B";12,34;12,5\r\nTotale;12,34;\r\n');
});
