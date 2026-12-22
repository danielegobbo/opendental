import { ClinicalProcedureError, clinicalText } from './store.mjs';

const empty = { treatmentNote: '', premedication: false, premedicationNote: '', version: 0 };

/**
 * Nota di trattamento permanente e premedicazione del paziente (Treatment Notes e Premedicate del desktop).
 * Una riga per salvataggio: vale l'ultima e le precedenti restano come storico. La versione è il numero della riga.
 */
export function attachCareNotes(db, { write }) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS clinical_care_notes (
      sequence INTEGER PRIMARY KEY,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      treatment_note TEXT NOT NULL,
      premedication INTEGER NOT NULL CHECK (premedication IN (0, 1)),
      premedication_note TEXT NOT NULL,
      author TEXT NOT NULL,
      recorded_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_care_notes_patient ON clinical_care_notes (patient_id, sequence);
  `));
  const read = db.prepare(`SELECT sequence AS version, treatment_note AS treatmentNote, premedication, premedication_note AS premedicationNote,
    author, recorded_at AS recordedAt FROM clinical_care_notes WHERE patient_id = ? ORDER BY sequence DESC`);
  const insert = db.prepare(`INSERT INTO clinical_care_notes (patient_id, treatment_note, premedication, premedication_note, author, recorded_at)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const store = (patientId, { treatmentNote, premedication, premedicationNote }, actor) => insert.run(patientId, treatmentNote,
    Number(premedication), premedicationNote, actor?.name ?? 'Demo locale', new Date().toISOString());

  function get(patientId) {
    const [current, ...history] = read.all(patientId).map(row => ({ ...row, premedication: row.premedication === 1 }));
    return current ? { ...current, ...(history.length && { history }) } : { ...empty };
  }

  function save(patientId, body, actor) {
    const next = { treatmentNote: clinicalText(body?.treatmentNote, 'Nota di trattamento', 2000), premedication: body.premedication,
      premedicationNote: clinicalText(body.premedicationNote ?? '', 'Nota sulla premedicazione', 300) };
    if (typeof next.premedication !== 'boolean') throw new TypeError('Indica se il paziente richiede la premedicazione.');
    if (!next.premedication && next.premedicationNote) throw new TypeError('Segna la premedicazione prima di scriverne la nota.');
    write(() => {
      const current = get(patientId);
      if (body.version !== current.version) {
        throw new ClinicalProcedureError(409, 'La nota di trattamento è cambiata. Ricaricala prima di salvare.');
      }
      if (Object.keys(next).some(key => next[key] !== current[key])) store(patientId, next, actor);
    });
    return get(patientId);
  }

  // Unione di due schede: la premedicazione segnata in una delle due resta, e i testi diversi si conservano entrambi.
  function mergeWithin(sourceId, targetId, actor) {
    const from = get(sourceId);
    const into = get(targetId);
    if (!from.version || !into.version) return;
    const join = (a, b) => !b || a.includes(b) ? a : a ? a + '\n' + b : b;
    store(targetId, { treatmentNote: join(into.treatmentNote, from.treatmentNote), premedication: into.premedication || from.premedication,
      premedicationNote: join(into.premedicationNote, from.premedicationNote) }, actor);
  }

  return { get, save, mergeWithin };
}
