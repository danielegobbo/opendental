import { randomUUID } from 'node:crypto';
import { addDays, dayRange } from '../agenda/public/studio-zone.mjs';
import { studioClock } from '../studio/clock.mjs';
import { buildCard, weekStart } from './card.mjs';

// Timbrature (Time Clock del desktop). Ogni persona è un account e timbra con l'ora del server. L'ora registrata non cambia
// mai: le correzioni toccano solo quella mostrata, che vale per i calcoli, e restano nello storico con autore e motivo.
export class TimeclockError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'TimeclockError';
    this.status = status;
  }
}

const fail = (status, message) => { throw new TimeclockError(status, message); };
const isDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= '2000-01-01' && value <= '2099-12-31'
  && Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
const maxRangeDays = 366;

function text(value, label, maximum, { required = false } = {}) {
  const result = typeof value === 'string' ? value.trim() : value === undefined || value === null ? '' : null;
  if (result === null || result.length > maximum || /[\p{Cc}--[\n\t\r]]/v.test(result)) fail(400, `${label}: inserisci al massimo ${maximum} caratteri.`);
  if (required && !result) fail(400, label + ': campo obbligatorio.');
  return result;
}

export function readRange(from, to) {
  if (!isDate(from) || !isDate(to) || to < from) fail(400, 'Indica un intervallo di date valido.');
  if (addDays(from, maxRangeDays) < to) fail(400, 'L’intervallo può coprire al massimo un anno.');
  return { from, to };
}

