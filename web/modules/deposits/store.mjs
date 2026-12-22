import { randomUUID } from 'node:crypto';
import { studioClock } from '../studio/clock.mjs';

// Distinte di versamento (Deposits del desktop): incassi dei pazienti e pagamenti delle compagnie, anche di più giorni,
// scelti uno per uno. Ogni incasso sta in una sola distinta. I versamenti registrati nella chiusura giornaliera restano
// quelli di allora e compaiono nello stesso elenco in sola lettura.
export class DepositError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'DepositError';
    this.status = status;
  }
}
const fail = (status, message) => { throw new DepositError(status, message); };
const maxItems = 1000;
const candidateLimit = 1000;
const listLimit = 500;

function requireDate(value) {
  const time = typeof value === 'string' && /^20\d\d-\d\d-\d\d$/.test(value) ? Date.parse(value + 'T00:00:00Z') : NaN;
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) fail(400, 'Inserisci una data valida.');
  return value;
}
function text(value, label, maximum) {
  const result = typeof value === 'string' ? value.trim() : value === undefined || value === null ? '' : null;
  if (result === null || result.length > maximum || /[[\p{Cc}\p{Bidi_Control}]--[\n\t\r]]/v.test(result)) fail(400, `${label}: inserisci al massimo ${maximum} caratteri.`);
  return result;
}

