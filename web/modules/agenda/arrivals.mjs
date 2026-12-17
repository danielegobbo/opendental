import { AvailabilityError } from './availability.mjs';

export function attachArrivals(db, { write, getAppointment, recordChange = null }) {
  // Migrazione nella transazione di scrittura: due connessioni che aprono lo stesso archivio non aggiungono due volte la colonna.
  write(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS agenda_arrivals (
        appointment_id TEXT PRIMARY KEY NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
        arrived_at TEXT NOT NULL,
        seated_at TEXT
      ) STRICT;
    `);
    // Uscita dalla sala: registrata dopo l'accomodamento, toglie il paziente dall'elenco della sala d'attesa.
    if (!db.prepare('PRAGMA table_info(agenda_arrivals)').all().some(column => column.name === 'left_at')) {
      db.exec('ALTER TABLE agenda_arrivals ADD COLUMN left_at TEXT');
    }
  });
  const current = db.prepare('SELECT arrived_at AS arrivedAt, seated_at AS seatedAt, left_at AS leftAt FROM agenda_arrivals WHERE appointment_id = ?');
  const arrive = db.prepare('INSERT INTO agenda_arrivals (appointment_id, arrived_at) VALUES (?, ?)');
  const seat = db.prepare('UPDATE agenda_arrivals SET seated_at = ?, left_at = NULL WHERE appointment_id = ?');
  const leave = db.prepare('UPDATE agenda_arrivals SET left_at = ? WHERE appointment_id = ?');
  const remove = db.prepare('DELETE FROM agenda_arrivals WHERE appointment_id = ?');
  const touch = db.prepare('UPDATE appointments SET version = version + 1 WHERE id = ?');
  const queue = db.prepare(`
    SELECT a.id, a.patient_name AS patientName, a.operatory_id AS operatoryId, a.provider_id AS providerId,
      a.start_minute AS startMinute, a.version, q.arrived_at AS arrivedAt, q.seated_at AS seatedAt
    FROM agenda_arrivals q JOIN appointments a ON a.id = q.appointment_id
    WHERE a.status = 'scheduled' AND a.completed_at IS NULL AND q.left_at IS NULL AND a.start_minute < $end
      AND (a.start_minute >= $start OR (a.start_minute >= $start - 720 AND q.seated_at IS NULL))
    ORDER BY q.seated_at IS NOT NULL, q.arrived_at, a.id
  `);
  const stage = row => row ? row.leftAt ? 'left' : row.seatedAt ? 'seated' : 'arrived' : 'expected';
  const publicRow = ({ leftAt, ...row }) => ({ ...row, ...(leftAt && { leftAt }) });

  // Il chiamante tiene già la transazione di scrittura (per esempio l'accettazione dal telefono).
  function updateWithin(id, version, status) {
    const appointment = getAppointment(id);
    if (!appointment) return { missing: true };
    if (appointment.version !== version) return { stale: true };
    if (appointment.status === 'broken') return { broken: true };
    if (appointment.status === 'completed') return { completed: true };
    const previous = stage(current.get(id));
    if (status === previous) return { status, version };
    const now = new Date().toISOString();
    if (status === 'left') {
      if (previous !== 'seated') throw new AvailabilityError(409, 'Fai accomodare il paziente prima di registrarne l’uscita.');
      leave.run(now, id);
    } else if (status === 'seated') {
      if (previous === 'left') leave.run(null, id);
      else if (previous !== 'arrived') throw new AvailabilityError(409, 'Registra l’arrivo prima di far accomodare il paziente.');
      else seat.run(now, id);
    } else if (status === 'expected') remove.run(id);
    else if (previous === 'seated' || previous === 'left') seat.run(null, id);
    else arrive.run(id, now);
    touch.run(id);
    recordChange?.(id, { arrival: [previous, status] });
    return { status, version: version + 1 };
  }

  function update(id, version, status) {
    return write(() => updateWithin(id, version, status));
  }

  return {
    update,
    updateWithin,
    stageOf: id => stage(current.get(id)),
    invalidate: id => remove.run(id),
    list: (start, end) => queue.all({ start, end }).map(row => ({ ...row, arrivalStatus: stage(row) })),
    decorate: appointments => appointments.map(appointment => {
      if (appointment.status !== 'scheduled') return appointment;
      const row = current.get(appointment.id);
      return row ? { ...appointment, ...publicRow(row), arrivalStatus: stage(row) } : appointment;
    }),
  };
}
