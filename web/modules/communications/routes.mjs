import { createHmac, timingSafeEqual } from 'node:crypto';
import { addDays, dayRange, localDate, today as studioToday } from '../agenda/public/studio-zone.mjs';
import { translate } from '../agenda/public/i18n.mjs';
import { availableChannels } from './gateways.mjs';
import { createRateLimiter } from './booking.mjs';
import { CommunicationError } from './settings.mjs';
import { normalizeAddress } from './address.mjs';
import { maxMailBody, receivedFiles } from './mail-files.mjs';
import { historyNotes } from './outbox.mjs';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const idPattern = new RegExp('^' + uuid + '$');
const messagesPath = new RegExp('^/api/patients/(' + uuid + ')/messages$');
const bookingLinkPath = new RegExp('^/api/patients/(' + uuid + ')/booking-link$');
const outboxPath = new RegExp('^/api/communications/outbox(?:/(' + uuid + '))?$');
const inboxPath = new RegExp('^/api/communications/inbox(?:/(' + uuid + '))?$');
const requestsPath = new RegExp('^/api/agenda/online-requests(?:/(' + uuid + '))?$');
const waitlistOffersPath = /^\/api\/agenda\/waitlist-offers$/;
const asapOffersPath = new RegExp('^/api/agenda/asap-offers(?:/(' + uuid + '))?$');
const contactPath = new RegExp('^/api/agenda/(' + uuid + ')/contact$');
const callOutcomes = ['reached', 'no-response', 'message-left', 'other'];
const signatureWindowSeconds = 300;
// Senza allegati un messaggio sta in 32 KiB. I corpi grandi si leggono pochi alla volta, perché la firma si controlla solo dopo.
const plainWebhookBytes = 32_768;
const maxLargeWebhooks = 3;

const fail = (status, message, details) => {
  throw new CommunicationError(status, message, details);
};
const minuteNow = () => Math.floor(Date.now() / 60_000);

// Gli errori di validazione dei moduli diventano risposte 400.
function input(operation) {
  try {
    return operation();
  } catch (error) {
    if (error instanceof TypeError) fail(400, error.message);
    throw error;
  }
}

function textValue(value, label, maximum, { required = false, multiline = false } = {}) {
  const control = multiline ? /[\p{Cc}--[\n\r\t]]/v : /\p{Cc}/u;
  if (value !== undefined && typeof value !== 'string') fail(400, label + ': inserisci un testo valido.');
  const text = (value ?? '').trim();
  if (control.test(text)) fail(400, label + ': inserisci un testo valido.');
  if (required && !text) fail(400, label + ': campo obbligatorio.');
  if (text.length > maximum) fail(400, label + ': inserisci al massimo ' + maximum + ' caratteri.');
  return text;
}

// Firma del webhook: HMAC-SHA256 di «timestamp.corpo» con il segreto condiviso, in esadecimale.
export function signWebhook(secret, timestamp, body) {
  return 'sha256=' + createHmac('sha256', secret).update(timestamp + '.').update(body).digest('hex');
}

function currentTimestamp(headers) {
  const timestamp = headers['x-webhook-timestamp'] ?? '';
  return /^\d{1,12}$/.test(timestamp) && Math.abs(Date.now() / 1000 - Number(timestamp)) <= signatureWindowSeconds;
}

