import { randomBytes } from 'node:crypto';
import { AvailabilityError } from './availability.mjs';
import { createSmsGateway } from '../communications/gateways.mjs';

const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const internationalPhone = /^\+[1-9]\d{6,14}$/;
const phoneOf = value => (value ?? '').replace(/[ ().-]/g, '');
const newToken = () => randomBytes(32).toString('base64url');
const horizonMinutes = 60 * 1440;

// Promemoria degli appuntamenti: uno per appuntamento, impostato a mano (manual), dalla regola dello studio (rule)
// oppure disattivato a mano anche se la regola è attiva (off). Facoltativo un secondo invio più vicino alla visita (stage 1).
// La colonna address contiene il recapito del canale: numero internazionale per gli SMS, indirizzo per le e-mail.
export function attachReminders(db, { write, getAppointment, confirmations, getPatientLanguage }) {
  write(() => {
    db.exec(`
    CREATE TABLE IF NOT EXISTS agenda_reminders (
      appointment_id TEXT PRIMARY KEY NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE,
      start_minute INTEGER NOT NULL,
      lead_minutes INTEGER NOT NULL,
      address TEXT NOT NULL,
      language TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'sent', 'confirmed', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      retry_minute INTEGER NOT NULL DEFAULT 0,
      keep_on_move INTEGER NOT NULL DEFAULT 0 CHECK (keep_on_move IN (0, 1)),
      channel TEXT NOT NULL DEFAULT 'sms' CHECK (channel IN ('sms', 'email')),
      source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'rule', 'off')),
      second_lead_minutes INTEGER,
      stage INTEGER NOT NULL DEFAULT 0 CHECK (stage IN (0, 1))
    ) STRICT;
  `);
    const names = db.prepare('PRAGMA table_info(agenda_reminders)').all().map(column => column.name);
    if (!names.includes('keep_on_move')) {
      db.exec('ALTER TABLE agenda_reminders ADD COLUMN keep_on_move INTEGER NOT NULL DEFAULT 0 CHECK (keep_on_move IN (0, 1))');
    }
    // Archivi precedenti: il recapito era solo telefonico.
    if (names.includes('phone') && !names.includes('address')) db.exec('ALTER TABLE agenda_reminders RENAME COLUMN phone TO address');
    if (!names.includes('channel')) {
      db.exec(`ALTER TABLE agenda_reminders ADD COLUMN channel TEXT NOT NULL DEFAULT 'sms' CHECK (channel IN ('sms', 'email'))`);
    }
    if (!names.includes('source')) {
      db.exec(`ALTER TABLE agenda_reminders ADD COLUMN source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'rule', 'off'))`);
    }
    if (!names.includes('second_lead_minutes')) db.exec('ALTER TABLE agenda_reminders ADD COLUMN second_lead_minutes INTEGER');
    if (!names.includes('stage')) db.exec('ALTER TABLE agenda_reminders ADD COLUMN stage INTEGER NOT NULL DEFAULT 0 CHECK (stage IN (0, 1))');
  });
  const byId = db.prepare(`SELECT token, state, lead_minutes AS leadMinutes, start_minute AS startMinute,
    keep_on_move AS keepOnMove, address, language, channel, source, second_lead_minutes AS secondLeadMinutes, stage
    FROM agenda_reminders WHERE appointment_id = ?`);
  const byToken = db.prepare(`SELECT appointment_id AS appointmentId, state, start_minute AS startMinute, stage
    FROM agenda_reminders WHERE token = ? AND source <> 'off'`);
  const put = db.prepare(`INSERT INTO agenda_reminders (appointment_id, token, start_minute, lead_minutes, address, language,
      keep_on_move, channel, source, second_lead_minutes, state)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending') ON CONFLICT(appointment_id) DO UPDATE SET
    token = excluded.token, start_minute = excluded.start_minute, lead_minutes = excluded.lead_minutes,
    address = excluded.address, language = excluded.language, keep_on_move = excluded.keep_on_move,
    channel = excluded.channel, source = excluded.source, second_lead_minutes = excluded.second_lead_minutes,
    state = 'pending', attempts = 0, retry_minute = 0, stage = 0`);
  const moveOff = db.prepare(`UPDATE agenda_reminders SET start_minute = ? WHERE appointment_id = ? AND source = 'off'`);
  const remove = db.prepare('DELETE FROM agenda_reminders WHERE appointment_id = ?');
  // Preparata al primo invio, quando l'anagrafica è collegata: esclude consenso negato al canale e decesso.
  // I promemoria della regola dello studio richiedono il consenso esplicito al canale.
  let dueQuery;
  const dueSql = `
    SELECT r.token, r.start_minute AS startMinute, r.address, r.channel, r.language, r.attempts, r.stage,
      r.second_lead_minutes AS secondLeadMinutes
    FROM agenda_reminders r JOIN appointments a ON a.id = r.appointment_id
    WHERE r.source <> 'off' AND r.state IN ('pending', 'sending') AND r.attempts < 5 AND r.retry_minute <= ?
      AND a.status = 'scheduled' AND a.completed_at IS NULL AND a.start_minute = r.start_minute
      AND r.start_minute > ?
      AND r.start_minute - CASE WHEN r.stage = 1 THEN COALESCE(r.second_lead_minutes, 0) ELSE r.lead_minutes END <= ?
      AND COALESCE((SELECT status FROM appointment_confirmation_events WHERE appointment_id = a.id ORDER BY id DESC LIMIT 1), '') <> 'confirmed'
      AND NOT EXISTS (SELECT 1 FROM patient_registration g WHERE g.patient_id = a.patient_id
        AND ((r.channel = 'sms' AND g.consent_sms = 'no') OR (r.channel = 'email' AND g.consent_email = 'no')
          OR COALESCE(g.deceased_on, '') <> '' OR instr(',' || COALESCE(g.message_opt_outs, '') || ',', ',reminder,') > 0))
      AND (r.source = 'manual' OR EXISTS (SELECT 1 FROM patient_registration g WHERE g.patient_id = a.patient_id
        AND CASE r.channel WHEN 'sms' THEN g.consent_sms ELSE g.consent_email END = 'yes'))
    ORDER BY r.start_minute LIMIT 1
  `;
  const due = { get: (...args) => (dueQuery ??= db.prepare(dueSql)).get(...args) };
  const claim = db.prepare(`UPDATE agenda_reminders SET state = 'sending', attempts = attempts + 1, retry_minute = ? WHERE token = ?`);
  const finish = db.prepare(`UPDATE agenda_reminders SET state = ?, retry_minute = ? WHERE token = ? AND state = 'sending'`);
  const toSecond = db.prepare(`UPDATE agenda_reminders SET stage = 1, state = 'pending', attempts = 0, retry_minute = 0
    WHERE token = ? AND state = 'sending'`);
  const expireLease = db.prepare(`UPDATE agenda_reminders SET state = 'failed' WHERE state = 'sending' AND attempts >= 5 AND retry_minute <= ?`);
  const markConfirmed = db.prepare(`UPDATE agenda_reminders SET state = 'confirmed' WHERE token = ?`);
  const confirmAppointment = db.prepare(`UPDATE agenda_reminders SET state = 'confirmed'
    WHERE appointment_id = ? AND source <> 'off' AND state IN ('pending', 'sending', 'sent')`);
  // Regola cambiata: i promemoria della regola non ancora inviati vengono ricreati con i nuovi valori.
  const dropRulePending = db.prepare(`DELETE FROM agenda_reminders
    WHERE source = 'rule' AND stage = 0 AND state = 'pending' AND attempts = 0`);
  const closeRuleSecond = db.prepare(`UPDATE agenda_reminders SET state = 'sent', second_lead_minutes = NULL
    WHERE source = 'rule' AND stage = 1 AND state = 'pending'`);
  const updateRuleSecond = db.prepare(`UPDATE agenda_reminders SET second_lead_minutes = ?
    WHERE source = 'rule' AND stage = 1 AND state = 'pending'`);
  // Canale della regola cambiato: il secondo promemoria già programmato sul canale precedente non parte.
  const closeRuleSecondChannel = db.prepare(`UPDATE agenda_reminders SET state = 'sent', second_lead_minutes = NULL
    WHERE source = 'rule' AND stage = 1 AND state = 'pending' AND channel <> ?`);
  // Preparata al primo uso: l'anagrafica con consensi e decesso si collega dopo i promemoria.
  let visitQuery;
  const visit = {
    get: id => (visitQuery ??= db.prepare(`SELECT a.status, a.start_minute AS startMinute, p.id AS patientId, p.phone,
        COALESCE(r.email, '') AS email, COALESCE(r.consent_sms, '') AS consentSms,
        COALESCE(r.consent_email, '') AS consentEmail, COALESCE(r.deceased_on, '') AS deceasedOn,
        COALESCE(r.message_opt_outs, '') AS optOuts
      FROM appointments a JOIN patients p ON p.id = a.patient_id
      LEFT JOIN patient_registration r ON r.patient_id = p.id
      WHERE a.id = ? AND a.completed_at IS NULL`)).get(id),
  };
  let candidateQuery;
  const candidates = {
    all: (...args) => (candidateQuery ??= db.prepare(`
      SELECT a.id, a.start_minute AS startMinute, p.phone, COALESCE(g.email, '') AS email,
        COALESCE(g.consent_sms, '') AS consentSms, COALESCE(g.consent_email, '') AS consentEmail,
        COALESCE(g.preferred_confirmation_channel, '') AS preferredConfirmation,
        COALESCE(g.preferred_contact_channel, '') AS preferredContact, COALESCE(g.preferred_language, '') AS language
      FROM appointments a JOIN patients p ON p.id = a.patient_id LEFT JOIN patient_registration g ON g.patient_id = p.id
      WHERE a.status = 'scheduled' AND a.completed_at IS NULL AND a.start_minute > ? AND a.start_minute <= ?
        AND g.archived_at IS NULL AND COALESCE(g.deceased_on, '') = ''
        AND instr(',' || COALESCE(g.message_opt_outs, '') || ',', ',reminder,') = 0
        AND NOT EXISTS (SELECT 1 FROM agenda_reminders r WHERE r.appointment_id = a.id)
        AND COALESCE((SELECT status FROM appointment_confirmation_events WHERE appointment_id = a.id ORDER BY id DESC LIMIT 1), '') <> 'confirmed'
      ORDER BY a.start_minute LIMIT 500`)).all(...args),
  };

  function status(id) {
    const row = byId.get(id);
    if (!row) return { state: 'off' };
    if (row.source === 'off') return { state: 'off', disabled: true };
    const { state, leadMinutes, keepOnMove, channel, source, secondLeadMinutes, stage } = row;
    const appointment = getAppointment(id);
    if (appointment?.status !== 'scheduled' || row.startMinute !== appointment.startMinute) return { state: 'off' };
    const now = Math.floor(Date.now() / 60_000);
    const displayState = row.startMinute <= now && ['pending', 'sending'].includes(state) ? 'expired'
      : state === 'pending' && confirmations.statusOf(id) === 'confirmed' ? 'suppressed' : state;
    return { state: displayState, leadMinutes, keepOnMove: Boolean(keepOnMove), channel, source,
      ...(secondLeadMinutes !== null && { secondLeadMinutes }), ...(stage === 1 && { firstSent: true }),
      dueMinute: row.startMinute - (stage === 1 ? secondLeadMinutes ?? 0 : leadMinutes) };
  }

  function addressFor(current, channel) {
    if (channel === 'email') {
      if (current.consentEmail === 'no') throw new AvailabilityError(409, 'Il paziente ha negato il consenso alle e-mail in anagrafica.');
      if (!validEmail.test(current.email)) throw new AvailabilityError(400, 'Il paziente deve avere un indirizzo e-mail in anagrafica.');
      return current.email;
    }
    // Il consenso dichiarato nella richiesta non supera un rifiuto registrato in anagrafica.
    if (current.consentSms === 'no') throw new AvailabilityError(409, 'Il paziente ha negato il consenso agli SMS in anagrafica.');
    const phone = phoneOf(current.phone);
    if (!internationalPhone.test(phone)) throw new AvailabilityError(400, 'Il paziente deve avere un numero in formato internazionale.');
    return phone;
  }

  function configure(id, leadMinutes, language, now, keepOnMove = false, { channel = 'sms', secondLeadMinutes = null } = {}) {
    return write(() => {
      if (leadMinutes === null) {
        // Disattivazione esplicita: resta registrata così la regola automatica non la riattiva.
        const appointment = getAppointment(id);
        if (!appointment) {
          remove.run(id);
          return { state: 'off' };
        }
        put.run(id, newToken(), appointment.startMinute, 0, '', '', 0, 'sms', 'off', null);
        return status(id);
      }
      const current = visit.get(id);
      if (!current || current.status !== 'scheduled' || current.startMinute <= now) {
        throw new AvailabilityError(409, 'Scegli un appuntamento futuro.');
      }
      if (current.deceasedOn) throw new AvailabilityError(409, 'Il paziente risulta deceduto.');
      if (current.optOuts.split(',').includes('reminder')) {
        throw new AvailabilityError(409, 'Il paziente ha rifiutato i promemoria degli appuntamenti in anagrafica.');
      }
      const address = addressFor(current, channel);
      const previous = byId.get(id);
      const active = previous && previous.source !== 'off';
      if (active && previous.startMinute === current.startMinute && ['sending', 'sent', 'confirmed'].includes(previous.state)) {
        return status(id);
      }
      const token = active && previous.startMinute === current.startMinute && previous.address === address && previous.channel === channel
        ? previous.token : newToken();
      put.run(id, token, current.startMinute, leadMinutes, address,
        getPatientLanguage(current.patientId) || language, Number(keepOnMove), channel, 'manual', secondLeadMinutes);
      return status(id);
    });
  }

  // Called with the appointment update transaction already open.
  function reschedule(id, startMinute) {
    const previous = byId.get(id);
    if (!previous) return;
    if (previous.source === 'off') {
      moveOff.run(startMinute, id);
      return;
    }
    const patientVisit = visit.get(id);
    const address = patientVisit && (previous.channel === 'email' ? patientVisit.email : phoneOf(patientVisit.phone));
    // I promemoria della regola si ricreano al passaggio successivo con il nuovo orario.
    if (previous.source !== 'manual' || !previous.keepOnMove || startMinute <= Math.floor(Date.now() / 60_000)
      || address !== previous.address) {
      remove.run(id);
      return;
    }
    put.run(id, newToken(), startMinute, previous.leadMinutes, previous.address,
      getPatientLanguage(patientVisit.patientId) || previous.language, previous.keepOnMove, previous.channel, 'manual',
      previous.secondLeadMinutes);
  }

  function confirm(token, now) {
    return write(() => {
      const row = byToken.get(token);
      if (!row || row.startMinute <= now) return false;
      // In attesa vale solo il secondo promemoria: il primo invio con lo stesso link è già partito.
      if (!['sent', 'sending', 'confirmed'].includes(row.state) && !(row.state === 'pending' && row.stage === 1)) return false;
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
        await send({ ...item, phone: item.address });
        const second = item.stage === 0 && item.secondLeadMinutes !== null && item.startMinute - item.secondLeadMinutes > now;
        if (second) toSecond.run(item.token);
        else finish.run('sent', 0, item.token);
      } catch {
        finish.run(item.attempts >= 4 ? 'failed' : 'pending', now + 5 * (item.attempts + 1), item.token);
      }
    }
  }

  // Canale della regola: «preferred» segue il canale preferito per le conferme (o di contatto) del paziente;
  // chi preferisce telefono o visita non riceve messaggi automatici.
  function ruleChannel(rule, row, channels) {
    const preferred = row.preferredConfirmation || row.preferredContact;
    if (preferred === 'phone' || preferred === 'in-person') return null;
    const order = rule.reminderChannel !== 'preferred' ? [rule.reminderChannel]
      : preferred === 'email' ? ['email', 'sms'] : ['sms', 'email'];
    for (const channel of order) {
      if (!channels.includes(channel)) continue;
      if ((channel === 'sms' ? row.consentSms : row.consentEmail) !== 'yes') continue;
      const address = channel === 'sms' ? phoneOf(row.phone) : row.email;
      if (channel === 'sms' ? internationalPhone.test(address) : validEmail.test(address)) return { channel, address };
    }
    return null;
  }

  // Regola dello studio (Gestione › Promemoria automatici): crea i promemoria mancanti per le visite future
  // dei pazienti con consenso al canale. Restituisce quanti promemoria sono stati creati.
  function syncRule(rule, now, channels = []) {
    if (!rule?.reminderEnabled || !channels.length) return 0;
    return write(() => {
      let created = 0;
      for (const row of candidates.all(now, now + horizonMinutes)) {
        const target = ruleChannel(rule, row, channels);
        if (!target) continue;
        put.run(row.id, newToken(), row.startMinute, rule.reminderLeadHours * 60, target.address, row.language || 'it-IT', 0,
          target.channel, 'rule', rule.reminderSecondHours ? rule.reminderSecondHours * 60 : null);
        created++;
      }
      return created;
    });
  }

  // Dopo il salvataggio della regola: i promemoria della regola non ancora partiti seguono i nuovi valori.
  function applyRule(rule) {
    write(() => {
      dropRulePending.run();
      if (!rule.reminderEnabled || !rule.reminderSecondHours) closeRuleSecond.run();
      else updateRuleSecond.run(rule.reminderSecondHours * 60);
      if (rule.reminderChannel !== 'preferred') closeRuleSecondChannel.run(rule.reminderChannel);
    });
  }

  return {
    status, configure, reschedule, confirm, deliver, syncRule, applyRule,
    invalidate: id => remove.run(id),
    // Conferma ricevuta per altra via (risposta del paziente): nessun altro promemoria per la visita.
    markAppointmentConfirmed: id => confirmAppointment.run(id),
  };
}

