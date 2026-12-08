import { attachAnalytics } from './analytics.mjs';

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

export function attachReportStore(db) {
  const countAppointments = db.prepare(`
    SELECT date(start_minute * 60, 'unixepoch') AS day, status, COUNT(*) AS count
    FROM appointments
    WHERE start_minute >= ? AND start_minute < ? AND status IN ('scheduled', 'broken')
    GROUP BY day, status
  `);
  const countProcedures = db.prepare(`
    SELECT date AS day, SUM(quantity) AS count
    FROM clinical_procedures WHERE date BETWEEN ? AND ? AND voided_at IS NULL GROUP BY date
  `);
  // Gli storni annullano il movimento originale: nei report non contano né l'uno né l'altro.
  const notReversed = 'e.reverses_id IS NULL AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id)';
  const readMovements = db.prepare(`
    SELECT e.date AS day, e.kind, e.amount_cents AS amount FROM account_entries e
    WHERE e.date BETWEEN ? AND ? AND e.subtype IS NULL AND ${notReversed}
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
      for (const { day, status, count } of countAppointments.all(firstDay / 60_000, (lastDay + dayMs) / 60_000)) {
        days.get(day)[status] = count;
        totals[status] += count;
      }
      for (const { day, count } of countProcedures.all(from, to)) {
        days.get(day).procedures = count;
        totals.procedures += count;
      }
      for (const { day, kind, amount } of readMovements.iterate(from, to)) {
        const key = kind === 'payment' ? 'receivedCents' : 'billedCents';
        days.get(day)[key] += amount;
        totals[key] += amount;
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
  return { get, run: analytics.run };
}
