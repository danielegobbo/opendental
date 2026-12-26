import { randomUUID } from 'node:crypto';
import { hl7Adt, hl7ControlId, hl7SiuMessage, patientsFromHl7 } from '../exchange/formats.mjs';
import { PatientError } from '../patients/registry.mjs';

// Interfaccia HL7 v2 continua: coda in uscita (ADT^A04/A08, SIU^S12/S14/S15/S17) consegnata via MLLP con ACK,
// ritentativi e registro; messaggi ADT^A04/A08 in entrata con risposta ACK/NAK. Il registro è in hl7_messages.
export class Hl7Error extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const hl7States = ['pending', 'sending', 'sent', 'failed', 'accepted', 'rejected'];
const maxAttempts = 5;
const charset = 'UNICODE UTF-8';
const fold = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toUpperCase().trim();
const pageSize = 50;
const leaseMs = 60_000;
const hl7Time = date => date.toISOString().replace(/[-:T]/g, '').slice(0, 14) + '+0000';

// Separatori e intestazione (MSH) di un messaggio HL7 v2.
export function parseHl7Header(text) {
  if (typeof text !== 'string' || !/^MSH[^\r\n]{5}/.test(text)) return null;
  const field = text[3];
  const component = text[4];
  const msh = text.split(/\r\n|\r|\n/, 1)[0].split(field);
  // Nel segmento MSH il separatore è MSH-1: l'indice dell'array coincide con il numero del campo meno uno.
  const at = number => msh[number - 1] ?? '';
  const [type = '', trigger = ''] = at(9).split(component);
  return {
    field, component, sendingApplication: at(3), sendingFacility: at(4), receivingApplication: at(5), receivingFacility: at(6),
    messageType: type.toUpperCase(), trigger: trigger.toUpperCase(), controlId: at(10), version: at(12),
  };
}

// Risposta ACK (AA) o NAK (AE errore applicativo, AR messaggio rifiutato) al messaggio ricevuto.
export function hl7Ack(header, code, text = '', { now = new Date(), errorCode } = {}) {
  const clean = value => String(value ?? '').replace(/[|^~\\&\r\n]/g, ' ').slice(0, 200);
  const segments = [
    ['MSH', '^~\\&', 'OPENDENTAL-WEB', 'STUDIO', clean(header?.sendingApplication), clean(header?.sendingFacility), hl7Time(now), '',
      'ACK^' + clean(header?.trigger) + '^ACK', hl7ControlId(now), 'P', clean(header?.version) || '2.5'],
    ['MSA', code, clean(header?.controlId), clean(text)],
    ...(code === 'AA' ? [] : [['ERR', '', '', (errorCode ?? (code === 'AR' ? '200' : '207')) + '^' + clean(text) + '^HL70357', 'E']]),
  ];
  return segments.map(([name, ...fields]) => name + '|' + fields.join('|').replace(/\|+$/, '')).join('\r') + '\r';
}

// Legge MSA da un ACK: codice, identificativo del messaggio confermato e testo.
export function parseAck(text) {
  const header = parseHl7Header(text);
  if (!header) return null;
  const msa = text.split(/\r\n|\r|\n/).find(line => line.startsWith('MSA' + header.field));
  if (!msa) return null;
  const fields = msa.split(header.field);
  return { code: (fields[1] ?? '').toUpperCase(), controlId: fields[2] ?? '', text: fields[3] ?? '' };
}

// Identificativo interno (PID-3 con autorità OPENDENTAL-WEB e tipo PI) del primo segmento PID.
function internalId(text, header) {
  const pid = text.split(/\r\n|\r|\n/).find(line => line.startsWith('PID' + header.field));
  if (!pid) return null;
  const repetition = text[5];
  for (const item of (pid.split(header.field)[3] ?? '').split(repetition)) {
    const parts = item.split(header.component);
    if (parts[3] === 'OPENDENTAL-WEB' && parts[4] === 'PI' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(parts[0])) return parts[0];
  }
  return null;
}

// Lunghezza massima di MSH-10 nello standard HL7 v2.
const maxControlId = 199;

