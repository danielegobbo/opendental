import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';

const zero = { scheduled: 0, broken: 0, procedures: 0, billedCents: '0', receivedCents: '0' };

function openReports(t, defaultTimeZone) {
  const store = createAgendaStore(':memory:', { defaultTimeZone });
  t.after(() => store.close());
  return store;
}

// Studio con fuso UTC; i giorni locali di Europe/Rome sono provati in studio/clock.test.mjs.
test('reports daily start dates in a UTC studio, legacy appointments, procedures and empty days without patient data', t => {
  const store = openReports(t, 'UTC');
  const demo = store.patients.create({ firstName: 'Ana', lastName: 'Fittizia' });
  function schedule(utc, { patientId = null, status = 'scheduled' } = {}) {
    store.save({
      patientId, patientName: 'Nome Fittizio', operatoryId: 'chair-a', pattern: 'XX',
      startMinute: Date.parse(utc) / 60_000, status,
    });
  }
  schedule('2024-02-28T23:55:00Z');
  schedule('2024-02-29T09:00:00Z');
  schedule('2024-02-29T23:55:00Z', { patientId: demo.id, status: 'broken' });
  schedule('2024-03-02T00:00:00Z', { patientId: demo.id });
  store.clinical.addProcedure(demo.id, { date: '2024-02-29', code: 'DEMO-VISITA' });
  store.clinical.addProcedure(demo.id, { date: '2024-03-02', code: 'DEMO-IGIENE' });

  const report = store.reports.get({ from: '2024-02-29', to: '2024-03-01' });
  const populated = { ...zero, scheduled: 1, broken: 1, procedures: 1 };
  assert.deepEqual(report, {
    from: '2024-02-29', to: '2024-03-01', totals: populated,
    days: [{ date: '2024-02-29', ...populated }, { date: '2024-03-01', ...zero }],
  });
  assert.equal(JSON.stringify(report).includes(demo.id), false);
  assert.equal(JSON.stringify(report).includes('Fittizi'), false);
});

test('aggregates separate debit and payment totals beyond Number precision exactly', t => {
  const store = openReports(t);
  const first = store.patients.create({ firstName: 'Ana', lastName: 'Fittizia' });
  const second = store.patients.create({ firstName: 'Bia', lastName: 'Fittizia' });
  const date = '2024-02-29';
  for (const { id } of [first, second]) {
    store.account.add(id, { date, label: 'Addebito', kind: 'debit', amountCents: Number.MAX_SAFE_INTEGER });
    store.account.add(id, { date, label: 'Incasso', kind: 'payment', amountCents: Number.MAX_SAFE_INTEGER });
  }
  store.account.add(first.id, { date: '2024-03-01', label: 'Addebito', kind: 'debit', amountCents: 3 });
  store.account.add(first.id, { date: '2024-03-02', label: 'Fuori periodo', kind: 'payment', amountCents: 3 });
  const report = store.reports.get({ from: date, to: '2024-03-01' });
  assert.deepEqual(report.totals, { ...zero, receivedCents: '18014398509481982', billedCents: '18014398509481985' });
  assert.deepEqual(report.days, [
    { date, ...zero, receivedCents: '18014398509481982', billedCents: '18014398509481982' },
    { date: '2024-03-01', ...zero, billedCents: '3' },
  ]);
});

test('validates date boundaries and limits inclusive spans to 366 days', t => {
  const { reports } = openReports(t);
  assert.equal(reports.get({ from: '2000-01-01', to: '2000-12-31' }).days.length, 366);
  assert.equal(reports.get({ from: '2099-12-31', to: '2099-12-31' }).days.length, 1);
  for (const range of [
    null,
    { from: '1999-12-31', to: '2000-01-01' },
    { from: '2099-12-31', to: '2100-01-01' },
    { from: '2023-02-29', to: '2023-03-01' },
    { from: '2024-03-01', to: '2024-02-29' },
    { from: '2000-01-01', to: '2001-01-01' },
  ]) {
    assert.throws(() => reports.get(range), TypeError);
  }
});
