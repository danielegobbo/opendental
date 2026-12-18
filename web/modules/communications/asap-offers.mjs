import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { normalizeAddress } from './address.mjs';
import { CommunicationError } from './settings.mjs';
import { translate } from '../agenda/public/i18n.mjs';

// Offerte ASAP dalla lista d'attesa: un'offerta per fascia con un link personale per ogni destinatario.
// Il token casuale resta al paziente; nell'archivio si conserva solo l'impronta SHA-256.
const hashOf = token => createHash('sha256').update(token).digest('hex');
export const offerTokenPattern = /^[A-Za-z0-9_-]{43}$/;
const minuteNow = () => Math.floor(Date.now() / 60_000);
const maxRecipients = 10;

function effectiveStatus(offer, now) {
  return offer.status === 'open' && offer.expiresMinute <= now ? 'expired' : offer.status;
}

// SMS se c'è un cellulare internazionale con consenso non negato, altrimenti e-mail con consenso.
function contactFor(patient) {
  // Chi ha rifiutato link di prenotazione e posti liberi non riceve offerte.
  if (!patient || patient.archivedAt || patient.deceasedOn || (patient.messageOptOuts ?? '').split(',').includes('booking')) {
    return { channel: null, address: null };
  }
  if (patient.consentSms !== 'no') {
    const sms = normalizeAddress('sms', patient.phone);
    if (sms) return { channel: 'sms', address: sms };
  }
  if (patient.consentEmail !== 'no') {
    const email = normalizeAddress('email', patient.email);
    if (email) return { channel: 'email', address: email };
  }
  return { channel: null, address: null };
}

