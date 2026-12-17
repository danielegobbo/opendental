import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { AvailabilityError } from './availability.mjs';
import { actorContext } from './history.mjs';
import { localDate } from './public/studio-zone.mjs';

// Accettazione con codice QR (eClipboard): un codice monouso per visita, valido fino a fine visita
// (al massimo 12 ore). Nell'archivio restano solo le impronte SHA-256 del token e del codice di sblocco.
export const checkinTokenPattern = /^[A-Za-z0-9_-]{43}$/;
export const checkinPinPattern = /^\d{6}$/;
export const maxCheckinAttempts = 5;
export const maxCheckinMinutes = 12 * 60;
export const phoneCheckinActor = 'Accettazione dal telefono';

const hashOf = value => createHash('sha256').update(value).digest('hex');
const minuteNow = () => Math.floor(Date.now() / 60_000);
const isoDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(value + 'T00:00:00Z'))
  && new Date(Date.parse(value + 'T00:00:00Z')).toISOString().slice(0, 10) === value;

export function attachCheckin(db, { write, getAppointment, getPatient, arrivals, timeZone, studioName, audit }) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS agenda_checkin_codes (
      id TEXT PRIMARY KEY NOT NULL,
      appointment_id TEXT NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      pin_hash TEXT NOT NULL,
      expires_minute INTEGER NOT NULL,
      failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
      used_at TEXT,
      invalidated_at TEXT,
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS agenda_checkin_codes_appointment ON agenda_checkin_codes (appointment_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS agenda_checkin_codes_pin ON agenda_checkin_codes (pin_hash);
  `));
  const columns = `id, appointment_id AS appointmentId, token_hash AS tokenHash, pin_hash AS pinHash,
    expires_minute AS expiresMinute, failed_attempts AS failedAttempts, used_at AS usedAt,
    invalidated_at AS invalidatedAt, created_at AS createdAt, created_by AS createdBy, version`;
  const byToken = db.prepare(`SELECT ${columns} FROM agenda_checkin_codes WHERE token_hash = ? AND invalidated_at IS NULL`);
  const byPin = db.prepare(`SELECT ${columns} FROM agenda_checkin_codes WHERE pin_hash = ? AND invalidated_at IS NULL
    ORDER BY created_at DESC, rowid DESC LIMIT 1`);
  const pinExists = db.prepare('SELECT 1 FROM agenda_checkin_codes WHERE pin_hash = ? LIMIT 1');
  const rowsForAppointment = db.prepare(`SELECT ${columns} FROM agenda_checkin_codes WHERE appointment_id = ?
    ORDER BY created_at DESC, rowid DESC`);
  const invalidatePrevious = db.prepare(`UPDATE agenda_checkin_codes SET invalidated_at = ?, version = version + 1
    WHERE appointment_id = ? AND invalidated_at IS NULL`);
  const insert = db.prepare(`INSERT INTO agenda_checkin_codes (id, appointment_id, token_hash, pin_hash, expires_minute,
      created_at, created_by, version) VALUES (?, ?, ?, ?, ?, ?, ?, 1)`);
  const incrementAttempts = db.prepare(`UPDATE agenda_checkin_codes SET failed_attempts = failed_attempts + 1,
    version = version + 1 WHERE id = ? RETURNING failed_attempts AS failedAttempts`);
  const markUsed = db.prepare(`UPDATE agenda_checkin_codes SET used_at = ?, version = version + 1
    WHERE id = ? AND used_at IS NULL AND invalidated_at IS NULL`);

  const publicCode = row => ({
    id: row.id, appointmentId: row.appointmentId, expiresMinute: row.expiresMinute, failedAttempts: row.failedAttempts,
    usedAt: row.usedAt ?? null, invalidatedAt: row.invalidatedAt ?? null, createdAt: row.createdAt,
    createdBy: row.createdBy, version: row.version,
  });

  function findRow({ token, pin } = {}) {
    if (token !== undefined) {
      if (typeof token !== 'string' || !checkinTokenPattern.test(token)) return null;
      return byToken.get(hashOf(token)) ?? null;
    }
    if (pin !== undefined) {
      if (typeof pin !== 'string' || !checkinPinPattern.test(pin)) return null;
      return byPin.get(hashOf(pin)) ?? null;
    }
    return null;
  }

  function stateOf(row, appointment, patient, now) {
    if (!row || row.invalidatedAt) return 'missing';
    if (row.usedAt) return 'used';
    if (row.failedAttempts >= maxCheckinAttempts) return 'locked';
    if (row.expiresMinute <= now) return 'expired';
    if (!appointment || appointment.status !== 'scheduled') return 'unavailable';
    const endMinute = appointment.startMinute + appointment.pattern.length * 5;
    const zone = timeZone();
    if (endMinute <= now || localDate(appointment.startMinute, zone) !== localDate(now, zone)) return 'expired';
    if (!patient || patient.archivedAt || patient.deceasedOn) return 'unavailable';
    return 'open';
  }

  function create(appointmentId, { version, now = minuteNow(), actor = 'Demo locale' } = {}) {
    if (version !== undefined && (!Number.isSafeInteger(version) || version < 1)) {
      throw new AvailabilityError(400, 'Versione dell’appuntamento mancante o non valida.');
    }
    return write(() => {
      const appointment = getAppointment(appointmentId);
      if (!appointment) throw new AvailabilityError(404, 'Appuntamento non trovato.');
      if (version !== undefined && appointment.version !== version) {
        throw new AvailabilityError(409, 'L’appuntamento è cambiato. Aggiorna l’agenda e riprova.');
      }
      if (appointment.status !== 'scheduled') throw new AvailabilityError(409, 'Scegli una visita prenotata.');
      if (!appointment.patientId) throw new AvailabilityError(409, 'La visita non ha un paziente collegato.');
      const patient = getPatient(appointment.patientId);
      if (!patient || patient.archivedAt || patient.deceasedOn) throw new AvailabilityError(409, 'Scegli un paziente attivo.');
      if (!patient.birthDate) throw new AvailabilityError(409, 'Indica la data di nascita del paziente in anagrafica prima di creare il codice QR.');
      const zone = timeZone();
      if (localDate(appointment.startMinute, zone) !== localDate(now, zone)) {
        throw new AvailabilityError(409, 'Il codice QR di accettazione è disponibile solo per le visite di oggi.');
      }
      const endMinute = appointment.startMinute + appointment.pattern.length * 5;
      const expiresMinute = Math.min(endMinute, now + maxCheckinMinutes);
      if (expiresMinute <= now) throw new AvailabilityError(409, 'La visita di oggi è già terminata.');
      const at = new Date(now * 60_000).toISOString();
      invalidatePrevious.run(at, appointmentId);
      const token = randomBytes(32).toString('base64url');
      let pin;
      let pinHash;
      do {
        pin = String(randomInt(0, 1_000_000)).padStart(6, '0');
        pinHash = hashOf(pin);
      } while (pinExists.get(pinHash));
      const id = randomUUID();
      insert.run(id, appointmentId, hashOf(token), pinHash, expiresMinute, at, actor);
      return {
        id, appointmentId, token, pin, expiresMinute, expiresAt: new Date(expiresMinute * 60_000).toISOString(),
      };
    });
  }

  function view({ token, pin } = {}, { now = minuteNow() } = {}) {
    const row = findRow({ token, pin });
    if (!row) return null;
    const appointment = getAppointment(row.appointmentId);
    const patient = appointment?.patientId ? getPatient(appointment.patientId) : null;
    const status = stateOf(row, appointment, patient, now);
    if (status === 'missing') return null;
    return {
      status,
      studio: studioName(),
      timeZone: timeZone(),
      ...(appointment && { startMinute: appointment.startMinute, duration: appointment.pattern.length * 5 }),
      ...(patient?.firstName && { firstName: patient.firstName }),
    };
  }

  function confirm({ token, pin, birthDate } = {}, { now = minuteNow() } = {}) {
    return write(() => {
      const row = findRow({ token, pin });
      if (!row) {
        audit?.({ actor: phoneCheckinActor, operation: 'agenda:checkin', targetId: null, status: 404 });
        return { status: 'missing' };
      }
      const appointment = getAppointment(row.appointmentId);
      const patient = appointment?.patientId ? getPatient(appointment.patientId) : null;
      const targetId = appointment?.id ?? row.appointmentId;
      const state = stateOf(row, appointment, patient, now);
      if (state !== 'open') {
        audit?.({ actor: phoneCheckinActor, operation: 'agenda:checkin', targetId, status: 409 });
        return { status: state, appointmentId: targetId };
      }
      if (!isoDate(birthDate)) {
        audit?.({ actor: phoneCheckinActor, operation: 'agenda:checkin', targetId, status: 400 });
        return { status: 'invalid-birth-date', appointmentId: targetId };
      }
      if (birthDate !== patient.birthDate) {
        const attempts = incrementAttempts.get(row.id).failedAttempts;
        const locked = attempts >= maxCheckinAttempts;
        audit?.({ actor: phoneCheckinActor, operation: 'agenda:checkin', targetId, status: 400,
          changes: { attempts: [row.failedAttempts, attempts] } });
        return { status: 'wrong', attempts, attemptsLeft: Math.max(0, maxCheckinAttempts - attempts), locked, appointmentId: targetId };
      }
      const previous = arrivals.stageOf(appointment.id);
      let arrival;
      actorContext.run({ ...(actorContext.getStore() ?? {}), user: { sub: 'phone-checkin', name: phoneCheckinActor } }, () => {
        arrival = arrivals.updateWithin(appointment.id, appointment.version, 'arrived');
      });
      if (!arrival || arrival.missing) throw new AvailabilityError(404, 'Appuntamento non trovato.');
      if (arrival.stale) throw new AvailabilityError(409, 'L’appuntamento è cambiato. Aggiorna l’agenda e riprova.');
      if (arrival.broken) throw new AvailabilityError(409, 'L’appuntamento è già disdetto.');
      if (arrival.completed) throw new AvailabilityError(409, 'L’appuntamento è già completato.');
      const at = new Date(now * 60_000).toISOString();
      if (!markUsed.run(at, row.id).changes) throw new AvailabilityError(409, 'Questo codice è già stato usato.');
      audit?.({ actor: phoneCheckinActor, operation: 'agenda:checkin', targetId,
        status: 200, changes: { arrival: [previous, 'arrived'] } });
      return {
        status: 'arrived', appointmentId: appointment.id, patientId: appointment.patientId,
        firstName: patient.firstName, version: arrival.version, startMinute: appointment.startMinute,
      };
    });
  }

  return {
    create, view, confirm,
    list: appointmentId => rowsForAppointment.all(appointmentId).map(publicCode),
  };
}
