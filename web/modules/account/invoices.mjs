import { studioClock } from '../studio/clock.mjs';
import { randomUUID } from 'node:crypto';
import { recipientInput } from './fatturapa.mjs';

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

export function attachInvoices(db, write, { lockDate = () => null, today = studioClock(db).today } = {}) {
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
  write(() => {
    const invoiceColumns = new Set(db.prepare('PRAGMA table_info(account_invoices)').all().map(column => column.name));
    for (const column of ['holder_street', 'holder_postal_code', 'holder_city', 'holder_country',
      'holder_vat_number', 'holder_recipient_code', 'holder_pec']) {
      if (!invoiceColumns.has(column)) db.exec(`ALTER TABLE account_invoices ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);
    }
    if (!invoiceColumns.has('holder_kind')) {
      db.exec("ALTER TABLE account_invoices ADD COLUMN holder_kind TEXT NOT NULL DEFAULT 'person' CHECK (holder_kind IN ('person', 'company', 'entity'))");
    }
    // Nota di credito: numerazione propria per anno (NC-AAAA-NNNNN), assegnata all'annullamento.
    if (!invoiceColumns.has('credit_number')) {
      db.exec('ALTER TABLE account_invoices ADD COLUMN credit_number TEXT');
      const voided = db.prepare('SELECT id, voided_at AS voidedAt FROM account_invoices WHERE voided_at IS NOT NULL ORDER BY voided_at, rowid').all();
      const counters = new Map();
      const assign = db.prepare('UPDATE account_invoices SET credit_number = ? WHERE id = ?');
      for (const { id, voidedAt } of voided) {
        const year = voidedAt.slice(0, 4);
        counters.set(year, (counters.get(year) ?? 0) + 1);
        assign.run('NC-' + year + '-' + String(counters.get(year)).padStart(5, '0'), id);
      }
    }
    // Le note di credito precedenti usano la data UTC registrata.
    if (!invoiceColumns.has('credit_date')) {
      db.exec('ALTER TABLE account_invoices ADD COLUMN credit_date TEXT');
      db.exec('UPDATE account_invoices SET credit_date = substr(voided_at, 1, 10) WHERE voided_at IS NOT NULL');
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS account_invoices_credit ON account_invoices (credit_number) WHERE credit_number IS NOT NULL');
  });
  const invoiceable = db.prepare(`
    SELECT e.id, e.date, e.label, e.amount_cents AS amountCents FROM account_entries e
    WHERE e.patient_id = ? AND e.kind = 'debit' AND (e.subtype IS NULL OR e.subtype = 'adjustment') AND e.transfer_id IS NULL AND e.reverses_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id)
      AND NOT EXISTS (SELECT 1 FROM account_invoice_lines l JOIN account_invoices i ON i.id = l.invoice_id
        WHERE l.entry_id = e.id AND i.voided_at IS NULL)
    ORDER BY e.date, e.rowid`);
  const readInvoices = db.prepare(`SELECT id, number, date, total_cents AS totalCents, holder_name AS holderName,
    holder_tax_code AS holderTaxCode, holder_address AS holderAddress, holder_street AS holderStreet,
    holder_postal_code AS holderPostalCode, holder_city AS holderCity, holder_country AS holderCountry, holder_kind AS holderKind,
    holder_vat_number AS holderVatNumber, holder_recipient_code AS holderRecipientCode, holder_pec AS holderPec,
    note, created_at AS createdAt, voided_at AS voidedAt,
    void_reason AS voidReason, credit_number AS creditNumber, credit_date AS creditDate, version FROM account_invoices WHERE patient_id = ?
    ORDER BY date DESC, LENGTH(number) DESC, number DESC`);
  const readLines = db.prepare(`SELECT entry_id AS entryId, date, label, amount_cents AS amountCents
    FROM account_invoice_lines WHERE invoice_id = ? ORDER BY position`);
  const lastNumber = db.prepare('SELECT number, date FROM account_invoices WHERE number LIKE ? ORDER BY LENGTH(number) DESC, number DESC LIMIT 1');
  const lastCredit = db.prepare(`SELECT credit_number AS number FROM account_invoices WHERE credit_number LIKE ?
    ORDER BY LENGTH(credit_number) DESC, credit_number DESC LIMIT 1`);
  const setCredit = db.prepare('UPDATE account_invoices SET credit_number = ?, credit_date = ? WHERE id = ?');
  let holder;
  const holderSql = `SELECT p.first_name || ' ' || p.last_name AS name,
    TRIM(COALESCE(r.address, '') || ' ' || COALESCE(r.postal_code, '') || ' ' || COALESCE(r.city, '')) AS address,
    COALESCE(r.address, '') AS street, COALESCE(r.postal_code, '') AS postalCode, COALESCE(r.city, '') AS city,
    COALESCE(r.country, '') AS country
    FROM patients p LEFT JOIN patient_registration r ON r.patient_id = p.id WHERE p.id = ?`;
  const insert = db.prepare(`INSERT INTO account_invoices (id, patient_id, number, date, total_cents, holder_name, holder_tax_code,
    holder_address, note, created_at, holder_street, holder_postal_code, holder_city, holder_country, holder_kind, holder_vat_number,
    holder_recipient_code, holder_pec)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateRecipient = db.prepare(`UPDATE account_invoices SET holder_tax_code = ?, holder_vat_number = ?, holder_recipient_code = ?,
    holder_pec = ?, holder_street = ?, holder_postal_code = ?, holder_city = ?, holder_country = ?, holder_address = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ? AND voided_at IS NULL`);
  const insertLine = db.prepare('INSERT INTO account_invoice_lines (invoice_id, position, entry_id, date, label, amount_cents) VALUES (?, ?, ?, ?, ?, ?)');
  const voidOne = db.prepare(`UPDATE account_invoices SET voided_at = ?, void_reason = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ? AND voided_at IS NULL`);
  const exists = db.prepare('SELECT 1 FROM account_invoices WHERE patient_id = ? AND id = ?');

  function list(patientId) {
    return {
      invoices: readInvoices.all(patientId).map(({ voidedAt, voidReason, creditNumber, creditDate, ...row }) => ({
        ...row, lines: readLines.all(row.id).map(line => ({ ...line })),
        ...(voidedAt !== null && { voidedAt, voidReason }),
        ...(creditNumber !== null && { creditNumber }),
        ...(creditDate !== null && { creditDate }),
      })),
      invoiceable: invoiceable.all(patientId).map(row => ({ ...row })),
    };
  }

  function create(patientId, body) {
    if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati della fattura.');
    const { entryIds, date } = body;
    requireDate(date);
    if (date > today()) throw new TypeError('La data della fattura non può essere futura.');
    if (!Array.isArray(entryIds) || entryIds.length < 1 || entryIds.length > 50 || new Set(entryIds).size !== entryIds.length
      || entryIds.some(id => typeof id !== 'string')) {
      throw new TypeError('Seleziona da 1 a 50 addebiti diversi da fatturare.');
    }
    const taxCode = text(body.holderTaxCode, 'Codice fiscale', 20, /^[A-Za-z0-9]+$/).toUpperCase();
    const note = text(body.note, 'Nota', 300);
    const recipient = recipientInput(body, taxCode);
    return write(() => {
      const locked = lockDate();
      if (locked && date <= locked) {
        throw new InvoiceError(409, `Il periodo contabile è chiuso fino al ${locked}: registra il movimento con una data successiva.`);
      }
      holder ??= db.prepare(holderSql);
      const available = new Map(invoiceable.all(patientId).map(row => [row.id, row]));
      const lines = entryIds.map(id => {
        const entry = available.get(id);
        if (!entry) throw new InvoiceError(409, 'Un addebito selezionato è già fatturato, stornato o non appartiene al paziente.');
        return entry;
      }).sort((a, b) => a.date.localeCompare(b.date));
      if (lines.some(line => line.date > date)) throw new TypeError('La data della fattura non può precedere gli addebiti.');
      const year = date.slice(0, 4);
      const previous = lastNumber.get('F-' + year + '-%');
      // La numerazione dell'anno segue l'ordine cronologico: nessuna fattura con data anteriore all'ultima emessa.
      if (previous && date < previous.date) {
        throw new InvoiceError(409, `La data non può precedere l’ultima fattura dell’anno (${previous.number} del ${previous.date}).`);
      }
      const number = 'F-' + year + '-' + String((previous ? Number(previous.number.slice(7)) : 0) + 1).padStart(5, '0');
      const owner = holder.get(patientId);
      const holderName = text(body.holderName, 'Intestatario', 120) || owner.name;
      if (recipient.kind !== 'person' && holderName.toLocaleLowerCase('it') === owner.name.toLocaleLowerCase('it')) {
        throw new TypeError('Per una società o un ente indica la denominazione dell’intestatario.');
      }
      // Un intestatario diverso dal paziente usa il proprio indirizzo; senza indirizzo l'XML FatturaPA segnala i dati mancanti.
      const other = holderName.toLocaleLowerCase('it') !== owner.name.toLocaleLowerCase('it');
      const given = { street: text(body.holderStreet, 'Indirizzo', 120), postalCode: text(body.holderPostalCode, 'CAP', 10),
        city: text(body.holderCity, 'Comune', 80), country: text(body.holderCountry, 'Nazione', 2, /^[A-Za-z]{2}$/).toUpperCase() };
      const place = Object.values(given).some(Boolean) || other ? given : owner;
      const address = [place.street, place.postalCode, place.city].filter(Boolean).join(' ');
      const id = randomUUID();
      insert.run(id, patientId, number, date, lines.reduce((sum, line) => sum + line.amountCents, 0),
        holderName, taxCode, address, note, new Date().toISOString(),
        place.street, place.postalCode, place.city, place.country, recipient.kind, recipient.vatNumber, recipient.recipientCode, recipient.pec);
      lines.forEach((line, index) => insertLine.run(id, index, line.id, line.date, line.label, line.amountCents));
      return number;
    });
  }

  function voidInvoice(patientId, invoiceId, body) {
    const reason = text(body?.reason, 'Motivo', 300);
    if (!reason) throw new TypeError('Indica il motivo dell’annullamento.');
    if (!Number.isSafeInteger(body.version)) throw new TypeError('Versione della fattura non valida.');
    return write(() => {
      const now = new Date().toISOString();
      if (!voidOne.run(now, reason, patientId, invoiceId, body.version).changes) {
        return exists.get(patientId, invoiceId) ? 'stale' : 'missing';
      }
      // Numerazione delle note di credito per anno della data dello studio, non dell'istante UTC.
      const creditDate = today();
      const prefix = 'NC-' + creditDate.slice(0, 4) + '-';
      const last = lastCredit.get(prefix + '%')?.number;
      setCredit.run(prefix + String((last ? Number(last.slice(prefix.length)) : 0) + 1).padStart(5, '0'), creditDate, invoiceId);
      return 'voided';
    });
  }

  function get(patientId, invoiceId) {
    return list(patientId).invoices.find(invoice => invoice.id === invoiceId) ?? null;
  }

  // Correzione dei dati di fatturazione elettronica (per esempio dopo uno scarto dello SdI) nella transazione del chiamante.
  // Tipo e denominazione dell'intestatario non cambiano. Restituisce false se la fattura è cambiata o annullata.
  function updateRecipientWithin(patientId, invoice, body) {
    const taxCode = text(body.holderTaxCode, 'Codice fiscale', 20, /^[A-Za-z0-9]+$/).toUpperCase();
    const recipient = recipientInput({ ...body, holderKind: invoice.holderKind }, taxCode);
    const place = { street: text(body.holderStreet, 'Indirizzo', 120), postalCode: text(body.holderPostalCode, 'CAP', 10),
      city: text(body.holderCity, 'Comune', 80), country: text(body.holderCountry, 'Nazione', 2, /^[A-Za-z]{2}$/).toUpperCase() };
    const address = [place.street, place.postalCode, place.city].filter(Boolean).join(' ');
    return updateRecipient.run(taxCode, recipient.vatNumber, recipient.recipientCode, recipient.pec, place.street, place.postalCode,
      place.city, place.country, address, patientId, invoice.id, body.version).changes > 0;
  }

  return { list, get, create, void: voidInvoice, updateRecipientWithin };
}