export function attachHl7Interface(db, { write, registry }) {
  write(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS hl7_messages (
      id TEXT PRIMARY KEY NOT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('out', 'in')),
      event TEXT NOT NULL,
      control_id TEXT NOT NULL,
      peer TEXT NOT NULL DEFAULT '',
      patient_id TEXT,
      appointment_id TEXT,
      payload TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'sent', 'failed', 'accepted', 'rejected')),
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      ack_code TEXT NOT NULL DEFAULT '',
      ack TEXT NOT NULL DEFAULT '',
      resend_of TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS hl7_messages_queue ON hl7_messages (direction, state);
    CREATE INDEX IF NOT EXISTS hl7_messages_inbound ON hl7_messages (direction, peer, control_id);`);
  });
  const summaryColumns = `id, direction, event, control_id AS controlId, peer, patient_id AS patientId, appointment_id AS appointmentId,
    state, attempts, next_attempt_at AS nextAttemptAt, last_error AS lastError, ack_code AS ackCode, resend_of AS resendOf,
    created_at AS createdAt, completed_at AS completedAt`;
  const insert = db.prepare(`INSERT INTO hl7_messages (id, direction, event, control_id, peer, patient_id, appointment_id, payload, state,
    ack_code, ack, last_error, resend_of, created_at, completed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const byId = db.prepare(`SELECT ${summaryColumns}, payload, ack FROM hl7_messages WHERE id = ?`);
  const page = db.prepare(`SELECT ${summaryColumns} FROM hl7_messages
    WHERE ($direction IS NULL OR direction = $direction) AND ($state IS NULL OR state = $state)
      AND ($patientId IS NULL OR patient_id = $patientId)
    ORDER BY rowid DESC LIMIT ${pageSize + 1} OFFSET $offset`);
  const counts = db.prepare('SELECT direction, state, COUNT(*) AS total FROM hl7_messages GROUP BY direction, state');
  const head = db.prepare(`SELECT id, payload, control_id AS controlId, state, attempts, next_attempt_at AS nextAttemptAt
    FROM hl7_messages WHERE direction = 'out' AND state IN ('pending', 'sending') ORDER BY rowid LIMIT 1`);
  const claim = db.prepare(`UPDATE hl7_messages SET state = 'sending', attempts = attempts + 1, next_attempt_at = ? WHERE id = ?`);
  const finish = db.prepare(`UPDATE hl7_messages SET state = ?, next_attempt_at = ?, last_error = ?, ack_code = ?, ack = ?,
    completed_at = ? WHERE id = ? AND state = 'sending'`);
  const acceptedBefore = db.prepare(`SELECT ack, patient_id AS patientId FROM hl7_messages
    WHERE direction = 'in' AND peer = ? AND control_id = ? AND state = 'accepted' ORDER BY rowid DESC LIMIT 1`);
  const byReference = db.prepare('SELECT patient_id AS id FROM patient_registration WHERE reference_key = registry_fold(?)');
  let appointmentQuery;
  const appointmentRow = id => (appointmentQuery ??= db.prepare(`SELECT a.id, a.patient_id AS patientId, a.operatory_id AS operatoryId,
      a.start_minute AS startMinute, length(a.pattern) * 5 AS durationMinutes, a.provider_id AS providerId,
      CASE WHEN a.completed_at IS NOT NULL THEN 'completed' ELSE a.status END AS status,
      NULLIF(o.name, '') AS operatoryName, p.name AS providerName
    FROM appointments a LEFT JOIN studio_operatories o ON o.id = a.operatory_id LEFT JOIN agenda_providers p ON p.id = a.provider_id
    WHERE a.id = ?`)).get(id);

  let configuration = { outbound: null, inbound: null };
  // Durante l'elaborazione di un messaggio in entrata non si rimanda al mittente l'aggiornamento appena ricevuto.
  let suppressed = false;

  function enqueue({ event, patientId = null, appointmentId = null, payload, controlId, resendOf = null }) {
    const id = randomUUID();
    insert.run(id, 'out', event, controlId, configuration.outbound ? configuration.outbound.host + ':' + configuration.outbound.port : '',
      patientId, appointmentId, payload, 'pending', '', '', '', resendOf, new Date().toISOString(), null);
    return id;
  }

  // Chiamata con la transazione di scrittura dell'anagrafica già aperta.
  function patientChanged(id, kind) {
    if (!configuration.outbound || suppressed) return;
    const patient = registry.get(id);
    if (!patient) return;
    const now = new Date();
    const controlId = hl7ControlId(now);
    const event = kind === 'created' ? 'A04' : 'A08';
    enqueue({ event: 'ADT^' + event, patientId: id, controlId, payload: hl7Adt(patient, { now, controlId, event, charset }) });
  }

  // Chiamata con la transazione dell'agenda aperta: S12 nuovo, S14 modificato, S15 disdetto, S17 eliminato.
  function appointmentChanged(id, event) {
    if (!configuration.outbound) return;
    const row = appointmentRow(id);
    if (!row) return;
    const now = new Date();
    const controlId = hl7ControlId(now);
    const patient = row.patientId ? registry.get(row.patientId) : null;
    const payload = hl7SiuMessage({ ...row, beginsAt: new Date(row.startMinute * 60_000).toISOString() }, {
      now, controlId, event, patient, operatoryName: row.operatoryName ?? undefined, providerName: row.providerName ?? undefined, charset,
    });
    enqueue({ event: 'SIU^' + event, patientId: row.patientId, appointmentId: id, controlId, payload });
  }

  // Consegna in ordine: il primo messaggio in attesa di un nuovo tentativo blocca i successivi.
  // force (Invia ora) non attende l'orario del nuovo tentativo.
  async function deliver(send, now = Date.now(), { force = false } = {}) {
    const summary = { sent: 0, failed: 0, retry: 0 };
    for (let index = 0; index < 50; index++) {
      const item = write(() => {
        const next = head.get();
        if (!next || (next.nextAttemptAt > now && !(force && next.state === 'pending'))) return null;
        claim.run(now + leaseMs, next.id);
        return next;
      });
      if (!item) break;
      let outcome;
      try {
        const ack = parseAck(await send(item.payload));
        if (!ack) throw new Error('Risposta HL7 senza segmento MSA valido.');
        if (ack.controlId !== item.controlId) throw new Error('L’ACK si riferisce a un altro messaggio.');
        if (['AA', 'CA'].includes(ack.code)) outcome = { state: 'sent', ackCode: ack.code, ack: ack.text };
        else if (['AR', 'CR'].includes(ack.code)) outcome = { state: 'failed', ackCode: ack.code, ack: ack.text, error: 'Messaggio rifiutato dal destinatario.' };
        else throw Object.assign(new Error('Errore applicativo del destinatario.'), { ackCode: ack.code, ack: ack.text });
      } catch (error) {
        const last = item.attempts + 1 >= maxAttempts;
        outcome = { state: last ? 'failed' : 'pending', ackCode: error.ackCode ?? '', ack: error.ack ?? '', error: error.message,
          retryAt: last ? 0 : now + 30_000 * 2 ** item.attempts };
      }
      finish.run(outcome.state, outcome.retryAt ?? 0, outcome.error ?? '', outcome.ackCode, outcome.ack,
        outcome.state === 'pending' ? null : new Date(now).toISOString(), item.id);
      if (outcome.state === 'sent') summary.sent++;
      else if (outcome.state === 'failed') summary.failed++;
      else {
        summary.retry++;
        break;
      }
    }
    return summary;
  }

  // Reinvio: copia in coda con un nuovo identificativo di controllo; l'originale resta nel registro.
  function resend(id) {
    return write(() => {
      const original = byId.get(id);
      if (!original) throw new Hl7Error(404, 'Messaggio HL7 non trovato.');
      if (original.direction !== 'out' || !['sent', 'failed'].includes(original.state)) {
        throw new Hl7Error(409, 'Si possono reinviare solo i messaggi in uscita già inviati o non riusciti.');
      }
      if (!configuration.outbound) throw new Hl7Error(409, 'L’interfaccia HL7 in uscita non è configurata.');
      const controlId = hl7ControlId();
      const field = original.payload[3];
      const msh = original.payload.split('\r', 1)[0].split(field);
      msh[9] = controlId;
      const payload = [msh.join(field), ...original.payload.split('\r').slice(1)].join('\r');
      return enqueue({ event: original.event, patientId: original.patientId, appointmentId: original.appointmentId,
        payload, controlId, resendOf: id });
    });
  }

  function logInbound({ header, peer, payload, state, ack, ackCode, error = '', patientId = null }) {
    insert.run(randomUUID(), 'in', header ? (header.messageType + '^' + header.trigger).slice(0, 20) : '?', (header?.controlId ?? '').slice(0, maxControlId),
      peer, patientId, null, payload.slice(0, 64 * 1024), state, ackCode, ack, error, null, new Date().toISOString(), new Date().toISOString());
  }

  // Elabora un messaggio ricevuto e restituisce l'ACK. ADT^A04 registra (o aggiorna se l'identificativo è noto), ADT^A08 aggiorna.
  function receive(text, { actor = { name: 'Interfaccia HL7' } } = {}) {
    const header = parseHl7Header(text);
    const peer = header ? (header.sendingApplication + '^' + header.sendingFacility).slice(0, 120) : '';
    const reject = (code, message, status, errorCode) => {
      const ack = hl7Ack(header, code, message, { errorCode });
      logInbound({ header, peer, payload: text, state: 'rejected', ack, ackCode: code, error: message });
      return { ack, status, patientId: null };
    };
    if (!header || !header.controlId) return reject('AR', 'Messaggio HL7 non valido: MSH mancante o incompleto.', 400, '100');
    if (header.controlId.length > maxControlId) return reject('AR', 'Identificativo del messaggio HL7 troppo lungo.', 400, '102');
    if (!/^2\.\d/.test(header.version)) return reject('AR', 'Versione HL7 non supportata.', 400, '203');
    if (header.messageType !== 'ADT' || !['A04', 'A08'].includes(header.trigger)) {
      return reject('AR', 'Tipo di messaggio non supportato: sono accettati ADT^A04 e ADT^A08.', 400, '200');
    }
    // Lo stesso messaggio ricevuto due volte (stesso mittente e identificativo) non viene rielaborato.
    const previous = acceptedBefore.get(peer, header.controlId);
    if (previous) return { ack: hl7Ack(header, 'AA', 'Messaggio già elaborato.'), status: 200, patientId: previous.patientId, duplicate: true };
    let patientId;
    let status;
    suppressed = true;
    try {
      const [row] = patientsFromHl7(text);
      const values = Object.fromEntries(Object.entries(row.values).filter(([, value]) => value !== ''));
      const knownId = internalId(text, header);
      const existing = (knownId && registry.get(knownId)) || (values.reference && registry.get(byReference.get(values.reference)?.id ?? ''));
      if (existing) {
        // Un numero scheda uguale in due sistemi può indicare persone diverse: senza identificativo interno serve un riscontro.
        // Nome e data di nascita (il cognome può cambiare), oppure nome e cognome se una data manca: due fratelli,
        // anche gemelli, non si confondono.
        const samePerson = fold(existing.firstName) === fold(values.firstName) && (values.birthDate && existing.birthDate
          ? values.birthDate === existing.birthDate : fold(existing.lastName) === fold(values.lastName));
        if (existing.id !== knownId && !samePerson) {
          return reject('AE', 'Il numero scheda appartiene a un altro paziente.', 409, '204');
        }
        if (existing.mergedAt) throw new PatientError(409, 'La scheda è stata unita a un’altra.');
        registry.update(existing.id, existing.version, values, actor);
        patientId = existing.id;
        status = 200;
      } else if (header.trigger === 'A08' || knownId) {
        return reject('AE', 'Paziente non trovato.', 404, '204');
      } else {
        const result = registry.importPatients([{ line: 1, values }], { apply: true, actor });
        const [outcome] = result.rows;
        if (outcome.status !== 'new') return reject('AE', outcome.message ?? 'Paziente non importato.', 409, '207');
        patientId = outcome.id;
        status = 201;
      }
    } catch (error) {
      if (error instanceof TypeError || error instanceof PatientError) {
        return reject('AE', error.details?.rows?.find(item => item.message)?.message ?? error.message, error.status ?? 400, '207');
      }
      throw error;
    } finally {
      suppressed = false;
    }
    const ack = hl7Ack(header, 'AA', status === 201 ? 'Paziente registrato.' : 'Anagrafica aggiornata.');
    logInbound({ header, peer, payload: text, state: 'accepted', ack, ackCode: 'AA', patientId });
    return { ack, status, patientId };
  }

  return {
    configure(options) {
      configuration = { outbound: options?.outbound ?? null, inbound: options?.inbound ?? null };
    },
    configuration: () => configuration,
    patientChanged, appointmentChanged, deliver, resend, receive,
    // Risposta senza elaborazione né scrittura: il mittente può ritentare.
    unavailable: text => hl7Ack(parseHl7Header(text), 'AE', 'Il registro degli accessi non è disponibile: le modifiche sono sospese.', { errorCode: '207' }),
    get(id) {
      const message = byId.get(id);
      if (!message) throw new Hl7Error(404, 'Messaggio HL7 non trovato.');
      return message;
    },
    list({ direction = null, state = null, patientId = null, page: number = 1 } = {}) {
      const rows = page.all({ direction, state, patientId, offset: (number - 1) * pageSize });
      return { messages: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
    },
    counts() {
      const result = { out: {}, in: {} };
      for (const { direction, state, total } of counts.all()) result[direction][state] = total;
      return result;
    },
  };
}
