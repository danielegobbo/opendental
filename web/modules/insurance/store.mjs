import { randomUUID } from 'node:crypto';

function requireBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new TypeError('Inserisci i dati assicurativi.');
  }
}

function insuranceText(value, label, maxLength, required = false) {
  if (typeof value !== 'string') throw new TypeError(`${label}: inserisci un testo valido.`);
  const trimmed = value.trim();
  if ((required && !trimmed) || trimmed.length > maxLength || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new TypeError(`${label}: inserisci un testo di massimo ${maxLength} caratteri.`);
  }
  return trimmed;
}

function requireDate(date) {
  if (typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date)) {
    throw new TypeError('Inserisci una data valida tra il 2000 e il 2099.');
  }
  const timestamp = Date.parse(date + 'T00:00:00.000Z');
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
    throw new TypeError('Inserisci una data valida tra il 2000 e il 2099.');
  }
}

function nonnegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

export function attachInsuranceStore(db) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS patient_insurance (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      insurer TEXT NOT NULL,
      policy TEXT NOT NULL,
      coverage_bps INTEGER NOT NULL CHECK (coverage_bps BETWEEN 0 AND 10000),
      limit_cents INTEGER CHECK (limit_cents BETWEEN 0 AND 9007199254740991),
      valid_from TEXT NOT NULL,
      valid_to TEXT CHECK (valid_to >= valid_from),
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_insurance_patient ON patient_insurance (patient_id, valid_from);
  `);

  const columns = `id, insurer, policy, coverage_bps AS coverageBps, limit_cents AS limitCents,
    valid_from AS validFrom, valid_to AS validTo, created_at AS createdAt`;
  const readAll = db.prepare(`
    SELECT ${columns} FROM patient_insurance WHERE patient_id = ?
    ORDER BY valid_from DESC, created_at DESC, rowid DESC
  `);
  const readOne = db.prepare(`SELECT ${columns} FROM patient_insurance WHERE patient_id = ? AND id = ?`);
  const insert = db.prepare(`
    INSERT INTO patient_insurance (id, patient_id, insurer, policy, coverage_bps, limit_cents, valid_from, valid_to, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  function list(patientId) {
    return readAll.all(patientId).map(row => ({ ...row }));
  }

  function add(patientId, body) {
    requireBody(body);
    const insurer = insuranceText(body.insurer, 'Assicuratore', 100, true);
    const { policy: policyText = '', coverageBps, limitCents = null, validFrom, validTo = null } = body;
    const policy = insuranceText(policyText, 'Polizza', 80);
    if (!nonnegativeInteger(coverageBps) || coverageBps > 10000) {
      throw new TypeError('Inserisci una percentuale di copertura compresa tra 0 e 100%.');
    }
    if (limitCents !== null && !nonnegativeInteger(limitCents)) {
      throw new TypeError('Inserisci un massimale valido in centesimi interi.');
    }
    requireDate(validFrom);
    if (validTo !== null) {
      requireDate(validTo);
      if (validTo < validFrom) throw new TypeError('La fine della validità precede l’inizio.');
    }
    const entry = {
      id: randomUUID(), insurer, policy, coverageBps, limitCents, validFrom, validTo, createdAt: new Date().toISOString(),
    };
    insert.run(entry.id, patientId, insurer, policy, coverageBps, limitCents, validFrom, validTo, entry.createdAt);
    return entry;
  }

  function estimate(patientId, body) {
    requireBody(body);
    const { coverageId, date, totalCents } = body;
    if (typeof coverageId !== 'string' || !coverageId.trim()) throw new TypeError('Seleziona una copertura.');
    requireDate(date);
    if (!nonnegativeInteger(totalCents)) throw new TypeError('Il totale del piano deve essere valido in centesimi interi.');
    const coverage = readOne.get(patientId, coverageId);
    if (!coverage) return null;
    if (date < coverage.validFrom || (coverage.validTo !== null && date > coverage.validTo)) {
      throw new TypeError('La copertura non è valida alla data selezionata.');
    }
    const rounded = Number((BigInt(totalCents) * BigInt(coverage.coverageBps) + 5000n) / 10000n);
    const insuranceCents = coverage.limitCents === null ? rounded : Math.min(rounded, coverage.limitCents);
    return { totalCents, insuranceCents, patientCents: totalCents - insuranceCents };
  }

  return { list, add, estimate };
}
