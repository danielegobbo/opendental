import { randomUUID } from 'node:crypto';
import { studioClock } from '../studio/clock.mjs';
import { IntermediaryError, remoteText } from '../submissions/connector.mjs';
import { readResponse, SubmissionError } from '../submissions/queue.mjs';
import { ClaimError } from './store.mjs';

// Pratiche elettroniche e verifica della copertura tramite l'intermediario assicurativo.
// Solo compagnie con identificativo per l'invio elettronico (Gestione › Compagnie assicurative). Dati inviati ridotti al minimo:
// identificativo del pagatore, polizza, nome e data di nascita dell'assicurato, righe con codice, data e importo.
export const eligibilityStates = ['pending', 'active', 'inactive', 'unknown', 'error'];
const staleMs = 2 * 60_000;
const claimStates = { submit: { received: 'submitted', accepted: 'accepted', rejected: 'rejected' },
  status: { pending: null, received: null, accepted: 'accepted', rejected: 'rejected' } };
const eventOf = { submitted: 'e-send', accepted: 'e-accept', rejected: 'e-reject', failed: 'e-fail', cancelled: 'e-cancel' };
const eligibilityAnswers = { active: 'active', inactive: 'inactive', unknown: 'unknown' };

function validDate(value) {
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(value)) return false;
  const timestamp = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

