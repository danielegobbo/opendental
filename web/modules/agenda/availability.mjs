import { randomUUID } from 'node:crypto';
import { addDays, localDate, localMinuteOfDay, zonedMinute } from './public/studio-zone.mjs';

export class AvailabilityError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function attachAvailability(db, write) {
  write(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS agenda_windows (
        id TEXT PRIMARY KEY NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('shift', 'block')),
        provider_id TEXT REFERENCES agenda_providers(id),
        operatory_id TEXT,
        start_minute INTEGER NOT NULL,
        end_minute INTEGER NOT NULL CHECK (end_minute > start_minute),
        reason TEXT NOT NULL DEFAULT '',
        version INTEGER NOT NULL DEFAULT 1,
        blocking INTEGER NOT NULL DEFAULT 1 CHECK (blocking IN (0, 1)),
        CHECK ((provider_id IS NULL) <> (operatory_id IS NULL)),
        CHECK (kind = 'block' OR provider_id IS NOT NULL)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS agenda_windows_start ON agenda_windows(start_minute);
    `);
    const columns = db.prepare('PRAGMA table_info(agenda_windows)').all();
    if (!columns.some(column => column.name === 'reason')) {
      db.exec("ALTER TABLE agenda_windows ADD COLUMN reason TEXT NOT NULL DEFAULT ''");
    }
    if (!columns.some(column => column.name === 'version')) {
      db.exec('ALTER TABLE agenda_windows ADD COLUMN version INTEGER NOT NULL DEFAULT 1');
    }
    if (!columns.some(column => column.name === 'blocking')) {
      db.exec('ALTER TABLE agenda_windows ADD COLUMN blocking INTEGER NOT NULL DEFAULT 1 CHECK (blocking IN (0, 1))');
    }
  });
  const providers = db.prepare('SELECT id, name FROM agenda_providers ORDER BY name, id');
  const provider = db.prepare('SELECT id FROM agenda_providers WHERE id = ?');
  const providerName = db.prepare('SELECT id FROM agenda_providers WHERE name = ?');
  const insertProvider = db.prepare('INSERT INTO agenda_providers (id, name) VALUES (?, ?)');
  const windowColumns = `id, kind, provider_id AS providerId, operatory_id AS operatoryId,
    start_minute AS startMinute, end_minute AS endMinute, reason, version, blocking`;
  const windows = db.prepare(`SELECT ${windowColumns} FROM agenda_windows
    WHERE start_minute < ? AND end_minute > ? ORDER BY start_minute, id`);
  const byId = db.prepare(`SELECT ${windowColumns} FROM agenda_windows WHERE id = ?`);
  const insertWindow = db.prepare(`INSERT INTO agenda_windows
    (id, kind, provider_id, operatory_id, start_minute, end_minute, reason, blocking) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateWindow = db.prepare(`UPDATE agenda_windows SET
    kind = ?, provider_id = ?, operatory_id = ?, start_minute = ?, end_minute = ?, reason = ?, blocking = ?, version = version + 1
    WHERE id = ?`);
  const deleteWindow = db.prepare('DELETE FROM agenda_windows WHERE id = ?');
  const identicalShift = db.prepare(`SELECT id FROM agenda_windows WHERE kind = 'shift' AND provider_id = ?
    AND start_minute = ? AND end_minute = ?`);
  const identicalWindow = db.prepare(`SELECT id FROM agenda_windows WHERE kind = ? AND provider_id IS ? AND operatory_id IS ?
    AND start_minute = ? AND end_minute = ? AND reason = ? AND blocking = ?`);

  const bookings = db.prepare(`
    SELECT id, start_minute AS startMinute, start_minute + length(pattern) * 5 AS endMinute
    FROM appointments WHERE status = 'scheduled' AND completed_at IS NULL
      AND (? = provider_id OR ? = operatory_id)
      AND start_minute < ? AND start_minute + length(pattern) * 5 > ?
  `);

  function covered(providerId, start, end) {
    let coveredUntil = start;
    for (const window of windows.all(end, start)) {
      if (window.kind !== 'shift' || window.providerId !== providerId) continue;
      if (window.startMinute > coveredUntil) return false;
      coveredUntil = Math.max(coveredUntil, window.endMinute);
      if (coveredUntil >= end) return true;
    }
    return false;
  }

  function requireProvider(id) {
    if (!provider.get(id)) throw new AvailabilityError(400, 'Operatore non disponibile.');
  }

  function checkProvider({ id, providerId, startMinute, pattern }, allowOverlap) {
    if (!providerId) return;
    requireProvider(providerId);
    const end = startMinute + pattern.length * 5;
    if (windows.all(end, startMinute).some(window => window.kind === 'block' && window.blocking && window.providerId === providerId)) {
      throw new AvailabilityError(409, 'L’operatore ha un blocco in questa fascia.');
    }
    if (!covered(providerId, startMinute, end)) {
      throw new AvailabilityError(409, 'L’appuntamento deve rientrare nel turno dell’operatore.');
    }
    if (!allowOverlap && bookings.all(providerId, null, end, startMinute).some(booking => booking.id !== id)) {
      throw new AvailabilityError(409, 'L’operatore è già occupato in questa fascia.');
    }
  }

  function addProvider(name) {
    return write(() => {
      if (providerName.get(name)) throw new AvailabilityError(409, 'Esiste già un operatore con questo nome.');
      const id = randomUUID();
      insertProvider.run(id, name);
      return { id, name };
    });
  }

  function validateWindow({ kind, providerId, operatoryId, startMinute, endMinute, blocking }) {
    if (providerId) requireProvider(providerId);
    if (kind === 'block' && blocking && bookings.all(providerId, operatoryId, endMinute, startMinute).length) {
      throw new AvailabilityError(409, 'La fascia contiene già un appuntamento.');
    }
  }

  function currentWindow(id, version) {
    const window = byId.get(id);
    if (!window) throw new AvailabilityError(404, 'Fascia non trovata.');
    if (version !== undefined && version !== window.version) {
      throw new AvailabilityError(409, 'La fascia è cambiata. Ricarica e riprova.');
    }
    return window;
  }

  function protectBookings(window) {
    if (window.kind !== 'shift') return;
    const { providerId, startMinute, endMinute } = window;
    const wouldLoseCoverage = bookings.all(providerId, null, endMinute, startMinute)
      .some(booking => !covered(providerId, booking.startMinute, booking.endMinute));
    if (wouldLoseCoverage) throw new AvailabilityError(409, 'Il turno copre appuntamenti già prenotati.');
  }

  function insert(window) {
    validateWindow(window);
    const { kind, providerId, operatoryId, startMinute, endMinute, reason, blocking } = window;
    const id = randomUUID();
    insertWindow.run(id, kind, providerId, operatoryId, startMinute, endMinute, reason, blocking);
    return byId.get(id);
  }

  // Ripetizione per giorno locale nel fuso dello studio: l'orario resta lo stesso anche dopo il cambio dell'ora.
  function addSeries(window, until, weekdays, timeZone = 'UTC') {
    const { startMinute, endMinute, kind, providerId, operatoryId, reason, blocking } = window;
    const firstDate = localDate(startMinute, timeZone);
    const clock = localMinuteOfDay(startMinute, timeZone);
    const length = endMinute - startMinute;
    return write(() => {
      let created = 0;
      for (let day = 0; ; day++) {
        const date = addDays(firstDate, day);
        const start = zonedMinute(date, clock, timeZone);
        if (start >= until) break;
        const end = start + length;
        if (!weekdays.includes(new Date(date + 'T00:00:00Z').getUTCDay())) continue;
        if (identicalWindow.get(kind, providerId, operatoryId, start, end, reason, blocking)) continue;
        insert({ ...window, startMinute: start, endMinute: end });
        created++;
      }
      return created;
    });
  }

  function editWindow(id, version, window) {
    return write(() => {
      const original = currentWindow(id, version);
      validateWindow(window);
      const { kind, providerId, operatoryId, startMinute, endMinute, reason, blocking } = window;
      updateWindow.run(kind, providerId, operatoryId, startMinute, endMinute, reason, blocking, id);
      protectBookings(original);
      return byId.get(id);
    });
  }

  function removeWindow(id, version) {
    return write(() => {
      const window = currentWindow(id, version);
      deleteWindow.run(id);
      protectBookings(window);
    });
  }

  // Copia i turni della settimana mantenendo l'ora locale: nella settimana del cambio d'ora non si spostano di un'ora.
  function repeatWeek(monday, count, timeZone = 'UTC') {
    const start = zonedMinute(monday, 0, timeZone);
    const weekEnd = zonedMinute(addDays(monday, 7), 0, timeZone);
    const shifted = (minute, offset) => zonedMinute(addDays(localDate(minute, timeZone), 7 * offset), localMinuteOfDay(minute, timeZone), timeZone);
    return write(() => {
      const source = windows.all(weekEnd, start).filter(window => window.kind === 'shift' && window.startMinute >= start);
      let created = 0;
      for (let offset = 1; offset <= count; offset++) {
        for (const shift of source) {
          const begin = shifted(shift.startMinute, offset);
          const end = shifted(shift.endMinute, offset);
          if (identicalShift.get(shift.providerId, begin, end)) continue;
          insertWindow.run(randomUUID(), 'shift', shift.providerId, null, begin, end, '', 1);
          created++;
        }
      }
      return created;
    });
  }

  return {
    list: (start, end) => ({ providers: providers.all(), windows: windows.all(end, start) }),
    chairBlocks: ({ operatoryId, startMinute, pattern }) => windows.all(startMinute + pattern.length * 5, startMinute)
      .filter(window => window.kind === 'block' && window.blocking && window.operatoryId === operatoryId)
      .map(window => ({ ...window, noSchedule: true })),
    requireProvider, checkProvider, addProvider, addWindow: window => write(() => insert(window)), addSeries,
    editWindow, removeWindow, repeatWeek,
  };
}
