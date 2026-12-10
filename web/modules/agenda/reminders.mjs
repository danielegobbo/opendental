import { randomBytes } from 'node:crypto';
import { AvailabilityError } from './availability.mjs';

export function attachReminders(db, { write, getAppointment, confirmations, getPatientLanguage }) {
  write(() => {
    db.exec(`
    CREATE TABLE IF NOT EXISTS agenda_reminders (
      appointment_id TEXT PRIMARY KEY NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE,
      start_minute INTEGER NOT NULL,
      lead_minutes INTEGER NOT NULL,
      phone TEXT NOT NULL,
      language TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'sent', 'confirmed', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      retry_minute INTEGER NOT NULL DEFAULT 0,
      keep_on_move INTEGER NOT NULL DEFAULT 0 CHECK (keep_on_move IN (0, 1))
    ) STRICT;
  `);
    const columns = db.prepare('PRAGMA table_info(agenda_reminders)').all();
    if (!columns.some(column => column.name === 'keep_on_move')) {
      db.exec('ALTER TABLE agenda_reminders ADD COLUMN keep_on_move INTEGER NOT NULL DEFAULT 0 CHECK (keep_on_move IN (0, 1))');
    }
  });
  const byId = db.prepare(`SELECT token, state, lead_minutes AS leadMinutes, start_minute AS startMinute,
    keep_on_move AS keepOnMove, phone, language
    FROM agenda_reminders WHERE appointment_id = ?`);
  const byToken = db.prepare(`SELECT appointment_id AS appointmentId, state, start_minute AS startMinute
    FROM agenda_reminders WHERE token = ?`);
  const put = db.prepare(`INSERT INTO agenda_reminders (appointment_id, token, start_minute, lead_minutes, phone, language, keep_on_move, state)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'pending') ON CONFLICT(appointment_id) DO UPDATE SET
    token = excluded.token, start_minute = excluded.start_minute, lead_minutes = excluded.lead_minutes,
    phone = excluded.phone, language = excluded.language, keep_on_move = excluded.keep_on_move,
    state = 'pending', attempts = 0, retry_minute = 0`);
  const remove = db.prepare('DELETE FROM agenda_reminders WHERE appointment_id = ?');
  // Preparata al primo invio, quando l'anagrafica è collegata: esclude consenso negato e decesso.
  let dueQuery;
  const dueSql = `
    SELECT r.token, r.start_minute AS startMinute, r.phone, r.language, r.attempts
    FROM agenda_reminders r JOIN appointments a ON a.id = r.appointment_id
    WHERE r.state IN ('pending', 'sending') AND r.attempts < 5 AND r.retry_minute <= ?
      AND a.status = 'scheduled' AND a.completed_at IS NULL AND a.start_minute = r.start_minute
      AND r.start_minute > ? AND r.start_minute - r.lead_minutes <= ?
      AND COALESCE((SELECT status FROM appointment_confirmation_events WHERE appointment_id = a.id ORDER BY id DESC LIMIT 1), '') <> 'confirmed'
      AND NOT EXISTS (SELECT 1 FROM patient_registration g WHERE g.patient_id = a.patient_id
        AND (g.consent_sms = 'no' OR COALESCE(g.deceased_on, '') <> ''))
    ORDER BY r.start_minute LIMIT 1
  `;
  const due = { get: (...args) => (dueQuery ??= db.prepare(dueSql)).get(...args) };
  const claim = db.prepare(`UPDATE agenda_reminders SET state = 'sending', attempts = attempts + 1, retry_minute = ? WHERE token = ?`);
  const finish = db.prepare(`UPDATE agenda_reminders SET state = ?, retry_minute = ? WHERE token = ? AND state = 'sending'`);
  const expireLease = db.prepare(`UPDATE agenda_reminders SET state = 'failed' WHERE state = 'sending' AND attempts >= 5 AND retry_minute <= ?`);
  const markConfirmed = db.prepare(`UPDATE agenda_reminders SET state = 'confirmed' WHERE token = ?`);
  // Preparata al primo uso: l'anagrafica con consensi e decesso si collega dopo i promemoria.
  let visitQuery;
  const visit = {
    get: id => (visitQuery ??= db.prepare(`SELECT a.status, a.start_minute AS startMinute, p.id AS patientId, p.phone,
        COALESCE(r.consent_sms, '') AS consentSms, COALESCE(r.deceased_on, '') AS deceasedOn
      FROM appointments a JOIN patients p ON p.id = a.patient_id
      LEFT JOIN patient_registration r ON r.patient_id = p.id
      WHERE a.id = ? AND a.completed_at IS NULL`)).get(id),
  };

  function status(id) {
    const row = byId.get(id);
    if (!row) return { state: 'off' };
    const { state, leadMinutes, keepOnMove } = row;
    const appointment = getAppointment(id);
    if (appointment?.status !== 'scheduled' || row.startMinute !== appointment.startMinute) return { state: 'off' };
    const now = Math.floor(Date.now() / 60_000);
    const displayState = row.startMinute <= now && ['pending', 'sending'].includes(state) ? 'expired'
      : state === 'pending' && confirmations.statusOf(id) === 'confirmed' ? 'suppressed' : state;
    return { state: displayState, leadMinutes, keepOnMove: Boolean(keepOnMove),
      dueMinute: row.startMinute - leadMinutes };
  }

  function configure(id, leadMinutes, language, now, keepOnMove = false) {
    return write(() => {
      if (leadMinutes === null) {
        remove.run(id);
        return { state: 'off' };
      }
      const current = visit.get(id);
      if (!current || current.status !== 'scheduled' || current.startMinute <= now) {
        throw new AvailabilityError(409, 'Scegli un appuntamento futuro.');
      }
      // Il consenso dichiarato nella richiesta non supera un rifiuto registrato in anagrafica.
      if (current.consentSms === 'no') throw new AvailabilityError(409, 'Il paziente ha negato il consenso agli SMS in anagrafica.');
      if (current.deceasedOn) throw new AvailabilityError(409, 'Il paziente risulta deceduto.');
      const phone = current.phone.replace(/[ ().-]/g, '');
      if (!/^\+[1-9]\d{6,14}$/.test(phone)) throw new AvailabilityError(400, 'Il paziente deve avere un numero in formato internazionale.');
      const previous = byId.get(id);
      if (previous?.startMinute === current.startMinute && ['sending', 'sent', 'confirmed'].includes(previous.state)) {
        return status(id);
      }
      const token = previous?.startMinute === current.startMinute && previous.phone === phone
        ? previous.token : randomBytes(32).toString('base64url');
      put.run(id, token, current.startMinute, leadMinutes, phone,
        getPatientLanguage(current.patientId) || language, Number(keepOnMove));
      return status(id);
    });
  }

  // Called with the appointment update transaction already open.
  function reschedule(id, startMinute) {
    const previous = byId.get(id);
    if (!previous) return;
    const patientVisit = visit.get(id);
    if (!previous.keepOnMove || startMinute <= Math.floor(Date.now() / 60_000)
      || patientVisit?.phone.replace(/[ ().-]/g, '') !== previous.phone) {
      remove.run(id);
      return;
    }
    put.run(id, randomBytes(32).toString('base64url'), startMinute, previous.leadMinutes, previous.phone,
      getPatientLanguage(patientVisit.patientId) || previous.language, previous.keepOnMove);
  }

  function confirm(token, now) {
    return write(() => {
      const row = byToken.get(token);
      if (!row || !['sent', 'sending', 'confirmed'].includes(row.state) || row.startMinute <= now) return false;
      const appointment = getAppointment(row.appointmentId);
      if (appointment?.status !== 'scheduled' || appointment.startMinute !== row.startMinute) return false;
      if (row.state === 'confirmed') return true;
      confirmations.confirmFromReminder(appointment.id);
      markConfirmed.run(token);
      return true;
    });
  }

  async function deliver(send, now = Math.floor(Date.now() / 60_000)) {
    for (let index = 0; index < 25; index++) {
      const item = write(() => {
        expireLease.run(now);
        const row = due.get(now, now, now);
        if (row) claim.run(now + 2, row.token);
        return row;
      });
      if (!item) return;
      try {
        await send(item);
        finish.run('sent', 0, item.token);
      } catch {
        finish.run(item.attempts >= 4 ? 'failed' : 'pending', now + 5 * (item.attempts + 1), item.token);
      }
    }
  }

  return { status, configure, reschedule, confirm, deliver, invalidate: id => remove.run(id) };
}

