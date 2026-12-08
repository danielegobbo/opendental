import { randomUUID } from 'node:crypto';
import { AvailabilityError } from './availability.mjs';

export function attachWaitlist(db, write) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agenda_waitlist (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      appointment_id TEXT NOT NULL UNIQUE REFERENCES appointments(id) ON DELETE CASCADE,
      provider_id TEXT REFERENCES agenda_providers(id),
      duration INTEGER NOT NULL,
      from_minute INTEGER NOT NULL,
      to_minute INTEGER NOT NULL
    ) STRICT;
  `);
  const active = `SELECT w.id, w.patient_id AS patientId, w.provider_id AS providerId, w.duration,
    w.appointment_id AS appointmentId, w.from_minute AS fromMinute, min(w.to_minute, a.start_minute) AS toMinute,
    a.version, a.start_minute AS startMinute, a.operatory_id AS operatoryId,
    p.first_name AS firstName, p.last_name AS lastName
    FROM agenda_waitlist w JOIN patients p ON p.id = w.patient_id
    JOIN appointments a ON a.id = w.appointment_id
    WHERE a.status = 'scheduled' AND a.completed_at IS NULL`;
  const rows = db.prepare(active + ' AND min(w.to_minute, a.start_minute) > ? ORDER BY w.rowid LIMIT 100');
  const matches = db.prepare(active + ` AND w.from_minute + w.duration <= ? AND min(w.to_minute, a.start_minute) >= ? + w.duration
    ORDER BY w.rowid LIMIT 100`);
  const updateTerms = db.prepare('UPDATE agenda_waitlist SET provider_id = ?, duration = ? WHERE appointment_id = ?');
  const byId = db.prepare(`SELECT appointment_id AS appointmentId, patient_id AS patientId, provider_id AS providerId, duration,
    from_minute AS fromMinute, to_minute AS toMinute FROM agenda_waitlist WHERE id = ?`);
  const insert = db.prepare('INSERT INTO agenda_waitlist VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(appointment_id) DO NOTHING');
  const visit = db.prepare(`SELECT patient_id AS patientId, provider_id AS providerId, start_minute AS startMinute,
    length(pattern) * 5 AS duration FROM appointments
    WHERE id = ? AND status = 'scheduled' AND completed_at IS NULL AND patient_id IS NOT NULL`);
  const remove = db.prepare('DELETE FROM agenda_waitlist WHERE id = ?');

  return {
    list: now => rows.all(now),
    matchesFor: (start, end) => matches.all(end, start),
    sync: (appointmentId, providerId, duration) => updateTerms.run(providerId, duration, appointmentId),
    add({ appointmentId, from, to, now }) {
      return write(() => {
        const appointment = visit.get(appointmentId);
        if (!appointment || Math.max(from, now) + appointment.duration > Math.min(to, appointment.startMinute)) {
          throw new AvailabilityError(400, 'Scegli un intervallo precedente alla visita.');
        }
        const id = randomUUID();
        const { patientId, providerId, duration } = appointment;
        if (!insert.run(id, patientId, appointmentId, providerId, duration, from, to).changes) {
          throw new AvailabilityError(409, 'La visita è già nella lista d’attesa.');
        }
        return id;
      });
    },
    remove(id) {
      return write(() => {
        if (!remove.run(id).changes) throw new AvailabilityError(404, 'Richiesta non trovata.');
      });
    },
    fulfill(id, { id: appointmentId, patientId, providerId, pattern, startMinute }, originalStart) {
      const entry = byId.get(id);
      if (!entry || entry.appointmentId !== appointmentId || entry.patientId !== patientId
        || (entry.providerId && entry.providerId !== providerId)
        || entry.duration !== pattern.length * 5 || startMinute < entry.fromMinute
        || startMinute + entry.duration > Math.min(entry.toMinute, originalStart)) {
        throw new AvailabilityError(409, 'L’appuntamento non corrisponde alla richiesta in lista.');
      }
      remove.run(id);
    },
  };
}
