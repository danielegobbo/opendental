import { createHash } from 'node:crypto';

export function attachDailyClose(db, { write, requireDate, AccountEntryError }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_daily_closures (
      date TEXT PRIMARY KEY NOT NULL,
      snapshot TEXT NOT NULL CHECK (json_valid(snapshot)),
      deposits TEXT NOT NULL CHECK (json_valid(deposits)),
      closed_at TEXT NOT NULL,
      actor TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS account_entries_date ON account_entries(date);
  `);
  const closure = db.prepare('SELECT snapshot, deposits, closed_at AS closedAt, actor FROM account_daily_closures WHERE date = ?');
  const closed = db.prepare('SELECT 1 FROM account_daily_closures WHERE date = ?');
  const close = db.prepare('INSERT INTO account_daily_closures (date, snapshot, deposits, closed_at, actor) VALUES (?, ?, ?, ?, ?)');
  const entries = db.prepare(`
    SELECT e.id, COALESCE(original.method, e.method, '') AS method, e.amount_cents AS amountCents,
      CASE WHEN e.kind = 'payment' THEN 1 ELSE 0 END AS incoming
    FROM account_entries e LEFT JOIN account_entries original ON original.id = e.reverses_id
    WHERE e.date = ? AND (
      (e.reverses_id IS NULL AND (e.kind = 'payment' AND e.subtype IS NULL OR e.subtype = 'refund'))
      OR (original.kind = 'payment' AND original.subtype IS NULL OR original.subtype = 'refund'))
    ORDER BY e.id
  `);

  function saved(date) {
    const row = closure.get(date);
    return row && { date, totals: JSON.parse(row.snapshot), deposits: JSON.parse(row.deposits), closedAt: row.closedAt, actor: row.actor };
  }

  function preview(date) {
    const totals = new Map();
    const digest = createHash('sha256');
    for (const { id, method, amountCents, incoming } of entries.iterate(date)) {
      digest.update(JSON.stringify([id, method, amountCents, incoming]));
      if (!totals.has(method)) totals.set(method, { incomingCents: 0n, outgoingCents: 0n });
      totals.get(method)[incoming ? 'incomingCents' : 'outgoingCents'] += BigInt(amountCents);
    }
    return {
      date,
      version: digest.digest('hex'),
      totals: [...totals].sort(([first], [second]) => first.localeCompare(second))
        .map(([method, { incomingCents, outgoingCents }]) => ({
          method, incomingCents: String(incomingCents), outgoingCents: String(outgoingCents),
          netCents: String(incomingCents - outgoingCents),
        })),
    };
  }

  function get(date) {
    requireDate(date);
    return saved(date) ?? preview(date);
  }

  function create(body, actor) {
    const { date, version, deposits = [] } = body ?? {};
    requireDate(date);
    if (typeof version !== 'string' || !/^[0-9a-f]{64}$/.test(version) || !Array.isArray(deposits) || deposits.length > 40) {
      throw new TypeError('La chiusura o la distinta dei versamenti non è valida.');
    }
    return write(() => {
      if (closed.get(date)) throw new AccountEntryError(409, 'La giornata contabile è già chiusa.');
      const { totals, version: currentVersion } = preview(date);
      if (version !== currentVersion) throw new AccountEntryError(409, 'Gli incassi sono cambiati. Aggiorna la chiusura.');
      const available = new Map(totals.map(({ method, netCents }) => [method, BigInt(netCents)]));
      const recorded = deposits.map(deposit => {
        const { method, amountCents, reference } = deposit ?? {};
        if (!method || !available.has(method) || !Number.isSafeInteger(amountCents) || amountCents < 1
          || typeof reference !== 'string' || reference.trim().length > 120 || /[\p{Cc}\p{Bidi_Control}]/u.test(reference)) {
          throw new TypeError('Indica metodo e importo validi per ogni versamento.');
        }
        if (BigInt(amountCents) > available.get(method)) {
          throw new TypeError('Il versamento supera l’incasso netto del metodo scelto.');
        }
        available.set(method, available.get(method) - BigInt(amountCents));
        return { method, amountCents, reference: reference.trim() };
      });
      close.run(date, JSON.stringify(totals), JSON.stringify(recorded), new Date().toISOString(), actor?.name ?? 'Demo locale');
      return saved(date);
    });
  }

  return { get, create, isClosed: date => Boolean(closed.get(date)) };
}
