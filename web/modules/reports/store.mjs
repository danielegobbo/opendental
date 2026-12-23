import { attachAnalytics, readRange } from './analytics.mjs';
import { studioClock } from '../studio/clock.mjs';
import { customReport } from './custom.mjs';
import { attachOutstandingClaims } from './outstanding-claims.mjs';
import { attachUnclaimedProcedures } from './unclaimed-procedures.mjs';
import { attachReportBuilder } from './builder.mjs';
import { attachReportLists, listReports } from './lists.mjs';
import { attachReportSettings, ReportSettingsError } from './settings.mjs';
import { attachIncomeReports, incomeTypes } from './income.mjs';
import { attachCompensation, attachPayroll } from './compensation.mjs';
import { movements } from './movements.mjs';
import { attachReportCharts } from './charts.mjs';

const dayMs = 86_400_000;

function utcDay(date) {
  if (typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date)) {
    throw new TypeError('Inserisci date valide tra il 2000 e il 2099.');
  }
  const timestamp = Date.parse(date + 'T00:00:00.000Z');
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
    throw new TypeError('Inserisci date valide tra il 2000 e il 2099.');
  }
  return timestamp;
}

function emptyMetrics() {
  return { scheduled: 0, broken: 0, procedures: 0, receivedCents: 0n, billedCents: 0n };
}

function serialize({ receivedCents, billedCents, ...metrics }) {
  return { ...metrics, receivedCents: receivedCents.toString(), billedCents: billedCents.toString() };
}

export function attachReportStore(db, { paymentPlans, estimateLines } = {}) {
  const clock = studioClock(db);
  // Appuntamenti contati per giorno locale dello studio: i limiti dei giorni sono in minuti UTC.
  const countAppointments = db.prepare(`
    SELECT start_minute AS minute, status FROM appointments
    WHERE start_minute >= ? AND start_minute < ? AND status IN ('scheduled', 'broken')
    ORDER BY start_minute
  `);
  const countProcedures = db.prepare(`
    SELECT date AS day, SUM(quantity) AS count
    FROM clinical_procedures WHERE date BETWEEN ? AND ? AND voided_at IS NULL AND status = 'done' GROUP BY date
  `);
  // Il residuo da incassare è quello attuale: un addebito stornato non è più dovuto.
  const notReversed = 'e.reverses_id IS NULL AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id)';
  const readMovements = db.prepare(`
    SELECT m.date AS day, e.kind, e.subtype, e.amount_cents * m.sign AS amount
    FROM ${movements} m JOIN account_entries e ON e.id = m.originalId WHERE e.subtype IS NULL OR e.subtype = 'refund'
  `);
  readMovements.setReadBigInts(true);
  const unpaidDebits = db.prepare(`
    SELECT e.date AS day, e.amount_cents - COALESCE(
      (SELECT SUM(a.amount_cents) FROM account_allocations a WHERE a.debit_id = e.id), 0
    ) AS amount
    FROM account_entries e WHERE e.kind = 'debit' AND e.subtype IS NULL AND ${notReversed} AND e.date BETWEEN ? AND ?
  `);
  unpaidDebits.setReadBigInts(true);

  function get(range, { includeOutstanding = false } = {}) {
    if (!range || typeof range !== 'object' || Array.isArray(range)) throw new TypeError('Inserisci il periodo del report.');
    const { from, to } = range;
    const firstDay = utcDay(from);
    const lastDay = utcDay(to);
    if (lastDay < firstDay) throw new TypeError('La data finale precede quella iniziale.');
    if (lastDay - firstDay >= 366 * dayMs) throw new TypeError('Seleziona un periodo di massimo 366 giorni.');

    const days = new Map();
    for (let timestamp = firstDay; timestamp <= lastDay; timestamp += dayMs) {
      days.set(new Date(timestamp).toISOString().slice(0, 10), emptyMetrics());
    }
    const totals = emptyMetrics();
    const outstanding = new Map([...days.keys()].map(date => [date, 0n]));
    let outstandingTotal = 0n;

    db.exec('SAVEPOINT read_operational_report');
    try {
      const dates = [...days.keys()];
      const bounds = dates.map(date => clock.dayRange(date));
      let index = 0;
      for (const { minute, status } of countAppointments.iterate(bounds[0].start, bounds.at(-1).end)) {
        while (minute >= bounds[index].end) index += 1;
        days.get(dates[index])[status] += 1;
        totals[status] += 1;
      }
      for (const { day, count } of countProcedures.all(from, to)) {
        days.get(day).procedures = count;
        totals.procedures += count;
      }
      // Incassato al netto dei rimborsi, come nel report degli incassi per metodo; le rettifiche non sono incassi né addebiti.
      for (const { day, kind, subtype, amount } of readMovements.iterate(from, to)) {
        const key = kind === 'payment' || subtype === 'refund' ? 'receivedCents' : 'billedCents';
        const value = subtype === 'refund' ? -amount : amount;
        days.get(day)[key] += value;
        totals[key] += value;
      }
      if (includeOutstanding) for (const { day, amount } of unpaidDebits.iterate(from, to)) {
        outstanding.set(day, outstanding.get(day) + amount);
        outstandingTotal += amount;
      }
    } finally {
      db.exec('RELEASE read_operational_report');
    }

    return {
      from, to, totals: { ...serialize(totals), ...(includeOutstanding && { outstandingCents: outstandingTotal.toString() }) },
      days: Array.from(days, ([date, metrics]) => ({
        date, ...serialize(metrics), ...(includeOutstanding && { outstandingCents: outstanding.get(date).toString() }),
      })),
    };
  }

  const analytics = attachAnalytics(db);
  const outstandingClaims = attachOutstandingClaims(db);
  const unclaimedProcedures = attachUnclaimedProcedures(db, { readRange });
  const builder = attachReportBuilder(db);
  const settings = attachReportSettings(db);
  const fail = (status, message) => { throw new ReportSettingsError(status, message); };
  const compensation = attachCompensation(db, { conflict: message => fail(409, message) });
  const payroll = attachPayroll(db, { readRange, fail, rateAt: compensation.reader, facts: (...values) => income.facts(...values) });
  const income = attachIncomeReports(db, { readRange, payroll: payroll.report });
  const lists = attachReportLists(db, { readRange, facts: income.facts, analytics, paymentPlans, estimateLines });
  const charts = attachReportCharts(db, { facts: income.facts });
  return { get, outstandingClaims, builder, settings, compensation, payroll, charts, run: (type, params) => type === 'custom' ? customReport(get, params)
    : incomeTypes.includes(type) ? income.run(type, params) : listReports.has(type) ? lists(type, params)
    : type === 'outstanding-claims' ? outstandingClaims(params) : type === 'unclaimed-procedures' ? unclaimedProcedures(params) : analytics.run(type, params) };
}