export function attachDeposits(db, write) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS deposit_slips (
      id TEXT PRIMARY KEY NOT NULL,
      number INTEGER NOT NULL UNIQUE CHECK (number > 0),
      date TEXT NOT NULL,
      bank_account TEXT NOT NULL DEFAULT '',
      batch TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS deposit_slips_date ON deposit_slips (date);
    -- Importo con segno conservato alla registrazione: uno storno successivo non cambia quanto è stato portato in banca.
    CREATE TABLE IF NOT EXISTS deposit_slip_items (
      deposit_id TEXT NOT NULL REFERENCES deposit_slips(id) ON DELETE CASCADE,
      entry_id TEXT UNIQUE REFERENCES account_entries(id),
      carrier_payment_id TEXT UNIQUE REFERENCES carrier_payments(id),
      amount_cents INTEGER NOT NULL,
      CHECK ((entry_id IS NULL) <> (carrier_payment_id IS NULL))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS deposit_slip_items_deposit ON deposit_slip_items (deposit_id);
    CREATE TABLE IF NOT EXISTS deposit_slip_emails (
      deposit_id TEXT NOT NULL REFERENCES deposit_slips(id) ON DELETE CASCADE,
      address TEXT NOT NULL,
      sent_at TEXT NOT NULL,
      actor TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS deposit_slip_emails_deposit ON deposit_slip_emails (deposit_id);
  `));
  const clock = studioClock(db);
  const slipColumns = `s.id, s.number, s.date, s.bank_account AS bankAccount, s.batch, s.note, s.created_at AS createdAt, s.created_by AS createdBy, s.version,
    (SELECT COALESCE(SUM(i.amount_cents), 0) FROM deposit_slip_items i WHERE i.deposit_id = s.id) AS totalCents,
    (SELECT COUNT(*) FROM deposit_slip_items i WHERE i.deposit_id = s.id) AS itemCount`;
  const byId = db.prepare(`SELECT ${slipColumns} FROM deposit_slips s WHERE s.id = ?`);
  const between = db.prepare(`SELECT ${slipColumns} FROM deposit_slips s WHERE s.date BETWEEN ? AND ? ORDER BY s.date DESC, s.number DESC LIMIT ${listLimit}`);
  const closures = db.prepare(`SELECT date, deposits, actor FROM account_daily_closures WHERE date BETWEEN ? AND ? AND json_array_length(deposits) > 0 ORDER BY date DESC LIMIT ${listLimit}`);
  const nextNumber = db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS number FROM deposit_slips');
  const accounts = db.prepare(`SELECT bank_account AS name FROM deposit_slips WHERE bank_account <> '' GROUP BY bank_account ORDER BY MAX(created_at) DESC LIMIT 10`);

  // Incassi versabili: pagamenti e rimborsi non stornati. L'incasso di una pratica collegata a un pagamento della compagnia
  // si versa con quel pagamento, non una seconda volta da solo.
  const entrySource = `SELECT 'entry' AS source, e.id, e.date, p.last_name || ' ' || p.first_name AS name, COALESCE(e.method, '') AS method,
      COALESCE(e.receipt_number, '') AS reference, CASE e.kind WHEN 'payment' THEN e.amount_cents ELSE -e.amount_cents END AS amountCents,
      CASE WHEN EXISTS (SELECT 1 FROM insurance_claims c WHERE c.payment_entry_id = e.id) THEN 'claim' WHEN e.kind = 'payment' THEN 'patient' ELSE 'refund' END AS origin,
      EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id) AS reversed, e.created_at AS createdAt
    FROM account_entries e JOIN patients p ON p.id = e.patient_id
    WHERE e.reverses_id IS NULL AND (e.kind = 'payment' AND e.subtype IS NULL OR e.subtype = 'refund')`;
  const carrierSource = `SELECT 'carrier' AS source, k.id, k.received_on AS date, k.carrier_name AS name, COALESCE(k.method, '') AS method, k.reference,
      k.amount_cents AS amountCents, 'carrier' AS origin, 0 AS reversed, k.created_at AS createdAt FROM carrier_payments k WHERE 1`;
  const free = `NOT EXISTS (SELECT 1 FROM insurance_claims c WHERE c.payment_entry_id = e.id AND c.carrier_payment_id IS NOT NULL)`;
  const candidateRows = db.prepare(`SELECT * FROM (
      ${entrySource} AND e.date BETWEEN $from AND $to AND ${free} AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id)
        AND NOT EXISTS (SELECT 1 FROM deposit_slip_items i WHERE i.entry_id = e.id AND i.deposit_id <> $deposit)
      UNION ALL ${carrierSource} AND k.received_on BETWEEN $from AND $to
        AND NOT EXISTS (SELECT 1 FROM deposit_slip_items i WHERE i.carrier_payment_id = k.id AND i.deposit_id <> $deposit))
    WHERE ($methods IS NULL OR method IN (SELECT value FROM json_each($methods))) AND ($origin = '' OR (origin = 'carrier' OR origin = 'claim') = ($origin = 'insurance'))
      AND ($query = '' OR instr(lower(name || ' ' || reference), lower($query)) > 0)
    ORDER BY date, createdAt, id LIMIT ${candidateLimit + 1}`);
  const itemRows = db.prepare(`SELECT x.*, i.amount_cents AS amountCents FROM deposit_slip_items i JOIN (
      ${entrySource} UNION ALL ${carrierSource}) x ON x.id = COALESCE(i.entry_id, i.carrier_payment_id) WHERE i.deposit_id = ? ORDER BY x.date, x.createdAt, x.id`);
  const entryOf = db.prepare(`${entrySource} AND e.id = ? AND ${free}`);
  const carrierOf = db.prepare(`${carrierSource} AND k.id = ?`);
  const usedEntry = db.prepare('SELECT deposit_id AS id FROM deposit_slip_items WHERE entry_id = ?');
  const usedCarrier = db.prepare('SELECT deposit_id AS id FROM deposit_slip_items WHERE carrier_payment_id = ?');
  const insertSlip = db.prepare('INSERT INTO deposit_slips (id, number, date, bank_account, batch, note, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const updateSlip = db.prepare('UPDATE deposit_slips SET date = ?, bank_account = ?, batch = ?, note = ?, version = version + 1 WHERE id = ? AND version = ?');
  const deleteSlip = db.prepare('DELETE FROM deposit_slips WHERE id = ?');
  const insertItem = db.prepare('INSERT INTO deposit_slip_items (deposit_id, entry_id, carrier_payment_id, amount_cents) VALUES (?, ?, ?, ?)');
  const deleteItem = db.prepare('DELETE FROM deposit_slip_items WHERE deposit_id = ? AND COALESCE(entry_id, carrier_payment_id) = ?');
  const emails = db.prepare('SELECT address, sent_at AS sentAt, actor FROM deposit_slip_emails WHERE deposit_id = ? ORDER BY sent_at DESC');
  const insertEmail = db.prepare('INSERT INTO deposit_slip_emails VALUES (?, ?, ?, ?)');

  // Data di blocco contabile: le distinte del periodo chiuso non si aggiungono, non cambiano e non si eliminano.
  function requireOpen(date) {
    const locked = clock.lockDate();
    if (locked && date <= locked) fail(409, `Il periodo contabile è chiuso fino al ${locked}: la distinta non si può registrare o modificare.`);
  }

  const presentItem = ({ createdAt: _createdAt, reversed, ...item }) => ({ ...item, ...(reversed === 1 && { reversed: true }) });
  function get(id) {
    const slip = byId.get(id) ?? fail(404, 'Distinta di versamento non trovata.');
    return { ...slip, items: itemRows.all(id).map(presentItem), emails: emails.all(id).map(row => ({ ...row })) };
  }
  function range(from, to) {
    requireDate(from);
    if (requireDate(to) < from) fail(400, 'La data finale precede quella iniziale.');
  }
  function details(body, current) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Inserisci i dati della distinta.');
    const value = key => Object.hasOwn(body, key) ? body[key] : current?.[key];
    const date = requireDate(value('date'));
    if (date > clock.today()) fail(400, 'La data della distinta non può essere futura.');
    return { date, bankAccount: text(value('bankAccount'), 'Conto bancario', 200), batch: text(value('batch'), 'Numero del lotto', 25), note: text(value('note'), 'Nota', 500) };
  }
  // Applica la nuova scelta: le righe già presenti conservano l'importo versato.
  function setItems(id, items) {
    if (!Array.isArray(items) || !items.length || items.length > maxItems || items.some(item => typeof item?.id !== 'string' || !['entry', 'carrier'].includes(item.source))) {
      fail(400, `Scegli da 1 a ${maxItems} incassi per la distinta.`);
    }
    const wanted = new Map(items.map(item => [item.id, item.source]));
    for (const { id: itemId } of itemRows.all(id)) if (!wanted.delete(itemId)) deleteItem.run(id, itemId);
    for (const [itemId, source] of wanted) {
      const row = (source === 'entry' ? entryOf : carrierOf).get(itemId);
      if (!row || row.reversed) fail(409, 'Un incasso scelto non è più disponibile. Aggiorna l’elenco e riprova.');
      if ((source === 'entry' ? usedEntry : usedCarrier).get(itemId)) fail(409, 'Un incasso scelto è già in un’altra distinta.');
      insertItem.run(id, source === 'entry' ? itemId : null, source === 'carrier' ? itemId : null, row.amountCents);
    }
    if (byId.get(id).totalCents <= 0) fail(400, 'Il totale della distinta deve essere positivo.');
  }
  function requireCurrent(id, version) {
    const current = byId.get(id) ?? fail(404, 'Distinta di versamento non trovata.');
    if (current.version !== version) fail(409, 'La distinta è cambiata. Aggiorna e riprova.');
    return current;
  }

  return {
    get,
    options: () => ({ nextNumber: nextNumber.get().number, bankAccounts: accounts.all().map(row => row.name) }),
    list({ from, to }) {
      range(from, to);
      return { slips: between.all(from, to).map(row => ({ ...row })), closures: closures.all(from, to).map(({ deposits, ...row }) => ({ ...row, deposits: JSON.parse(deposits) })) };
    },
    candidates({ from, to, methods = null, origin = '', query = '', depositId = '' }) {
      range(from, to);
      if (methods !== null && (!Array.isArray(methods) || methods.length > 100)) fail(400, 'Filtri della distinta non validi.');
      if (!['', 'patients', 'insurance'].includes(origin)) fail(400, 'Filtri della distinta non validi.');
      const rows = candidateRows.all({ from, to, methods: methods?.length ? JSON.stringify(methods) : null, origin, query: text(query, 'Cerca', 120), deposit: depositId });
      // Giorni con un versamento già registrato in chiusura per lo stesso metodo: si segnalano, per non versarli due volte.
      const closed = new Set(closures.all(from, to).flatMap(({ date, deposits }) => JSON.parse(deposits).map(({ method }) => date + '|' + method)));
      return { truncated: rows.length > candidateLimit, items: rows.slice(0, candidateLimit).map(row => ({ ...presentItem(row), ...(closed.has(row.date + '|' + row.method) && { closed: true }) })) };
    },
    create(body, actor) {
      const { date, bankAccount, batch, note } = details(body);
      requireOpen(date);
      return write(() => {
        const id = randomUUID();
        insertSlip.run(id, nextNumber.get().number, date, bankAccount, batch, note, new Date().toISOString(), actor);
        setItems(id, body.items);
        return get(id);
      });
    },
    update(id, body) {
      return write(() => {
        const current = requireCurrent(id, body?.version);
        const { date, bankAccount, batch, note } = details(body, current);
        requireOpen(current.date);
        requireOpen(date);
        updateSlip.run(date, bankAccount, batch, note, id, body.version);
        if (body.items !== undefined) setItems(id, body.items);
        return get(id);
      });
    },
    // Gli incassi tornano disponibili per un'altra distinta.
    remove(id, version) {
      return write(() => {
        const current = requireCurrent(id, version);
        requireOpen(current.date);
        deleteSlip.run(id);
        return { ...current };
      });
    },
    recordEmail: (id, address, actor) => { insertEmail.run(id, address, new Date().toISOString(), actor); },
  };
}
