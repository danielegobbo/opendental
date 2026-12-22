import { randomUUID } from 'node:crypto';

const nextStates = {
  draft: ['sent', 'cancelled'],
  sent: ['received', 'cancelled'],
  received: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

function description(value, max, optional = false) {
  if (value === undefined && optional) return '';
  const text = typeof value === 'string' ? value.trim() : null;
  if (text === null || (!optional && !text) || text.length > max || !text.isWellFormed() || /[\p{Cc}\p{Bidi_Control}]/u.test(text)) {
    throw new TypeError('Inserisci i dati del caso di laboratorio nei campi indicati.');
  }
  return text;
}

export function attachLaboratory(db, write) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinical_lab_cases (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL,
      lab TEXT NOT NULL,
      work TEXT NOT NULL,
      due_date TEXT,
      status TEXT NOT NULL CHECK (status IN ('draft', 'sent', 'received', 'completed', 'cancelled')),
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_lab_cases_patient ON clinical_lab_cases(patient_id);
    CREATE TABLE IF NOT EXISTS clinical_lab_events (
      sequence INTEGER PRIMARY KEY,
      case_id TEXT NOT NULL REFERENCES clinical_lab_cases(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      actor TEXT NOT NULL,
      note TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_lab_events_case ON clinical_lab_events(case_id);
  `);
  // Caso generato da un piano di cura (LabCase del desktop): collegamento facoltativo al piano.
  if (!db.prepare('PRAGMA table_info(clinical_lab_cases)').all().some(column => column.name === 'plan_id')) {
    write(() => db.exec('ALTER TABLE clinical_lab_cases ADD COLUMN plan_id TEXT'));
  }
  const select = db.prepare(`SELECT id, lab, work, due_date AS dueDate, appointment_id AS appointmentId, plan_id AS planId, status, version
    FROM clinical_lab_cases WHERE patient_id = ?
    ORDER BY status IN ('completed','cancelled'), due_date IS NULL, due_date, created_at DESC, id`);
  const selectOne = db.prepare('SELECT status, version FROM clinical_lab_cases WHERE patient_id = ? AND id = ?');
  // Caso più recente per l'appuntamento, esclusi gli annullati: il rowid distingue casi creati nello stesso istante.
  const selectLatestForAppointment = db.prepare(`SELECT status, due_date AS dueDate, lab, work
    FROM clinical_lab_cases WHERE appointment_id = ? AND status <> 'cancelled'
    ORDER BY created_at DESC, rowid DESC LIMIT 1`);
  const selectEvents = db.prepare(`SELECT status, occurred_at AS occurredAt, actor, note
    FROM clinical_lab_events WHERE case_id = ? ORDER BY sequence DESC`);
  const findVisit = db.prepare(`SELECT id FROM appointments
    WHERE patient_id = ? AND id = ? AND status = 'scheduled'`);
  const insert = db.prepare(`INSERT INTO clinical_lab_cases
    (id, patient_id, appointment_id, plan_id, lab, work, due_date, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?)`);
  let findPlan;
  const transition = db.prepare(`UPDATE clinical_lab_cases SET status = ?, version = version + 1
    WHERE patient_id = ? AND id = ?`);
  const event = db.prepare(`INSERT INTO clinical_lab_events(case_id, status, occurred_at, actor, note)
    VALUES (?, ?, ?, ?, ?)`);

  function add(patientId, body, actor) {
    const lab = description(body?.lab, 100);
    const work = description(body?.work, 300);
    const note = description(body?.note, 300, true);
    const dueDate = body?.dueDate || null;
    if (dueDate !== null && (typeof dueDate !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(dueDate)
      || new Date(dueDate + 'T12:00:00Z').toJSON()?.slice(0, 10) !== dueDate)) {
      throw new TypeError('Indica una scadenza del laboratorio valida.');
    }
    const appointmentId = body?.appointmentId || null;
    const planId = body?.planId || null;
    return write(() => {
      if (appointmentId !== null && (typeof appointmentId !== 'string' || !findVisit.get(patientId, appointmentId))) {
        throw new TypeError('Seleziona un appuntamento dello stesso paziente.');
      }
      if (planId !== null) {
        findPlan ??= db.prepare('SELECT 1 FROM treatment_plans WHERE patient_id = ? AND id = ? AND declined_at IS NULL');
        if (typeof planId !== 'string' || !findPlan.get(patientId, planId)) throw new TypeError('Seleziona un piano di cura attivo dello stesso paziente.');
      }
      const id = randomUUID();
      const at = new Date().toISOString();
      insert.run(id, patientId, appointmentId, planId, lab, work, dueDate, at);
      event.run(id, 'draft', at, actor, note);
      return id;
    });
  }

  function change(patientId, caseId, body, actor) {
    const { version, status } = body ?? {};
    if (!Number.isSafeInteger(version) || version < 1 || typeof status !== 'string' || !Object.hasOwn(nextStates, status)) {
      throw new TypeError('Seleziona uno stato valido per il caso di laboratorio.');
    }
    const note = description(body.note, 300, status !== 'cancelled');
    return write(() => {
      const current = selectOne.get(patientId, caseId);
      if (!current) return 'missing';
      if (version !== current.version || !nextStates[current.status].includes(status)) return 'stale';
      transition.run(status, patientId, caseId);
      event.run(caseId, status, new Date().toISOString(), actor, note);
      return 'updated';
    });
  }

  return {
    add, change,
    list: patientId => select.all(patientId).map(({ planId, ...row }) => ({ ...row, ...(planId !== null && { planId }), events: selectEvents.all(row.id) })),
    // Aggiunge a ogni appuntamento il caso collegato più recente non annullato; senza caso il campo lab resta assente.
    decorate: appointments => appointments.map(appointment => {
      const lab = selectLatestForAppointment.get(appointment.id);
      return lab ? { ...appointment, lab: { ...lab } } : appointment;
    }),
  };
}