export function attachAsapOffers(db, write, { findWaitlistMatches, saveWithin, getAppointment, patientRegistry, studio, sendMessageWithin }) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS asap_offers (
      id TEXT PRIMARY KEY NOT NULL,
      operatory_id TEXT NOT NULL,
      start_minute INTEGER NOT NULL,
      duration INTEGER NOT NULL CHECK (duration BETWEEN 5 AND 540),
      status TEXT NOT NULL CHECK (status IN ('open', 'assigned', 'expired', 'cancelled')),
      expires_minute INTEGER NOT NULL,
      appointment_id TEXT,
      assigned_patient_id TEXT,
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      assigned_at TEXT,
      closed_at TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS asap_offers_created ON asap_offers (created_at DESC);
    CREATE TABLE IF NOT EXISTS asap_offer_recipients (
      id TEXT PRIMARY KEY NOT NULL,
      offer_id TEXT NOT NULL REFERENCES asap_offers(id) ON DELETE CASCADE,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      appointment_id TEXT NOT NULL,
      waitlist_id TEXT NOT NULL,
      provider_id TEXT,
      token_hash TEXT UNIQUE,
      channel TEXT CHECK (channel IS NULL OR channel IN ('sms', 'email')),
      address TEXT,
      outbound_id TEXT REFERENCES outbound_messages(id),
      skip_reason TEXT NOT NULL DEFAULT '',
      opened_at TEXT,
      open_count INTEGER NOT NULL DEFAULT 0,
      response TEXT NOT NULL DEFAULT '' CHECK (response IN ('', 'accepted')),
      responded_at TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS asap_offer_recipients_offer ON asap_offer_recipients (offer_id);
    CREATE INDEX IF NOT EXISTS asap_offer_recipients_patient ON asap_offer_recipients (patient_id);
  `));
  const offerColumns = `o.id, o.operatory_id AS operatoryId, o.start_minute AS startMinute, o.duration, o.status,
    o.expires_minute AS expiresMinute, o.appointment_id AS appointmentId, o.assigned_patient_id AS assignedPatientId,
    o.created_at AS createdAt, o.created_by AS createdBy, o.assigned_at AS assignedAt, o.closed_at AS closedAt, o.version`;
  const recipientColumns = `r.id, r.offer_id AS offerId, r.patient_id AS patientId, r.appointment_id AS appointmentId,
    r.waitlist_id AS waitlistId, r.provider_id AS providerId, r.token_hash AS tokenHash, r.channel, r.address,
    r.outbound_id AS outboundId, r.skip_reason AS skipReason, r.opened_at AS openedAt, r.open_count AS openCount,
    r.response, r.responded_at AS respondedAt, r.version, p.first_name AS firstName, p.last_name AS lastName,
    m.state AS deliveryState, m.last_error AS deliveryError`;
  const offerById = db.prepare(`SELECT ${offerColumns} FROM asap_offers o WHERE o.id = ?`);
  const offerRows = db.prepare(`SELECT ${offerColumns} FROM asap_offers o ORDER BY o.created_at DESC, o.rowid DESC LIMIT 100`);
  const recipientsForOffer = db.prepare(`SELECT ${recipientColumns}
    FROM asap_offer_recipients r JOIN patients p ON p.id = r.patient_id
    LEFT JOIN outbound_messages m ON m.id = r.outbound_id
    WHERE r.offer_id = ? ORDER BY r.rowid`);
  const recipientByToken = db.prepare(`SELECT ${recipientColumns}
    FROM asap_offer_recipients r JOIN patients p ON p.id = r.patient_id
    LEFT JOIN outbound_messages m ON m.id = r.outbound_id WHERE r.token_hash = ?`);
  const insertOffer = db.prepare(`INSERT INTO asap_offers (id, operatory_id, start_minute, duration, status, expires_minute,
    created_at, created_by, version) VALUES (?, ?, ?, ?, 'open', ?, ?, ?, 1)`);
  const insertRecipient = db.prepare(`INSERT INTO asap_offer_recipients (id, offer_id, patient_id, appointment_id, waitlist_id,
    provider_id, token_hash, channel, address, outbound_id, skip_reason, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`);
  const assignOffer = db.prepare(`UPDATE asap_offers SET status = 'assigned', appointment_id = ?, assigned_patient_id = ?,
    assigned_at = ?, closed_at = ?, version = version + 1 WHERE id = ? AND version = ? AND status = 'open'`);
  const acceptRecipient = db.prepare(`UPDATE asap_offer_recipients SET response = 'accepted', responded_at = ?,
    version = version + 1 WHERE id = ? AND response = ''`);
  const openRecipient = db.prepare(`UPDATE asap_offer_recipients SET opened_at = COALESCE(opened_at, ?),
    open_count = open_count + 1 WHERE id = ?`);
  const cancelOffer = db.prepare(`UPDATE asap_offers SET status = 'cancelled', closed_at = ?, version = version + 1
    WHERE id = ? AND version = ? AND status = 'open'`);
  const expireOffer = db.prepare(`UPDATE asap_offers SET status = 'expired', closed_at = ?, version = version + 1
    WHERE id = ? AND status = 'open'`);
  const cancelQueued = db.prepare(`UPDATE outbound_messages SET state = 'cancelled', last_error = 'offer', version = version + 1
    WHERE state = 'pending' AND id IN (SELECT outbound_id FROM asap_offer_recipients WHERE offer_id = ? AND outbound_id IS NOT NULL)`);
  const cancelOtherQueued = db.prepare(`UPDATE outbound_messages SET state = 'cancelled', last_error = 'offer', version = version + 1
    WHERE state = 'pending' AND id IN (SELECT outbound_id FROM asap_offer_recipients
      WHERE offer_id = ? AND outbound_id IS NOT NULL AND id <> ?)`);

  function recipientView(row) {
    const skipped = !row.outboundId;
    return {
      id: row.id, patientId: row.patientId, patientName: row.firstName + ' ' + row.lastName,
      channel: row.channel ?? null,
      state: skipped ? 'skipped' : row.deliveryState ?? 'pending',
      ...((row.deliveryError || row.skipReason) && { reason: row.deliveryError || row.skipReason }),
      opened: row.openCount > 0, openedAt: row.openedAt ?? null, openCount: row.openCount,
      response: row.response || null, respondedAt: row.respondedAt ?? null,
    };
  }

  function offerView(row, now) {
    const recipients = recipientsForOffer.all(row.id).map(recipientView);
    const accepted = recipients.find(recipient => recipient.response === 'accepted');
    return {
      id: row.id, operatoryId: row.operatoryId, startMinute: row.startMinute, duration: row.duration,
      status: effectiveStatus(row, now), expiresMinute: row.expiresMinute,
      createdAt: row.createdAt, createdBy: row.createdBy, assignedAt: row.assignedAt, closedAt: row.closedAt,
      appointmentId: row.appointmentId, assignedPatientId: row.assignedPatientId,
      ...(accepted && { acceptedRecipientId: accepted.id }),
      version: row.version, recipients,
    };
  }

  function list({ now = minuteNow() } = {}) {
    return offerRows.all().map(row => offerView(row, now));
  }

  function get(id, now = minuteNow()) {
    const row = offerById.get(id);
    return row ? offerView(row, now) : null;
  }

  function create({ operatoryId, startMinute, duration, expiresInMinutes = 1440, entryIds = null,
    actor = 'Demo locale', origin = '', language = 'it-IT', now = minuteNow() } = {}) {
    const chairs = studio.operatories.list().map(chair => chair.id);
    if (!chairs.includes(operatoryId) || !Number.isSafeInteger(startMinute) || !Number.isInteger(duration)
      || duration < 5 || duration > 540 || duration % 5) {
      throw new TypeError('Scegli la fascia e i pazienti della lista d’attesa.');
    }
    if (expiresInMinutes !== null && expiresInMinutes !== undefined
      && (!Number.isInteger(expiresInMinutes) || expiresInMinutes < 1 || expiresInMinutes > 43200)) {
      throw new TypeError('Indica una scadenza dell’offerta valida, fino a 30 giorni.');
    }
    if (entryIds !== null && entryIds !== undefined
      && (!Array.isArray(entryIds) || !entryIds.length || entryIds.length > maxRecipients
        || entryIds.some(id => typeof id !== 'string') || new Set(entryIds).size !== entryIds.length)) {
      throw new TypeError('Scegli fino a 10 pazienti della lista d’attesa.');
    }
    if (startMinute <= now) throw new CommunicationError(409, 'La fascia è già passata.');
    const deadline = expiresInMinutes ?? 1440;
    const expiresMinute = Math.min(startMinute, now + deadline);
    if (expiresMinute <= now) throw new CommunicationError(409, 'La fascia è già passata.');
    return write(() => {
      const matches = findWaitlistMatches({ operatoryId, startMinute, duration, now })
        .filter(entry => entry.slotStartMinute === startMinute && entry.duration === duration);
      let chosen;
      if (entryIds) {
        const byEntry = new Map(matches.map(entry => [entry.id, entry]));
        if (entryIds.some(id => !byEntry.has(id))) {
          throw new CommunicationError(409, 'La lista d’attesa è cambiata: alcuni pazienti non sono più compatibili con la fascia. Aggiorna l’elenco.');
        }
        chosen = entryIds.map(id => byEntry.get(id));
      } else {
        chosen = matches.slice(0, maxRecipients);
      }
      if (!chosen.length) throw new CommunicationError(409, 'Nessun paziente in lista d’attesa è compatibile con questa fascia.');
      const timeZone = studio.settings.get().timeZone;
      const studioName = studio.profile.get().name;
      const planned = chosen.map(entry => {
        const patient = patientRegistry.get(entry.patientId);
        return { ...entry, patient, ...contactFor(patient) };
      });
      if (!planned.some(item => item.channel)) {
        throw new CommunicationError(409, 'Nessun paziente in attesa ha un recapito utilizzabile per l’offerta.');
      }
      const id = randomUUID();
      insertOffer.run(id, operatoryId, startMinute, duration, expiresMinute, new Date().toISOString(), actor);
      const sent = [];
      const skipped = [];
      for (const item of planned) {
        const name = item.firstName + ' ' + item.lastName;
        const recipientId = randomUUID();
        if (!item.channel) {
          const reason = 'Nessun recapito disponibile con consenso.';
          insertRecipient.run(recipientId, id, item.patientId, item.appointmentId, item.id, item.providerId ?? null,
            null, null, null, null, reason);
          skipped.push({ name, reason });
          continue;
        }
        const token = randomBytes(32).toString('base64url');
        const target = item.patient.preferredLanguage || language;
        const link = origin + '/offer?lang=' + encodeURIComponent(target) + '#' + token;
        const when = new Intl.DateTimeFormat(target, { dateStyle: 'full', timeStyle: 'short', timeZone })
          .format(startMinute * 60_000);
        const text = translate(target, '{0}: un posto è tornato libero il {1} ({2} minuti). Accetta qui: {3}.',
          studioName || translate(target, 'Lo studio'), when, duration, link);
        const subject = item.channel === 'email'
          ? [translate(target, 'Offerta per un posto libero'), studioName].filter(Boolean).join(' · ') : '';
        const shown = translate(target, 'Offerta per un posto libero inviata: {0}.', when);
        const outboundId = sendMessageWithin(item.patientId,
          { kind: 'booking', channel: item.channel, address: item.address, subject, text, shown }, actor);
        insertRecipient.run(recipientId, id, item.patientId, item.appointmentId, item.id, item.providerId ?? null,
          hashOf(token), item.channel, item.address, outboundId, '');
        sent.push(name);
      }
      return { offer: offerView(offerById.get(id), now), sent, skipped };
    });
  }

  // Apertura del link personale: registra l'apertura e restituisce lo stato corrente dell'offerta.
  function view(token, { now = minuteNow() } = {}) {
    if (typeof token !== 'string' || !offerTokenPattern.test(token)) return null;
    return write(() => {
      const recipient = recipientByToken.get(hashOf(token));
      if (!recipient) return null;
      const offer = offerById.get(recipient.offerId);
      if (!offer) return null;
      openRecipient.run(new Date().toISOString(), recipient.id);
      const status = effectiveStatus(offer, now);
      return {
        status,
        studio: studio.profile.get().name,
        timeZone: studio.settings.get().timeZone,
        startMinute: offer.startMinute,
        duration: offer.duration,
        expiresMinute: offer.expiresMinute,
        firstName: recipient.firstName,
        accepted: status === 'assigned' && recipient.response === 'accepted',
      };
    });
  }

  // Accettazione: il primo link valido sposta la visita in lista d'attesa nella fascia e chiude la richiesta.
  function accept(token, { now = minuteNow(), actor = 'Offerta paziente' } = {}) {
    if (typeof token !== 'string' || !offerTokenPattern.test(token)) return { missing: true };
    return write(() => {
      const recipient = recipientByToken.get(hashOf(token));
      if (!recipient) return { missing: true };
      const offer = offerById.get(recipient.offerId);
      if (!offer) return { missing: true };
      const status = effectiveStatus(offer, now);
      if (status === 'assigned') {
        return { assigned: true, status, accepted: recipient.response === 'accepted', patientId: recipient.patientId };
      }
      if (status === 'expired') {
        expireOffer.run(new Date().toISOString(), offer.id);
        return { expired: true, status };
      }
      if (status === 'cancelled') return { cancelled: true, status };
      openRecipient.run(new Date().toISOString(), recipient.id);
      const appointment = getAppointment(recipient.appointmentId);
      if (!appointment || appointment.status !== 'scheduled' || appointment.patientId !== recipient.patientId) {
        return { unavailable: true };
      }
      let result;
      try {
        result = saveWithin({
          id: appointment.id, version: appointment.version,
          operatoryId: offer.operatoryId, startMinute: offer.startMinute,
          ...(recipient.providerId && { providerId: recipient.providerId }),
        }, { actor, waitlistId: recipient.waitlistId });
      } catch (error) {
        if (error?.status === 409) return { unavailable: true };
        throw error;
      }
      if (!result.appointment) {
        if (result.conflicts) return { conflicts: result.conflicts };
        if (result.stale) return { stale: true };
        if (result.timeLocked) return { locked: true };
        return { unavailable: true };
      }
      const at = new Date().toISOString();
      if (!assignOffer.run(result.appointment.id, recipient.patientId, at, at, offer.id, offer.version).changes) {
        throw new CommunicationError(409, 'L’offerta è cambiata. Aggiorna lo storico e riprova.');
      }
      acceptRecipient.run(at, recipient.id);
      cancelOtherQueued.run(offer.id, recipient.id);
      return { accepted: true, status: 'assigned', appointment: result.appointment, patientId: recipient.patientId };
    });
  }

  function cancel(id, version, { now = minuteNow() } = {}) {
    return write(() => {
      const offer = offerById.get(id);
      if (!offer) throw new CommunicationError(404, 'Offerta non trovata.');
      if (offer.version !== version) throw new CommunicationError(409, 'L’offerta è cambiata. Aggiorna lo storico e riprova.');
      const status = effectiveStatus(offer, now);
      if (status !== 'open') {
        const messages = { assigned: 'L’offerta è già stata assegnata.', expired: 'L’offerta è scaduta.',
          cancelled: 'L’offerta è già stata annullata.' };
        throw new CommunicationError(409, messages[status] ?? 'L’offerta non è più aperta.');
      }
      const at = new Date().toISOString();
      if (!cancelOffer.run(at, id, version).changes) {
        throw new CommunicationError(409, 'L’offerta è cambiata. Aggiorna lo storico e riprova.');
      }
      cancelQueued.run(id);
      return offerView(offerById.get(id), now);
    });
  }

  return { create, list, get, view, accept, cancel };
}
