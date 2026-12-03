import { randomUUID } from 'node:crypto';

const terminalStatuses = new Set(['completed', 'cancelled']);
const channels = new Set(['phone', 'email', 'sms', 'in-person', 'other']);
const outcomes = new Set(['reached', 'no-response', 'message-left', 'other']);

function requireBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new TypeError('Inserisci i dati del richiamo o della comunicazione.');
  }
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

function requireTitle(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title || title.length > 120 || /[\u0000-\u001f\u007f]/.test(title)) {
    throw new TypeError('Inserisci un titolo del richiamo di massimo 120 caratteri.');
  }
  return title;
}

function communicationNote(value = '') {
  if (typeof value !== 'string' || value.trim().length > 1000
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    throw new TypeError('Inserisci una nota della comunicazione di massimo 1000 caratteri.');
  }
  return value.trim();
}

export function attachRecallStore(db) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS patient_recalls (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      title TEXT NOT NULL,
      due_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'cancelled')),
      version INTEGER NOT NULL CHECK (version > 0),
      created_at TEXT NOT NULL,
      UNIQUE (patient_id, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_recalls_queue ON patient_recalls (status, due_date, created_at);
    CREATE TABLE IF NOT EXISTS patient_communications (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      recall_id TEXT,
      channel TEXT NOT NULL CHECK (channel IN ('phone', 'email', 'sms', 'in-person', 'other')),
      outcome TEXT NOT NULL CHECK (outcome IN ('reached', 'no-response', 'message-left', 'other')),
      note TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (patient_id, recall_id) REFERENCES patient_recalls(patient_id, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_communications_patient ON patient_communications (patient_id, created_at);
  `);

  const recallColumns = `recall.id, recall.patient_id AS patientId, recall.title, recall.due_date AS dueDate,
    recall.status, recall.version, recall.created_at AS createdAt`;
  const readRecalls = db.prepare(`
    SELECT ${recallColumns} FROM patient_recalls AS recall WHERE recall.patient_id = ?
    ORDER BY recall.due_date, recall.created_at, recall.id
  `);
  const readQueue = db.prepare(`
    SELECT ${recallColumns}, patient.first_name AS firstName, patient.last_name AS lastName
    FROM patient_recalls AS recall JOIN patients AS patient ON patient.id = recall.patient_id
    WHERE recall.status = 'pending' AND recall.due_date <= ?
    ORDER BY recall.due_date, recall.created_at, recall.id
  `);
  const readCommunications = db.prepare(`
    SELECT id, patient_id AS patientId, recall_id AS recallId, channel, outcome, note, created_at AS createdAt
    FROM patient_communications WHERE patient_id = ? ORDER BY created_at DESC, rowid DESC
  `);
  const findRecall = db.prepare('SELECT 1 FROM patient_recalls WHERE patient_id = ? AND id = ?');
  const insertRecall = db.prepare(`
    INSERT INTO patient_recalls (id, patient_id, title, due_date, status, version, created_at)
    VALUES (?, ?, ?, ?, 'pending', 1, ?)
  `);
  const updateRecall = db.prepare(`
    UPDATE patient_recalls SET status = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND status = 'pending' AND version = ?
  `);
  const insertCommunication = db.prepare(`
    INSERT INTO patient_communications (id, patient_id, recall_id, channel, outcome, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  function get(patientId) {
    db.exec('SAVEPOINT read_patient_recalls');
    try {
      return {
        recalls: readRecalls.all(patientId).map(row => ({ ...row })),
        communications: readCommunications.all(patientId).map(row => ({ ...row })),
      };
    } finally {
      db.exec('RELEASE read_patient_recalls');
    }
  }

  function queue(throughDate) {
    requireDate(throughDate);
    return readQueue.all(throughDate).map(row => ({ ...row }));
  }

  function addRecall(patientId, body) {
    requireBody(body);
    const title = requireTitle(body.title);
    const { dueDate } = body;
    requireDate(dueDate);
    const entry = {
      id: randomUUID(), patientId, title, dueDate, status: 'pending', version: 1, createdAt: new Date().toISOString(),
    };
    insertRecall.run(entry.id, patientId, title, dueDate, entry.createdAt);
    return entry;
  }

  function transitionRecall(patientId, recallId, body) {
    requireBody(body);
    const { status, version } = body;
    if (!terminalStatuses.has(status)) throw new TypeError('Scegli una chiusura del richiamo valida.');
    if (!Number.isSafeInteger(version) || version < 1) {
      throw new TypeError('Ricarica il richiamo. La versione non è valida.');
    }
    if (updateRecall.run(status, patientId, recallId, version).changes === 1) return 'updated';
    return findRecall.get(patientId, recallId) ? 'stale' : 'missing';
  }

  function addCommunication(patientId, body) {
    requireBody(body);
    const { channel, outcome, recallId = null } = body;
    if (!channels.has(channel)) throw new TypeError('Scegli un canale di comunicazione valido.');
    if (!outcomes.has(outcome)) throw new TypeError('Scegli un esito della comunicazione valido.');
    const note = communicationNote(body.note);
    if (recallId !== null && (typeof recallId !== 'string' || !findRecall.get(patientId, recallId))) {
      throw new TypeError('Il richiamo selezionato non è disponibile per questo paziente.');
    }
    const entry = { id: randomUUID(), patientId, recallId, channel, outcome, note, createdAt: new Date().toISOString() };
    insertCommunication.run(entry.id, patientId, recallId, channel, outcome, note, entry.createdAt);
    return entry;
  }

  return { get, queue, addRecall, transitionRecall, addCommunication };
}
