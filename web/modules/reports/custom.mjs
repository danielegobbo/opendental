import { addDays } from '../agenda/public/studio-zone.mjs';

const measures = new Map([
  ['scheduled', { label: 'In programma', kind: 'count' }],
  ['broken', { label: 'Disdetti', kind: 'count' }],
  ['procedures', { label: 'Prestazioni registrate', kind: 'count' }],
  ['billedCents', { label: 'Addebitato', kind: 'cents' }],
  ['receivedCents', { label: 'Incassato', kind: 'cents' }],
  ['outstandingCents', { label: 'Residuo', kind: 'cents' }],
]);

const grouping = {
  day: { label: 'Data', key: date => date },
  week: { label: 'Settimana dal', key: date => addDays(date, -((new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7)) },
  month: { label: 'Mese', key: date => date.slice(0, 7) },
};

export function customReport(getDaily, { from, to, group, metrics } = {}) {
  if (!Object.hasOwn(grouping, group) || !Array.isArray(metrics) || metrics.length < 1 || metrics.length > measures.size
    || new Set(metrics).size !== metrics.length || metrics.some(key => !measures.has(key))) {
    throw new TypeError('Scegli un raggruppamento e almeno un indicatore valido.');
  }
  const { label, key: periodOf } = grouping[group];
  const columns = metrics.map(key => ({ key, ...measures.get(key) }));
  const daily = getDaily({ from, to }, { includeOutstanding: metrics.includes('outstandingCents') });
  const periods = new Map();
  for (const day of daily.days) {
    const period = periodOf(day.date);
    if (!periods.has(period)) periods.set(period, Object.fromEntries(columns.map(({ key, kind }) => [key, kind === 'cents' ? 0n : 0])));
    const sums = periods.get(period);
    for (const { key, kind } of columns) sums[key] += kind === 'cents' ? BigInt(day[key]) : day[key];
  }
  const rows = [...periods].map(([period, sums]) => ({
    period, ...Object.fromEntries(columns.map(({ key, kind }) => [key, kind === 'cents' ? String(sums[key]) : sums[key]])),
  }));
  return {
    type: 'custom', from, to, columns: [{ key: 'period', label, kind: 'text' }, ...columns],
    rows, totals: Object.fromEntries(metrics.map(key => [key, daily.totals[key]])),
  };
}
