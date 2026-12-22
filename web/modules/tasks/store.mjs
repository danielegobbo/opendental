import { randomUUID } from 'node:crypto';

// Elenco attività dello studio (come le Task List del desktop): promemoria per lo staff, facoltativamente collegati
// a un paziente e a un appuntamento. Dall'Agenda: «Invia all'elenco attività» (E19) e «Attività collegate» (C06).
export class TaskError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'TaskError';
    this.status = status;
  }
}

const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function text(value, label, maximum, { required = false, multiline = false } = {}) {
  if (value !== undefined && value !== null && typeof value !== 'string') throw new TaskError(400, label + ': inserisci un testo valido.');
  const trimmed = (value ?? '').trim();
  const control = multiline ? /[\p{Cc}--[\n\r\t]]/v : /\p{Cc}/u;
  if (control.test(trimmed)) throw new TaskError(400, label + ': inserisci un testo valido.');
  if (required && !trimmed) throw new TaskError(400, label + ': campo obbligatorio.');
  if (trimmed.length > maximum) throw new TaskError(400, label + ': inserisci al massimo ' + maximum + ' caratteri.');
  return trimmed;
}

function dueDate(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !datePattern.test(value) || new Date(Date.parse(value + 'T00:00:00Z') || 0).toISOString().slice(0, 10) !== value
    || value < '2000-01-01' || value > '2099-12-31') {
    throw new TaskError(400, 'Indica una scadenza valida.');
  }
  return value;
}