export function attachElectronicClaims(db, write, { submissions, insurance }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS insurance_eligibility_checks (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      coverage_id TEXT NOT NULL REFERENCES patient_insurance(id),
      carrier_code TEXT NOT NULL,
      payer_id TEXT NOT NULL,
      service_date TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN (${eligibilityStates.map(state => `'${state}'`).join(', ')})),
      message TEXT NOT NULL DEFAULT '',
      covered_until TEXT NOT NULL DEFAULT '',
      remote_id TEXT NOT NULL DEFAULT '',
      requested_at TEXT NOT NULL,
      requested_by TEXT NOT NULL,
      completed_at TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS insurance_eligibility_patient ON insurance_eligibility_checks (patient_id, requested_at);
    CREATE INDEX IF NOT EXISTS insurance_eligibility_coverage ON insurance_eligibility_checks (coverage_id);
  `);
  const clock = studioClock(db);
  const coverageRow = db.prepare(`SELECT i.id, i.patient_id AS patientId, i.insurer, i.policy, i.ordinal, i.shared_plan_id AS planId,
    p.first_name AS firstName, p.last_name AS lastName, p.birth_date AS birthDate
    FROM patient_insurance i JOIN patients p ON p.id = i.patient_id WHERE i.id = ?`);
  const carrierOfPlan = db.prepare(`SELECT c.code, c.name, c.payer_id AS payerId, c.archived FROM insurance_plans p
    JOIN insurance_carriers c ON c.code = p.carrier_code WHERE p.id = ?`);
  const carrierByName = db.prepare(`SELECT code, name, payer_id AS payerId, archived FROM insurance_carriers
    WHERE name = ? COLLATE NOCASE AND archived = 0 ORDER BY code LIMIT 1`);
  const claimRow = db.prepare(`SELECT id, patient_id AS patientId, coverage_id AS coverageId, status, service_date AS serviceDate,
    fee_cents AS feeCents, version FROM insurance_claims WHERE patient_id = ? AND id = ?`);
  const claimLines = db.prepare('SELECT code, date, fee_cents AS feeCents FROM insurance_claim_lines WHERE claim_id = ? ORDER BY position');
  const touchClaim = db.prepare('UPDATE insurance_claims SET version = version + 1 WHERE id = ?');
  const markSent = db.prepare(`UPDATE insurance_claims SET status = 'sent', sent_at = ?, version = version + 1
    WHERE id = ? AND status = 'draft'`);
  const markDenied = db.prepare(`UPDATE insurance_claims SET status = 'denied', sent_at = COALESCE(sent_at, ?), closed_at = ?,
    denial_reason = ?, version = version + 1 WHERE id = ? AND status IN ('draft', 'sent')`);
  const closeFollowups = db.prepare('UPDATE insurance_claim_followups SET closed_at = ?, outcome = ? WHERE claim_id = ? AND closed_at IS NULL');
  const insertCheck = db.prepare(`INSERT INTO insurance_eligibility_checks (id, patient_id, coverage_id, carrier_code, payer_id, service_date,
    state, requested_at, requested_by) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`);
  const completeCheck = db.prepare(`UPDATE insurance_eligibility_checks SET state = ?, message = ?, covered_until = ?, remote_id = ?,
    completed_at = ? WHERE id = ? AND state = 'pending'`);
  const checkRows = db.prepare(`SELECT e.id, e.coverage_id AS coverageId, i.insurer, i.policy, e.carrier_code AS carrierCode,
    e.payer_id AS payerId, e.service_date AS serviceDate, e.state, e.message, e.covered_until AS coveredUntil,
    e.requested_at AS requestedAt, e.requested_by AS requestedBy, e.completed_at AS completedAt
    FROM insurance_eligibility_checks e JOIN patient_insurance i ON i.id = e.coverage_id
    WHERE e.patient_id = ? ORDER BY e.requested_at DESC, e.rowid DESC LIMIT 50`);
  const checkById = db.prepare('SELECT state FROM insurance_eligibility_checks WHERE id = ?');

  // Compagnia della copertura: dal piano condiviso, altrimenti per nome tra le compagnie attive.
  function target(coverageId) {
    const coverage = coverageRow.get(coverageId);
    if (!coverage) return { reason: 'Copertura non trovata per questo paziente.' };
    const carrier = coverage.planId ? carrierOfPlan.get(coverage.planId) : carrierByName.get(coverage.insurer);
    if (!carrier || carrier.archived) return { coverage, reason: 'La compagnia non è in anagrafica: aggiungila in Gestione › Compagnie assicurative.' };
    if (!carrier.payerId) return { coverage, carrier, reason: 'La compagnia non ha un identificativo per l’invio elettronico.' };
    return { coverage, carrier, payerId: carrier.payerId };
  }

  const member = coverage => ({
    policy: coverage.policy, ordinal: coverage.ordinal,
    lastName: coverage.lastName, firstName: coverage.firstName, birthDate: coverage.birthDate,
  });

  function requireVersion(version) {
    if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('Versione della pratica non valida.');
  }

  // Mette in coda l'invio elettronico di una pratica in bozza.
  function submit(patientId, claimId, body, actor) {
    requireVersion(body?.version);
    return write(() => {
      const claim = claimRow.get(patientId, claimId);
      if (!claim) throw new ClaimError(404, 'Pratica non trovata per questo paziente.');
      if (claim.version !== body.version) throw new ClaimError(409, 'La pratica è cambiata. Aggiorna l’elenco e riprova.');
      if (claim.status !== 'draft') throw new ClaimError(409, 'Si invia elettronicamente solo una pratica in bozza.');
      const destination = target(claim.coverageId);
      if (!destination.payerId) throw new ClaimError(409, destination.reason);
      const lacking = [!destination.coverage.birthDate && 'data di nascita', !destination.coverage.policy && 'numero di polizza'].filter(Boolean);
      if (lacking.length) throw new ClaimError(409, `Per l’invio elettronico completa: ${lacking.join(', ')}.`);
      insurance.prepareSend(claim.id);
      const { serviceDate } = claimRow.get(patientId, claimId);
      const payload = {
        payerId: destination.payerId,
        member: member(destination.coverage),
        claim: {
          reference: claim.id, serviceDate, totalCents: claim.feeCents,
          // Il testo libero dell'addebito rimane nello studio, anche quando manca un codice.
          lines: claimLines.all(claim.id).map(line => ({
            ...(line.code ? { code: line.code } : { label: 'Prestazione odontoiatrica' }), date: line.date, amountCents: line.feeCents,
          })),
        },
      };
      const row = submissions.enqueueWithin({ kind: 'claim', patientId, subjectId: claim.id, document: 'claim', payload, actor });
      touchClaim.run(claim.id);
      insurance.tools.record(claim.id, 'e-queue', actor);
      return row;
    });
  }

  function change(patientId, claimId, body, actor) {
    const claim = claimRow.get(patientId, claimId);
    if (!claim) throw new ClaimError(404, 'Pratica non trovata per questo paziente.');
    const row = submissions.active('claim', claimId, 'claim');
    if (!row || row.id !== body?.submissionId) throw new ClaimError(404, 'Invio elettronico non trovato.');
    if (body.action === 'retry') return submissions.retry(row.id, body.version, 'claim');
    if (body.action === 'cancel') return submissions.cancel(row.id, body.version, 'claim', actor);
    if (body.action === 'check') return submissions.check(row.id, body.version, 'claim');
    throw new TypeError('Scegli se ritentare, annullare o verificare l’invio.');
  }

  // Operazioni manuali bloccate mentre l'esito elettronico è atteso; una pratica accettata non torna in bozza.
  function guard(claimId, action) {
    if (!['send', 'undo-send', 'cancel', 'deny'].includes(action)) return;
    if (submissions.active('claim', claimId, 'claim')) {
      throw new ClaimError(409, 'La pratica ha un invio elettronico in corso: attendi l’esito o annulla l’invio.');
    }
    if (action === 'undo-send' && submissions.history('claim', claimId)[0]?.state === 'accepted') {
      throw new ClaimError(409, 'L’intermediario ha accettato la pratica: l’invio non si può annullare.');
    }
  }
  insurance.guardTransitions(guard);

  submissions.handle('claim', {
    submit: (row, payload) => ({ type: 'claim.submit', submission: row.id, ...payload }),
    status: row => ({ type: 'claim.status', id: row.remoteId }),
    read(response, phase) {
      const result = readResponse(response, claimStates[phase]);
      if (phase === 'submit' && result.state === 'submitted' && !result.remoteId) throw new IntermediaryError('response');
      return result;
    },
    apply(row) {
      const now = new Date().toISOString();
      // Ogni esito entra nello storico della pratica; l'autore è vuoto perché arriva dall'intermediario.
      insurance.tools.record(row.subjectId, eventOf[row.state], '', row.state === 'cancelled' ? '' : row.message);
      if (row.state === 'submitted' || row.state === 'accepted') {
        if (!markSent.run(now, row.subjectId).changes) touchClaim.run(row.subjectId);
      } else if (row.state === 'rejected') {
        const reason = ('Respinta dall’intermediario' + (row.message ? ': ' + row.message : '')).slice(0, 300);
        if (markDenied.run(now, now, reason, row.subjectId).changes) closeFollowups.run(now, null, row.subjectId);
        else touchClaim.run(row.subjectId);
      } else touchClaim.run(row.subjectId);
    },
  });

  // Stato elettronico di ogni pratica: destinazione, ultimo invio ed eventuale motivo per cui non è possibile.
  function decorate(claims, { configured }) {
    return claims.map(claim => {
      const destination = target(claim.coverageId);
      const [latest] = submissions.history('claim', claim.id);
      return {
        ...claim,
        electronic: {
          ...(destination.payerId ? { payerId: destination.payerId } : { blocked: destination.reason }),
          ...(!configured && { blocked: 'Intermediario delle pratiche non configurato.' }),
          ...(latest && { submission: latest }),
        },
      };
    });
  }

  // Verifica della copertura alla data indicata (oggi se assente): richiesta sincrona con esito salvato nello storico.
  async function checkEligibility(patientId, body, connector, actor) {
    if (!body || typeof body !== 'object') throw new TypeError('Seleziona una copertura.');
    const date = body.date ?? clock.today();
    if (!validDate(date)) throw new TypeError('Inserisci una data valida tra il 2000 e il 2099.');
    const destination = typeof body.coverageId === 'string' ? target(body.coverageId) : { reason: 'Seleziona una copertura.' };
    if (!destination.coverage || destination.coverage.patientId !== patientId) throw new ClaimError(404, 'Copertura non trovata per questo paziente.');
    if (!destination.payerId) throw new ClaimError(409, destination.reason);
    if (!connector) throw new ClaimError(409, 'Intermediario delle pratiche non configurato.');
    const id = randomUUID();
    write(() => insertCheck.run(id, patientId, destination.coverage.id, destination.carrier.code, destination.payerId, date,
      new Date().toISOString(), actor));
    let outcome;
    try {
      const response = await connector.call({ type: 'eligibility.check', check: id, payerId: destination.payerId,
        member: member(destination.coverage), date }, id);
      const { status, coveredUntil } = response;
      if (typeof status !== 'string' || !Object.hasOwn(eligibilityAnswers, status)) throw new IntermediaryError('response');
      outcome = [eligibilityAnswers[status], remoteText(response.message, 300),
        validDate(coveredUntil) ? coveredUntil : '', remoteText(response.id, 100)];
    } catch (error) {
      if (!(error instanceof IntermediaryError)) throw error;
      outcome = ['error', error.code, '', ''];
    }
    write(() => completeCheck.run(...outcome, new Date().toISOString(), id));
    return checkById.get(id).state;
  }

  function eligibility(patientId) {
    const now = Date.now();
    return checkRows.all(patientId).map(({ completedAt, coveredUntil, ...row }) => {
      const interrupted = row.state === 'pending' && now - Date.parse(row.requestedAt) > staleMs;
      return {
        ...row, ...(interrupted && { state: 'error', message: 'interrupted' }),
        ...(coveredUntil && { coveredUntil }), ...(completedAt && { completedAt }),
      };
    });
  }

  return { target, submit, change, decorate, checkEligibility, eligibility, SubmissionError };
}
