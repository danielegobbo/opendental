// Stati storici; gli stati configurabili sono nelle Definizioni dello studio (categoria confirmation-status).
export const confirmationStatuses = ['pending', 'confirmed', 'no-answer'];

const eventsTable = name => `
    CREATE TABLE IF NOT EXISTS ${name} (
      id INTEGER PRIMARY KEY,
      appointment_id TEXT NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (length(status) BETWEEN 1 AND 40),
      source TEXT NOT NULL CHECK (source IN ('manual', 'rescheduled')),
      actor TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    ) STRICT;`;

export function attachConfirmations(db, { write, getAppointment }) {
  // Migrazione: la tabella nata con i tre stati fissi viene ricreata senza il vincolo, conservando gli eventi.
  const existing = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'appointment_confirmation_events'").get();
  if (existing?.sql.includes("CHECK (status IN")) {
    write(() => db.exec(`${eventsTable('appointment_confirmation_events_new')}
      INSERT INTO appointment_confirmation_events_new SELECT id, appointment_id, status, source, actor, actor_name, occurred_at
        FROM appointment_confirmation_events;
      DROP TABLE appointment_confirmation_events;
      ALTER TABLE appointment_confirmation_events_new RENAME TO appointment_confirmation_events;`));
  }
  db.exec(`${eventsTable('appointment_confirmation_events')}
    CREATE INDEX IF NOT EXISTS appointment_confirmation_history ON appointment_confirmation_events(appointment_id, id DESC);
  `);
  let definitionQuery;
  // Stato valido per una nuova conferma: voce attiva delle Definizioni; senza Definizioni gli stati storici.
  const isStatus = (status, { includeInactive = false } = {}) => {
    if (typeof status !== 'string') return false;
    definitionQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_definitions'").get()
      ? db.prepare("SELECT active FROM studio_definitions WHERE category = 'confirmation-status' AND id = ?") : false;
    if (!definitionQuery) return confirmationStatuses.includes(status);
    const row = definitionQuery.get(status);
    return Boolean(row) && (includeInactive || row.active === 1);
  };

  const latest = db.prepare(`
    SELECT status FROM appointment_confirmation_events WHERE appointment_id = ? ORDER BY id DESC LIMIT 1
  `);
  const history = db.prepare(`
    SELECT status, source, actor, actor_name AS actorName, occurred_at AS occurredAt
    FROM appointment_confirmation_events WHERE appointment_id = ? ORDER BY id DESC
  `);
  const record = db.prepare(`
    INSERT INTO appointment_confirmation_events (appointment_id, status, source, actor, actor_name, occurred_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const touch = db.prepare('UPDATE appointments SET version = version + 1 WHERE id = ?');
  const byPeriod = db.prepare(`
    SELECT id, patient_name AS patientName, operatory_id AS operatoryId, start_minute AS startMinute, version,
      COALESCE((SELECT event.status FROM appointment_confirmation_events AS event
        WHERE event.appointment_id = visit.id ORDER BY event.id DESC LIMIT 1), 'pending') AS confirmationStatus
    FROM appointments AS visit
    WHERE visit.status = 'scheduled' AND visit.completed_at IS NULL
      AND start_minute >= ? AND start_minute < ? AND (? IS NULL OR operatory_id = ?)
    ORDER BY start_minute, operatory_id, id
  `);

  const statusOf = id => latest.get(id)?.status ?? 'pending';

  function recordEvent(id, status, source, actor) {
    record.run(id, status, source, actor?.sub ?? 'demo', actor?.name ?? 'Demo locale', new Date().toISOString());
  }

  function detail(id) {
    const appointment = getAppointment(id);
    if (!appointment) return { missing: true };
    const events = history.all(id).map(row => ({ ...row }));
    return { appointment: { ...appointment, confirmationStatus: events[0]?.status ?? 'pending' }, events };
  }

  function update(id, version, status, actor) {
    return write(() => {
      const appointment = getAppointment(id);
      if (!appointment) return { missing: true };
      if (appointment.version !== version) return { stale: true };
      if (appointment.status === 'broken') return { broken: true };
      if (appointment.status === 'completed') return { completed: true };
      recordEvent(id, status, 'manual', actor);
      touch.run(id);
      return detail(id);
    });
  }

  return {
    detail, update, statusOf, isStatus,
    // Conferma del paziente dal link del promemoria o con una risposta (attore patient-message).
    confirmFromReminder(id, actor = { sub: 'patient-reminder', name: 'Conferma da SMS' }) {
      if (statusOf(id) === 'confirmed') return;
      recordEvent(id, 'confirmed', 'manual', actor);
      touch.run(id);
    },
    // Called inside the same transaction that changes the visit time.
    resetAfterMove(id, actor) {
      if (statusOf(id) !== 'pending') recordEvent(id, 'pending', 'rescheduled', actor);
    },
    decorate(appointments) {
      return appointments.map(appointment => appointment.status === 'scheduled'
        ? { ...appointment, confirmationStatus: statusOf(appointment.id) } : appointment);
    },
    list(from, to, { operatoryId = null, status = null } = {}) {
      const rows = byPeriod.all(from, to, operatoryId, operatoryId);
      return status ? rows.filter(row => row.confirmationStatus === status) : rows;
    },
  };
}
