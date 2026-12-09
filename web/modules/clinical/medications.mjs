import { studioClock } from '../studio/clock.mjs';
import { randomUUID } from 'node:crypto';

// Farmaci in uso del paziente: nome, dose e frequenza, data di inizio e sospensione motivata.
function text(value, label, maximum, required) {
  const result = typeof value === 'string' ? value.trim() : '';
  if ((required && !result) || result.length > maximum || /[\u0000-\u001f\u007f]/.test(result)) {
    throw new TypeError(`${label}: inserisci un testo di massimo ${maximum} caratteri.`);
  }
  return result;
}

function requireDate(date, today, label) {
  if (typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date)
    || new Date(Date.parse(date + 'T00:00:00Z')).toISOString().slice(0, 10) !== date
    || date > today) {
    throw new TypeError(`${label}: inserisci una data valida e non futura.`);
  }
  return date;
}

export function attachMedicationStore(db) {
  const clock = studioClock(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinical_medications (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      name TEXT NOT NULL,
      dosage TEXT NOT NULL DEFAULT '',
      started_on TEXT,
      note TEXT NOT NULL DEFAULT '',
      stopped_on TEXT,
      stop_reason TEXT NOT NULL DEFAULT '',
      author TEXT NOT NULL,
      created_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_medications_patient ON clinical_medications (patient_id, stopped_on);
  `);
  const read = db.prepare(`SELECT id, name, dosage, started_on AS startedOn, note, stopped_on AS stoppedOn, stop_reason AS stopReason,
    author, created_at AS createdAt, version
    FROM clinical_medications WHERE patient_id = ? ORDER BY stopped_on IS NOT NULL, name COLLATE NOCASE, created_at`);
  const insert = db.prepare(`INSERT INTO clinical_medications (id, patient_id, name, dosage, started_on, note, author, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const stop = db.prepare(`UPDATE clinical_medications SET stopped_on = ?, stop_reason = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ? AND stopped_on IS NULL`);
  const resume = db.prepare(`UPDATE clinical_medications SET stopped_on = NULL, stop_reason = '', version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ? AND stopped_on IS NOT NULL`);
  const exists = db.prepare('SELECT 1 FROM clinical_medications WHERE patient_id = ? AND id = ?');
  const activeCount = db.prepare('SELECT COUNT(*) AS count FROM clinical_medications WHERE patient_id = ? AND stopped_on IS NULL');

  const publicRow = ({ startedOn, stoppedOn, stopReason, ...row }) => ({
    ...row, status: stoppedOn === null ? 'active' : 'stopped',
    ...(startedOn !== null && { startedOn }), ...(stoppedOn !== null && { stoppedOn }), ...(stopReason && { stopReason }),
  });

  return {
    list: patientId => read.all(patientId).map(publicRow),
    // Nomi dei farmaci in uso, per i controlli e i riepiloghi.
    active: patientId => read.all(patientId).filter(row => row.stoppedOn === null).map(row => row.name),
    add(patientId, body, actor) {
      if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati del farmaco.');
      const name = text(body.name, 'Farmaco', 120, true);
      const dosage = text(body.dosage ?? '', 'Dose e frequenza', 160, false);
      const note = text(body.note ?? '', 'Nota', 500, false);
      const startedOn = body.startedOn ? requireDate(body.startedOn, clock.today(), 'Inizio') : null;
      if (activeCount.get(patientId).count >= 50) throw new TypeError('Massimo 50 farmaci in uso per paziente.');
      const id = randomUUID();
      insert.run(id, patientId, name, dosage, startedOn, note, actor, new Date().toISOString());
      return id;
    },
    // Sospende un farmaco in uso con data e motivo, oppure lo riprende.
    setStatus(patientId, id, body) {
      if (!body || !['stop', 'resume'].includes(body.action)) throw new TypeError('Operazione sul farmaco non valida.');
      if (!Number.isSafeInteger(body.version) || body.version < 1) throw new TypeError('Versione del farmaco non valida.');
      const changes = body.action === 'stop'
        ? stop.run(requireDate(body.date ?? clock.today(), clock.today(), 'Sospensione'), text(body.reason ?? '', 'Motivo', 200, false),
          patientId, id, body.version).changes
        : resume.run(patientId, id, body.version).changes;
      if (changes) return 'updated';
      return exists.get(patientId, id) ? 'stale' : 'missing';
    },
  };
}