function reminderText(language, when, link, replyHint) {
  const italian = language === 'it-IT';
  if (link) return italian ? `Promemoria appuntamento ${when}. Conferma qui: ${link}` : `Lembrete de marcação ${when}. Confirme aqui: ${link}`;
  if (replyHint) return italian ? `Promemoria appuntamento ${when}. Rispondi C per confermare.` : `Lembrete de marcação ${when}. Responda C para confirmar.`;
  return italian ? `Promemoria appuntamento ${when}.` : `Lembrete de marcação ${when}.`;
}

// Invio dei promemoria tramite i gateway configurati. L'orario nel messaggio usa il fuso dello studio:
// un valore fisso oppure una funzione letta a ogni invio. Il link di conferma richiede l'origine pubblica HTTPS
// (OPENDENTAL_PUBLIC_ORIGIN, solo con accesso OIDC): senza origine il promemoria parte senza link.
export function createReminderSender({ endpoint, key, publicOrigin, timeZone = 'Europe/Rome', fetchImpl = fetch, sms, email,
  replyHint = false, studioName = () => '' } = {}) {
  if (typeof timeZone !== 'function') {
    try {
      new Intl.DateTimeFormat('it-IT', { timeZone });
    } catch {
      throw new TypeError('Indica un fuso orario IANA valido per lo studio, per esempio Europe/Rome.');
    }
  }
  const zoneOf = typeof timeZone === 'function' ? timeZone : () => timeZone;
  const smsGateway = sms ?? createSmsGateway({ endpoint, key, fetchImpl });
  if (!smsGateway && !email) return undefined;
  let publicUrl = null;
  if (publicOrigin) {
    const message = 'L’origine pubblica (OPENDENTAL_PUBLIC_ORIGIN) deve essere un’origine HTTPS senza percorso.';
    try {
      publicUrl = new URL(publicOrigin);
    } catch {
      throw new TypeError(message);
    }
    if (publicUrl.protocol !== 'https:' || publicUrl.username || publicUrl.password || publicUrl.pathname !== '/'
      || publicUrl.search || publicUrl.hash) throw new TypeError(message);
  }
  const sender = async ({ token, channel = 'sms', address, phone, language, startMinute, stage = 0 }) => {
    const gateway = channel === 'email' ? email : smsGateway;
    if (!gateway) throw new Error('Gateway non configurato.');
    let link = '';
    if (publicUrl) {
      const url = new URL('/confirm-appointment', publicUrl);
      url.searchParams.set('lang', language);
      url.hash = token;
      link = url.toString();
    }
    const zone = zoneOf();
    const when = new Intl.DateTimeFormat(language, { dateStyle: 'short', timeStyle: 'short', timeZone: zone })
      .format(startMinute * 60_000) + (zone === 'UTC' ? ' UTC' : '');
    const text = reminderText(language, when, link, replyHint);
    // Il secondo promemoria ha una chiave di idempotenza distinta: il gateway non lo scarta come ripetizione del primo.
    const idempotencyKey = stage === 1 ? token + '.2' : token;
    const to = address ?? phone;
    if (channel === 'email') {
      const studio = studioName();
      const subject = (language === 'it-IT' ? 'Promemoria appuntamento' : 'Lembrete de marcação') + (studio ? ' · ' + studio : '');
      await gateway.send({ to, subject, text, key: idempotencyKey });
    } else {
      await gateway.send({ to, text, key: idempotencyKey });
    }
  };
  sender.channels = [smsGateway && 'sms', email && 'email'].filter(Boolean);
  sender.withLink = Boolean(publicUrl);
  return sender;
}