// L'orario nel messaggio al paziente usa il fuso dello studio: un valore fisso oppure una funzione letta a ogni invio.
export function createReminderSender({ endpoint, key, publicOrigin, timeZone = 'Europe/Rome', fetchImpl = fetch }) {
  if (typeof timeZone !== 'function') {
    try {
      new Intl.DateTimeFormat('it-IT', { timeZone });
    } catch {
      throw new TypeError('Indica un fuso orario IANA valido per lo studio, per esempio Europe/Rome.');
    }
  }
  const zoneOf = typeof timeZone === 'function' ? timeZone : () => timeZone;
  if (!endpoint && !key && !publicOrigin) return undefined;
  // Il link di conferma deve essere raggiungibile dal paziente: serve l'origine pubblica HTTPS, disponibile solo con l'accesso OIDC.
  const message = 'Configura l’URL HTTPS del gateway SMS (AGENDA_SMS_ENDPOINT), la chiave (AGENDA_SMS_KEY_FILE) e l’origine pubblica HTTPS (OPENDENTAL_PUBLIC_ORIGIN, con accesso OIDC).';
  const parse = value => {
    try {
      return new URL(value);
    } catch {
      throw new TypeError(message);
    }
  };
  if (!endpoint || !publicOrigin) throw new TypeError(message);
  const receiver = parse(endpoint);
  const publicUrl = parse(publicOrigin);
  if (!key || [receiver, publicUrl].some(url => url.protocol !== 'https:' || url.username || url.password)
    || publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash) {
    throw new TypeError(message);
  }
  return async ({ token, phone, language, startMinute }) => {
    const link = new URL('/confirm-appointment', publicUrl);
    link.searchParams.set('lang', language);
    link.hash = token;
    const zone = zoneOf();
    const when = new Intl.DateTimeFormat(language, { dateStyle: 'short', timeStyle: 'short', timeZone: zone })
      .format(startMinute * 60_000) + (zone === 'UTC' ? ' UTC' : '');
    const text = language === 'it-IT'
      ? `Promemoria appuntamento ${when}. Conferma qui: ${link}`
      : `Lembrete de marcação ${when}. Confirme aqui: ${link}`;
    const response = await fetchImpl(receiver, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': token },
      body: JSON.stringify({ to: phone, text }),
    });
    if (!response.ok) throw new Error('Invio SMS non riuscito.');
  };
}
