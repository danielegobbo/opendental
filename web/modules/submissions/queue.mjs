import { createHash } from 'node:crypto';
import { IntermediaryError, remoteErrors, remoteText } from './connector.mjs';

// Coda persistente degli invii elettronici (pratiche assicurative, fatture allo SdI).
// pending → sending (in corso, con scadenza) → submitted (consegnato all'intermediario, in attesa di esito)
// → accepted | rejected | undelivered. Errori temporanei: nuovi tentativi con attesa crescente; errori definitivi
// o tentativi esauriti: failed, da ritentare o annullare a mano. Il contenuto inviato si cancella appena consegnato.
export const submissionStates = ['pending', 'sending', 'submitted', 'accepted', 'rejected', 'undelivered', 'failed', 'cancelled'];
export const activeSubmissionStates = ['pending', 'sending', 'submitted', 'failed'];
const finalStates = new Set(['accepted', 'rejected', 'undelivered', 'cancelled']);
const retryMinutes = [1, 5, 15, 60, 240];
export const maxAttempts = retryMinutes.length + 1;
const leaseMs = 2 * 60_000;
const batchSize = 20;

// Errore definitivo (per esempio http:401): la verifica dell'esito non riesce finché non si corregge la configurazione.
const permanentError = code => /^http:4(?!08|29)\d\d$/.test(code);

const holdTable = `CREATE TABLE IF NOT EXISTS electronic_submission_holds (
  kind TEXT PRIMARY KEY NOT NULL CHECK (kind IN ('claim', 'invoice')),
  since TEXT NOT NULL
) STRICT`;

// Sospende gli invii nel database appena ripristinato: la copia può non contenere trasmissioni già ricevute dall'intermediario.
export function holdSubmissions(db, since) {
  db.exec(holdTable);
  const hold = db.prepare('INSERT OR REPLACE INTO electronic_submission_holds (kind, since) VALUES (?, ?)');
  for (const kind of ['claim', 'invoice']) hold.run(kind, since);
}