export function attachTimeclock(db, write, { definitions }) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS timeclock_events (
      id TEXT PRIMARY KEY NOT NULL,
      user_sub TEXT NOT NULL,
      user_name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('work', 'break')),
      entered_start TEXT,
      entered_end TEXT,
      start_minute INTEGER NOT NULL,
      end_minute INTEGER CHECK (end_minute IS NULL OR end_minute >= start_minute),
      reason TEXT CHECK (reason IS NULL OR reason IN ('home', 'lunch')),
      note TEXT NOT NULL DEFAULT '',
      deleted_at TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS timeclock_events_user ON timeclock_events (user_sub, start_minute);
    CREATE INDEX IF NOT EXISTS timeclock_events_time ON timeclock_events (start_minute);
    CREATE UNIQUE INDEX IF NOT EXISTS timeclock_events_open ON timeclock_events (user_sub, kind) WHERE end_minute IS NULL AND deleted_at IS NULL;
    CREATE TABLE IF NOT EXISTS timeclock_adjustments (
      id TEXT PRIMARY KEY NOT NULL,
      user_sub TEXT NOT NULL,
      user_name TEXT NOT NULL,
      date TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('regular', 'overtime', 'leave')),
      leave_type TEXT,
      minutes INTEGER NOT NULL CHECK (minutes <> 0),
      note TEXT NOT NULL DEFAULT '',
      deleted_at TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS timeclock_adjustments_user ON timeclock_adjustments (user_sub, date);
    CREATE TABLE IF NOT EXISTS timeclock_history (
      id INTEGER PRIMARY KEY,
      user_sub TEXT NOT NULL,
      item_id TEXT NOT NULL,
      date TEXT NOT NULL,
      action TEXT NOT NULL,
      changes TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      author TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS timeclock_history_user ON timeclock_history (user_sub, date);
    CREATE TABLE IF NOT EXISTS timeclock_rules (
      user_sub TEXT PRIMARY KEY NOT NULL,
      payroll_id TEXT NOT NULL DEFAULT '',
      custom INTEGER NOT NULL DEFAULT 0 CHECK (custom IN (0, 1)),
      daily_minutes INTEGER,
      weekly_minutes INTEGER,
      exempt INTEGER NOT NULL DEFAULT 0 CHECK (exempt IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS timeclock_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      first_weekday INTEGER NOT NULL DEFAULT 1 CHECK (first_weekday BETWEEN 0 AND 6),
      paid_break_minutes INTEGER,
      daily_minutes INTEGER,
      weekly_minutes INTEGER,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    INSERT OR IGNORE INTO timeclock_settings (id) VALUES (1);
    CREATE TABLE IF NOT EXISTS timeclock_periods (
      id TEXT PRIMARY KEY NOT NULL,
      start_date TEXT NOT NULL UNIQUE,
      end_date TEXT NOT NULL CHECK (end_date >= start_date),
      pay_date TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
  `));
  const clock = studioClock(db);
  const eventColumns = `id, user_sub AS userId, user_name AS userName, kind, entered_start AS enteredStart, entered_end AS enteredEnd,
    start_minute AS startMinute, end_minute AS endMinute, reason, note, version`;
  const eventById = db.prepare(`SELECT ${eventColumns} FROM timeclock_events WHERE id = ? AND deleted_at IS NULL`);
  const openEvent = db.prepare(`SELECT ${eventColumns} FROM timeclock_events WHERE user_sub = ? AND kind = ? AND end_minute IS NULL AND deleted_at IS NULL`);
  const lastWork = db.prepare(`SELECT ${eventColumns} FROM timeclock_events WHERE user_sub = ? AND kind = 'work' AND deleted_at IS NULL ORDER BY start_minute DESC, rowid DESC LIMIT 1`);
  const userEvents = db.prepare(`SELECT ${eventColumns} FROM timeclock_events WHERE user_sub = ? AND deleted_at IS NULL AND start_minute >= ? AND start_minute < ?
    ORDER BY start_minute, rowid`);
  const overlap = db.prepare(`SELECT 1 FROM timeclock_events WHERE user_sub = $user AND kind = $kind AND deleted_at IS NULL AND id <> $id
    AND start_minute < $end AND COALESCE(end_minute, 9e15) > $start LIMIT 1`);
  const insertEvent = db.prepare(`INSERT INTO timeclock_events (id, user_sub, user_name, kind, entered_start, entered_end, start_minute, end_minute, reason, note)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const closeEvent = db.prepare('UPDATE timeclock_events SET entered_end = ?, end_minute = MAX(start_minute, ?), reason = ?, version = version + 1 WHERE id = ?');
  const updateEvent = db.prepare(`UPDATE timeclock_events SET start_minute = ?, end_minute = ?, reason = ?, note = ?, version = version + 1 WHERE id = ? AND version = ?`);
  const deleteEvent = db.prepare('UPDATE timeclock_events SET deleted_at = ?, version = version + 1 WHERE id = ? AND version = ?');
  const adjustmentColumns = `id, user_sub AS userId, user_name AS userName, date, kind, leave_type AS leaveType, minutes, note, version`;
  const adjustmentById = db.prepare(`SELECT ${adjustmentColumns} FROM timeclock_adjustments WHERE id = ? AND deleted_at IS NULL`);
  const userAdjustments = db.prepare(`SELECT ${adjustmentColumns} FROM timeclock_adjustments WHERE user_sub = ? AND deleted_at IS NULL AND date BETWEEN ? AND ? ORDER BY date, rowid`);
  const insertAdjustment = db.prepare('INSERT INTO timeclock_adjustments (id, user_sub, user_name, date, kind, leave_type, minutes, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const updateAdjustment = db.prepare(`UPDATE timeclock_adjustments SET date = ?, kind = ?, leave_type = ?, minutes = ?, note = ?, version = version + 1 WHERE id = ? AND version = ?`);
  const deleteAdjustment = db.prepare('UPDATE timeclock_adjustments SET deleted_at = ?, version = version + 1 WHERE id = ? AND version = ?');
  const historyRows = db.prepare(`SELECT item_id AS itemId, date, action, changes, reason, author, created_at AS createdAt FROM timeclock_history
    WHERE user_sub = ? AND date BETWEEN ? AND ? ORDER BY id DESC LIMIT 500`);
  const insertHistory = db.prepare('INSERT INTO timeclock_history (user_sub, item_id, date, action, changes, reason, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  // Chi ha timbrature o rettifiche nel periodo resta nell'elenco anche con l'account disattivato.
  const presentUsers = db.prepare(`SELECT user_sub AS id, user_name AS name FROM timeclock_events WHERE deleted_at IS NULL AND start_minute >= $start AND start_minute < $end
    UNION SELECT user_sub, user_name FROM timeclock_adjustments WHERE deleted_at IS NULL AND date BETWEEN $from AND $to`);
  const ruleRow = db.prepare(`SELECT payroll_id AS payrollId, custom, daily_minutes AS dailyMinutes, weekly_minutes AS weeklyMinutes, exempt, version
    FROM timeclock_rules WHERE user_sub = ?`);
  const saveRule = db.prepare(`INSERT INTO timeclock_rules (user_sub, payroll_id, custom, daily_minutes, weekly_minutes, exempt) VALUES ($user, $payroll, $custom, $daily, $weekly, $exempt)
    ON CONFLICT (user_sub) DO UPDATE SET payroll_id = $payroll, custom = $custom, daily_minutes = $daily, weekly_minutes = $weekly, exempt = $exempt, version = version + 1`);
  const settingsRow = db.prepare(`SELECT first_weekday AS firstWeekday, paid_break_minutes AS paidBreakMinutes, daily_minutes AS dailyMinutes,
    weekly_minutes AS weeklyMinutes, version FROM timeclock_settings WHERE id = 1`);
  const saveSettings = db.prepare(`UPDATE timeclock_settings SET first_weekday = ?, paid_break_minutes = ?, daily_minutes = ?, weekly_minutes = ?, version = version + 1
    WHERE id = 1 AND version = ?`);
  const periodRows = db.prepare('SELECT id, start_date AS "from", end_date AS "to", pay_date AS payDate, version FROM timeclock_periods ORDER BY start_date DESC');
  const periodAt = db.prepare('SELECT id, start_date AS "from", end_date AS "to", pay_date AS payDate, version FROM timeclock_periods WHERE start_date <= ?1 AND end_date >= ?1');
  const periodOverlap = db.prepare('SELECT 1 FROM timeclock_periods WHERE start_date <= $to AND end_date >= $from AND id <> $id LIMIT 1');
  const insertPeriod = db.prepare('INSERT INTO timeclock_periods (id, start_date, end_date, pay_date) VALUES (?, ?, ?, ?)');
  const updatePeriod = db.prepare('UPDATE timeclock_periods SET start_date = ?, end_date = ?, pay_date = ?, version = version + 1 WHERE id = ? AND version = ?');
  const deletePeriod = db.prepare('DELETE FROM timeclock_periods WHERE id = ? AND version = ?');

  const plain = row => row && { ...row };
  const dateOf = minute => clock.dateOfMinute(minute);
  const changed = () => fail(409, 'La voce è cambiata. Aggiorna il cartellino e riprova.');
  const settings = () => plain(settingsRow.get());
  function rule(userId) {
    const row = ruleRow.get(userId);
    const studio = settings();
    const custom = row?.custom === 1;
    return { payrollId: row?.payrollId ?? '', custom, exempt: row?.exempt === 1, version: row?.version ?? 0,
      dailyMinutes: custom ? row.dailyMinutes : studio.dailyMinutes, weeklyMinutes: custom ? row.weeklyMinutes : studio.weeklyMinutes };
  }
  const record = (item, date, action, changes, reason, author) =>
    insertHistory.run(item.userId, item.id, date, action, JSON.stringify(changes), reason, author, new Date().toISOString());
  const differences = (before, after, keys) => Object.fromEntries(keys.filter(key => (before?.[key] ?? null) !== (after?.[key] ?? null))
    .map(key => [key, [before?.[key] ?? null, after?.[key] ?? null]]));

  function status(userId) {
    const work = openEvent.get(userId, 'work');
    if (work) {
      const pause = openEvent.get(userId, 'break');
      return pause ? { state: 'break', since: pause.startMinute } : { state: 'in', since: work.startMinute };
    }
    const last = lastWork.get(userId);
    return last ? { state: last.reason ?? 'home', since: last.endMinute } : { state: 'home', since: null };
  }

  function card(userId, { from, to }) {
    const { firstWeekday, paidBreakMinutes } = settings();
    const first = weekStart(from, firstWeekday);
    const personRule = rule(userId);
    return { ...buildCard({
      events: userEvents.all(userId, clock.dayRange(first).start, clock.dayRange(to).end).map(plain), adjustments: userAdjustments.all(userId, first, to).map(plain),
      rule: personRule, from, to, timeZone: clock.timeZone(), firstWeekday, paidBreakMinutes }), rule: personRule };
  }

  // Ora corretta: minuti UTC, mai nel futuro, durata massima 24 ore, senza sovrapporsi ad altre dello stesso tipo.
  function readEvent(body, current, nowMinute) {
    const kind = current?.kind ?? body.kind;
    if (!['work', 'break'].includes(kind)) fail(400, 'Scegli lavoro o pausa.');
    const startMinute = body.startMinute ?? current?.startMinute;
    const endMinute = body.endMinute === undefined ? current?.endMinute ?? null : body.endMinute;
    if (!Number.isSafeInteger(startMinute) || startMinute < 0 || (endMinute !== null && !Number.isSafeInteger(endMinute))) fail(400, 'Indica un orario valido.');
    if (startMinute > nowMinute || (endMinute !== null && endMinute > nowMinute)) fail(400, 'Una timbratura non può essere nel futuro.');
    if (endMinute !== null && endMinute < startMinute) fail(400, 'L’uscita deve seguire l’entrata.');
    if (endMinute !== null && endMinute - startMinute > 1440) fail(400, 'Una timbratura può durare al massimo 24 ore.');
    const reason = kind === 'break' || endMinute === null ? null : body.reason ?? current?.reason ?? 'home';
    if (reason !== null && !['home', 'lunch'].includes(reason)) fail(400, 'Scegli il motivo dell’uscita.');
    const note = body.note === undefined ? current?.note ?? '' : text(body.note, 'Nota', 500);
    return { kind, startMinute, endMinute, reason, note };
  }
  function checkOverlap(userId, event, id = '') {
    // Una timbratura aperta occupa tutto il tempo che segue: può essere solo l'ultima.
    if (overlap.get({ $user: userId, $kind: event.kind, $id: id, $start: event.startMinute, $end: event.endMinute ?? Number.MAX_SAFE_INTEGER })) {
      fail(409, 'La timbratura si sovrappone a un’altra.');
    }
  }
  // Chiusa o tolta l'entrata, una pausa rimasta aperta finisce con lei.
  function closeBreak(userId, minute) {
    const pause = !openEvent.get(userId, 'work') && openEvent.get(userId, 'break');
    if (pause) closeEvent.run(null, minute, null, pause.id);
  }
  const eventKeys = ['startMinute', 'endMinute', 'reason', 'note'];
  const adjustmentKeys = ['date', 'kind', 'leaveType', 'minutes', 'note'];

  function readAdjustment(body, current) {
    const value = { ...current, ...Object.fromEntries(adjustmentKeys.filter(key => body[key] !== undefined).map(key => [key, body[key]])) };
    if (!isDate(value.date)) fail(400, 'Indica una data valida.');
    if (!['regular', 'overtime', 'leave'].includes(value.kind)) fail(400, 'Scegli il tipo di rettifica delle ore.');
    if (!Number.isInteger(value.minutes) || !value.minutes || Math.abs(value.minutes) > 6000) fail(400, 'Indica le ore, diverse da zero e al massimo 100.');
    if (value.kind === 'leave') {
      if (value.minutes < 0) fail(400, 'Ferie e permessi si indicano con ore positive.');
      if (!value.leaveType || value.leaveType !== current?.leaveType && !definitions.isActive('leave-type', value.leaveType)) fail(400, 'Scegli un tipo di assenza disponibile.');
    } else value.leaveType = null;
    value.note = text(value.note, 'Nota', 500);
    return value;
  }
  function readMinutes(value, label, maximum) {
    if (value === null || value === undefined) return null;
    if (!Number.isInteger(value) || value < 0 || value > maximum) fail(400, label + ': indica un valore valido.');
    return value;
  }
  function readPeriod(body) {
    const { from, to } = readRange(body.from, body.to);
    const payDate = body.payDate || null;
    if (payDate !== null && (!isDate(payDate) || payDate < from)) fail(400, 'La data di paga non può precedere l’inizio del periodo.');
    return { from, to, payDate };
  }

  return {
    status, card, rule, settings, dateOf,
    history: (userId, { from, to }) => historyRows.all(userId, from, to).map(row => ({ ...row, changes: JSON.parse(row.changes) })),
    present: ({ from, to }) => presentUsers.all({ $from: from, $to: to, $start: clock.dayRange(from).start, $end: clock.dayRange(to).end }).map(plain),
    events: (userId, start, end) => userEvents.all(userId, start, end).map(plain),
    // Entrata, uscita (casa o pranzo) e pausa, con l'ora del server. La pausa lascia aperta l'entrata e non toglie ore.
    punch(person, action, now = Date.now()) {
      const minute = Math.floor(now / 60_000);
      const entered = new Date(now).toISOString();
      return write(() => {
        const { state } = status(person.id);
        if (action === 'in') {
          if (state === 'in') fail(409, 'Risulti già in servizio.');
          if (state === 'break') closeEvent.run(entered, minute, null, openEvent.get(person.id, 'break').id);
          else insertEvent.run(randomUUID(), person.id, person.name, 'work', entered, null, minute, null, null, '');
        } else if (['home', 'lunch', 'break'].includes(action)) {
          if (state === 'break') fail(409, 'Sei in pausa: rientra prima di timbrare l’uscita.');
          if (state !== 'in') fail(409, 'Non risulti in servizio.');
          if (action === 'break') insertEvent.run(randomUUID(), person.id, person.name, 'break', entered, null, minute, null, null, '');
          else closeEvent.run(entered, minute, action, openEvent.get(person.id, 'work').id);
        } else fail(400, 'Timbratura non valida.');
        return status(person.id);
      });
    },
    // La nota sulla propria timbratura è libera: serve a segnalare un errore a chi gestisce il personale.
    note(userId, id, body, author) {
      return write(() => {
        const current = eventById.get(id);
        if (!current || current.userId !== userId) fail(404, 'Timbratura non trovata.');
        const note = text(body.note, 'Nota', 500);
        if (note === current.note) return;
        if (!updateEvent.run(current.startMinute, current.endMinute, current.reason, note, id, body.version ?? null).changes) changed();
        record(current, dateOf(current.startMinute), 'noted', { note: [current.note, note] }, '', author);
      });
    },
    saveEvent(id, body, person, author, now = Date.now()) {
      const why = text(body.why, 'Motivo della correzione', 200, { required: true });
      return write(() => {
        const current = id && eventById.get(id);
        if (id && !current) fail(404, 'Timbratura non trovata.');
        const event = readEvent(body, current, Math.floor(now / 60_000));
        if (event.kind === 'break' && event.endMinute === null && !openEvent.get(current?.userId ?? person.id, 'work')) fail(400, 'Indica la fine della pausa.');
        if (id) {
          checkOverlap(current.userId, event, id);
          if (!updateEvent.run(event.startMinute, event.endMinute, event.reason, event.note, id, body.version ?? null).changes) changed();
        } else {
          checkOverlap(person.id, event);
          // Inserita a mano: senza ora registrata.
          insertEvent.run(id = randomUUID(), person.id, person.name, event.kind, null, null, event.startMinute, event.endMinute, event.reason, event.note);
        }
        const saved = plain(eventById.get(id));
        closeBreak(saved.userId, saved.endMinute ?? saved.startMinute);
        const changes = differences(current, saved, eventKeys);
        record(saved, dateOf(saved.startMinute), current ? 'corrected' : 'added', changes, why, author);
        return { event: saved, changes };
      });
    },
    removeEvent(id, body, author) {
      const why = text(body.why, 'Motivo della correzione', 200, { required: true });
      return write(() => {
        const current = eventById.get(id);
        if (!current) fail(404, 'Timbratura non trovata.');
        if (!deleteEvent.run(new Date().toISOString(), id, body.version ?? null).changes) changed();
        closeBreak(current.userId, current.endMinute ?? current.startMinute);
        const changes = differences(current, null, eventKeys);
        record(current, dateOf(current.startMinute), 'removed', changes, why, author);
        return { event: plain(current), changes };
      });
    },
    saveAdjustment(id, body, person, author) {
      return write(() => {
        const current = id ? adjustmentById.get(id) : null;
        if (id && !current) fail(404, 'Rettifica non trovata.');
        const value = readAdjustment(body, current ?? undefined);
        if (id) {
          if (!updateAdjustment.run(value.date, value.kind, value.leaveType, value.minutes, value.note, id, body.version ?? null).changes) changed();
        } else insertAdjustment.run(id = randomUUID(), person.id, person.name, value.date, value.kind, value.leaveType ?? null, value.minutes, value.note);
        const saved = plain(adjustmentById.get(id));
        const changes = differences(current, saved, adjustmentKeys);
        record(saved, saved.date, current ? 'adjustment-changed' : 'adjustment-added', changes, '', author);
        return { adjustment: saved, changes };
      });
    },
    removeAdjustment(id, body, author) {
      return write(() => {
        const current = adjustmentById.get(id);
        if (!current) fail(404, 'Rettifica non trovata.');
        if (!deleteAdjustment.run(new Date().toISOString(), id, body.version ?? null).changes) changed();
        const changes = differences(current, null, adjustmentKeys);
        record(current, current.date, 'adjustment-removed', changes, '', author);
        return { adjustment: plain(current), changes };
      });
    },
    saveSettings(body) {
      const { firstWeekday } = body;
      if (!Number.isInteger(firstWeekday) || firstWeekday < 0 || firstWeekday > 6) fail(400, 'Scegli il primo giorno della settimana.');
      const values = [readMinutes(body.paidBreakMinutes, 'Pausa retribuita', 480), readMinutes(body.dailyMinutes, 'Ore giornaliere', 1440), readMinutes(body.weeklyMinutes, 'Ore settimanali', 10_080)];
      return write(() => {
        if (!saveSettings.run(firstWeekday, ...values, body.version ?? null).changes) fail(409, 'Le regole sono cambiate. Aggiorna la finestra e riprova.');
        return settings();
      });
    },
    saveRule(userId, body) {
      const payroll = text(body.payrollId, 'Codice paga', 40);
      if (typeof body.custom !== 'boolean' || typeof body.exempt !== 'boolean') fail(400, 'Regola del dipendente non valida.');
      const daily = body.custom ? readMinutes(body.dailyMinutes, 'Ore giornaliere', 1440) : null;
      const weekly = body.custom ? readMinutes(body.weeklyMinutes, 'Ore settimanali', 10_080) : null;
      return write(() => {
        if (rule(userId).version !== body.version) fail(409, 'Le regole sono cambiate. Aggiorna la finestra e riprova.');
        saveRule.run({ $user: userId, $payroll: payroll, $custom: Number(body.custom), $daily: daily, $weekly: weekly, $exempt: Number(body.exempt) });
        return rule(userId);
      });
    },
    periods: {
      list: () => periodRows.all().map(plain),
      // Periodo che contiene la data; senza periodi configurati vale il mese.
      at(date) {
        const period = periodAt.get(date);
        if (period) return plain(period);
        const [year, month] = date.split('-').map(Number);
        return { id: null, from: date.slice(0, 8) + '01', to: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10), payDate: null };
      },
      save(id, body) {
        const { from, to, payDate } = readPeriod(body);
        return write(() => {
          if (periodOverlap.get({ $from: from, $to: to, $id: id ?? '' })) fail(409, 'Il periodo si sovrappone a un altro.');
          if (!id) insertPeriod.run(randomUUID(), from, to, payDate);
          else if (!updatePeriod.run(from, to, payDate, id, body.version ?? null).changes) fail(409, 'Il periodo è cambiato. Aggiorna la finestra e riprova.');
        });
      },
      // Serie: settimanale, ogni due settimane, metà mese o mensile, con la paga dopo i giorni indicati.
      generate({ from, interval, count, payAfterDays = 0 }) {
        if (!isDate(from)) fail(400, 'Indica una data valida.');
        if (!Number.isInteger(count) || count < 1 || count > 60) fail(400, 'Indica da 1 a 60 periodi.');
        if (!Number.isInteger(payAfterDays) || payAfterDays < 0 || payAfterDays > 60) fail(400, 'La paga può seguire la fine del periodo di 0–60 giorni.');
        if (!['week', 'fortnight', 'half-month', 'month'].includes(interval)) fail(400, 'Scegli la durata dei periodi.');
        const day = Number(from.slice(8));
        if (interval === 'half-month' && ![1, 16].includes(day)) fail(400, 'I periodi di metà mese iniziano il giorno 1 o 16.');
        if (interval === 'month' && day > 28) fail(400, 'I periodi mensili iniziano entro il giorno 28.');
        const next = start => {
          if (interval === 'week') return addDays(start, 7);
          if (interval === 'fortnight') return addDays(start, 14);
          const [year, month, date] = start.split('-').map(Number);
          if (interval === 'half-month' && date === 1) return start.slice(0, 8) + '16';
          return new Date(Date.UTC(year, month, interval === 'month' ? date : 1)).toISOString().slice(0, 10);
        };
        return write(() => {
          let start = from;
          for (let index = 0; index < count; index += 1) {
            const following = next(start);
            const to = addDays(following, -1);
            if (periodOverlap.get({ $from: start, $to: to, $id: '' })) fail(409, 'Il periodo si sovrappone a un altro.');
            insertPeriod.run(randomUUID(), start, to, addDays(to, payAfterDays));
            start = following;
          }
        });
      },
      remove: (id, version) => write(() => {
        if (!deletePeriod.run(id, version ?? null).changes) fail(409, 'Il periodo è cambiato. Aggiorna la finestra e riprova.');
      }),
    },
  };
}
