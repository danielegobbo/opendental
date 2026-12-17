import { randomUUID } from 'node:crypto';

// Note del paziente in agenda (E01, «PtNote» del desktop): un promemoria legato al paziente in una poltrona e
// un orario. Non è una visita: non occupa la poltrona, non entra nei conflitti né nei posti liberi.
// Si segna come fatta (e si riapre) e si toglie; ogni modifica usa la versione letta.
export class PatientNoteError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'PatientNoteError';
    this.status = status;
  }
}

const textOk = text => typeof text === 'string' && text.trim().length >= 1 && text.trim().length <= 500
  && !/[\u0000-\u0009\u000B-\u001F\u007F]/u.test(text);

export function attachPatientNotes(db, write) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agenda_patient_notes (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      operatory_id TEXT NOT NULL,
      start_minute INTEGER NOT NULL,
      duration INTEGER NOT NULL CHECK (duration BETWEEN 5 AND 540 AND duration % 5 = 0),
      text TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      done_by TEXT,
      done_at TEXT,
      removed_at TEXT,
      version INTEGER NOT NULL CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS agenda_patient_notes_time ON agenda_patient_notes(start_minute);
  `);
  const columns = `note.id, note.patient_id AS patientId, patient.first_name || ' ' || patient.last_name AS patientName,
    note.operatory_id AS operatoryId, note.start_minute AS startMinute, note.duration, note.text, note.created_by AS createdBy,
    note.created_at AS createdAt, note.done_by AS doneBy, note.done_at AS doneAt, note.version`;
  const from = 'FROM agenda_patient_notes note JOIN patients patient ON patient.id = note.patient_id';
  const byId = db.prepare(`SELECT ${columns} ${from} WHERE note.id = ? AND note.removed_at IS NULL`);
  const between = db.prepare(`SELECT ${columns} ${from}
    WHERE note.removed_at IS NULL AND note.start_minute < ? AND note.start_minute + note.duration > ?
    ORDER BY note.start_minute, note.operatory_id, note.id`);
  const insert = db.prepare(`INSERT INTO agenda_patient_notes
    (id, patient_id, operatory_id, start_minute, duration, text, created_by, created_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`);
  const update = db.prepare(`UPDATE agenda_patient_notes SET text = ?, done_by = ?, done_at = ?, removed_at = ?, version = version + 1
    WHERE id = ? AND version = ? AND removed_at IS NULL`);

  const clean = row => {
    if (!row) return null;
    const { doneBy, doneAt, ...rest } = row;
    return { ...rest, ...(doneAt !== null && { doneBy, doneAt }) };
  };
  const get = id => clean(byId.get(id));
  const list = (startMinute, endMinute) => between.all(endMinute, startMinute).map(clean);

  function create({ patientId, operatoryId, startMinute, duration, text }, actor) {
    if (!Number.isSafeInteger(duration) || duration < 5 || duration > 540 || duration % 5 !== 0) {
      throw new PatientNoteError(400, 'Inserisci una durata valida, da 5 a 540 minuti.');
    }
    if (!textOk(text)) throw new PatientNoteError(400, 'Scrivi la nota del paziente: fino a 500 caratteri.');
    return write(() => {
      const id = randomUUID();
      insert.run(id, patientId, operatoryId, startMinute, duration, text.trim(), actor, new Date().toISOString());
      return get(id);
    });
  }

  function change(id, { version, text, done, removed }, actor) {
    return write(() => {
      const current = byId.get(id);
      if (!current) throw new PatientNoteError(404, 'Nota del paziente non trovata.');
      if (text !== undefined && !textOk(text)) throw new PatientNoteError(400, 'Scrivi la nota del paziente: fino a 500 caratteri.');
      if (done !== undefined && typeof done !== 'boolean') throw new PatientNoteError(400, 'Stato della nota non valido.');
      const finished = done === undefined ? current.doneAt !== null : done;
      const keepDone = finished && current.doneAt !== null;
      const now = new Date().toISOString();
      const result = update.run(text === undefined ? current.text : text.trim(), finished ? (keepDone ? current.doneBy : actor) : null,
        finished ? (keepDone ? current.doneAt : now) : null, removed === true ? now : null, id, version);
      if (result.changes !== 1) throw new PatientNoteError(409, 'La nota è stata modificata da un altro utente: aggiorna l’agenda.');
      return removed === true ? { id, removed: true } : get(id);
    });
  }

  return { get, list, create, change };
}
