import { randomUUID } from 'node:crypto';

const maxBalance = BigInt(Number.MAX_SAFE_INTEGER);

function requireDate(date) {
  if (typeof date !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new TypeError('Inserisci una data di movimento valida.');
  }
  const timestamp = Date.parse(date + 'T00:00:00.000Z');
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date
    || date > new Date().toISOString().slice(0, 10)) {
    throw new TypeError('Inserisci una data di movimento valida e non futura.');
  }
}

function signedAmount({ kind, amountCents }) {
  return kind === 'payment' ? -BigInt(amountCents) : BigInt(amountCents);
}

function netAmount(entries) {
  let total = 0n;
  for (const entry of entries) total += signedAmount(entry);
  return total;
}

export function attachAccountStore(db) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS account_entries (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      kind TEXT NOT NULL CHECK (kind IN ('debit', 'payment')),
      amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN 1 AND 9007199254740991),
      date TEXT NOT NULL,
      label TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS account_entries_patient ON account_entries (patient_id, date, created_at);
  `);

  const read = db.prepare(`
    SELECT id, kind, amount_cents AS amountCents, date, label, created_at AS createdAt
    FROM account_entries WHERE patient_id = ? ORDER BY date DESC, created_at DESC, rowid DESC
  `);
  const readAmounts = db.prepare(`
    SELECT kind, amount_cents AS amountCents FROM account_entries WHERE patient_id = ?
  `);
  const insert = db.prepare(`
    INSERT INTO account_entries (id, patient_id, kind, amount_cents, date, label, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  function get(patientId) {
    const entries = read.all(patientId).map(row => ({ ...row }));
    return { entries, balanceCents: Number(netAmount(entries)) };
  }

  function add(patientId, body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new TypeError('Inserisci i dati del movimento.');
    }
    const { kind, amountCents, date, label } = body;
    if (kind !== 'debit' && kind !== 'payment') {
      throw new TypeError('Scegli un tipo di movimento valido.');
    }
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
      throw new TypeError('Inserisci un importo positivo in centesimi interi.');
    }
    requireDate(date);
    const description = typeof label === 'string' ? label.trim() : '';
    if (!description || description.length > 120 || /[\u0000-\u001f\u007f]/.test(description)) {
      throw new TypeError('Inserisci una descrizione del movimento di massimo 120 caratteri.');
    }
    const entry = { id: randomUUID(), kind, amountCents, date, label: description, createdAt: new Date().toISOString() };

    db.exec('BEGIN IMMEDIATE');
    try {
      const balance = netAmount(readAmounts.iterate(patientId)) + signedAmount(entry);
      if (balance > maxBalance || balance < -maxBalance) {
        throw new TypeError('Questo movimento porterebbe il saldo oltre il limite consentito.');
      }
      insert.run(entry.id, patientId, kind, amountCents, date, description, entry.createdAt);
      db.exec('COMMIT');
      return entry;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return { get, add };
}
