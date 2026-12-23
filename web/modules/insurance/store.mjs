import { studioClock } from '../studio/clock.mjs';
import { randomUUID } from 'node:crypto';
import { coordinate, coverageShare } from './benefits.mjs';
import { attachInsurancePlans } from './plans.mjs';
import { attachPreauthorizations } from './preauths.mjs';
import { attachCarrierPayments } from './payments.mjs';
import { attachClaimTools } from './claim-tools.mjs';
import { attachClaimWork } from './claim-work.mjs';

const claimStatuses = ['draft', 'sent', 'paid', 'denied', 'cancelled'];
const claimTransitions = new Map([
  ['send', ['draft', 'sent']],
  ['cancel', ['draft', 'cancelled']],
  ['deny', ['sent', 'denied']],
  ['pay', ['sent', 'paid']],
  // Annullamento dell'invio (Undo del desktop): la pratica torna in bozza e l'invio resta nello storico.
  ['undo-send', ['sent', 'draft']],
]);
const codePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;

function ageOn(birth, date) {
  return birth && birth <= date
    ? Number(date.slice(0, 4)) - Number(birth.slice(0, 4)) - Number(date.slice(5) < birth.slice(5))
    : null;
}

export class ClaimError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new TypeError('Inserisci i dati assicurativi.');
  }
}

function insuranceText(value, label, maxLength, required = false) {
  if (typeof value !== 'string') throw new TypeError(`${label}: inserisci un testo valido.`);
  const trimmed = value.trim();
  if ((required && !trimmed) || trimmed.length > maxLength || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new TypeError(`${label}: inserisci un testo di massimo ${maxLength} caratteri.`);
  }
  return trimmed;
}

function requireDate(date) {
  if (typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date)) {
    throw new TypeError('Inserisci una data valida tra il 2000 e il 2099.');
  }
  const timestamp = Date.parse(date + 'T00:00:00.000Z');
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
    throw new TypeError('Inserisci una data valida tra il 2000 e il 2099.');
  }
}

function nonnegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function requireRate(value, message) {
  if (!nonnegativeInteger(value) || value > 10000) throw new TypeError(message);
}

function codeRulesInput(rules, findProcedure) {
  if (rules === undefined) return [];
  if (!Array.isArray(rules) || rules.length > 50) {
    throw new TypeError('Le percentuali per prestazione devono essere un elenco di massimo 50 voci.');
  }
  const seen = new Set();
  return rules.map(rule => {
    if (!rule || typeof rule !== 'object' || typeof rule.code !== 'string' || !codePattern.test(rule.code)) {
      throw new TypeError('Indica un codice prestazione valido per ogni percentuale.');
    }
    if (seen.has(rule.code)) throw new TypeError(`Prestazione ${rule.code} ripetuta nelle percentuali.`);
    seen.add(rule.code);
    if (findProcedure && !findProcedure(rule.code)) throw new TypeError(`Prestazione ${rule.code} assente dal listino attivo.`);
    requireRate(rule.coverageBps, `Inserisci una percentuale tra 0 e 100% per ${rule.code}.`);
    return { code: rule.code, coverageBps: rule.coverageBps };
  });
}

function coverageInput(body, findProcedure) {
  requireBody(body);
  const insurer = insuranceText(body.insurer, 'Assicuratore', 120, true);
  const {
    policy: policyText = '', coverageBps, limitCents = null, validFrom, validTo = null,
    ordinal = 1, annualMaxCents = null, deductibleCents = 0,
  } = body;
  const policy = insuranceText(policyText, 'Polizza', 80);
  requireRate(coverageBps, 'Inserisci una percentuale di copertura compresa tra 0 e 100%.');
  if (limitCents !== null && !nonnegativeInteger(limitCents)) {
    throw new TypeError('Inserisci un massimale valido in centesimi interi.');
  }
  requireDate(validFrom);
  if (validTo !== null) {
    requireDate(validTo);
    if (validTo < validFrom) throw new TypeError('La fine della validità precede l’inizio.');
  }
  if (ordinal !== 1 && ordinal !== 2) throw new TypeError('Scegli se la copertura è primaria o secondaria.');
  if (annualMaxCents !== null && !nonnegativeInteger(annualMaxCents)) {
    throw new TypeError('Inserisci un massimale annuo valido in centesimi interi.');
  }
  if (!nonnegativeInteger(deductibleCents)) throw new TypeError('Inserisci una franchigia annua valida in centesimi interi.');
  const codeRules = codeRulesInput(body.codeRules, findProcedure);
  return { insurer, policy, coverageBps, limitCents, validFrom, validTo, ordinal, annualMaxCents, deductibleCents, codeRules };
}

function requireVersion(version) {
  if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('Versione non valida.');
}

// Campi facoltativi esposti solo se diversi dal valore predefinito, per compatibilità con le versioni precedenti.
function benefitFields({ ordinal, annualMaxCents, deductibleCents }, codeRules) {
  return {
    ...(ordinal !== 1 && { ordinal }),
    ...(annualMaxCents !== null && { annualMaxCents }),
    ...(deductibleCents !== 0 && { deductibleCents }),
    ...(codeRules.length > 0 && { codeRules }),
  };
}

