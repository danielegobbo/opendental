import { randomUUID } from 'node:crypto';

const toothPattern = /^(?:[1-4][1-8]|[5-8][1-5])$/;
const toothStatuses = new Set(['present', 'missing', 'observed', 'unrecorded']);
const procedureCodes = new Set(['DEMO-VISITA', 'DEMO-IGIENE', 'DEMO-RESTAURO']);

function clinicalText(value, label, maxLength) {
  if (typeof value !== 'string') throw new TypeError(`${label}: inserisci un testo valido.`);
  const trimmed = value.trim();
  if (trimmed.length > maxLength || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) {
    throw new TypeError(`${label}: inserisci al massimo ${maxLength} caratteri senza caratteri di controllo.`);
  }
  return trimmed;
}

function requireTooth(tooth) {
  if (typeof tooth !== 'string' || !toothPattern.test(tooth)) {
    throw new TypeError('Seleziona un dente con numerazione FDI valida.');
  }
}

function requireProcedureDate(date) {
  if (typeof date !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new TypeError('Inserisci una data di procedura valida.');
  }
  const timestamp = Date.parse(date + 'T00:00:00.000Z');
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date
    || date > new Date().toISOString().slice(0, 10)) {
    throw new TypeError('Inserisci una data di procedura valida e non futura.');
  }
}

export function attachClinicalStore(db) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS clinical_profiles (
      patient_id TEXT PRIMARY KEY NOT NULL REFERENCES patients(id),
      medical_history TEXT NOT NULL,
      allergies TEXT NOT NULL,
      version INTEGER NOT NULL CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS clinical_notes (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_notes_patient ON clinical_notes (patient_id, created_at);
    CREATE TABLE IF NOT EXISTS clinical_teeth (
      patient_id TEXT NOT NULL REFERENCES patients(id),
      tooth TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('present', 'missing', 'observed')),
      PRIMARY KEY (patient_id, tooth)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS clinical_procedures (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      code TEXT NOT NULL,
      tooth TEXT NOT NULL,
      date TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_procedures_patient ON clinical_procedures (patient_id, date, created_at);
  `);

  const readProfile = db.prepare(`
    SELECT medical_history AS medicalHistory, allergies, version
    FROM clinical_profiles WHERE patient_id = ?
  `);
  const readNotes = db.prepare(`
    SELECT id, text, created_at AS createdAt
    FROM clinical_notes WHERE patient_id = ? ORDER BY created_at DESC, rowid DESC
  `);
  const readTeeth = db.prepare('SELECT tooth, status FROM clinical_teeth WHERE patient_id = ? ORDER BY tooth');
  const readProcedures = db.prepare(`
    SELECT id, code, tooth, date, note, created_at AS createdAt
    FROM clinical_procedures WHERE patient_id = ? ORDER BY date DESC, created_at DESC, rowid DESC
  `);
  const createProfile = db.prepare(`
    INSERT INTO clinical_profiles (patient_id, medical_history, allergies, version)
    VALUES (?, ?, ?, 1)
    ON CONFLICT(patient_id) DO NOTHING
  `);
  const editProfile = db.prepare(`
    UPDATE clinical_profiles SET medical_history = ?, allergies = ?, version = version + 1
    WHERE patient_id = ? AND version = ?
  `);
  const insertNote = db.prepare('INSERT INTO clinical_notes (id, patient_id, text, created_at) VALUES (?, ?, ?, ?)');
  const upsertTooth = db.prepare(`
    INSERT INTO clinical_teeth (patient_id, tooth, status) VALUES (?, ?, ?)
    ON CONFLICT(patient_id, tooth) DO UPDATE SET status = excluded.status
  `);
  const clearTooth = db.prepare('DELETE FROM clinical_teeth WHERE patient_id = ? AND tooth = ?');
  const insertProcedure = db.prepare(`
    INSERT INTO clinical_procedures (id, patient_id, code, tooth, date, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  function get(patientId) {
    // Keep the four queries on one read snapshot, including across SQLite connections.
    db.exec('SAVEPOINT read_clinical_chart');
    try {
      const profile = readProfile.get(patientId) ?? { medicalHistory: '', allergies: '', version: 0 };
      return {
        profile: { ...profile },
        notes: readNotes.all(patientId).map(row => ({ ...row })),
        teeth: readTeeth.all(patientId).map(row => ({ ...row })),
        procedures: readProcedures.all(patientId).map(row => ({ ...row })),
      };
    } finally {
      db.exec('RELEASE read_clinical_chart');
    }
  }

  function updateProfile(patientId, { medicalHistory, allergies, version }) {
    const historyText = clinicalText(medicalHistory, 'Anamnesi', 1500);
    const allergyText = clinicalText(allergies, 'Allergie', 1000);
    if (!Number.isSafeInteger(version) || version < 0 || version >= Number.MAX_SAFE_INTEGER) {
      throw new TypeError('Aggiorna la scheda. La versione dell’anamnesi non è valida.');
    }
    const result = version === 0
      ? createProfile.run(patientId, historyText, allergyText)
      : editProfile.run(historyText, allergyText, patientId, version);
    return result.changes === 1;
  }

  function addNote(patientId, { text }) {
    const entry = {
      id: randomUUID(),
      text: clinicalText(text, 'Nota clinica', 2000),
      createdAt: new Date().toISOString(),
    };
    if (!entry.text) throw new TypeError('Inserisci il testo della nota clinica.');
    insertNote.run(entry.id, patientId, entry.text, entry.createdAt);
    return entry;
  }

  function setTooth(patientId, { tooth, status }) {
    requireTooth(tooth);
    if (!toothStatuses.has(status)) throw new TypeError('Scegli uno stato del dente valido.');
    if (status === 'unrecorded') {
      clearTooth.run(patientId, tooth);
    } else {
      upsertTooth.run(patientId, tooth, status);
    }
    return { tooth, status };
  }

  function addProcedure(patientId, { code, tooth = '', date, note = '' }) {
    if (!procedureCodes.has(code)) throw new TypeError('Seleziona una procedura dimostrativa valida.');
    if (tooth !== '') requireTooth(tooth);
    requireProcedureDate(date);
    const entry = {
      id: randomUUID(), code, tooth, date,
      note: clinicalText(note, 'Nota procedura', 1000),
      createdAt: new Date().toISOString(),
    };
    insertProcedure.run(entry.id, patientId, code, tooth, date, entry.note, entry.createdAt);
    return entry;
  }

  return { get, updateProfile, addNote, setTooth, addProcedure };
}