// Identificativo, usato anche come Idempotency-Key: dipende dal documento e da quanti invii ha già avuto. Lo stesso invio
// ripetuto dopo un ripristino è quindi riconoscibile dall'intermediario; un reinvio dopo uno scarto ne riceve uno nuovo.
function submissionId(kind, subjectId, document, previous) {
  const hex = createHash('sha256').update(JSON.stringify([kind, subjectId, document, previous])).digest('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), '8' + hex.slice(13, 16), 'a' + hex.slice(17, 20), hex.slice(20, 32)].join('-');
}

export class SubmissionError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const inList = states => states.map(state => `'${state}'`).join(', ');

export function attachSubmissions(db, write) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS electronic_submissions (
      id TEXT PRIMARY KEY NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('claim', 'invoice')),
      patient_id TEXT NOT NULL REFERENCES patients(id),
      subject_id TEXT NOT NULL,
      document TEXT NOT NULL CHECK (document IN ('claim', 'invoice', 'credit')),
      state TEXT NOT NULL CHECK (state IN (${inList(submissionStates)})),
      payload TEXT,
      file_name TEXT NOT NULL DEFAULT '',
      sequence TEXT NOT NULL DEFAULT '',
      attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      polls INTEGER NOT NULL DEFAULT 0 CHECK (polls >= 0),
      next_at TEXT,
      lease_until TEXT,
      last_error TEXT NOT NULL DEFAULT '',
      remote_id TEXT NOT NULL DEFAULT '',
      sdi_id TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL DEFAULT '',
      errors TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      submitted_at TEXT,
      resolved_at TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      CHECK (state NOT IN ('pending', 'sending') OR payload IS NOT NULL)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS electronic_submissions_active ON electronic_submissions (kind, subject_id, document)
      WHERE state IN (${inList([...activeSubmissionStates, 'accepted', 'undelivered'])});
    CREATE INDEX IF NOT EXISTS electronic_submissions_due ON electronic_submissions (state, next_at);
    CREATE INDEX IF NOT EXISTS electronic_submissions_subject ON electronic_submissions (kind, subject_id, created_at);
    CREATE INDEX IF NOT EXISTS electronic_submissions_patient ON electronic_submissions (patient_id);
  `);
  db.exec(holdTable);
  const holdRow = db.prepare('SELECT since FROM electronic_submission_holds WHERE kind = ?');
  const releaseHold = db.prepare('DELETE FROM electronic_submission_holds WHERE kind = ? AND since = ?');
  const previousCount = db.prepare(`SELECT count(*) AS total FROM electronic_submissions
    WHERE kind = ? AND subject_id = ? AND document = ?`);
  const columns = `s.id, s.kind, s.patient_id AS patientId, s.subject_id AS subjectId, s.document, s.state, s.file_name AS fileName,
    s.sequence, s.attempts, s.polls, s.next_at AS nextAt, s.last_error AS lastError, s.remote_id AS remoteId, s.sdi_id AS sdiId,
    s.message, s.errors, s.created_at AS createdAt, s.created_by AS createdBy, s.submitted_at AS submittedAt,
    s.resolved_at AS resolvedAt, s.version`;
  const byId = db.prepare(`SELECT ${columns} FROM electronic_submissions s WHERE s.id = ?`);
  const payloadOf = db.prepare('SELECT payload FROM electronic_submissions WHERE id = ?');
  const activeRow = db.prepare(`SELECT ${columns} FROM electronic_submissions s
    WHERE s.kind = ? AND s.subject_id = ? AND s.document = ? AND s.state IN (${inList(activeSubmissionStates)})`);
  const historyRows = db.prepare(`SELECT ${columns} FROM electronic_submissions s WHERE s.kind = ? AND s.subject_id = ?
    ORDER BY s.created_at DESC, s.rowid DESC LIMIT 50`);
  const listRows = db.prepare(`SELECT ${columns}, p.first_name AS firstName, p.last_name AS lastName
    FROM electronic_submissions s JOIN patients p ON p.id = s.patient_id
    WHERE s.kind = :kind AND (:state = '' OR s.state = :state OR (:state = 'open' AND s.state IN (${inList(activeSubmissionStates)})))
    ORDER BY s.created_at DESC, s.rowid DESC LIMIT 200`);
  const countRows = db.prepare('SELECT state, count(*) AS total FROM electronic_submissions WHERE kind = ? GROUP BY state');
  const insert = db.prepare(`INSERT INTO electronic_submissions (id, kind, patient_id, subject_id, document, state, payload, file_name,
    sequence, next_at, created_at, created_by) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`);
  const recoverLeases = db.prepare(`UPDATE electronic_submissions SET state = 'pending', lease_until = NULL, version = version + 1
    WHERE kind = ? AND state = 'sending' AND lease_until < ?`);
  const duePending = db.prepare(`SELECT id FROM electronic_submissions WHERE kind = ? AND state = 'pending' AND next_at <= ?
    ORDER BY next_at, rowid LIMIT ${batchSize}`);
  const dueSubmitted = db.prepare(`SELECT id FROM electronic_submissions WHERE kind = ? AND state = 'submitted' AND next_at <= ?
    ORDER BY next_at, rowid LIMIT ${batchSize}`);
  const lease = db.prepare(`UPDATE electronic_submissions SET state = 'sending', lease_until = ?, attempts = attempts + 1,
    version = version + 1 WHERE id = ? AND state = 'pending'`);
  const delivered = db.prepare(`UPDATE electronic_submissions SET state = ?, payload = NULL, lease_until = NULL, last_error = '',
    remote_id = ?, sdi_id = ?, message = ?, errors = ?, submitted_at = ?, resolved_at = ?, next_at = ?, version = version + 1
    WHERE id = ? AND state = 'sending' AND version = ?`);
  const retryLater = db.prepare(`UPDATE electronic_submissions SET state = 'pending', lease_until = NULL, last_error = ?, next_at = ?,
    version = version + 1 WHERE id = ? AND state = 'sending' AND version = ?`);
  const markFailed = db.prepare(`UPDATE electronic_submissions SET state = 'failed', lease_until = NULL, last_error = ?, next_at = NULL,
    version = version + 1 WHERE id = ? AND state = 'sending' AND version = ?`);
  const pollLater = db.prepare(`UPDATE electronic_submissions SET polls = polls + 1, next_at = ?, last_error = ?, message = ?
    WHERE id = ? AND state = 'submitted' AND polls = ?`);
  const resolved = db.prepare(`UPDATE electronic_submissions SET state = ?, sdi_id = CASE WHEN ? = '' THEN sdi_id ELSE ? END,
    message = ?, errors = ?, resolved_at = ?, last_error = '', next_at = NULL, polls = polls + 1, version = version + 1
    WHERE id = ? AND state = 'submitted' AND polls = ?`);
  const requeue = db.prepare(`UPDATE electronic_submissions SET state = 'pending', attempts = 0, last_error = '', next_at = ?,
    version = version + 1 WHERE id = ? AND version = ? AND state = 'failed'`);
  const checkNow = db.prepare(`UPDATE electronic_submissions SET next_at = ?, version = version + 1
    WHERE id = ? AND version = ? AND state = 'submitted'`);
  const submittedErrors = db.prepare(`SELECT last_error AS lastError FROM electronic_submissions
    WHERE kind = ? AND state = 'submitted' AND last_error <> ''`);
  const cancelOne = db.prepare(`UPDATE electronic_submissions SET state = 'cancelled', payload = NULL, next_at = NULL, resolved_at = ?,
    message = ?, version = version + 1 WHERE id = ? AND version = ? AND state IN ('pending', 'failed')`);

  const handlers = new Map();
  const present = row => row && { ...row, errors: JSON.parse(row.errors),
    ...(row.state === 'submitted' && permanentError(row.lastError) && { checkBlocked: true }) };
  const get = id => present(byId.get(id));

  // handler: { submit(row, payload) → corpo della richiesta, status(row) → corpo della verifica,
  //   read(risposta, fase) → { state, remoteId, sdiId, message, errors }, apply(riga aggiornata, stato precedente) nella transazione }.
  function handle(kind, handler) {
    handlers.set(kind, handler);
  }

  // Inserisce un invio nella transazione del chiamante. SubmissionError 409 se ne esiste già uno attivo o concluso positivamente.
  function enqueueWithin({ kind, patientId, subjectId, document, payload, fileName = '', sequence = '', actor }) {
    if (holdRow.get(kind)) {
      throw new SubmissionError(409, 'Gli invii elettronici sono sospesi dopo il ripristino di una copia: confronta gli esiti con l’intermediario e riprendi gli invii.');
    }
    const now = new Date().toISOString();
    const id = submissionId(kind, subjectId, document, previousCount.get(kind, subjectId, document).total);
    try {
      insert.run(id, kind, patientId, subjectId, document, JSON.stringify(payload), fileName, sequence, now, now, actor);
    } catch (error) {
      if (error.errcode === 2067 || /UNIQUE/.test(error.message)) {
        throw new SubmissionError(409, 'Esiste già un invio elettronico attivo o concluso per questo documento.');
      }
      throw error;
    }
    return get(id);
  }

  function current(id, version, kind) {
    if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('Versione dell’invio non valida.');
    const row = byId.get(id);
    if (!row || (kind && row.kind !== kind)) throw new SubmissionError(404, 'Invio elettronico non trovato.');
    return row;
  }

  // Nuovo tentativo manuale di un invio non riuscito.
  function retry(id, version, kind) {
    return write(() => {
      const row = current(id, version, kind);
      if (!requeue.run(new Date().toISOString(), id, version).changes) {
        throw new SubmissionError(409, row.state === 'failed' ? 'L’invio è cambiato. Aggiorna e riprova.' : 'Si può ritentare solo un invio non riuscito.');
      }
      return get(id);
    });
  }

  // Anticipa la verifica dell'esito di un documento già consegnato: stesso riferimento remoto, nessuna nuova trasmissione.
  function check(id, version, kind) {
    return write(() => {
      const row = current(id, version, kind);
      if (!checkNow.run(new Date().toISOString(), id, version).changes) {
        throw new SubmissionError(409, row.state === 'submitted' ? 'L’invio è cambiato. Aggiorna e riprova.'
          : 'Si può riprendere la verifica solo di un invio in attesa di esito.');
      }
      return get(id);
    });
  }

  // Riprende gli invii sospesi dal ripristino indicato, dopo il confronto con l'intermediario.
  function release(kind, since) {
    if (typeof since !== 'string' || !since) throw new TypeError('Indica la sospensione da chiudere.');
    write(() => {
      if (!releaseHold.run(kind, since).changes) throw new SubmissionError(409, 'La sospensione è cambiata. Aggiorna e riprova.');
    });
  }

  // Annulla un invio non ancora consegnato all'intermediario.
  function cancel(id, version, kind, actor) {
    return write(() => {
      const row = current(id, version, kind);
      if (!cancelOne.run(new Date().toISOString(), 'Annullato da ' + actor, id, version).changes) {
        throw new SubmissionError(409, ['pending', 'failed'].includes(row.state)
          ? 'L’invio è cambiato. Aggiorna e riprova.' : 'Si può annullare solo un invio in attesa o non riuscito.');
      }
      const after = byId.get(id);
      handlers.get(row.kind)?.apply?.(present(after), row.state);
      return present(after);
    });
  }

  const delay = (now, minutes) => new Date(now + minutes * 60_000).toISOString();
  const pollMinutes = polls => Math.min(60, 2 ** Math.min(polls, 6));

  // Una consegna: la richiesta parte fuori dalla transazione, l'esito si registra in una transazione con il cambio di stato collegato.
  async function deliver(kind, id, connector, now, report) {
    const handler = handlers.get(kind);
    const leased = write(() => lease.run(new Date(now + leaseMs).toISOString(), id).changes && byId.get(id));
    if (!leased) return;
    const payload = JSON.parse(payloadOf.get(id).payload);
    let result;
    try {
      const response = await connector.call(handler.submit(present(leased), payload), id);
      result = handler.read(response, 'submit');
    } catch (error) {
      if (!(error instanceof IntermediaryError)) throw error;
      const finished = error.permanent || leased.attempts >= maxAttempts;
      const recorded = write(() => {
        const change = finished ? markFailed.run(error.code, id, leased.version)
          : retryLater.run(error.code, delay(Date.now(), retryMinutes[leased.attempts - 1]), id, leased.version);
        if (finished && change.changes) handler.apply?.(get(id), 'sending');
        return change.changes;
      });
      if (finished && recorded) report(get(id));
      return;
    }
    const recorded = write(() => {
      const state = result.state ?? 'submitted';
      const at = new Date().toISOString();
      if (!delivered.run(state, result.remoteId, result.sdiId, result.message, JSON.stringify(result.errors), at,
        finalStates.has(state) ? at : null, state === 'submitted' ? delay(Date.now(), 1) : null, id, leased.version).changes) return false;
      handler.apply?.(get(id), 'sending');
      return true;
    });
    if (recorded) report(get(id));
  }

  async function poll(kind, id, connector, report) {
    const handler = handlers.get(kind);
    const row = byId.get(id);
    if (!row || row.state !== 'submitted') return;
    let result;
    try {
      const response = await connector.call(handler.status(present(row)), id + ':status:' + row.polls);
      result = handler.read(response, 'status');
    } catch (error) {
      if (!(error instanceof IntermediaryError)) throw error;
      write(() => pollLater.run(delay(Date.now(), pollMinutes(row.polls)), error.code, row.message, id, row.polls));
      return;
    }
    if (!result.state || result.state === 'submitted') {
      write(() => pollLater.run(delay(Date.now(), pollMinutes(row.polls)), '', result.message || row.message, id, row.polls));
      return;
    }
    const recorded = write(() => {
      if (!resolved.run(result.state, result.sdiId, result.sdiId, result.message, JSON.stringify(result.errors),
        new Date().toISOString(), id, row.polls).changes) return false;
      handler.apply?.(get(id), 'submitted');
      return true;
    });
    if (recorded) report(get(id));
  }

  // Esegue consegne e verifiche dovute; con gli invii sospesi solo le verifiche. connectors: { claim, invoice }; report(riga) per ogni esito registrato.
  async function run({ connectors = {}, now = Date.now(), kind: requestedKind, report = () => {}, canRun = () => true } = {}) {
    const at = new Date(now).toISOString();
    for (const [kind, connector] of Object.entries(connectors)) {
      if (!connector || !handlers.has(kind) || (requestedKind && kind !== requestedKind)) continue;
      if (!canRun()) return;
      write(() => recoverLeases.run(kind, at));
      for (const { id } of holdRow.get(kind) ? [] : duePending.all(kind, at)) {
        if (!canRun()) return;
        await deliver(kind, id, connector, now, report);
      }
      for (const { id } of dueSubmitted.all(kind, at)) {
        if (!canRun()) return;
        await poll(kind, id, connector, report);
      }
    }
  }

  return {
    handle, enqueueWithin, retry, cancel, check, release, run, get,
    heldSince: kind => holdRow.get(kind)?.since ?? null,
    blockedChecks: kind => submittedErrors.all(kind).filter(row => permanentError(row.lastError)).length,
    active: (kind, subjectId, document) => present(activeRow.get(kind, subjectId, document)) ?? null,
    history: (kind, subjectId) => historyRows.all(kind, subjectId).map(present),
    list: ({ kind, state = '' }) => {
      if (state && state !== 'open' && !submissionStates.includes(state)) throw new TypeError('Stato dell’invio non valido.');
      return listRows.all({ kind, state }).map(present);
    },
    counts: kind => Object.fromEntries(countRows.all(kind).map(row => [row.state, row.total])),
  };
}

// Lettura comune delle risposte: stato tra quelli ammessi per la fase, identificativi e messaggi ripuliti.
export function readResponse(response, allowed) {
  if (typeof response.status !== 'string' || !Object.hasOwn(allowed, response.status)) throw new IntermediaryError('response');
  return {
    state: allowed[response.status], remoteId: remoteText(response.id, 100), sdiId: remoteText(response.sdiId, 30),
    message: remoteText(response.message ?? response.reason, 500), errors: remoteErrors(response.errors),
  };
}
