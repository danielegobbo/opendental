import { studioClock } from '../studio/clock.mjs';
import { randomUUID } from 'node:crypto';

function fold(value) {
  return value.normalize('NFC').toUpperCase();
}

function text(value, label, maxLength, { required = false } = {}) {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string') throw new TypeError(`${label}: inserisci un testo valido.`);
  const trimmed = value.trim();
  if (!trimmed && required) throw new TypeError(`${label}: campo obbligatorio.`);
  if (trimmed.length > maxLength || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new TypeError(`${label}: inserisci un testo di massimo ${maxLength} caratteri senza caratteri di controllo.`);
  }
  return trimmed;
}

function validateBirthDate(value, today) {
  const date = text(value, 'Data di nascita', 10);
  if (!date) return '';
  const timestamp = Date.parse(date + 'T00:00:00.000Z');
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(timestamp)
    || new Date(timestamp).toISOString().slice(0, 10) !== date
    || date > today) {
    throw new TypeError('Inserisci una data di nascita valida e non futura.');
  }
  return date;
}

export function attachPatientStore(db) {
  const clock = studioClock(db);
  db.function('patient_fold', { deterministic: true }, fold);
  db.exec(`
    CREATE TABLE IF NOT EXISTS patients (
      id TEXT PRIMARY KEY NOT NULL,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      birth_date TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT ''
    ) STRICT
  `);

  // Numero paziente progressivo: le schede esistenti sono numerate in ordine di creazione (rowid).
  const patientColumns = db.prepare('PRAGMA table_info(patients)').all();
  if (!patientColumns.some(column => column.name === 'patient_number')) {
    db.exec('ALTER TABLE patients ADD COLUMN patient_number INTEGER');
  }
  const missingNumbers = db.prepare('SELECT rowid FROM patients WHERE patient_number IS NULL ORDER BY rowid').all();
  if (missingNumbers.length) {
    let nextNumber = db.prepare('SELECT COALESCE(MAX(patient_number), 0) AS next FROM patients').get().next;
    const numberRow = db.prepare('UPDATE patients SET patient_number = ? WHERE rowid = ?');
    for (const row of missingNumbers) numberRow.run(++nextNumber, row.rowid);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS patients_patient_number ON patients(patient_number)');

  const columns = 'id, patient_number AS patientNumber, first_name AS firstName, last_name AS lastName, birth_date AS birthDate, phone';
  const byId = db.prepare(`SELECT ${columns} FROM patients WHERE id = ?`);
  const byQuery = db.prepare(`
    SELECT ${columns} FROM patients
    WHERE instr(patient_fold(first_name || ' ' || last_name), $term) > 0
      OR instr(patient_fold(last_name || ' ' || first_name), $term) > 0
      OR instr(patient_fold(phone), $term) > 0
    ORDER BY patient_fold(last_name), patient_fold(first_name), id
    LIMIT 25
  `);
  const nextNumber = db.prepare('SELECT COALESCE(MAX(patient_number), 0) + 1 AS value FROM patients');
  const insert = db.prepare(`
    INSERT INTO patients (id, first_name, last_name, birth_date, phone, patient_number)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const edit = db.prepare('UPDATE patients SET first_name = ?, last_name = ?, birth_date = ?, phone = ? WHERE id = ?');

  function search(query = '') {
    const term = fold(text(query, 'Ricerca', 160));
    return byQuery.all({ $term: term }).map(row => ({ ...row }));
  }

  function validate(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new TypeError('Inserisci i dati del paziente.');
    }
    const firstName = text(data.firstName, 'Nome', 60, { required: true });
    const lastName = text(data.lastName, 'Cognome', 60, { required: true });
    const birthDate = validateBirthDate(data.birthDate, clock.today());
    const phone = text(data.phone, 'Telefono', 40);
    return { firstName, lastName, birthDate, phone };
  }

  function create(data) {
    const { firstName, lastName, birthDate, phone } = validate(data);
    const id = randomUUID();
    const patientNumber = nextNumber.get().value;
    insert.run(id, firstName, lastName, birthDate, phone, patientNumber);
    return { id, patientNumber, firstName, lastName, birthDate, phone };
  }

  function get(id) {
    const row = byId.get(id);
    return row ? { ...row } : null;
  }

  return {
    search, create, get, validate, today: () => clock.today(),
    updateBase(id, { firstName, lastName, birthDate, phone }) {
      edit.run(firstName, lastName, birthDate, phone, id);
    },
  };
}
