import { randomUUID } from 'node:crypto';
import { limitText, moneyLimits } from './public/currency.mjs';
import { studioClock } from '../studio/clock.mjs';
import { widenChecks } from '../studio/widen-check.mjs';
import { addDays, dayRange, localDate, localMinuteOfDay, zonedMinute } from './public/studio-zone.mjs';

export class AvailabilityError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Fasce dell'operatore in un pattern a slot di 5 minuti: sequenze consecutive di X, come [inizio, fine) in minuti.
export function providerRuns(startMinute, pattern) {
  const runs = [];
  [...pattern].forEach((slot, index) => {
    if (slot !== 'X') return;
    const minute = startMinute + index * 5;
    const last = runs.at(-1);
    if (last && last[1] === minute) last[1] = minute + 5;
    else runs.push([minute, minute + 5]);
  });
  return runs;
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
    // Tipo di blocco (Definizioni › Tipi di blocco): i blocchi esistenti passano a Bloccante o Informativo.
    // blocking resta e segue l'opzione «non prenotabile» del tipo.
    if (!columns.some(column => column.name === 'block_type')) {
      db.exec("ALTER TABLE agenda_windows ADD COLUMN block_type TEXT NOT NULL DEFAULT ''");
    }
    db.exec(`UPDATE agenda_windows SET block_type = CASE blocking WHEN 1 THEN 'blocking' ELSE 'informative' END
      WHERE kind = 'block' AND block_type = ''`);
    // Scheda dell'operatore: sigla, specialità, colore, iscrizione all'albo, codice fiscale e stato.
    const providerColumns = db.prepare('PRAGMA table_info(agenda_providers)').all().map(column => column.name);
    for (const [name, definition] of [
      ['abbreviation', "TEXT NOT NULL DEFAULT ''"], ['specialty', "TEXT NOT NULL DEFAULT ''"],
      ['color', "TEXT NOT NULL DEFAULT '#2f6f9f'"], ['registration', "TEXT NOT NULL DEFAULT ''"],
      ['tax_code', "TEXT NOT NULL DEFAULT ''"], ['active', 'INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))'],
      ['version', 'INTEGER NOT NULL DEFAULT 1'],
      // Listino predefinito dell'operatore (vuoto = listino dello studio).
      ['fee_schedule_id', "TEXT NOT NULL DEFAULT ''"],
      // Ruolo: dentista, igienista o assistente (gli assistenti non sono l'operatore della visita).
      ['role', "TEXT NOT NULL DEFAULT 'dentist' CHECK (role IN ('dentist', 'hygienist', 'assistant'))"],
      // Obiettivo di produzione orario in centesimi (0 = nessun obiettivo): moltiplicato per le ore di turno del giorno.
      ['hourly_goal_cents', 'INTEGER NOT NULL DEFAULT 0 CHECK (hourly_goal_cents BETWEEN 0 AND 10000000000)'],
    ]) if (!providerColumns.includes(name)) db.exec(`ALTER TABLE agenda_providers ADD COLUMN ${name} ${definition}`);
  });
  // Limite allargato per le valute con importi più alti (kwanza); il limite effettivo dipende dalla valuta dello studio.
  widenChecks(db, 'agenda_providers', [['BETWEEN 0 AND 10000000)', 'BETWEEN 0 AND 10000000000)']]);
  const providerFields = `id, name, abbreviation, specialty, color, registration, tax_code AS taxCode, fee_schedule_id AS feeScheduleId, role,
    hourly_goal_cents AS hourlyGoalCents, active, version`;
  const providerRows = db.prepare(`SELECT ${providerFields} FROM agenda_providers ORDER BY name, id`);
  const providerById = db.prepare(`SELECT ${providerFields} FROM agenda_providers WHERE id = ?`);
  const updateProvider = db.prepare(`UPDATE agenda_providers SET name = ?, abbreviation = ?, specialty = ?, color = ?,
    registration = ?, tax_code = ?, fee_schedule_id = ?, role = ?, hourly_goal_cents = ?, active = ?, version = version + 1
    WHERE id = ? AND version = ?`);
  const publicProvider = ({ active, ...row }) => ({ ...row, active: active === 1 });
  const providers = { all: () => providerRows.all().map(publicProvider) };
  const provider = db.prepare('SELECT id FROM agenda_providers WHERE id = ?');
  const providerName = db.prepare('SELECT id FROM agenda_providers WHERE name = ?');
  const providerAssigned = db.prepare(`SELECT 1 FROM appointments WHERE status = 'scheduled' AND completed_at IS NULL
    AND (provider_id = ? OR hygienist_id = ?1) LIMIT 1`);
  const insertProvider = db.prepare('INSERT INTO agenda_providers (id, name) VALUES (?, ?)');
  const windowColumns = `id, kind, provider_id AS providerId, operatory_id AS operatoryId,
    start_minute AS startMinute, end_minute AS endMinute, reason, version, blocking, block_type AS blockType`;
  const windows = db.prepare(`SELECT ${windowColumns} FROM agenda_windows
    WHERE start_minute < ? AND end_minute > ? ORDER BY start_minute, id`);
  const byId = db.prepare(`SELECT ${windowColumns} FROM agenda_windows WHERE id = ?`);
  const insertWindow = db.prepare(`INSERT INTO agenda_windows
    (id, kind, provider_id, operatory_id, start_minute, end_minute, reason, blocking, block_type) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateWindow = db.prepare(`UPDATE agenda_windows SET
    kind = ?, provider_id = ?, operatory_id = ?, start_minute = ?, end_minute = ?, reason = ?, blocking = ?, block_type = ?, version = version + 1
    WHERE id = ?`);
  const sameResourceBlock = db.prepare(`SELECT id FROM agenda_windows WHERE kind = 'block' AND provider_id IS ? AND operatory_id IS ?
    AND start_minute < ? AND end_minute > ? LIMIT 1`);
  // Tipi di appuntamento ammessi dal tipo di blocco (vuoto: nessuna restrizione oltre a «non prenotabile»).
  const blockTypeOptions = db.prepare("SELECT options FROM studio_definitions WHERE category = 'block-type' AND id = ?");
  const allowedTypes = window => {
    const options = window.blockType && blockTypeOptions.get(window.blockType)?.options;
    return options ? JSON.parse(options).allowedTypes ?? [] : [];
  };
  const excludes = (window, typeId) => {
    const allowed = allowedTypes(window);
    return allowed.length > 0 && !allowed.includes(typeId);
  };
  const deleteWindow = db.prepare('DELETE FROM agenda_windows WHERE id = ?');
  const identicalShift = db.prepare(`SELECT id FROM agenda_windows WHERE kind = 'shift' AND provider_id = ?
    AND start_minute = ? AND end_minute = ?`);
  const identicalWindow = db.prepare(`SELECT id FROM agenda_windows WHERE kind = ? AND provider_id IS ? AND operatory_id IS ?
    AND start_minute = ? AND end_minute = ? AND reason = ? AND blocking = ?`);

  // Visite in cui la persona lavora sugli slot X, come operatore o come igienista.
  const personBookings = db.prepare(`
    SELECT id, start_minute AS startMinute, pattern, type_id AS typeId FROM appointments
    WHERE status = 'scheduled' AND completed_at IS NULL AND (provider_id = $person OR hygienist_id = $person)
      AND start_minute < $end AND start_minute + length(pattern) * 5 > $start
  `);
  const bookings = db.prepare(`
    SELECT id, start_minute AS startMinute, start_minute + length(pattern) * 5 AS endMinute, pattern, operatory_id AS operatoryId,
      type_id AS typeId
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

  const runsCovered = (person, runs) => runs.every(([start, end]) => covered(person, start, end));
  const overlapsRun = (runs, from, to) => runs.some(([start, end]) => start < to && end > from);
  const personBlocked = (person, runs, typeId) => runs.length > 0
    && windows.all(runs.at(-1)[1], runs[0][0]).some(window => window.kind === 'block'
      && window.providerId === person && (window.blocking || excludes(window, typeId))
      && overlapsRun(runs, window.startMinute, window.endMinute));

  function bookingAvailability({ providerId, hygienistId, startMinute, pattern, typeId }, timeZone) {
    const runs = providerRuns(startMinute, pattern);
    const people = [providerId, hygienistId !== providerId && hygienistId].filter(Boolean);
    const { start, end } = dayRange(localDate(startMinute, timeZone), timeZone);
    const shifts = windows.all(end, start).filter(window => window.kind === 'shift');
    return {
      blocked: people.some(person => personBlocked(person, runs, typeId)),
      outsideShift: people.some(person => shifts.some(window => window.providerId === person) && !runsCovered(person, runs)),
    };
  }

  function requireProvider(id) {
    if (!provider.get(id)) throw new AvailabilityError(400, 'Operatore non disponibile.');
  }

  // Nuove assegnazioni solo a operatori attivi; le visite già assegnate a un operatore disattivato restano modificabili.
  function requireActiveProvider(id) {
    const row = providerById.get(id);
    if (!row) throw new AvailabilityError(400, 'Operatore non disponibile.');
    if (row.active !== 1) throw new AvailabilityError(409, 'L’operatore non è attivo: scegli un altro operatore.');
  }

  // Ruolo richiesto per le nuove assegnazioni: operatore della visita (non assistente), igienista, assistente.
  const roleRules = {
    providerId: { allowed: ['dentist', 'hygienist'], message: 'Un assistente non può essere l’operatore della visita.' },
    hygienistId: { allowed: ['hygienist'], message: 'Scegli un operatore con il ruolo di igienista.' },
    assistantId: { allowed: ['assistant'], message: 'Scegli un operatore con il ruolo di assistente.' },
  };
  function requireRole(id, field) {
    requireActiveProvider(id);
    const rule = roleRules[field];
    if (!rule.allowed.includes(providerById.get(id).role)) throw new AvailabilityError(409, rule.message);
  }

  // Turno, blocchi e sovrapposizioni dell'operatore valgono solo per gli slot X; gli slot / impegnano l'assistente e la poltrona.
  // L'igienista della visita è impegnato negli stessi slot X: blocchi e sovrapposizioni valgono anche per lui, il turno no.
  function checkProvider({ id, providerId, hygienistId, startMinute, pattern, typeId }, allowOverlap) {
    const runs = providerRuns(startMinute, pattern);
    const people = [[providerId, 'operator'], [hygienistId !== providerId && hygienistId, 'hygienist']].filter(([person]) => person);
    for (const [person] of people) requireProvider(person);
    if (!runs.length) return;
    const start = runs[0][0];
    const end = runs.at(-1)[1];
    for (const [person, role] of people) {
      const operator = role === 'operator';
      if (personBlocked(person, runs, typeId)) {
        throw new AvailabilityError(409, operator ? 'L’operatore ha un blocco in questa fascia.' : 'L’igienista ha un blocco in questa fascia.');
      }
      if (operator && !runsCovered(person, runs)) {
        throw new AvailabilityError(409, 'L’appuntamento deve rientrare nel turno dell’operatore.');
      }
      if (!allowOverlap && personBookings.all({ person, start, end }).some(booking => booking.id !== id
        && providerRuns(booking.startMinute, booking.pattern).some(([from, to]) => overlapsRun(runs, from, to)))) {
        throw new AvailabilityError(409, operator ? 'L’operatore è già occupato in questa fascia.' : 'L’igienista è già occupato in questa fascia.');
      }
    }
  }

  // Modifica della scheda con controllo di versione; il nome resta univoco.
  let scheduleQuery;
  const activeSchedule = id => {
    scheduleQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fee_schedules'").get()
      ? db.prepare('SELECT 1 FROM fee_schedules WHERE id = ? AND active = 1') : false;
    return Boolean(scheduleQuery && scheduleQuery.get(id));
  };
  function saveProvider(body) {
    const text = (value, label, max, pattern) => {
      if (value === undefined || value === null) return '';
      if (typeof value !== 'string' || value.trim().length > max || /\p{Cc}/u.test(value)
        || (pattern && value.trim() && !pattern.test(value.trim()))) throw new AvailabilityError(400, label);
      return value.trim();
    };
    const name = text(body?.name, 'Inserisci un nome operatore valido, fino a 80 caratteri.', 80);
    if (!name) throw new AvailabilityError(400, 'Inserisci un nome operatore valido, fino a 80 caratteri.');
    const abbreviation = text(body.abbreviation, 'La sigla ha al massimo 6 caratteri.', 6);
    const specialty = text(body.specialty, 'La specialità ha al massimo 60 caratteri.', 60);
    const color = text(body.color, 'Il colore deve essere nel formato #RRGGBB.', 7, /^#[0-9a-fA-F]{6}$/) || '#2f6f9f';
    const registration = text(body.registration, 'Il numero di iscrizione all’albo ha al massimo 30 caratteri.', 30);
    const role = body.role ?? null;
    if (role !== null && !['dentist', 'hygienist', 'assistant'].includes(role)) throw new AvailabilityError(400, 'Scegli il ruolo dell’operatore.');
    const taxCode = text(body.taxCode, 'Il codice fiscale ha 16 caratteri alfanumerici.', 16, /^[A-Za-z0-9]{16}$/).toUpperCase();
    if (typeof body.active !== 'boolean' || !Number.isSafeInteger(body.version)) throw new AvailabilityError(400, 'Dati dell’operatore non validi.');
    const feeScheduleId = body.feeScheduleId ?? null;
    if (feeScheduleId !== null && (typeof feeScheduleId !== 'string' || feeScheduleId.length > 40)) {
      throw new AvailabilityError(400, 'Scegli un listino attivo.');
    }
    const hourlyGoalCents = body.hourlyGoalCents ?? null;
    const currency = studioClock(db).currency();
    const maxGoal = moneyLimits(currency).hourly;
    if (hourlyGoalCents !== null && (!Number.isSafeInteger(hourlyGoalCents) || hourlyGoalCents < 0 || hourlyGoalCents > maxGoal)) {
      throw new AvailabilityError(400, 'L’obiettivo orario è un importo tra 0 e ' + limitText(maxGoal, currency) + '.');
    }
    return write(() => {
      const current = providerById.get(body.id);
      if (!current) throw new AvailabilityError(404, 'Operatore non trovato.');
      const schedule = feeScheduleId ?? current.feeScheduleId;
      if (schedule && schedule !== current.feeScheduleId && !activeSchedule(schedule)) throw new AvailabilityError(400, 'Scegli un listino attivo.');
      const nextRole = role ?? current.role;
      if (nextRole === 'assistant' && current.role !== 'assistant' && providerAssigned.get(body.id)) {
        throw new AvailabilityError(409, 'L’operatore ha visite in agenda come operatore o igienista: non può diventare assistente.');
      }
      const sameName = providerName.get(name);
      if (sameName && sameName.id !== body.id) throw new AvailabilityError(409, 'Esiste già un operatore con questo nome.');
      if (!updateProvider.run(name, abbreviation, specialty, color.toLowerCase(), registration, taxCode, schedule, nextRole,
        hourlyGoalCents ?? current.hourlyGoalCents, Number(body.active), body.id, body.version).changes) {
        throw new AvailabilityError(409, 'L’operatore è cambiato. Ricarica l’elenco e riprova.');
      }
      return publicProvider(providerById.get(body.id));
    });
  }

  function addProvider(name) {
    return write(() => {
      if (providerName.get(name)) throw new AvailabilityError(409, 'Esiste già un operatore con questo nome.');
      const id = randomUUID();
      insertProvider.run(id, name);
      return { id, name };
    });
  }

  function validateWindow(window) {
    const { kind, providerId, operatoryId, startMinute, endMinute, blocking } = window;
    if (providerId) requireProvider(providerId);
    // Il blocco dell'operatore considera anche le visite in cui lavora come igienista. Un blocco non prenotabile
    // non ammette visite; uno con tipi ammessi non ammette visite di altri tipi.
    const restricted = kind === 'block' && !blocking && allowedTypes({ blockType: typeOf(window) }).length > 0;
    const affected = kind === 'block' && (blocking || restricted) ? (providerId
      ? personBookings.all({ person: providerId, start: startMinute, end: endMinute })
      : bookings.all(null, operatoryId, endMinute, startMinute)).filter(booking => blocking || excludes({ blockType: typeOf(window) }, booking.typeId)) : [];
    if (affected.some(booking =>
      (operatoryId && booking.operatoryId === operatoryId)
      || providerRuns(booking.startMinute, booking.pattern).some(([from, to]) => from < endMinute && to > startMinute))) {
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
      .some(booking => providerRuns(booking.startMinute, booking.pattern).some(([from, to]) => !covered(providerId, from, to)));
    if (wouldLoseCoverage) throw new AvailabilityError(409, 'Il turno copre appuntamenti già prenotati.');
  }

  // Senza tipo indicato un blocco è Bloccante o Informativo secondo il flag, come nei dati migrati.
  const typeOf = ({ kind, blocking, blockType }) => blockType || (kind === 'block' ? (blocking ? 'blocking' : 'informative') : '');

  function insert(window) {
    validateWindow(window);
    const { kind, providerId, operatoryId, startMinute, endMinute, reason, blocking } = window;
    const blockType = typeOf(window);
    const id = randomUUID();
    insertWindow.run(id, kind, providerId, operatoryId, startMinute, endMinute, reason, blocking, blockType);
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
      const blockType = typeOf(window);
      updateWindow.run(kind, providerId, operatoryId, startMinute, endMinute, reason, blocking, blockType, id);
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

  // Taglia o copia un blocco e incollalo su un'altra risorsa e ora, anche in serie per giorni o settimane (ora locale).
  // Tutto o niente: un appuntamento o un altro blocco della stessa risorsa in una delle date annulla l'intera operazione.
  function pasteBlock({ sourceId, version, cut = false, providerId = null, operatoryId = null, startMinute, count = 1, unit = 'day' }, timeZone = 'UTC') {
    return write(() => {
      const source = currentWindow(sourceId, version);
      if (source.kind !== 'block') throw new AvailabilityError(400, 'Si possono copiare solo i blocchi.');
      if (cut) deleteWindow.run(sourceId);
      const length = source.endMinute - source.startMinute;
      const firstDate = localDate(startMinute, timeZone);
      const clock = localMinuteOfDay(startMinute, timeZone);
      const created = [];
      for (let index = 0; index < count; index++) {
        const date = addDays(firstDate, index * (unit === 'week' ? 7 : 1));
        const start = zonedMinute(date, clock, timeZone);
        const window = { kind: 'block', providerId, operatoryId, startMinute: start, endMinute: start + length,
          reason: source.reason, blocking: source.blocking, blockType: source.blockType };
        if (localDate(start, timeZone) !== localDate(window.endMinute - 1, timeZone)) {
          throw new AvailabilityError(400, 'Il blocco incollato deve finire nello stesso giorno.');
        }
        const conflict = message => Object.assign(new AvailabilityError(409, message), { details: { conflictDate: date } });
        if (sameResourceBlock.get(providerId, operatoryId, window.endMinute, start)) {
          throw conflict('Nessun blocco incollato: in una delle date la risorsa ha già un blocco in quella fascia.');
        }
        try {
          created.push(insert(window));
        } catch (error) {
          if (error instanceof AvailabilityError && error.status === 409) {
            throw conflict('Nessun blocco incollato: in una delle date la fascia contiene già un appuntamento.');
          }
          throw error;
        }
      }
      return { source, created };
    });
  }

  // Svuota i blocchi che iniziano nel giorno locale, di tutte le risorse o di una poltrona. Restituisce i blocchi eliminati.
  function clearBlocks({ date, operatoryId = null }, timeZone = 'UTC') {
    const start = zonedMinute(date, 0, timeZone);
    const end = zonedMinute(addDays(date, 1), 0, timeZone);
    return write(() => {
      const removed = windows.all(end, start).filter(window => window.kind === 'block' && window.startMinute >= start
        && window.startMinute < end && (!operatoryId || window.operatoryId === operatoryId));
      for (const window of removed) deleteWindow.run(window.id);
      return removed;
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
          insertWindow.run(randomUUID(), 'shift', shift.providerId, null, begin, end, '', 1, '');
          created++;
        }
      }
      return created;
    });
  }

  // Turni da un modello (G03): tutti nella stessa transazione, saltando quelli sovrapposti a un turno dell'operatore.
  function addShifts(providerId, ranges) {
    return write(() => {
      requireActiveProvider(providerId);
      let created = 0;
      let skipped = 0;
      for (const [start, end] of ranges) {
        if (windows.all(end, start).some(window => window.kind === 'shift' && window.providerId === providerId)) {
          skipped++;
          continue;
        }
        insertWindow.run(randomUUID(), 'shift', providerId, null, start, end, '', 1, '');
        created++;
      }
      return { created, skipped };
    });
  }

  return {
    bookingAvailability, addShifts,
    list: (start, end) => ({ providers: providers.all(), windows: windows.all(end, start) }),
    // Blocchi della poltrona che limitano la prenotazione: non prenotabili o con tipi di appuntamento ammessi.
    chairBlocks: ({ operatoryId, startMinute, pattern }) => windows.all(startMinute + pattern.length * 5, startMinute)
      .filter(window => window.kind === 'block' && window.operatoryId === operatoryId)
      .map(window => ({ ...window, noSchedule: window.blocking === 1, allowedTypes: allowedTypes(window) }))
      .filter(window => window.noSchedule || window.allowedTypes.length > 0),
    requireProvider, requireActiveProvider, requireRole, checkProvider, addProvider, saveProvider, providers: () => providers.all(), addWindow: window => write(() => insert(window)), addSeries,
    editWindow, removeWindow, repeatWeek, pasteBlock, clearBlocks, allowedTypes,
  };
}
