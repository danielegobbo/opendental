import { randomUUID } from 'node:crypto';

// Fatture dimostrative (non fiscali): numerazione progressiva per anno, addebiti fatturati una sola volta, annullamento motivato.
export class InvoiceError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireDate(date) {
  if (typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date)
    || new Date(Date.parse(date + 'T00:00:00Z')).toISOString().slice(0, 10) !== date) {
    throw new TypeError('Inserisci una data valida tra il 2000 e il 2099.');
  }
}

function text(value, label, maximum, pattern) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (result.length > maximum || /\p{Cc}/u.test(result) || (result && pattern && !pattern.test(result))) {
    throw new TypeError(`${label}: valore non valido (massimo ${maximum} caratteri).`);
  }
  return result;
}

export function attachInvoices(db, write) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_invoices (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      number TEXT NOT NULL UNIQUE,
      date TEXT NOT NULL,
      total_cents INTEGER NOT NULL CHECK (total_cents > 0),
      holder_name TEXT NOT NULL,
      holder_tax_code TEXT NOT NULL DEFAULT '',
      holder_address TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      voided_at TEXT,
      void_reason TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS account_invoice_lines (
      invoice_id TEXT NOT NULL REFERENCES account_invoices(id),
      position INTEGER NOT NULL,
      entry_id TEXT NOT NULL REFERENCES account_entries(id),
      date TEXT NOT NULL,
      label TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      PRIMARY KEY (invoice_id, position)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS account_invoices_patient ON account_invoices (patient_id, date);
    CREATE INDEX IF NOT EXISTS account_invoice_lines_entry ON account_invoice_lines (entry_id);
  `);
  const invoiceColumns = new Set(db.prepare('PRAGMA table_info(account_invoices)').all().map(column => column.name));
  for (const column of ['holder_street', 'holder_postal_code', 'holder_city', 'holder_country']) {
    if (!invoiceColumns.has(column)) db.exec(`ALTER TABLE account_invoices ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
  }
  const invoiceable = db.prepare(`
    SELECT e.id, e.date, e.label, e.amount_cents AS amountCents FROM account_entries e
    WHERE e.patient_id = ? AND e.kind = 'debit' AND e.subtype IS NULL AND e.reverses_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id)
      AND NOT EXISTS (SELECT 1 FROM account_invoice_lines l JOIN account_invoices i ON i.id = l.invoice_id
        WHERE l.entry_id = e.id AND i.voided_at IS NULL)
    ORDER BY e.date, e.rowid`);
  const readInvoices = db.prepare(`SELECT id, number, date, total_cents AS totalCents, holder_name AS holderName,
    holder_tax_code AS holderTaxCode, holder_address AS holderAddress, holder_street AS holderStreet,
    holder_postal_code AS holderPostalCode, holder_city AS holderCity, holder_country AS holderCountry, note, created_at AS createdAt, voided_at AS voidedAt,
    void_reason AS voidReason, version FROM account_invoices WHERE patient_id = ? ORDER BY date DESC, number DESC`);
  const readLines = db.prepare(`SELECT entry_id AS entryId, date, label, amount_cents AS amountCents
    FROM account_invoice_lines WHERE invoice_id = ? ORDER BY position`);
  const lastNumber = db.prepare('SELECT number FROM account_invoices WHERE number LIKE ? ORDER BY LENGTH(number) DESC, number DESC LIMIT 1');
  let holder;
  const holderSql = `SELECT p.first_name || ' ' || p.last_name AS name,
    TRIM(COALESCE(r.address, '') || ' ' || COALESCE(r.postal_code, '') || ' ' || COALESCE(r.city, '')) AS address,
    COALESCE(r.address, '') AS street, COALESCE(r.postal_code, '') AS postalCode, COALESCE(r.city, '') AS city,
    COALESCE(r.country, '') AS country
    FROM patients p LEFT JOIN patient_registration r ON r.patient_id = p.id WHERE p.id = ?`;
  const insert = db.prepare(`INSERT INTO account_invoices (id, patient_id, number, date, total_cents, holder_name, holder_tax_code,
    holder_address, note, created_at, holder_street, holder_postal_code, holder_city, holder_country)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertLine = db.prepare('INSERT INTO account_invoice_lines (invoice_id, position, entry_id, date, label, amount_cents) VALUES (?, ?, ?, ?, ?, ?)');
  const voidOne = db.prepare(`UPDATE account_invoices SET voided_at = ?, void_reason = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ? AND voided_at IS NULL`);
  const exists = db.prepare('SELECT 1 FROM account_invoices WHERE patient_id = ? AND id = ?');

  function list(patientId) {
    return {
      invoices: readInvoices.all(patientId).map(({ voidedAt, voidReason, ...row }) => ({
        ...row, lines: readLines.all(row.id).map(line => ({ ...line })),
        ...(voidedAt !== null && { voidedAt, voidReason }),
      })),
      invoiceable: invoiceable.all(patientId).map(row => ({ ...row })),
    };
  }

  function create(patientId, body) {
    if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati della fattura.');
    const { entryIds, date } = body;
    requireDate(date);
    if (!Array.isArray(entryIds) || entryIds.length < 1 || entryIds.length > 50 || new Set(entryIds).size !== entryIds.length
      || entryIds.some(id => typeof id !== 'string')) {
      throw new TypeError('Seleziona da 1 a 50 addebiti diversi da fatturare.');
    }
    const taxCode = text(body.holderTaxCode, 'Codice fiscale', 20, /^[A-Za-z0-9]+$/).toUpperCase();
    const note = text(body.note, 'Nota', 300);
    return write(() => {
      holder ??= db.prepare(holderSql);
      const available = new Map(invoiceable.all(patientId).map(row => [row.id, row]));
      const lines = entryIds.map(id => {
        const entry = available.get(id);
        if (!entry) throw new InvoiceError(409, 'Un addebito selezionato è già fatturato, stornato o non appartiene al paziente.');
        return entry;
      }).sort((a, b) => a.date.localeCompare(b.date));
      if (lines.some(line => line.date > date)) throw new TypeError('La data della fattura non può precedere gli addebiti.');
      const year = date.slice(0, 4);
      const previous = lastNumber.get('F-' + year + '-%')?.number;
      const number = 'F-' + year + '-' + String((previous ? Number(previous.slice(7)) : 0) + 1).padStart(5, '0');
      const owner = holder.get(patientId);
      const id = randomUUID();
      insert.run(id, patientId, number, date, lines.reduce((sum, line) => sum + line.amountCents, 0),
        text(body.holderName, 'Intestatario', 120) || owner.name, taxCode, owner.address, note, new Date().toISOString(),
        owner.street, owner.postalCode, owner.city, owner.country);
      lines.forEach((line, index) => insertLine.run(id, index, line.id, line.date, line.label, line.amountCents));
      return number;
    });
  }

  function voidInvoice(patientId, invoiceId, body) {
    const reason = text(body?.reason, 'Motivo', 300);
    if (!reason) throw new TypeError('Indica il motivo dell’annullamento.');
    if (!Number.isSafeInteger(body.version)) throw new TypeError('Versione della fattura non valida.');
    if (voidOne.run(new Date().toISOString(), reason, patientId, invoiceId, body.version).changes) return 'voided';
    return exists.get(patientId, invoiceId) ? 'stale' : 'missing';
  }

  function get(patientId, invoiceId) {
    return list(patientId).invoices.find(invoice => invoice.id === invoiceId) ?? null;
  }

  return { list, get, create, void: voidInvoice };
}