function validSignature(secret, headers, raw) {
  if (!currentTimestamp(headers)) return false;
  const timestamp = headers['x-webhook-timestamp'];
  const expected = Buffer.from(signWebhook(secret, timestamp, raw));
  const received = Buffer.from(headers['x-webhook-signature'] ?? '');
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export function createCommunicationRoutes({ store, gateways = {}, reminderSender, webhookSecret, publicOrigin, json, parseBody, readBody, audit,
  rateLimits = { calls: 60, requests: 5, total: 600 } }) {
  if (webhookSecret !== undefined && (typeof webhookSecret !== 'string' || webhookSecret.length < 32)) {
    throw new TypeError('Il segreto del webhook (AGENDA_WEBHOOK_SECRET_FILE) deve avere almeno 32 caratteri.');
  }
  const channels = availableChannels(gateways);
  const callLimit = createRateLimiter({ limit: rateLimits.calls, windowMs: 600_000 });
  const requestLimit = createRateLimiter({ limit: rateLimits.requests, windowMs: 3_600_000 });
  const totalLimit = createRateLimiter({ limit: rateLimits.total, windowMs: 600_000 });
  // Dietro il proxy della pubblicazione l'indirizzo del client è l'ultimo aggiunto a X-Forwarded-For.
  const clientOf = request => (publicOrigin && request.headers['x-forwarded-for']?.split(',').at(-1).trim())
    || request.socket.remoteAddress || '';
  const studioName = () => store.studio.profile.get().name;
  const subjectFor = title => [title, studioName()].filter(Boolean).join(' · ');
  const whenOf = (startMinute, language) => new Intl.DateTimeFormat(language, {
    dateStyle: 'full', timeStyle: 'short', timeZone: store.studio.settings.get().timeZone,
  }).format(startMinute * 60_000);

  function requireSender(channel) {
    if (!gateways[channel]) fail(409, channel === 'sms' ? 'Gateway SMS non configurato.' : 'Gateway e-mail non configurato.');
    if (channel === 'email' && !store.studio.profile.get().email) {
      fail(409, 'Indica l’e-mail dello studio in Gestione › Dati dello studio.');
    }
  }

  // Recapito del paziente per un messaggio dello staff, nel rispetto di consenso e decesso.
  function patientAddress(patient, channel) {
    if (!['sms', 'email'].includes(channel)) fail(400, 'Scegli SMS o e-mail.');
    if (patient.deceasedOn) fail(409, 'Il paziente risulta deceduto.');
    if (patient.archivedAt) fail(409, 'Riattiva il paziente prima di scrivergli.');
    if (channel === 'sms' && patient.consentSms === 'no') fail(409, 'Il paziente ha negato il consenso agli SMS in anagrafica.');
    if (channel === 'email' && patient.consentEmail === 'no') fail(409, 'Il paziente ha negato il consenso alle e-mail in anagrafica.');
    const address = normalizeAddress(channel, channel === 'sms' ? patient.phone : patient.email);
    if (!address) {
      fail(400, channel === 'sms' ? 'Il paziente deve avere un numero in formato internazionale.'
        : 'Il paziente deve avere un indirizzo e-mail in anagrafica.');
    }
    return address;
  }

  // Avviso automatico sull'esito della richiesta, sul primo canale utilizzabile. False se il paziente va avvisato a mano.
  function notify(patientId, build, actor) {
    const patient = store.patientRegistry.get(patientId);
    const preferred = patient.preferredContactChannel;
    if (['phone', 'in-person'].includes(preferred)) return false;
    for (const channel of preferred === 'email' ? ['email', 'sms'] : ['sms', 'email']) {
      let address;
      try {
        requireSender(channel);
        address = patientAddress(patient, channel);
      } catch (error) {
        if (error instanceof CommunicationError) continue;
        throw error;
      }
      const language = patient.preferredLanguage || 'it-IT';
      store.messages.send(patientId, {
        kind: 'booking', channel, address, text: build(language),
        subject: channel === 'email' ? subjectFor(translate(language, 'Prenotazione online')) : '',
      }, actor);
      return true;
    }
    return false;
  }

  // Prenotazione online: accesso con il link del paziente oppure, se attivo, con il link generale sull'origine pubblica.
  function bookingAccess(token) {
    const settings = store.communicationSettings.get();
    if (!settings.bookingEnabled) fail(404, 'Prenotazione online non disponibile.');
    const link = token === undefined ? null : store.onlineBooking.resolveLink(token);
    if (token !== undefined && !link) fail(404, 'Link di prenotazione non valido o scaduto.');
    if (!link && !(settings.bookingGeneral && publicOrigin)) fail(404, 'Prenotazione online non disponibile.');
    const types = settings.bookingTypeIds.map(id => store.studio.appointmentTypes.get(id)).filter(type => type?.active);
    return { settings, link, types };
  }

  function freeSlots(type, date, settings) {
    const { timeZone, openingHours } = store.studio.settings.get();
    const first = studioToday(timeZone);
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date + 'T00:00:00Z'))
      || date < first || date > addDays(first, settings.bookingDaysAhead)) {
      fail(400, 'Scegli una data prenotabile.');
    }
    const { start, end } = dayRange(date, timeZone);
    return store.findOpenings({
      from: start, to: end, providerId: null, anyProvider: store.availability.providers().some(provider => provider.active),
      operatoryIds: store.studio.operatories.list().map(chair => chair.id), duration: type.minutes, typeId: type.id, dailyStart: 0, dailyEnd: 1440,
      // Almeno un'ora di preavviso, per dare allo staff il tempo di approvare.
      notBefore: Math.max(start, minuteNow() + 60), notAfter: end, firstDate: date, timeZone, openingHours,
      held: store.onlineBooking.held(start, end), step: 15, limit: 96, distinctTimes: true,
    });
  }

  function contactFrom(body) {
    const contact = {
      firstName: textValue(body.firstName, 'Nome', 60, { required: true }),
      lastName: textValue(body.lastName, 'Cognome', 60, { required: true }),
      phone: textValue(body.phone, 'Telefono', 40), email: textValue(body.email, 'E-mail', 160).toLowerCase(),
      birthDate: textValue(body.birthDate, 'Data di nascita', 10),
    };
    const { phone, email, birthDate } = contact;
    if (phone) contact.phone = normalizeAddress('sms', phone);
    if ((phone && !contact.phone) || (email && !normalizeAddress('email', email)) || (!phone && !email)) {
      fail(400, 'Indica un telefono con prefisso internazionale oppure un’e-mail valida.');
    }
    if (birthDate && (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate) || Number.isNaN(Date.parse(birthDate + 'T00:00:00Z'))
      || birthDate > studioToday(store.studio.settings.get().timeZone))) fail(400, 'Data di nascita non valida.');
    return contact;
  }

  async function handleBooking({ request, response, url, language }) {
    const client = clientOf(request);
    if (!callLimit(client) || !totalLimit('all')) {
      response.setHeader('Retry-After', '600');
      fail(429, 'Troppe richieste. Riprova più tardi.');
    }
    const body = await parseBody(request, 4096);
    const { settings, link, types } = bookingAccess(body.token);
    const { timeZone } = store.studio.settings.get();
    if (url.pathname === '/book/start') {
      const first = studioToday(timeZone);
      // Al titolare del link si mostra soltanto il nome; nessun altro dato del paziente esce da qui.
      json(response, 200, {
        studio: studioName(), timeZone, general: !link, ...(link && { firstName: link.firstName }),
        types: types.map(({ id, name, minutes }) => ({ id, name, minutes })), from: first, to: addDays(first, settings.bookingDaysAhead),
      });
      return;
    }
    const type = types.find(item => item.id === body.typeId);
    if (!type) fail(400, 'Scegli un tipo di appuntamento prenotabile online.');
    if (url.pathname === '/book/slots') {
      json(response, 200, { slots: freeSlots(type, body.date, settings).map(slot => slot.startMinute) });
      return;
    }
    const note = textValue(body.note, 'Nota', 300, { multiline: true }).replace(/\s+/g, ' ');
    if (!Number.isSafeInteger(body.startMinute) || Math.abs(body.startMinute) > 100_000_000) fail(400, 'Scegli un orario disponibile.');
    const contact = link ? null : contactFrom(body);
    const slot = freeSlots(type, localDate(body.startMinute, timeZone), settings).find(item => item.startMinute === body.startMinute);
    if (!slot) fail(409, 'L’orario non è più disponibile. Scegline un altro.');
    if (!requestLimit(client)) fail(429, 'Troppe richieste. Riprova più tardi.');
    const id = store.onlineBooking.request({ link, contact, typeId: type.id, slot, note });
    if (id === 'too-many') fail(429, 'Hai già richieste in attesa. Lo studio ti risponderà al più presto.');
    audit({ actor: 'online-booking', operation: 'booking:request', targetId: link?.patientId ?? id, status: 201 });
    json(response, 201, { requested: true, when: whenOf(slot.startMinute, language) });
  }

  // Messaggio ricevuto dal gateway: { id, channel, from, subject?, text }.
  // Indirizzi di un'e-mail ricevuta: servono per «Rispondi a tutti», quelli illeggibili si tralasciano.
  const receivedAddresses = value => (Array.isArray(value) ? value : String(value ?? '').split(/[,;]/)).slice(0, 100)
    .map(item => normalizeAddress('email', /<([^<>]+)>\s*$/.exec(String(item))?.[1] ?? item)).filter(item => item && item.length <= 254).join(', ');
  let largeWebhooks = 0;
  async function readWebhook(request, response) {
    const large = !(Number(request.headers['content-length']) <= plainWebhookBytes);
    if (!large) return readBody(request, plainWebhookBytes);
    if (!currentTimestamp(request.headers) || !request.headers['x-webhook-signature']) fail(401, 'Firma del messaggio non valida.');
    if (largeWebhooks >= maxLargeWebhooks) {
      response.setHeader('Retry-After', '30');
      fail(503, 'Troppi messaggi con allegati insieme. Riprova più tardi.');
    }
    largeWebhooks++;
    try {
      return await readBody(request, maxMailBody);
    } finally {
      largeWebhooks--;
    }
  }

  async function handleWebhook({ request, response, auditAvailable }) {
    if (!webhookSecret) fail(404, 'Risorsa non trovata.');
    let targetId = null;
    let status = 500;
    try {
      const raw = await readWebhook(request, response);
      if (!validSignature(webhookSecret, request.headers, raw)) fail(401, 'Firma del messaggio non valida.');
      let body;
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        fail(400, 'Richiesta JSON non valida.');
      }
      const { id, channel } = body ?? {};
      if (typeof id !== 'string' || !/^[\x21-\x7e]{1,200}$/.test(id) || !['sms', 'email'].includes(channel)) {
        fail(400, 'Messaggio in arrivo non valido.');
      }
      // Le e-mail possono avere il mittente nella forma «Nome <indirizzo>».
      const sender = textValue(body.from, 'Mittente', 320, { required: true });
      const from = channel === 'email' ? (/<([^<>]+)>$/.exec(sender)?.[1] ?? sender).trim() : sender;
      const { files, skipped } = channel === 'email' ? receivedFiles(body.attachments) : { files: [], skipped: [] };
      const written = String(body.text ?? '').replace(/[\p{Cc}--[\n\t]]/gv, '').trim().slice(0, channel === 'email' ? 20_000 : 5000);
      const text = [written, skipped.length && 'Allegati non conservati: ' + skipped.join(', ')].filter(Boolean).join('\n\n') || (files.length ? '(senza testo)' : '');
      if (!text) fail(400, 'Messaggio in arrivo non valido.');
      const subject = String(body.subject ?? '').replace(/\p{Cc}/gu, ' ').trim().slice(0, 200);
      // Con il registro sospeso il gateway riprova più tardi: nessuna modifica senza traccia.
      if (!auditAvailable) fail(503, 'Il registro degli accessi non è disponibile: le modifiche sono sospese.');
      const result = store.messages.receive({ providerId: channel + ':' + id, channel, from, subject, text, files,
        ...(channel === 'email' && { recipients: receivedAddresses(body.to), cc: receivedAddresses(body.cc) }) });
      targetId = result.patientId;
      status = 200;
      json(response, 200, { received: true, matched: Boolean(result.patientId), ...(result.duplicate && { duplicate: true }) });
    } catch (error) {
      status = error.status ?? 500;
      throw error;
    } finally {
      audit({ actor: 'message-gateway', operation: 'messages:receive', targetId, status });
    }
  }

  // Pagina pubblica dell'offerta ASAP: il token personale arriva nel corpo, mai in URL o registro.
  async function handleAsapOffer(context) {
    const { request, response, url, language } = context;
    const client = clientOf(request);
    if (!callLimit(client) || !totalLimit('all')) {
      response.setHeader('Retry-After', '600');
      fail(429, 'Troppe richieste. Riprova più tardi.');
    }
    const body = await parseBody(request, 4096);
    if (url.pathname === '/offer/view') {
      const offer = store.asapOffers.view(body.token, { now: minuteNow() });
      if (!offer) fail(404, 'Offerta non trovata.');
      json(response, 200, offer);
      return;
    }
    const result = store.asapOffers.accept(body.token, { now: minuteNow(), actor: 'Offerta paziente' });
    if (result.missing) fail(404, 'Offerta non trovata.');
    if (result.assigned) fail(409, 'Posto già assegnato.');
    if (result.expired) fail(409, 'L’offerta è scaduta.');
    if (result.cancelled) fail(409, 'L’offerta è stata annullata.');
    if (result.unavailable) fail(409, 'La visita in lista d’attesa non è più disponibile.');
    if (result.stale) fail(409, 'L’appuntamento è cambiato. Aggiorna l’agenda e riprova.');
    if (result.locked) fail(409, 'L’orario dell’appuntamento è bloccato: sbloccalo prima di spostarlo o cambiarne la durata.');
    if (result.conflicts) {
      if (result.conflicts.some(conflict => conflict.kind === 'patient')) {
        fail(409, 'Il paziente ha già un appuntamento in questa fascia.');
      }
      fail(409, 'La fascia non è più libera.');
    }
    audit({ actor: 'asap-offer', operation: 'agenda:offer-accept', targetId: result.patientId, status: 200 });
    json(response, 200, {
      accepted: true, status: 'assigned', when: whenOf(result.appointment.startMinute, language),
      appointment: result.appointment,
    });
  }

  // Accettazione del paziente con il link personale (token nel frammento) o con il codice a 6 cifre.
  async function handleCheckin(context) {
    const { request, response, url, language } = context;
    const client = clientOf(request);
    if (!callLimit(client) || !totalLimit('all')) {
      response.setHeader('Retry-After', '600');
      fail(429, 'Troppe richieste. Riprova più tardi.');
    }
    const body = await parseBody(request, 4096);
    if ((body.token !== undefined && typeof body.token !== 'string')
      || (body.pin !== undefined && typeof body.pin !== 'string')) {
      fail(400, 'Codice di accettazione non valido.');
    }
    if (url.pathname === '/checkin/view') {
      const code = store.checkin.view({ token: body.token, pin: body.pin }, { now: minuteNow() });
      if (!code) fail(404, 'Codice di accettazione non trovato.');
      json(response, 200, code);
      return;
    }
    const result = store.checkin.confirm({ token: body.token, pin: body.pin, birthDate: body.birthDate }, { now: minuteNow() });
    if (result.status === 'missing') fail(404, 'Codice di accettazione non trovato.');
    if (result.status === 'used') fail(409, 'Questo codice è già stato usato.');
    if (result.status === 'expired') fail(409, 'Il codice di accettazione è scaduto.');
    if (result.status === 'unavailable') fail(409, 'Il codice di accettazione non è più valido.');
    if (result.status === 'locked') fail(409, 'Il codice è bloccato per troppi tentativi errati. Chiedi un nuovo codice allo studio.');
    if (result.status === 'invalid-birth-date') fail(400, 'Inserisci una data di nascita valida.');
    if (result.status === 'wrong') {
      if (result.locked) fail(400, 'La data di nascita non corrisponde. Il codice è bloccato.', { attemptsLeft: 0, locked: true });
      fail(400, 'La data di nascita non corrisponde.', { attemptsLeft: result.attemptsLeft });
    }
    if (result.status !== 'arrived') fail(500, 'Risposta non valida.');
    json(response, 200, {
      arrived: true,
      when: whenOf(result.startMinute, language),
      ...(result.firstName && { firstName: result.firstName }),
    });
  }

  // Indirizzi pubblici, senza sessione. Restituisce true se la richiesta è stata gestita.
  async function handlePublic(context) {
    const { request, url, origin } = context;
    if (request.method !== 'POST') return false;
    if (url.pathname === '/webhooks/messages') {
      await handleWebhook(context);
      return true;
    }
    if (['/offer/view', '/offer/accept'].includes(url.pathname)) {
      if (request.headers.origin !== origin) fail(403, 'Origine della richiesta non autorizzata.');
      if (url.pathname === '/offer/accept' && !context.auditAvailable) {
        fail(503, 'Il registro degli accessi non è disponibile: le modifiche sono sospese.');
      }
      await handleAsapOffer(context);
      return true;
    }
    if (['/checkin/view', '/checkin/confirm'].includes(url.pathname)) {
      if (request.headers.origin !== origin) fail(403, 'Origine della richiesta non autorizzata.');
      if (url.pathname === '/checkin/confirm' && !context.auditAvailable) {
        fail(503, 'Il registro degli accessi non è disponibile: le modifiche sono sospese.');
      }
      await handleCheckin(context);
      return true;
    }
    if (!['/book/start', '/book/slots', '/book/request'].includes(url.pathname)) return false;
    if (request.headers.origin !== origin) fail(403, 'Origine della richiesta non autorizzata.');
    if (url.pathname === '/book/request' && !context.auditAvailable) {
      fail(503, 'Il registro degli accessi non è disponibile: le modifiche sono sospese.');
    }
    await handleBooking(context);
    return true;
  }

  const settingsView = () => ({
    settings: store.communicationSettings.get(),
    gateways: { sms: Boolean(gateways.sms), email: Boolean(gateways.email), webhook: Boolean(webhookSecret), publicOrigin: Boolean(publicOrigin) },
    ...(publicOrigin && { bookingUrl: publicOrigin + '/book' }),
    appointmentTypes: store.studio.appointmentTypes.list(),
  });

  async function settings({ request, response, hasAccounts, changesOf }) {
    if (!hasAccounts) fail(403, 'Operazione non consentita per il tuo ruolo.');
    if (request.method === 'PUT') {
      const body = await parseBody(request);
      const before = store.communicationSettings.get();
      const after = input(() => store.communicationSettings.save(body));
      response.auditChanges = changesOf(before, after);
      if (['reminderEnabled', 'reminderChannel', 'reminderLeadHours', 'reminderSecondHours'].some(key => before[key] !== after[key])) {
        store.reminders.applyRule(after);
        store.reminders.syncRule(after, minuteNow(), ruleChannels(store, reminderSender));
      }
    } else if (request.method !== 'GET') fail(405, 'Metodo non supportato.');
    json(response, 200, settingsView());
  }

  async function outbox({ request, response, url }, id) {
    if (id && request.method === 'PATCH') {
      const body = await parseBody(request);
      const outcome = input(() => store.outbox.change(id, body.version, body.action));
      if (outcome === 'missing') fail(404, 'Messaggio non trovato.');
      if (outcome === 'stale') fail(409, 'Lo stato del messaggio è cambiato. Aggiorna la coda.');
      response.auditTarget = outcome.patientId;
    } else if (id || request.method !== 'GET') fail(405, 'Metodo non supportato.');
    const state = url.searchParams.get('state') || null;
    if (state !== null && !['pending', 'sending', 'sent', 'failed', 'cancelled'].includes(state)) fail(400, 'Stato del messaggio non valido.');
    json(response, 200, { messages: store.outbox.list(state), counts: store.outbox.counts(), channels });
  }

  async function inbox({ request, response }, id) {
    if (id && request.method === 'PATCH') {
      const { patientId = null } = await parseBody(request);
      if (patientId !== null && (typeof patientId !== 'string' || !idPattern.test(patientId) || !store.patients.get(patientId))) {
        fail(404, 'Paziente non trovato.');
      }
      if (!(patientId ? store.messages.assign(id, patientId) : store.messages.dismiss(id))) fail(409, 'Il messaggio è già stato gestito.');
      if (patientId) response.auditTarget = patientId;
    } else if (id || request.method !== 'GET') fail(405, 'Metodo non supportato.');
    json(response, 200, { unread: store.messages.unread(), unmatched: store.messages.unmatched() });
  }

  async function thread({ request, response, language, actor }, id) {
    const patient = store.patientRegistry.get(id);
    if (!patient) fail(404, 'Paziente non trovato.');
    if (request.method === 'POST') {
      const body = await parseBody(request, 16_384);
      const address = patientAddress(patient, body.channel);
      requireSender(body.channel);
      const text = textValue(body.text, 'Messaggio', 1000, { required: true, multiline: true });
      const subject = body.channel === 'email' ? textValue(body.subject, 'Oggetto', 150)
        || subjectFor(translate(patient.preferredLanguage || language, 'Messaggio dallo studio')) : '';
      store.messages.send(id, { kind: 'reply', channel: body.channel, address, subject, text }, actor);
    } else if (request.method === 'PATCH') {
      store.messages.markRead(id);
    } else if (request.method !== 'GET') fail(405, 'Metodo non supportato.');
    json(response, request.method === 'POST' ? 201 : 200, { ...store.messages.thread(id), channels, receiving: Boolean(webhookSecret) });
  }

  // Offerte ASAP: creazione per una fascia, storico e annullamento.
  async function asapOffers({ request, response, origin, language, actor }, id) {
    if (request.method === 'GET') {
      if (id) {
        const offer = store.asapOffers.get(id);
        if (!offer) fail(404, 'Offerta non trovata.');
        json(response, 200, { offer });
        return;
      }
      json(response, 200, { offers: store.asapOffers.list({ now: minuteNow() }) });
      return;
    }
    if (request.method === 'POST' && !id) {
      const body = await parseBody(request, 4096);
      if (Object.keys(body).some(key => !['operatoryId', 'startMinute', 'duration', 'expiresInMinutes', 'entryIds'].includes(key))) {
        fail(400, 'Dati dell’offerta non validi.');
      }
      const result = input(() => store.asapOffers.create({
        operatoryId: body.operatoryId, startMinute: body.startMinute, duration: body.duration,
        expiresInMinutes: body.expiresInMinutes, entryIds: body.entryIds ?? null,
        actor, origin, language, now: minuteNow(),
      }));
      response.auditTarget = result.offer.id;
      response.auditChanges = { offer: [null, JSON.stringify({
        operatoryId: result.offer.operatoryId, startMinute: result.offer.startMinute,
        duration: result.offer.duration, recipients: result.offer.recipients.length,
      })] };
      json(response, 201, result);
      return;
    }
    if (request.method === 'PATCH' && id) {
      const body = await parseBody(request, 4096);
      if (!Number.isSafeInteger(body.version) || body.version < 1
        || Object.keys(body).some(key => key !== 'version')) {
        fail(400, 'Versione dell’offerta non valida.');
      }
      const before = store.asapOffers.get(id);
      const offer = store.asapOffers.cancel(id, body.version, { now: minuteNow() });
      response.auditTarget = id;
      response.auditChanges = { status: [before?.status ?? null, offer.status] };
      json(response, 200, { offer });
      return;
    }
    fail(405, 'Metodo non supportato.');
  }

  // Fascia liberata (D06): SMS ai pazienti della lista d'attesa ancora compatibili. Ogni messaggio va nella coda
  // e nella conversazione del paziente; consenso, decesso e numero mancante escludono solo quel paziente.
  async function waitlistOffers({ request, response, actor }) {
    if (request.method !== 'POST') fail(405, 'Metodo non supportato.');
    const { operatoryId, startMinute, duration, entryIds } = await parseBody(request);
    const chairs = store.studio.operatories.list().map(chair => chair.id);
    if (!chairs.includes(operatoryId) || !Number.isSafeInteger(startMinute) || !Number.isInteger(duration) || duration < 5 || duration > 540
      || duration % 5 || !Array.isArray(entryIds) || !entryIds.length || entryIds.length > 12
      || entryIds.some(id => typeof id !== 'string' || !idPattern.test(id)) || new Set(entryIds).size !== entryIds.length) {
      fail(400, 'Scegli la fascia e i pazienti della lista d’attesa.');
    }
    requireSender('sms');
    const matches = new Map(store.findWaitlistMatches({ operatoryId, startMinute, duration, now: minuteNow() }).map(entry => [entry.id, entry]));
    const missing = entryIds.find(id => !matches.has(id));
    if (missing) fail(409, 'La lista d’attesa è cambiata: alcuni pazienti non sono più compatibili con la fascia. Aggiorna l’elenco.');
    const sent = [];
    const skipped = [];
    for (const id of entryIds) {
      const entry = matches.get(id);
      const patient = store.patientRegistry.get(entry.patientId);
      const name = entry.firstName + ' ' + entry.lastName;
      try {
        const address = patientAddress(patient, 'sms');
        const language = patient.preferredLanguage || 'it-IT';
        const text = translate(language, '{0}: si è liberato un posto il {1}. Se vuole anticipare la sua visita, risponda a questo messaggio o chiami lo studio.',
          studioName() || translate(language, 'Lo studio'), whenOf(entry.slotStartMinute, language));
        store.messages.send(entry.patientId, { kind: 'reply', channel: 'sms', address, text }, actor);
        sent.push(name);
      } catch (error) {
        if (!(error instanceof CommunicationError)) throw error;
        skipped.push({ name, reason: error.message });
      }
    }
    response.auditChanges = { waitlistOffer: [null, JSON.stringify({ operatoryId, startMinute, sent: sent.length, skipped: skipped.length })] };
    json(response, 201, { sent, skipped });
  }

  // Contatto dalla scheda dell'appuntamento (C05): telefono da chiamare con l'esito nello storico dei contatti,
  // SMS libero e SMS di conferma (risposta «C») nella conversazione del paziente, con gli stessi controlli dei Messaggi.
  async function appointmentContact({ request, response, language, actor, permissions = [] }, id) {
    const appointment = store.get(id);
    if (!appointment?.patientId) fail(404, 'Appuntamento non trovato.');
    const patient = store.patientRegistry.get(appointment.patientId);
    if (!patient) fail(404, 'Paziente non trovato.');
    const target = patient.preferredLanguage || language;
    const when = whenOf(appointment.startMinute, target);
    const studio = studioName() || translate(target, 'Lo studio');
    const texts = {
      sms: translate(target, '{0}: le ricordiamo l’appuntamento di {1}.', studio, when),
      confirmation: translate(target, '{0}: appuntamento di {1}. Risponda C per confermare.', studio, when),
    };
    if (request.method === 'POST') {
      const body = await parseBody(request, 16_384);
      if (appointment.status !== 'scheduled') fail(409, 'L’appuntamento non è più prenotato.');
      response.auditTarget = patient.id;
      if (body.action === 'call') {
        if (!callOutcomes.includes(body.outcome)) fail(400, 'Scegli l’esito della chiamata.');
        const note = textValue(body.note, 'Nota', 500, { multiline: true });
        input(() => store.recalls.addCommunication(patient.id, { channel: 'phone', outcome: body.outcome, note: note || translate(language,
          'Chiamata per l’appuntamento di {0}.', whenOf(appointment.startMinute, language)) }));
        response.auditChanges = { call: [null, body.outcome] };
      } else if (body.action === 'sms' || body.action === 'confirmation') {
        const address = patientAddress(patient, 'sms');
        requireSender('sms');
        const text = body.action === 'confirmation' ? texts.confirmation : textValue(body.text, 'Messaggio', 1000, { required: true, multiline: true });
        store.messages.send(patient.id, { kind: 'reply', channel: 'sms', address, text }, actor);
        if (body.action === 'confirmation') store.requestConfirmation(appointment.id, patient.id);
        response.auditChanges = { [body.action === 'confirmation' ? 'confirmationSms' : 'sms']: [null, appointment.id] };
      } else fail(400, 'Scegli chiamata, SMS o SMS di conferma.');
    } else if (request.method !== 'GET') fail(405, 'Metodo non supportato.');
    // Perché l'SMS non è disponibile: lo dice l'interfaccia prima dell'invio.
    let smsBlocked = null;
    try {
      patientAddress(patient, 'sms');
      requireSender('sms');
    } catch (error) {
      if (!(error instanceof CommunicationError)) throw error;
      smsBlocked = translate(language, error.message);
    }
    // Ogni parte segue il permesso del modulo da cui viene: anagrafica, Richiami (contatti), Messaggi (conversazione).
    const can = permission => permissions.includes(permission);
    const phone = can('patients:read') ? (patient.phone ?? '').trim() : '';
    const dial = normalizeAddress('sms', phone) || (phone.replace(/[^\d+]/g, '') || null);
    // Gli invii registrati dalla coda come contatti compaiono già tra i messaggi.
    const generated = new Set(Object.values(historyNotes));
    const calls = can('recalls:read') ? store.recalls.get(patient.id).communications.filter(entry => !generated.has(entry.note)).slice(0, 10)
      .map(({ channel, outcome, note, createdAt }) => ({ type: 'contact', channel, outcome, note, at: createdAt })) : [];
    const messages = can('messages:read') ? store.messages.thread(patient.id).messages.slice(-10)
      .map(({ direction, channel, body, createdAt }) => ({ type: 'message', direction, channel, note: body, at: createdAt })) : [];
    json(response, request.method === 'POST' ? 201 : 200, {
      appointmentId: appointment.id, patientId: patient.id, patientName: patient.firstName + ' ' + patient.lastName,
      phone: phone || null, dial, smsBlocked, texts, phoneHidden: !can('patients:read'),
      historyHidden: !can('recalls:read') && !can('messages:read'),
      history: [...calls, ...messages].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 10),
    });
  }

  async function bookingLink({ request, response, origin, language, actor }, id) {
    if (request.method !== 'POST') fail(405, 'Metodo non supportato.');
    const patient = store.patientRegistry.get(id);
    if (!patient) fail(404, 'Paziente non trovato.');
    if (patient.archivedAt || patient.deceasedOn) fail(409, 'Scegli un paziente attivo.');
    const { channel = null } = await parseBody(request);
    if (channel !== null && (patient.messageOptOuts ?? '').split(',').includes('booking')) {
      fail(409, 'Il paziente ha rifiutato i link di prenotazione in anagrafica.');
    }
    if (!store.communicationSettings.get().bookingEnabled) fail(409, 'Attiva la prenotazione online in Gestione.');
    let address;
    if (channel !== null) {
      if (!publicOrigin) fail(409, 'Per inviare il link serve l’origine pubblica (OPENDENTAL_PUBLIC_ORIGIN).');
      address = patientAddress(patient, channel);
      requireSender(channel);
    }
    const { token, expiresAt } = store.onlineBooking.createLink(patient.id, actor);
    const target = patient.preferredLanguage || language;
    const link = origin + '/book?lang=' + target + '#' + token;
    if (channel !== null) {
      store.messages.send(patient.id, {
        kind: 'booking', channel, address, subject: channel === 'email' ? subjectFor(translate(target, 'Prenotazione online')) : '',
        text: translate(target, 'Scegli qui il tuo prossimo appuntamento: {0}', link),
        // Il link è personale: nella conversazione visibile allo staff non si riporta.
        shown: translate(target, 'Link di prenotazione online inviato.'),
      }, actor);
    }
    json(response, 201, { ...(channel === null && { url: link }), expiresAt, queued: channel !== null });
  }

  async function decide({ request, response, actor }, id) {
    const body = await parseBody(request);
    const row = store.onlineBooking.get(id);
    if (!row) fail(404, 'Richiesta non trovata.');
    if (body.version !== row.version || row.state !== 'pending') fail(409, 'La richiesta è già stata gestita. Aggiorna l’elenco.');
    let notified = false;
    if (body.action === 'reject') {
      const reason = textValue(body.reason, 'Motivo', 200);
      store.onlineBooking.reject(id, body.version, reason, actor);
      response.auditTarget = row.patientId ?? id;
      if (row.patientId) {
        notified = notify(row.patientId, language => [translate(language,
          'Non possiamo confermare la richiesta del {0}. Contatta lo studio per un altro orario.', whenOf(row.startMinute, language)), reason]
          .filter(Boolean).join(' '), actor);
      }
    } else if (body.action === 'approve') {
      const patientId = row.patientId ?? body.patientId;
      const patient = typeof patientId === 'string' && idPattern.test(patientId) && store.patientRegistry.get(patientId);
      if (!patient) fail(400, 'Seleziona o registra il paziente prima di approvare.');
      if (patient.deceasedOn) fail(409, 'Il paziente risulta deceduto.');
      if (row.startMinute <= minuteNow()) fail(409, 'L’orario richiesto è passato: rifiuta la richiesta.');
      const type = store.studio.appointmentTypes.get(row.typeId);
      const result = store.onlineBooking.approve(id, body.version, {
        patientId, patientName: patient.firstName + ' ' + patient.lastName, typeId: type?.active ? type.id : null,
      }, actor);
      if (result.conflicts) {
        fail(409, 'Il posto richiesto non è più libero. Rifiuta la richiesta o prenota un altro orario.', { conflicts: result.conflicts });
      }
      if (!result.appointment) fail(409, 'La richiesta è già stata gestita. Aggiorna l’elenco.');
      response.auditTarget = patientId;
      notified = notify(patientId, language => translate(language, 'Appuntamento confermato: {0}.', whenOf(row.startMinute, language)), actor);
    } else fail(400, 'Scegli se approvare o rifiutare la richiesta.');
    json(response, 200, { requests: store.onlineBooking.list(), pending: store.onlineBooking.pending(), notified });
  }

  async function bookingRequests(context, id) {
    const { request, response, url } = context;
    if (id && request.method === 'PATCH') {
      await decide(context, id);
      return;
    }
    if (id || request.method !== 'GET') fail(405, 'Metodo non supportato.');
    const state = url.searchParams.get('state') ?? 'pending';
    if (!['pending', 'approved', 'rejected'].includes(state)) fail(400, 'Stato della richiesta non valido.');
    json(response, 200, { requests: store.onlineBooking.list(state), pending: store.onlineBooking.pending() });
  }

  const staffRoutes = [
    [/^\/api\/tables\/communications$/, settings], [outboxPath, outbox], [inboxPath, inbox], [messagesPath, thread],
    [bookingLinkPath, bookingLink], [requestsPath, bookingRequests], [asapOffersPath, asapOffers], [waitlistOffersPath, waitlistOffers], [contactPath, appointmentContact],
  ];

  // API dello staff: permessi e audit sono già applicati dal server. Restituisce true se la richiesta è stata gestita.
  async function handleStaff(context) {
    for (const [pattern, handle] of staffRoutes) {
      const match = pattern.exec(context.url.pathname);
      if (!match) continue;
      await handle({ ...context, actor: context.user?.name ?? 'Demo locale' }, match[1]);
      return true;
    }
    return false;
  }

  return { handlePublic, handleStaff, requireSender, patientAddress };
}

// Canali usabili dalla regola: le e-mail richiedono anche il mittente nei dati dello studio.
function ruleChannels(store, reminderSender) {
  return (reminderSender?.channels ?? []).filter(channel => channel !== 'email' || store.studio.profile.get().email);
}

// Passaggio del timer: crea i promemoria della regola dello studio, poi invia promemoria e coda.
export async function runCommunications(store, { reminderSender, gateways = {} }, now = minuteNow()) {
  if (reminderSender) {
    store.reminders.syncRule(store.communicationSettings.get(), now, ruleChannels(store, reminderSender));
    await store.reminders.deliver(reminderSender, now);
  }
  await store.outbox.dispatch(gateways, now);
  await store.mailbox.dispatch(gateways.email, now);
}