export function attachInsuranceStore(db, { account, findProcedure, appointmentCoverageIds, definitions } = {}) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS patient_insurance (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      insurer TEXT NOT NULL,
      policy TEXT NOT NULL,
      coverage_bps INTEGER NOT NULL CHECK (coverage_bps BETWEEN 0 AND 10000),
      limit_cents INTEGER CHECK (limit_cents BETWEEN 0 AND 9007199254740991),
      valid_from TEXT NOT NULL,
      valid_to TEXT CHECK (valid_to >= valid_from),
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_insurance_patient ON patient_insurance (patient_id, valid_from);
    CREATE TABLE IF NOT EXISTS insurance_code_rules (
      coverage_id TEXT NOT NULL REFERENCES patient_insurance(id),
      code TEXT NOT NULL,
      coverage_bps INTEGER NOT NULL CHECK (coverage_bps BETWEEN 0 AND 10000),
      PRIMARY KEY (coverage_id, code)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS insurance_claims (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      coverage_id TEXT NOT NULL REFERENCES patient_insurance(id),
      status TEXT NOT NULL CHECK (status IN ('draft', 'sent', 'paid', 'denied', 'cancelled')),
      service_date TEXT NOT NULL,
      fee_cents INTEGER NOT NULL CHECK (fee_cents >= 0),
      estimate_cents INTEGER NOT NULL CHECK (estimate_cents >= 0),
      deductible_cents INTEGER NOT NULL CHECK (deductible_cents >= 0),
      paid_cents INTEGER CHECK (paid_cents >= 0),
      payment_entry_id TEXT,
      created_at TEXT NOT NULL,
      sent_at TEXT,
      closed_at TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS insurance_claims_patient ON insurance_claims (patient_id, created_at);
    CREATE INDEX IF NOT EXISTS insurance_claims_coverage ON insurance_claims (coverage_id, service_date);
    CREATE TABLE IF NOT EXISTS insurance_claim_lines (
      claim_id TEXT NOT NULL REFERENCES insurance_claims(id),
      entry_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      code TEXT,
      label TEXT NOT NULL,
      date TEXT NOT NULL,
      fee_cents INTEGER NOT NULL CHECK (fee_cents >= 0),
      estimate_cents INTEGER NOT NULL CHECK (estimate_cents >= 0),
      deductible_cents INTEGER NOT NULL CHECK (deductible_cents >= 0),
      PRIMARY KEY (claim_id, entry_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS insurance_claim_lines_entry ON insurance_claim_lines (entry_id);
    CREATE TABLE IF NOT EXISTS insurance_claim_followups (
      id TEXT PRIMARY KEY NOT NULL,
      claim_id TEXT NOT NULL REFERENCES insurance_claims(id),
      due_date TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL,
      closed_at TEXT,
      outcome TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS insurance_claim_followups_history ON insurance_claim_followups (claim_id, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS insurance_claim_followups_open ON insurance_claim_followups (claim_id)
      WHERE closed_at IS NULL;
  `);

  function write(operation) {
    if (db.isTransaction) return operation();
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const plans = attachInsurancePlans(db, write, findProcedure);
  write(() => {
    const columns = db.prepare('PRAGMA table_info(patient_insurance)').all().map(column => column.name);
    if (!columns.includes('verification_status')) db.exec(`
      ALTER TABLE patient_insurance ADD COLUMN verified_on TEXT;
      ALTER TABLE patient_insurance ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'review'
        CHECK (verification_status IN ('verified', 'review', 'invalid'));
      ALTER TABLE patient_insurance ADD COLUMN verification_note TEXT NOT NULL DEFAULT '';
    `);
    db.exec(`
      CREATE TABLE IF NOT EXISTS insurance_verification_history (
        coverage_id TEXT NOT NULL REFERENCES patient_insurance(id),
        version INTEGER NOT NULL,
        verified_on TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('verified', 'review', 'invalid')),
        note TEXT NOT NULL,
        recorded_at TEXT NOT NULL,
        actor TEXT,
        PRIMARY KEY (coverage_id, version)
      ) STRICT
    `);
    if (!columns.includes('version')) db.exec('ALTER TABLE patient_insurance ADD COLUMN version INTEGER NOT NULL DEFAULT 1');
    if (!columns.includes('ordinal')) {
      db.exec('ALTER TABLE patient_insurance ADD COLUMN ordinal INTEGER NOT NULL DEFAULT 1 CHECK (ordinal IN (1, 2))');
    }
    if (!columns.includes('annual_max_cents')) {
      db.exec('ALTER TABLE patient_insurance ADD COLUMN annual_max_cents INTEGER CHECK (annual_max_cents BETWEEN 0 AND 9007199254740991)');
    }
    if (!columns.includes('deductible_cents')) {
      db.exec('ALTER TABLE patient_insurance ADD COLUMN deductible_cents INTEGER NOT NULL DEFAULT 0 CHECK (deductible_cents BETWEEN 0 AND 9007199254740991)');
    }
    if (!columns.includes('shared_plan_id')) {
      db.exec('ALTER TABLE patient_insurance ADD COLUMN shared_plan_id TEXT REFERENCES insurance_plans(id)');
    }
    const claimColumns = db.prepare('PRAGMA table_info(insurance_claims)').all().map(column => column.name);
    if (!claimColumns.includes('denial_reason')) db.exec('ALTER TABLE insurance_claims ADD COLUMN denial_reason TEXT');
    if (!claimColumns.includes('resubmitted_as')) db.exec('ALTER TABLE insurance_claims ADD COLUMN resubmitted_as TEXT');
    if (!claimColumns.includes('shared_plan_id')) db.exec('ALTER TABLE insurance_claims ADD COLUMN shared_plan_id TEXT REFERENCES insurance_plans(id)');
    const lineColumns = db.prepare('PRAGMA table_info(insurance_claim_lines)').all().map(column => column.name);
    if (!lineColumns.includes('covered_quantity')) {
      db.exec('ALTER TABLE insurance_claim_lines ADD COLUMN covered_quantity INTEGER NOT NULL DEFAULT 1 CHECK (covered_quantity >= 0)');
    }
  });

  const columns = `id, insurer, policy, coverage_bps AS coverageBps, limit_cents AS limitCents,
    valid_from AS validFrom, valid_to AS validTo, created_at AS createdAt,
    ordinal, annual_max_cents AS annualMaxCents, deductible_cents AS deductibleCents, shared_plan_id AS sharedPlanId`;
  const readAll = db.prepare(`
    SELECT ${columns}, version, verified_on AS verifiedOn, verification_status AS verificationStatus,
      verification_note AS verificationNote FROM patient_insurance WHERE patient_id = ?
    ORDER BY valid_from DESC, created_at DESC, rowid DESC
  `);
  const readOne = db.prepare(`SELECT ${columns} FROM patient_insurance WHERE patient_id = ? AND id = ?`);
  const readValid = db.prepare(`
    SELECT ${columns} FROM patient_insurance
    WHERE patient_id = ? AND valid_from <= ? AND (valid_to IS NULL OR valid_to >= ?)
    ORDER BY ordinal, valid_from DESC, created_at DESC, rowid DESC
  `);
  const active = db.prepare(`
    SELECT c.id, COALESCE(carrier.name, c.insurer) AS insurer, COALESCE(p.name, c.policy) AS plan,
      c.version, c.verified_on AS verifiedOn, c.verification_status AS verificationStatus, c.verification_note AS verificationNote
    FROM patient_insurance c LEFT JOIN insurance_plans p ON c.shared_plan_id = p.id
    LEFT JOIN insurance_carriers carrier ON p.carrier_code = carrier.code
    WHERE c.patient_id = ? AND c.valid_from <= ? AND (c.valid_to IS NULL OR c.valid_to >= ?)
    ORDER BY c.ordinal, c.valid_from DESC, c.created_at DESC, c.rowid DESC
  `);
  const verify = db.prepare(`
    UPDATE patient_insurance SET verified_on = ?, verification_status = ?, verification_note = ?, version = version + 1
    WHERE id = ? AND version = ?
  `);
  const verificationVersion = db.prepare('SELECT version FROM patient_insurance WHERE id = ?');
  const logVerification = db.prepare('INSERT INTO insurance_verification_history VALUES (?, ?, ?, ?, ?, ?, ?)');
  const readVerifications = db.prepare(`SELECT version, verified_on AS verifiedOn, status, note, recorded_at AS recordedAt, actor
    FROM insurance_verification_history WHERE coverage_id = ? ORDER BY version DESC`);

  function recordVerification({ coverageId, version, status, note = '' }, actor) {
    if (typeof coverageId !== 'string' || !Number.isSafeInteger(version) || version < 1
      || !['verified', 'review', 'invalid'].includes(status) || typeof note !== 'string' || note.length > 500) {
      throw new ClaimError(400, 'Indica un esito valido e una nota di massimo 500 caratteri.');
    }
    return write(() => {
      const current = verificationVersion.get(coverageId);
      if (!current) throw new ClaimError(404, 'Copertura non trovata.');
      if (current.version !== version) throw new ClaimError(409, 'La copertura è cambiata. Aggiorna l’elenco e riprova.');
      const now = new Date();
      const verifiedOn = studioClock(db).today(now.getTime());
      const verificationNote = note.trim();
      verify.run(verifiedOn, status, verificationNote, coverageId, version);
      logVerification.run(coverageId, version + 1, verifiedOn, status, verificationNote, now.toISOString(), actor ?? null);
      return { id: coverageId, version: version + 1, verifiedOn, verificationStatus: status, verificationNote };
    });
  }
  const readRules = db.prepare('SELECT code, coverage_bps AS coverageBps FROM insurance_code_rules WHERE coverage_id = ? ORDER BY code');
  const deleteRules = db.prepare('DELETE FROM insurance_code_rules WHERE coverage_id = ?');
  const insertRule = db.prepare('INSERT INTO insurance_code_rules (coverage_id, code, coverage_bps) VALUES (?, ?, ?)');
  const insert = db.prepare(`
    INSERT INTO patient_insurance (id, patient_id, insurer, policy, coverage_bps, limit_cents, valid_from, valid_to, created_at,
      ordinal, annual_max_cents, deductible_cents, shared_plan_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const update = db.prepare(`
    UPDATE patient_insurance
    SET insurer = ?, policy = ?, coverage_bps = ?, limit_cents = ?, valid_from = ?, valid_to = ?,
      ordinal = ?, annual_max_cents = ?, deductible_cents = ?, shared_plan_id = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ?
  `);
  const usage = db.prepare(`
    SELECT COALESCE(SUM(CASE status WHEN 'paid' THEN paid_cents ELSE estimate_cents END), 0) AS benefitCents,
      COALESCE(SUM(deductible_cents), 0) AS deductibleCents
    FROM insurance_claims
    WHERE coverage_id = ? AND status IN ('draft', 'sent', 'paid') AND substr(service_date, 1, 4) = ? AND id != ?
  `);
  // Le istruzioni su account_entries sono preparate al primo uso: la tabella appartiene a Contabilità.
  const lazy = sql => {
    let statement;
    return { get: (...args) => (statement ??= db.prepare(sql)).get(...args), all: (...args) => (statement ??= db.prepare(sql)).all(...args) };
  };
  const procedureCategory = lazy('SELECT category FROM account_procedure_prices WHERE code = ?');
  const patientBirth = db.prepare('SELECT birth_date AS date FROM patients WHERE id = ?');
  const currentVisitCodes = lazy(`
    SELECT DISTINCT line.code FROM appointment_treatment_plans AS link
    JOIN pending_treatment_plan_lines AS line ON line.plan_id = link.plan_id
    WHERE link.appointment_id = ? ORDER BY line.code
  `);
  const annualVisitQuantities = lazy(`
    SELECT code, SUM(quantity) AS quantity FROM (
      SELECT code, quantity FROM clinical_procedures
      WHERE patient_id = $patientId AND status = 'done' AND voided_at IS NULL AND date >= $from AND date < $to
      UNION ALL
      SELECT line.code, line.quantity FROM appointments AS visit
      JOIN appointment_treatment_plans AS link ON link.appointment_id = visit.id
      JOIN pending_treatment_plan_lines AS line ON line.plan_id = link.plan_id
      WHERE visit.patient_id = $patientId AND visit.status = 'scheduled' AND visit.completed_at IS NULL
        AND visit.start_minute >= $start AND visit.start_minute < $end
    ) GROUP BY code
  `);
  const usedQuantity = db.prepare(`SELECT COALESCE(SUM(line.covered_quantity), 0) AS quantity
    FROM insurance_claim_lines line JOIN insurance_claims claim ON claim.id = line.claim_id
    WHERE claim.patient_id = ? AND claim.shared_plan_id = ? AND line.code = ?
      AND line.date BETWEEN ? AND ? AND claim.status IN ('draft', 'sent', 'paid')`);
  const hasTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = ? AND type = 'table'");
  const chartQuantity = lazy('SELECT quantity FROM clinical_procedures WHERE charge_id = ? LIMIT 1');
  const appointmentQuantity = lazy('SELECT quantity FROM completed_appointment_procedures WHERE charge_id = ? LIMIT 1');
  // Addebiti di prestazioni: esclusi rimborsi, storni e movimenti stornati, come per le fatture.
  const claimableDebit = `e.kind = 'debit' AND e.subtype IS NULL AND e.reverses_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id)`;
  const readEntry = lazy(`
    SELECT id, kind, amount_cents AS amountCents, date, label, procedure_code AS code, (${claimableDebit}) AS claimable
    FROM account_entries e WHERE patient_id = ? AND id = ?
  `);
  const entryClaimed = db.prepare(`
    SELECT 1 FROM insurance_claim_lines AS line JOIN insurance_claims AS claim ON claim.id = line.claim_id
    WHERE line.entry_id = ? AND claim.coverage_id = ? AND claim.status IN ('draft', 'sent', 'paid')
  `);
  const otherCoverageShare = db.prepare(`
    SELECT COALESCE(SUM(line.estimate_cents), 0) AS cents
    FROM insurance_claim_lines AS line JOIN insurance_claims AS claim ON claim.id = line.claim_id
    JOIN patient_insurance AS coverage ON coverage.id = claim.coverage_id
    WHERE line.entry_id = ? AND coverage.ordinal < ? AND claim.status IN ('draft', 'sent', 'paid')
  `);
  const insertClaim = db.prepare(`
    INSERT INTO insurance_claims (id, patient_id, coverage_id, status, service_date, fee_cents, estimate_cents, deductible_cents, created_at,
      shared_plan_id)
    VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)
  `);
  const insertClaimLine = db.prepare(`
    INSERT INTO insurance_claim_lines (claim_id, entry_id, position, code, label, date, fee_cents, estimate_cents, deductible_cents,
      covered_quantity)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const readClaims = db.prepare(`
    SELECT claim.id, claim.coverage_id AS coverageId, coverage.insurer, coverage.ordinal, claim.status,
      claim.service_date AS serviceDate, claim.fee_cents AS feeCents, claim.estimate_cents AS estimateCents,
      claim.deductible_cents AS deductibleCents, claim.paid_cents AS paidCents, claim.payment_entry_id AS paymentEntryId,
      claim.created_at AS createdAt, claim.sent_at AS sentAt, claim.closed_at AS closedAt, claim.version,
      coverage.policy, claim.denial_reason AS denialReason, claim.resubmitted_as AS resubmittedAs
    FROM insurance_claims AS claim JOIN patient_insurance AS coverage ON coverage.id = claim.coverage_id
    WHERE claim.patient_id = ? ORDER BY claim.created_at DESC, claim.rowid DESC
  `);
  const readClaim = db.prepare(`
    SELECT claim.id, claim.status, claim.fee_cents AS feeCents, claim.version, coverage.insurer
    FROM insurance_claims AS claim JOIN patient_insurance AS coverage ON coverage.id = claim.coverage_id
    WHERE claim.patient_id = ? AND claim.id = ?
  `);
  const readClaimLines = db.prepare(`
    SELECT entry_id AS entryId, code, label, date, fee_cents AS feeCents, estimate_cents AS estimateCents,
      deductible_cents AS deductibleCents
    FROM insurance_claim_lines WHERE claim_id = ? ORDER BY position
  `);
  const readFollowups = db.prepare(`
    SELECT id, due_date AS dueDate, note, created_at AS createdAt, closed_at AS closedAt, outcome
    FROM insurance_claim_followups WHERE claim_id = ? ORDER BY created_at DESC, rowid DESC
  `);
  const pendingFollowup = db.prepare('SELECT id FROM insurance_claim_followups WHERE claim_id = ? AND closed_at IS NULL');
  const addFollowup = db.prepare(`
    INSERT INTO insurance_claim_followups (id, claim_id, due_date, note, created_at) VALUES (?, ?, ?, ?, ?)
  `);
  const closeFollowup = db.prepare(`
    UPDATE insurance_claim_followups SET closed_at = ?, outcome = ? WHERE claim_id = ? AND closed_at IS NULL
  `);
  const advanceClaimVersion = db.prepare('UPDATE insurance_claims SET version = version + 1 WHERE id = ?');
  const changeClaim = db.prepare(`
    UPDATE insurance_claims SET status = ?, sent_at = COALESCE(?, sent_at), closed_at = COALESCE(?, closed_at),
      paid_cents = COALESCE(?, paid_cents), payment_entry_id = COALESCE(?, payment_entry_id), version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ? AND status = ?
  `);
  const readDebits = lazy(`
    SELECT id, amount_cents AS amountCents, date, label, procedure_code AS code
    FROM account_entries e WHERE patient_id = ? AND ${claimableDebit} ORDER BY date DESC, created_at DESC, rowid DESC
  `);
  const readClaimedEntries = db.prepare(`
    SELECT line.entry_id AS entryId, claim.coverage_id AS coverageId
    FROM insurance_claim_lines AS line JOIN insurance_claims AS claim ON claim.id = line.claim_id
    WHERE claim.patient_id = ? AND claim.status IN ('draft', 'sent', 'paid')
  `);

  function rulesOf(coverageId) {
    return readRules.all(coverageId).map(row => ({ ...row }));
  }

  function applyPlan(row, plan) {
    if (!plan) return row;
    const { insurer, coverageBps, limitCents, annualMaxCents, deductibleCents } = plan;
    return { ...row, insurer, coverageBps, limitCents, annualMaxCents, deductibleCents };
  }

  function present(row, codeRules) {
    const plan = row.sharedPlanId ? plans.get(row.sharedPlanId) : null;
    const { ordinal, annualMaxCents, deductibleCents, sharedPlanId, ...entry } = applyPlan(row, plan);
    return { ...entry, ...benefitFields({ ordinal, annualMaxCents, deductibleCents }, codeRules),
      ...(plan && { sharedPlanId, sharedPlanName: plan.name }) };
  }

  function list(patientId, { editable = false } = {}) {
    return readAll.all(patientId).map(({ version, verifiedOn, verificationStatus, verificationNote, ...row }) => {
      const coverage = present(row, rulesOf(row.id));
      return editable ? { ...coverage, version, verifiedOn, verificationStatus, verificationNote } : coverage;
    });
  }

  function saveRules(id, codeRules) {
    deleteRules.run(id);
    for (const rule of codeRules) insertRule.run(id, rule.code, rule.coverageBps);
  }

  function coverageFrom(body, existingPlanId = null) {
    requireBody(body);
    const sharedPlanId = body.sharedPlanId === undefined ? existingPlanId : body.sharedPlanId;
    let plan = null;
    if (sharedPlanId !== null) {
      plan = typeof sharedPlanId === 'string' ? plans.get(sharedPlanId) : null;
      if (!plan || (sharedPlanId !== existingPlanId && (plan.archived || plan.carrierArchived))) {
        throw new TypeError('Seleziona un piano assicurativo attivo.');
      }
    }
    return { ...coverageInput(applyPlan(body, plan), findProcedure), sharedPlanId };
  }

  function add(patientId, body) {
    return write(() => {
      const { insurer, policy, coverageBps, limitCents, validFrom, validTo, ordinal, annualMaxCents, deductibleCents,
        codeRules, sharedPlanId } = coverageFrom(body);
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      insert.run(id, patientId, insurer, policy, coverageBps, limitCents, validFrom, validTo, createdAt,
        ordinal, annualMaxCents, deductibleCents, sharedPlanId);
      saveRules(id, codeRules);
      return present(readOne.get(patientId, id), codeRules);
    });
  }

  function edit(patientId, id, body) {
    requireBody(body);
    if (!Number.isSafeInteger(body.version) || body.version < 1) throw new TypeError('Versione della copertura non valida.');
    return write(() => {
      const current = readOne.get(patientId, id);
      if (!current) return 'missing';
      const { insurer, policy, coverageBps, limitCents, validFrom, validTo, ordinal, annualMaxCents, deductibleCents,
        sharedPlanId, codeRules } = coverageFrom(body, current.sharedPlanId);
      if (update.run(insurer, policy, coverageBps, limitCents, validFrom, validTo, ordinal, annualMaxCents, deductibleCents,
        sharedPlanId, patientId, id, body.version).changes) {
        if (body.codeRules !== undefined) saveRules(id, codeRules);
        return 'updated';
      }
      return 'stale';
    });
  }

  function estimate(patientId, body) {
    requireBody(body);
    const { coverageId, date, totalCents, lines } = body;
    if (typeof coverageId !== 'string' || !coverageId.trim()) throw new TypeError('Seleziona una copertura.');
    requireDate(date);
    if (!nonnegativeInteger(totalCents)) throw new TypeError('Il totale del piano deve essere valido in centesimi interi.');
    const coverage = readOne.get(patientId, coverageId);
    if (!coverage) return null;
    if (date < coverage.validFrom || (coverage.validTo !== null && date > coverage.validTo)) {
      throw new TypeError('La copertura non è valida alla data selezionata.');
    }
    // Stesso calcolo della stima coordinata: percentuali per codice, franchigia e massimale annuo residui, limite della copertura.
    const planLines = lines === undefined ? [{ code: '', amountCents: totalCents }] : linesInput(lines);
    if (planLines.reduce((sum, line) => sum + line.amountCents, 0) !== totalCents) throw new TypeError('Il totale del piano non corrisponde alle righe.');
    const share = shareFor(patientId, coverage, planLines, date);
    const { insuranceCents, deductibleCents, annualRemainingCents } = share;
    return {
      totalCents, insuranceCents, patientCents: totalCents - insuranceCents,
      ...(deductibleCents > 0 && { deductibleCents }), ...(annualRemainingCents !== null && { annualRemainingCents }),
      ...(share.restrictions.length > 0 && { restrictions: share.restrictions }),
    };
  }

  function linesInput(lines) {
    if (!Array.isArray(lines) || lines.length < 1 || lines.length > 60) {
      throw new TypeError('Il piano deve contenere da 1 a 60 righe.');
    }
    return lines.map(line => {
      const quantity = line?.quantity ?? 1;
      if (!line || typeof line.code !== 'string' || !nonnegativeInteger(line.amountCents)
        || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999) {
        throw new TypeError('Righe del piano non valide.');
      }
      return { code: line.code, amountCents: line.amountCents, quantity };
    });
  }

  function shareFor(patientId, coverage, lines, date) {
    const rules = new Map(rulesOf(coverage.id).map(rule => [rule.code, rule.coverageBps]));
    const year = date.slice(0, 4);
    const used = usage.get(coverage.id, year, '');
    const plan = coverage.sharedPlanId ? plans.get(coverage.sharedPlanId) : null;
    if (!plan) return { ...coverageShare(coverage, rules, lines, used), insurer: coverage.insurer, restrictions: [] };
    const ineligible = new Map(plan.eligibilityRules.map(rule => [rule.code, rule]));
    const categoryRates = new Map(plan.categoryRules.map(rule => [rule.category, rule.coverageBps]));
    const useCategories = categoryRates.size && hasTable.get('account_procedure_prices');
    const codeRates = new Map(plan.codeRules.map(rule => [rule.code, rule.coverageBps]));
    const tariffs = plans.prices(plan.carrierCode);
    const remaining = new Map();
    const birth = patientBirth.get(patientId)?.date;
    const detail = lines.map(({ code, amountCents, quantity = 1, date: serviceDate = date }) => {
      const term = ineligible.get(code);
      const category = useCategories ? procedureCategory.get(code)?.category : '';
      const coverageBps = rules.get(code) ?? codeRates.get(code) ?? categoryRates.get(category) ?? plan.coverageBps;
      const age = ageOn(birth, serviceDate);
      let coveredQuantity = quantity;
      let restriction;
      if (term && (term.minAge !== null || term.maxAge !== null)
        && (age === null || (term.minAge !== null && age < term.minAge) || (term.maxAge !== null && age > term.maxAge))) {
        coveredQuantity = 0;
        restriction = age === null ? 'birthDate' : 'age';
      }
      if (term?.annualQuantity != null && coveredQuantity > 0 && coverageBps > 0) {
        const available = remaining.get(code) ?? Math.max(0,
          term.annualQuantity - usedQuantity.get(patientId, plan.id, code, year + '-01-01', year + '-12-31').quantity);
        coveredQuantity = Math.min(available, quantity);
        remaining.set(code, available - coveredQuantity);
        if (coveredQuantity < quantity) restriction = 'frequency';
      }
      const prorated = BigInt(amountCents) * BigInt(coveredQuantity) / BigInt(quantity);
      const tariff = tariffs.get(code);
      const coveredCents = tariff === undefined ? Number(prorated)
        : Math.min(Number(prorated), Number(BigInt(tariff) * BigInt(coveredQuantity)));
      return { code, amountCents, quantity, coveredQuantity, coveredCents, coverageBps, restriction };
    });
    const restrictions = detail.filter(line => line.restriction).map(({ code, restriction, coveredQuantity, quantity }) => ({
      code, reason: restriction, coveredQuantity, quantity,
    }));
    return { ...coverageShare(applyPlan(coverage, plan), rules, detail, used), insurer: plan.insurer, restrictions };
  }

  // Stima coordinata: primaria e secondaria valide alla data, con franchigia e massimale annuo residui.
  function estimateCoordinated(patientId, body) {
    requireBody(body);
    requireDate(body.date);
    const lines = linesInput(body.lines);
    const totalCents = lines.reduce((total, line) => total + line.amountCents, 0);
    if (!Number.isSafeInteger(totalCents)) throw new TypeError('Totale del piano non valido.');
    const valid = readValid.all(patientId, body.date, body.date);
    const chosen = [1, 2].map(ordinal => valid.find(coverage => coverage.ordinal === ordinal)).filter(Boolean);
    if (chosen.length === 0) throw new TypeError('Nessuna copertura valida alla data selezionata.');
    const shares = chosen.map(coverage => {
      const share = shareFor(patientId, coverage, lines, body.date);
      return {
        coverageId: coverage.id, insurer: share.insurer, ordinal: coverage.ordinal,
        insuranceCents: share.insuranceCents, deductibleCents: share.deductibleCents,
        annualRemainingCents: share.annualRemainingCents,
        ...(share.restrictions.length > 0 && { restrictions: share.restrictions }),
      };
    });
    return coordinate(totalCents, shares);
  }

  // Stima per voce del piano (colonne Pri Ins, Sec Ins e Pat del desktop): la primaria sulle righe, con il taglio
  // da massimale ripartito in ordine come nelle pratiche; la secondaria sulla parte non coperta dalla primaria.
  // Per ogni copertura anche massimale e franchigia residui nell'anno della data (Ins Rem).
  function planLineEstimates(patientId, body) {
    requireBody(body);
    requireDate(body.date);
    const lines = linesInput(body.lines);
    const chosen = [1, 2].map(ordinal => readValid.all(patientId, body.date, body.date).find(coverage => coverage.ordinal === ordinal))
      .filter(Boolean);
    const result = lines.map(line => ({ code: line.code, amountCents: line.amountCents, primaryCents: 0, secondaryCents: 0 }));
    const coverages = chosen.map(coverage => {
      const field = coverage.ordinal === 1 ? 'primaryCents' : 'secondaryCents';
      const base = result.map((line, index) => ({ ...lines[index], amountCents: line.amountCents - line.primaryCents }));
      const share = shareFor(patientId, coverage, base, body.date);
      let left = share.insuranceCents;
      share.lines.forEach((line, index) => {
        const cents = Math.min(line.insuranceCents, left, base[index].amountCents);
        left -= cents;
        result[index][field] = cents;
        if (line.restriction) result[index].restriction = line.restriction;
      });
      const used = usage.get(coverage.id, body.date.slice(0, 4), '');
      return { coverageId: coverage.id, ordinal: coverage.ordinal, insurer: share.insurer,
        insuranceCents: share.insuranceCents - left, deductibleCents: share.deductibleCents,
        ...(share.annualRemainingCents != null && { annualRemainingCents: share.annualRemainingCents }),
        deductibleRemainingCents: Math.max(0, coverage.deductibleCents - used.deductibleCents) };
    });
    const rows = result.map(line => ({ ...line, patientCents: line.amountCents - line.primaryCents - line.secondaryCents }));
    const sum = field => rows.reduce((total, line) => total + line[field], 0);
    return { date: body.date, coverages, lines: rows,
      totals: { feeCents: sum('amountCents'), primaryCents: sum('primaryCents'), secondaryCents: sum('secondaryCents'), patientCents: sum('patientCents') } };
  }

  function appointmentWarnings({ id, patientId, startMinute }) {
    const clock = studioClock(db);
    const date = clock.dateOfMinute(startMinute);
    const codes = new Set(currentVisitCodes.all(id).map(row => row.code));
    if (!codes.size) return [];
    const age = ageOn(patientBirth.get(patientId)?.date, date);
    const year = date.slice(0, 4);
    const from = year + '-01-01';
    const to = String(Number(year) + 1).padStart(4, '0') + '-01-01';
    let quantities;
    const warnings = [];
    const coverages = readValid.all(patientId, date, date);
    const chosen = appointmentCoverageIds?.(id, coverages);
    for (const coverage of coverages) {
      if (chosen && !chosen.includes(coverage.id)) continue;
      const plan = coverage.sharedPlanId ? plans.get(coverage.sharedPlanId) : null;
      if (!plan) continue;
      for (const { code, minAge, maxAge, annualQuantity } of plan.eligibilityRules) {
        if (!codes.has(code)) continue;
        const entry = { code, insurer: plan.insurer };
        if (age !== null && ((minAge !== null && age < minAge) || (maxAge !== null && age > maxAge))) {
          warnings.push({ ...entry, reason: 'Età fuori dai limiti della copertura.' });
        }
        if (annualQuantity !== null) {
          quantities ??= new Map(annualVisitQuantities.all({
            patientId, from, to, start: clock.dayRange(from).start, end: clock.dayRange(to).start,
          }).map(row => [row.code, row.quantity]));
          if (quantities.get(code) > annualQuantity) {
            warnings.push({ ...entry, reason: 'Limite annuale di prestazioni superato.' });
          }
        }
      }
    }
    return warnings;
  }

  function claimable(patientId) {
    const claimed = new Map();
    for (const { entryId, coverageId } of readClaimedEntries.all(patientId)) {
      if (!claimed.has(entryId)) claimed.set(entryId, []);
      claimed.get(entryId).push(coverageId);
    }
    return readDebits.all(patientId).map(({ code, ...row }) => ({
      ...row, ...(code !== null && { code }), claimedBy: claimed.get(row.id) ?? [],
    }));
  }

  // Prestazioni in più visite non ancora concluse: la pratica attende, come lo stato «In Process» del desktop. All'invio la data
  // di ogni riga diventa quella dell'ultima prestazione del gruppo (ad esempio la consegna della corona).
  let groupQueries;
  function visitGroupQueries() {
    if (groupQueries === undefined) {
      const line = `FROM insurance_claim_lines line JOIN clinical_procedures p ON p.voided_at IS NULL AND (p.charge_id = line.entry_id ${
        hasTable.get('completed_appointment_procedures')
          ? 'OR p.completed_line_id IN (SELECT id FROM completed_appointment_procedures WHERE charge_id = line.entry_id)' : ''})
        JOIN clinical_visit_group_items item ON item.procedure_id = p.id
        JOIN clinical_visit_group_items other ON other.group_id = item.group_id
        JOIN clinical_procedures q ON q.id = other.procedure_id AND q.voided_at IS NULL WHERE line.claim_id = ?`;
      groupQueries = hasTable.get('clinical_visit_group_items') ? {
        waiting: db.prepare(`SELECT DISTINCT line.label ${line} AND q.status = 'planned' ORDER BY line.position`),
        dates: db.prepare(`SELECT line.entry_id AS entryId, MAX(q.date) AS date ${line} AND q.status = 'done' GROUP BY line.entry_id`),
        setDate: db.prepare('UPDATE insurance_claim_lines SET date = ? WHERE claim_id = ? AND entry_id = ?'),
        setService: db.prepare(`UPDATE insurance_claims SET service_date = (SELECT MAX(date) FROM insurance_claim_lines WHERE claim_id = insurance_claims.id)
          WHERE id = ?`),
      } : null;
    }
    return groupQueries;
  }
  const waitingFor = claimId => visitGroupQueries()?.waiting.all(claimId).map(row => row.label) ?? [];
  function useGroupDates(claimId) {
    const queries = visitGroupQueries();
    const dates = queries?.dates.all(claimId) ?? [];
    for (const { entryId, date } of dates) queries.setDate.run(date, claimId, entryId);
    if (dates.length) queries.setService.run(claimId);
  }

  // Con `details` anche i dati mancanti delle bozze e lo storico dei passaggi di stato.
  function listClaims(patientId, { details = false } = {}) {
    return readClaims.all(patientId).map(({ paidCents, paymentEntryId, sentAt, closedAt, policy, denialReason, resubmittedAs, ...claim }) => {
      const followups = readFollowups.all(claim.id);
      const waiting = claim.status === 'draft' ? waitingFor(claim.id) : [];
      return {
        ...claim,
        ...(waiting.length > 0 && { waiting }),
        ...(policy && { policy }),
        ...(denialReason !== null && { denialReason }),
        ...(resubmittedAs !== null && { resubmittedAs }),
        ...(sentAt !== null && { sentAt }),
        ...(closedAt !== null && { closedAt }),
        ...(paidCents !== null && { paidCents }),
        ...(paymentEntryId !== null && { paymentEntryId }),
        ...(followups.length > 0 && { followups }),
        ...(details && { history: tools.history(claim.id), ...(claim.status === 'draft' && { missing: tools.missing(claim.id) }) }),
        lines: readClaimLines.all(claim.id).map(({ code, ...line }) => ({ ...line, ...(code !== null && { code }) })),
      };
    });
  }

  function createClaim(patientId, body, { nested = false } = {}) {
    requireBody(body);
    const { coverageId, entryIds } = body;
    if (typeof coverageId !== 'string' || !coverageId) throw new TypeError('Seleziona una copertura.');
    if (!Array.isArray(entryIds) || entryIds.length < 1 || entryIds.length > 30
      || entryIds.some(id => typeof id !== 'string' || !id) || new Set(entryIds).size !== entryIds.length) {
      throw new TypeError('Seleziona da 1 a 30 addebiti diversi per la pratica.');
    }
    const run = () => {
      const coverage = readOne.get(patientId, coverageId);
      if (!coverage) throw new ClaimError(404, 'Copertura non trovata per questo paziente.');
      const entries = entryIds.map(id => {
        const entry = readEntry.get(patientId, id);
        if (!entry || entry.kind !== 'debit') throw new ClaimError(404, 'Addebito non trovato per questo paziente.');
        if (!entry.claimable) throw new ClaimError(409, `L’addebito “${entry.label}” è stornato o non è una prestazione.`);
        if (entryClaimed.get(id, coverageId)) throw new ClaimError(409, `L’addebito “${entry.label}” è già in una pratica di questa copertura.`);
        if (entry.date < coverage.validFrom || (coverage.validTo !== null && entry.date > coverage.validTo)) {
          throw new TypeError(`La copertura non è valida alla data dell’addebito “${entry.label}”.`);
        }
        return entry;
      });
      const years = new Set(entries.map(entry => entry.date.slice(0, 4)));
      if (years.size > 1) throw new TypeError('Gli addebiti di una pratica devono appartenere allo stesso anno di beneficio.');
      // Per la secondaria la base è la parte non coperta dalle pratiche della primaria.
      const readChart = hasTable.get('clinical_procedures');
      const readCompleted = hasTable.get('completed_appointment_procedures');
      const lines = entries.map(entry => ({
        code: entry.code ?? '',
        date: entry.date,
        quantity: (readChart && chartQuantity.get(entry.id)?.quantity)
          || (readCompleted && appointmentQuantity.get(entry.id)?.quantity) || 1,
        amountCents: Math.max(0, entry.amountCents - (coverage.ordinal > 1 ? otherCoverageShare.get(entry.id, coverage.ordinal).cents : 0)),
      }));
      const share = shareFor(patientId, coverage, lines, entries[0].date);
      // Ripartisce l'eventuale taglio da massimale sulle righe, in ordine.
      let left = share.insuranceCents;
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      const serviceDate = entries.reduce((last, entry) => entry.date > last ? entry.date : last, entries[0].date);
      const feeCents = entries.reduce((total, entry) => total + entry.amountCents, 0);
      insertClaim.run(id, patientId, coverageId, serviceDate, feeCents, share.insuranceCents, share.deductibleCents, createdAt, coverage.sharedPlanId);
      entries.forEach((entry, index) => {
        const estimateCents = Math.min(share.lines[index].insuranceCents, left);
        left -= estimateCents;
        insertClaimLine.run(id, entry.id, index, entry.code, entry.label, entry.date, entry.amountCents, estimateCents,
          share.lines[index].deductibleCents, share.lines[index].coverageBps > 0
            ? share.lines[index].coveredQuantity ?? lines[index].quantity : 0);
      });
      return id;
    };
    return nested ? run() : write(run);
  }

  function changeClaimStatus(patientId, claimId, body, actor = 'Demo locale') {
    requireBody(body);
    requireVersion(body.version);
    if (body.action === 'schedule-followup' || body.action === 'complete-followup') return changeFollowup(patientId, claimId, body);
    const transition = claimTransitions.get(body.action);
    if (!transition) throw new TypeError('Operazione sulla pratica non valida.');
    if (body.reason !== undefined && (typeof body.reason !== 'string' || body.reason.length > 300)) {
      throw new TypeError('Indica un motivo di massimo 300 caratteri.');
    }
    const [from, to] = transition;
    let paidCents = null;
    if (body.action === 'pay') {
      if (!nonnegativeInteger(body.paidCents)) throw new TypeError('Inserisci l’importo pagato in centesimi interi.');
      requireDate(body.date);
      paidCents = body.paidCents;
    }
    return write(() => transition_(patientId, claimId, body, from, to, paidCents, { actor }));
  }

  function changeFollowup(patientId, claimId, body) {
    const now = new Date().toISOString();
    const scheduling = body.action === 'schedule-followup';
    const note = insuranceText(body.note, scheduling ? 'Nota del sollecito' : 'Esito del sollecito', 300, true);
    if (scheduling) {
      requireDate(body.dueDate);
      if (body.dueDate < studioClock(db).today()) throw new TypeError('La scadenza del sollecito deve essere oggi o successiva.');
    }
    return write(() => {
      const claim = readClaim.get(patientId, claimId);
      if (!claim) throw new ClaimError(404, 'Pratica non trovata per questo paziente.');
      if (claim.version !== body.version) throw new ClaimError(409, 'La pratica è cambiata. Aggiorna l’elenco e riprova.');
      if (claim.status !== 'sent') throw new ClaimError(409, 'Il sollecito richiede una pratica inviata.');
      if (scheduling) {
        if (pendingFollowup.get(claimId)) throw new ClaimError(409, 'La pratica ha già un sollecito aperto.');
        addFollowup.run(randomUUID(), claimId, body.dueDate, note, now);
      } else if (!closeFollowup.run(now, note, claimId).changes) {
        throw new ClaimError(409, 'Nessun sollecito aperto per questa pratica.');
      }
      advanceClaimVersion.run(claimId);
      return claim.status;
    });
  }

  // Prima dell'invio, a mano o elettronico: prestazioni su più visite concluse e date aggiornate.
  function prepareSend(claimId) {
    const waiting = waitingFor(claimId);
    if (waiting.length) throw new ClaimError(409, `Prestazioni in corso su più visite: ${waiting.join(', ')}. La pratica si invia quando sono concluse.`);
    useGroupDates(claimId);
  }

  // Gli invii elettronici bloccano qui i passaggi manuali, singoli o in serie.
  let transitionGuard;
  // Applica il passaggio di stato nella transazione del chiamante.
  function transition_(patientId, claimId, body, from, to, paidCents, { actor = 'Demo locale', method = null } = {}) {
    {
      const claim = readClaim.get(patientId, claimId);
      if (!claim) throw new ClaimError(404, 'Pratica non trovata per questo paziente.');
      transitionGuard?.(claimId, body.action);
      if (claim.version !== body.version) throw new ClaimError(409, 'La pratica è cambiata. Aggiorna l’elenco e riprova.');
      if (claim.status !== from) throw new ClaimError(409, 'Operazione non consentita nello stato attuale della pratica.');
      if (paidCents !== null && paidCents > claim.feeCents) {
        throw new TypeError('L’importo pagato supera il totale della pratica.');
      }
      if (body.action === 'send') {
        prepareSend(claimId);
      }
      const now = new Date().toISOString();
      let paymentEntryId = null;
      if (paidCents) {
        if (!account) throw new Error('Contabilità non disponibile per registrare il pagamento.');
        const label = ('Pagamento assicurazione · ' + claim.insurer).slice(0, 120);
        paymentEntryId = account.recordInsurancePayment(patientId, { amountCents: paidCents, date: body.date, label, method }).id;
        // Il pagamento della compagnia copre gli addebiti della pratica, come le prestazioni collegate in Open Dental.
        account.allocations?.allocateInOrder(patientId, paymentEntryId, claimEntries.all(claimId).map(row => row.entryId));
      }
      const changed = changeClaim.run(to, body.action === 'send' ? now : null, ['send', 'undo-send'].includes(body.action) ? null : now,
        paidCents, paymentEntryId, patientId, claimId, body.version, from).changes;
      if (!changed) throw new ClaimError(409, 'La pratica è cambiata. Aggiorna l’elenco e riprova.');
      if (body.action === 'deny' && typeof body.reason === 'string' && body.reason.trim()) {
        setDenial.run(body.reason.trim().slice(0, 300), claimId);
      }
      if (body.action === 'undo-send') clearSent.run(claimId);
      if (to !== 'sent') closeFollowup.run(now, null, claimId);
      tools.record(claimId, body.action, actor, body.action === 'deny' ? body.reason?.trim().slice(0, 300) : '');
      return to;
    }
  }

  // Ripresenta una pratica respinta come nuova bozza con gli stessi addebiti; l'originale resta collegata.
  const tools = attachClaimTools(db, write, { ClaimError, hasTable: name => Boolean(hasTable.get(name)), waitingFor, changeStatus: changeClaimStatus });
  const payments = attachCarrierPayments(db, write, { ClaimError, definitions, readText: insuranceText, requireDate, today: () => studioClock(db).today(), lockDate: () => studioClock(db).lockDate(),
    hasTable: name => Boolean(hasTable.get(name)), payClaim: (...args) => payClaim(...args), reopenClaim: (...args) => reopenClaim(...args) });
  const clearSent = db.prepare('UPDATE insurance_claims SET sent_at = NULL WHERE id = ?');
  const setDenial = db.prepare('UPDATE insurance_claims SET denial_reason = ? WHERE id = ?');
  const claimSource = db.prepare(`SELECT coverage_id AS coverageId, status, version, resubmitted_as AS resubmittedAs
    FROM insurance_claims WHERE patient_id = ? AND id = ?`);
  const claimEntries = db.prepare('SELECT entry_id AS entryId FROM insurance_claim_lines WHERE claim_id = ? ORDER BY position');
  const setResubmitted = db.prepare('UPDATE insurance_claims SET resubmitted_as = ? WHERE id = ?');
  const markResubmitted = db.prepare('UPDATE insurance_claims SET resubmitted_as = ?, version = version + 1 WHERE id = ? AND version = ?');
  function resubmitClaim(patientId, claimId, body, actor = 'Demo locale') {
    requireBody(body);
    requireVersion(body.version);
    const source = claimSource.get(patientId, claimId);
    if (!source) throw new ClaimError(404, 'Pratica non trovata per questo paziente.');
    if (source.status !== 'denied' || source.resubmittedAs) throw new ClaimError(409, 'Si può ripresentare una sola volta una pratica respinta.');
    if (source.version !== body.version) throw new ClaimError(409, 'La pratica è cambiata. Aggiorna l’elenco e riprova.');
    const entryIds = claimEntries.all(claimId).map(row => row.entryId);
    return write(() => {
      if (!markResubmitted.run('pending', claimId, body.version).changes) {
        throw new ClaimError(409, 'La pratica è cambiata. Aggiorna l’elenco e riprova.');
      }
      const created = createClaim(patientId, { coverageId: source.coverageId, entryIds }, { nested: true });
      setResubmitted.run(created, claimId);
      tools.record(claimId, 'resubmit', actor);
      return created;
    });
  }

  // Elenco di lavoro: filtri applicati prima del limite e ordinamento dalla pratica più vecchia.
  const claimWork = attachClaimWork(db, { write, createClaim, fail: (status, message) => { throw new ClaimError(status, message); } });
  let worklistQuery;
  function worklist({ status = 'open', followup = 'any', minAgeDays = '0', carrier = '', name = '', number = '', sentFrom = '', sentTo = '', checks = false } = {}) {
    const statuses = status === 'all' ? claimStatuses : status === 'open' ? ['draft', 'sent'] : [status];
    if (!statuses.every(item => claimStatuses.includes(item))) throw new TypeError('Stato della pratica non valido.');
    if (!['any', 'due', 'scheduled', 'none'].includes(followup)) throw new TypeError('Filtro dei solleciti non valido.');
    if (!/^\d{1,5}$/.test(String(minAgeDays)) || Number(minAgeDays) > 36_500) throw new TypeError('Indica da 0 a 36500 giorni.');
    for (const date of [sentFrom, sentTo]) if (date) requireDate(date);
    const clock = studioClock(db);
    worklistQuery ??= db.prepare(`
      SELECT c.id, c.patient_id AS patientId, p.first_name AS firstName, p.last_name AS lastName, i.insurer, i.ordinal,
        c.status, c.service_date AS serviceDate, c.fee_cents AS feeCents, c.estimate_cents AS estimateCents,
        c.created_at AS createdAt, c.sent_at AS sentAt, c.version, f.due_date AS followupDueDate,
        w.assignee_id AS assigneeId, w.status_id AS workStatusId, c.resubmitted_as AS resubmittedAs
      FROM insurance_claims c JOIN patients p ON p.id = c.patient_id JOIN patient_insurance i ON i.id = c.coverage_id
      LEFT JOIN insurance_claim_followups f ON f.claim_id = c.id AND f.closed_at IS NULL
      LEFT JOIN insurance_claim_work w ON w.claim_id = c.id
      WHERE c.status IN (SELECT value FROM json_each(:statuses))
        AND (:oldest IS NULL OR COALESCE(c.sent_at, c.created_at) <= :oldest)
        AND (:followup = 'any' OR (:followup = 'none' AND f.due_date IS NULL)
          OR (:followup = 'due' AND f.due_date <= :today)
          OR (:followup = 'scheduled' AND f.due_date > :today))
        AND (:carrier = '' OR instr(lower(i.insurer), lower(:carrier)) > 0)
        AND (:name = '' OR instr(lower(p.last_name || ' ' || p.first_name || ' ' || p.last_name), lower(:name)) > 0)
        AND (:number = '' OR substr(c.id, 1, length(:number)) = lower(:number))
        AND (:sentFrom IS NULL OR c.sent_at >= :sentFrom) AND (:sentTo IS NULL OR c.sent_at < :sentTo)
      ORDER BY COALESCE(c.sent_at, c.created_at), c.id LIMIT 500
    `);
    const now = Date.now();
    const oldest = Number(minAgeDays) ? new Date(now - Number(minAgeDays) * 86_400_000).toISOString() : null;
    const today = clock.today(now);
    return worklistQuery.all({ statuses: JSON.stringify(statuses), oldest, today, followup,
      carrier: insuranceText(carrier, 'Compagnia', 120), name: insuranceText(name, 'Nome del paziente', 120).replace(/\s+/g, ' '), number: insuranceText(number, 'Numero della pratica', 36),
      sentFrom: sentFrom ? new Date(clock.dayRange(sentFrom).start * 60_000).toISOString() : null,
      sentTo: sentTo ? new Date(clock.dayRange(sentTo).end * 60_000).toISOString() : null }).map(({ sentAt, followupDueDate, ...row }) => ({
      ...row, ...(sentAt !== null && { sentAt }),
      ...(followupDueDate !== null && { followupDueDate }),
      ageDays: Math.floor((now - Date.parse(sentAt ?? row.createdAt)) / 86_400_000),
      ...(checks && row.status === 'draft' && { missing: tools.missing(row.id) }),
    }));
  }

  // Esito dei pagamenti di più pratiche inviate (rimessa): tutto o niente.
  function remit(body, actor) {
    requireBody(body);
    const { payments } = body;
    if (!Array.isArray(payments) || payments.length < 1 || payments.length > 200) {
      throw new TypeError('Indica da 1 a 200 pagamenti.');
    }
    const seen = new Set();
    for (const [index, payment] of payments.entries()) {
      if (!payment || typeof payment.claimId !== 'string' || typeof payment.patientId !== 'string'
        || !nonnegativeInteger(payment.paidCents) || !Number.isSafeInteger(payment.version)) {
        throw new TypeError(`Pagamento ${index + 1}: dati non validi.`);
      }
      if (seen.has(payment.claimId)) throw new TypeError(`Pagamento ${index + 1}: pratica ripetuta.`);
      seen.add(payment.claimId);
      requireDate(payment.date);
    }
    return write(() => {
      let totalCents = 0;
      for (const payment of payments) {
        transition_(payment.patientId, payment.claimId, { ...payment, action: 'pay' }, 'sent', 'paid', payment.paidCents, { actor });
        totalCents += payment.paidCents;
      }
      return { paid: payments.length, totalCents };
    });
  }

  // Pagamento di una compagnia: paga la pratica inviata nella transazione del chiamante oppure ne annulla il pagamento.
  function payClaim(patientId, claimId, body, options) {
    if (!nonnegativeInteger(body.paidCents)) throw new TypeError('Inserisci l’importo pagato in centesimi interi.');
    requireDate(body.date);
    transition_(patientId, claimId, { ...body, action: 'pay' }, 'sent', 'paid', body.paidCents, options);
  }
  const paidClaim = lazy(`SELECT status, version, payment_entry_id AS entryId, EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = payment_entry_id) AS reversed
    FROM insurance_claims WHERE patient_id = ? AND id = ?`);
  const reopen = db.prepare(`UPDATE insurance_claims SET status = 'sent', paid_cents = NULL, payment_entry_id = NULL, closed_at = NULL, carrier_payment_id = NULL,
    version = version + 1 WHERE id = ? AND version = ? AND status = 'paid'`);
  function reopenClaim(patientId, claimId, version, { actor, date }) {
    const claim = paidClaim.get(patientId, claimId);
    if (claim?.status !== 'paid' || claim.version !== version) throw new ClaimError(409, 'La pratica è cambiata. Aggiorna l’elenco e riprova.');
    if (claim.entryId && !claim.reversed) account.reverse(patientId, claim.entryId, { date, note: 'Pagamento della compagnia scollegato dalla pratica' });
    reopen.run(claimId, version);
    tools.record(claimId, 'reopen', actor);
  }
  const preauths = attachPreauthorizations(db, write, { estimateLines: planLineEstimates, ClaimError });

  return { plans, preauths, payments, tools, claimWork, worklist, remit, resubmitClaim, list, add, edit, estimate, estimateCoordinated, planLineEstimates, appointmentWarnings, claimable, listClaims, createClaim,
    changeClaimStatus, prepareSend, guardTransitions: guard => { transitionGuard = guard; }, claimStatuses, activeCoverages: (patientId, date) => active.all(patientId, date, date),
    recordVerification, verificationHistory: coverageId => readVerifications.all(coverageId) };
}