export function attachTasks(db, write) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      due_date TEXT,
      patient_id TEXT REFERENCES patients(id),
      appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      done_by TEXT,
      done_at TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS tasks_open ON tasks (status, due_date);
    CREATE INDEX IF NOT EXISTS tasks_appointment ON tasks (appointment_id) WHERE appointment_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS tasks_patient ON tasks (patient_id) WHERE patient_id IS NOT NULL;
  `));
  if (!db.prepare('PRAGMA table_info(tasks)').all().some(column => column.name === 'document_id')) {
    write(() => db.exec('ALTER TABLE tasks ADD COLUMN document_id TEXT REFERENCES patient_documents(id) ON DELETE SET NULL'));
  }
  write(() => db.exec('CREATE INDEX IF NOT EXISTS tasks_document ON tasks (document_id) WHERE document_id IS NOT NULL'));
  const fields = `t.id, t.title, t.description, t.due_date AS dueDate, t.patient_id AS patientId, t.appointment_id AS appointmentId, t.document_id AS documentId,
    t.status, t.created_by AS createdBy, t.created_at AS createdAt, t.done_by AS doneBy, t.done_at AS doneAt, t.version,
    CASE WHEN p.id IS NULL THEN NULL ELSE p.first_name || ' ' || p.last_name END AS patientName,
    a.start_minute AS appointmentStart`;
  const from = 'FROM tasks AS t LEFT JOIN patients AS p ON p.id = t.patient_id LEFT JOIN appointments AS a ON a.id = t.appointment_id';
  const byId = db.prepare(`SELECT ${fields} ${from} WHERE t.id = ?`);
  const listRows = db.prepare(`SELECT ${fields} ${from}
    WHERE ($status IS NULL OR t.status = $status) AND ($patient IS NULL OR t.patient_id = $patient)
      AND ($appointment IS NULL OR t.appointment_id = $appointment) AND ($document IS NULL OR t.document_id = $document)
    ORDER BY t.status = 'done', t.due_date IS NULL, t.due_date, t.created_at DESC LIMIT 200`);
  const counts = db.prepare("SELECT COUNT(*) AS open, COALESCE(SUM(due_date IS NOT NULL AND due_date <= ?), 0) AS due FROM tasks WHERE status = 'open'");
  const appointmentPatient = db.prepare('SELECT patient_id AS patientId FROM appointments WHERE id = ?');
  const documentPatient = db.prepare('SELECT patient_id AS patientId FROM patient_documents WHERE id = ?');
  const patientExists = db.prepare('SELECT 1 FROM patients WHERE id = ?');
  const insert = db.prepare(`INSERT INTO tasks (id, title, description, due_date, patient_id, appointment_id, document_id, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update = db.prepare(`UPDATE tasks SET title = ?, description = ?, due_date = ?, status = ?, done_by = ?, done_at = ?,
    version = version + 1 WHERE id = ? AND version = ?`);
  const publicTask = row => row && { ...row };

  return {
    get: id => publicTask(byId.get(id)),
    list({ status = 'open', patientId = null, appointmentId = null, documentId = null } = {}) {
      if (status !== null && !['open', 'done'].includes(status)) throw new TaskError(400, 'Stato dell’attività non valido.');
      return listRows.all({ $status: status, $patient: patientId, $appointment: appointmentId, $document: documentId }).map(publicTask);
    },
    counts: today => ({ ...counts.get(today) }),
    create(body, actor) {
      if (!body || typeof body !== 'object') throw new TaskError(400, 'Inserisci i dati dell’attività.');
      const title = text(body.title, 'Titolo', 120, { required: true });
      const description = text(body.description, 'Descrizione', 1000, { multiline: true });
      const due = dueDate(body.dueDate);
      return write(() => {
        let { patientId = null, appointmentId = null, documentId = null } = body;
        if (appointmentId !== null) {
          const visit = typeof appointmentId === 'string' ? appointmentPatient.get(appointmentId) : undefined;
          if (!visit) throw new TaskError(404, 'Appuntamento non trovato.');
          if (patientId !== null && patientId !== visit.patientId) throw new TaskError(400, 'L’appuntamento è di un altro paziente.');
          patientId = visit.patientId;
        }
        if (documentId !== null) {
          const document = typeof documentId === 'string' ? documentPatient.get(documentId) : undefined;
          if (!document) throw new TaskError(404, 'Allegato non trovato.');
          if (patientId !== null && patientId !== document.patientId) throw new TaskError(400, 'L’allegato è di un altro paziente.');
          patientId = document.patientId;
        }
        if (patientId !== null && (typeof patientId !== 'string' || !patientExists.get(patientId))) {
          throw new TaskError(404, 'Paziente non trovato.');
        }
        const id = randomUUID();
        insert.run(id, title, description, due, patientId, appointmentId, documentId, actor, new Date().toISOString());
        return publicTask(byId.get(id));
      });
    },
    // Modifica di testo e scadenza, oppure stato: «done» chiude l'attività con autore e data, «open» la riapre.
    update(id, body, actor) {
      if (!body || typeof body !== 'object' || !Number.isSafeInteger(body.version)) throw new TaskError(400, 'Dati dell’attività non validi.');
      return write(() => {
        const current = byId.get(id);
        if (!current) throw new TaskError(404, 'Attività non trovata.');
        const status = body.status ?? current.status;
        if (!['open', 'done'].includes(status)) throw new TaskError(400, 'Stato dell’attività non valido.');
        const title = body.title === undefined ? current.title : text(body.title, 'Titolo', 120, { required: true });
        const description = body.description === undefined ? current.description : text(body.description, 'Descrizione', 1000, { multiline: true });
        const due = body.dueDate === undefined ? current.dueDate : dueDate(body.dueDate);
        const closing = status === 'done' && current.status !== 'done';
        const doneBy = status === 'done' ? (closing ? actor : current.doneBy) : null;
        const doneAt = status === 'done' ? (closing ? new Date().toISOString() : current.doneAt) : null;
        if (!update.run(title, description, due, status, doneBy, doneAt, id, body.version).changes) {
          throw new TaskError(409, 'L’attività è cambiata. Aggiorna l’elenco e riprova.');
        }
        return publicTask(byId.get(id));
      });
    },
  };
}
