import { studioClock } from '../studio/clock.mjs';
import { randomUUID } from 'node:crypto';

function requireDate(date) {
  if (typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date)
    || new Date(Date.parse(date + 'T00:00:00Z')).toISOString().slice(0, 10) !== date) {
    throw new TypeError('Inserisci una data valida tra il 2000 e il 2099.');
  }
}

function addMonths(date, months) {
  const [year, month, day] = date.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.toISOString().slice(0, 10);
}

function addDays(date, days) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
}

// Frequenze del desktop: settimanale, ogni due settimane, mensile, trimestrale.
export const planFrequencies = {
  weekly: { perYear: 52, due: (first, index) => addDays(first, 7 * index) },
  biweekly: { perYear: 26, due: (first, index) => addDays(first, 14 * index) },
  monthly: { perYear: 12, due: (first, index) => addMonths(first, index) },
  quarterly: { perYear: 4, due: (first, index) => addMonths(first, 3 * index) },
};
export const planScopes = ['patient', 'household', 'procedures'];

// Rate a capitale e interesse (ammortamento a rata costante sul finanziato, al netto dell'anticipo).
// Senza interesse: rate uguali, il resto in centesimi sull'ultima.
function installmentAmounts(financedCents, installments, aprBasisPoints, perYear) {
  const rate = aprBasisPoints / 10_000 / perYear;
  if (!rate) {
    const base = Math.floor(financedCents / installments);
    return Array.from({ length: installments }, (_, index) => {
      const principalCents = index === installments - 1 ? financedCents - base * (installments - 1) : base;
      return { principalCents, interestCents: 0 };
    });
  }
  const payment = Math.round(financedCents * rate / (1 - (1 + rate) ** -installments));
  let left = financedCents;
  return Array.from({ length: installments }, (_, index) => {
    const interestCents = Math.round(left * rate);
    const principalCents = index === installments - 1 ? left : Math.min(left, payment - interestCents);
    left -= principalCents;
    return { principalCents, interestCents };
  });
}

// Scadenzario: l'eventuale anticipo (rata 0, alla data del piano) e poi le rate. I pagamenti coprono le rate in ordine.
// Nel piano collegato alle prestazioni una rata matura solo se il capitale cumulato non supera il valore già eseguito.
export function schedule({ totalCents, installments, firstDue, startDate = firstDue, downPaymentCents = 0,
  aprBasisPoints = 0, frequency = 'monthly' }, paidCents, today, { earnedCents = Infinity } = {}) {
  const { perYear, due } = planFrequencies[frequency] ?? planFrequencies.monthly;
  const rows = installmentAmounts(totalCents - downPaymentCents, installments, aprBasisPoints, perYear)
    .map((amounts, index) => ({ number: index + 1, dueDate: due(firstDue, index), ...amounts }));
  if (downPaymentCents > 0) rows.unshift({ number: 0, dueDate: startDate, principalCents: downPaymentCents, interestCents: 0 });
  let left = paidCents;
  let principal = 0;
  return rows.map(({ principalCents, interestCents, ...row }) => {
    const amountCents = principalCents + interestCents;
    const covered = Math.min(left, amountCents);
    left -= covered;
    principal += principalCents;
    const waiting = covered < amountCents && principal > earnedCents;
    const status = covered === amountCents ? 'paid' : waiting ? 'waiting'
      : row.dueDate < today ? 'overdue' : covered > 0 ? 'partial' : 'due';
    return { ...row, amountCents, ...(interestCents && { interestCents }), paidCents: covered, status };
  });
}

export class PaymentPlanError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const newColumns = [
  ['scope', "TEXT NOT NULL DEFAULT 'patient' CHECK (scope IN ('patient', 'household', 'procedures'))"],
  ['guarantor_id', 'TEXT REFERENCES patients(id)'],
  ['household_id', 'TEXT'],
  ['treatment_plan_id', 'TEXT'],
  ['down_payment_cents', 'INTEGER NOT NULL DEFAULT 0 CHECK (down_payment_cents >= 0)'],
  ['apr_basis_points', 'INTEGER NOT NULL DEFAULT 0 CHECK (apr_basis_points BETWEEN 0 AND 5000)'],
  ['frequency', "TEXT NOT NULL DEFAULT 'monthly' CHECK (frequency IN ('weekly', 'biweekly', 'monthly', 'quarterly'))"],
];

export function attachPaymentPlans(db, write, { today: studioToday = studioClock(db).today } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_payment_plans (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      total_cents INTEGER NOT NULL CHECK (total_cents BETWEEN 1 AND 9007199254740991),
      installments INTEGER NOT NULL CHECK (installments BETWEEN 2 AND 60),
      first_due TEXT NOT NULL,
      start_date TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
      created_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS account_payment_plans_patient ON account_payment_plans (patient_id, created_at);
  `);
  write(() => {
    const columns = db.prepare('PRAGMA table_info(account_payment_plans)').all().map(column => column.name);
    for (const [name, definition] of newColumns) {
      if (!columns.includes(name)) db.exec(`ALTER TABLE account_payment_plans ADD COLUMN ${name} ${definition}`);
    }
    db.exec('CREATE INDEX IF NOT EXISTS account_payment_plans_household ON account_payment_plans (household_id) WHERE household_id IS NOT NULL');
    db.exec('CREATE INDEX IF NOT EXISTS account_payment_plans_guarantor ON account_payment_plans (guarantor_id) WHERE guarantor_id IS NOT NULL');
  });
  const insert = db.prepare(`INSERT INTO account_payment_plans (id, patient_id, total_cents, installments, first_due, start_date, note, created_at,
    scope, guarantor_id, household_id, treatment_plan_id, down_payment_cents, apr_basis_points, frequency)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const tableExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
  // Le tabelle di nucleo, Assicurazioni, Piani di cura e Cartella appartengono a moduli collegati dopo questo:
  // le query che le usano sono preparate al primo uso.
  const lazy = new Map();
  function prepared(key, build) {
    if (!lazy.has(key)) lazy.set(key, db.prepare(build()));
    return lazy.get(key);
  }
  const hasHouseholds = () => Boolean(tableExists.get('patient_household_members'));
  const planFields = `pp.id, pp.patient_id AS patientId, pp.total_cents AS totalCents, pp.installments, pp.first_due AS firstDue,
    pp.start_date AS startDate, pp.note, pp.status, pp.created_at AS createdAt, pp.version, pp.scope, pp.guarantor_id AS guarantorId,
    pp.household_id AS householdId, pp.treatment_plan_id AS treatmentPlanId, pp.down_payment_cents AS downPaymentCents,
    pp.apr_basis_points AS aprBasisPoints, pp.frequency,
    p.first_name || ' ' || p.last_name AS patientName, g.first_name || ' ' || g.last_name AS guarantorName`;
  // Piani visibili nel conto: del paziente, di cui è garante o del suo nucleo.
  const readPlans = patientId => {
    const households = hasHouseholds();
    return prepared(`read:${households}`, () => `SELECT ${planFields} FROM account_payment_plans pp
      JOIN patients p ON p.id = pp.patient_id LEFT JOIN patients g ON g.id = pp.guarantor_id
      WHERE pp.patient_id = ?1 OR pp.guarantor_id = ?1
        ${households ? 'OR pp.household_id = (SELECT household_id FROM patient_household_members WHERE patient_id = ?1)' : ''}
      ORDER BY pp.created_at DESC, pp.rowid DESC`).all(patientId).map(row => ({ ...row }));
  };
  const activeCount = db.prepare("SELECT COUNT(*) AS total FROM account_payment_plans WHERE patient_id = ? AND status = 'active' AND scope <> 'household'");
  const activeHousehold = db.prepare("SELECT 1 FROM account_payment_plans WHERE household_id = ? AND status = 'active'");
  const patientName = db.prepare('SELECT id, first_name AS firstName, last_name AS lastName FROM patients WHERE id = ?');
  const householdOf = patientId => hasHouseholds()
    ? prepared('household', () => 'SELECT household_id AS id FROM patient_household_members WHERE patient_id = ?').get(patientId)?.id ?? null
    : null;
  const householdMembers = householdId => prepared('members', () => `SELECT p.id, p.first_name AS firstName, p.last_name AS lastName
    FROM patient_household_members m JOIN patients p ON p.id = m.patient_id WHERE m.household_id = ?
    ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, p.id`).all(householdId).map(row => ({ ...row }));
  // Versato: pagamenti propri meno rimborsi (per il nucleo, di tutti i membri attuali). Esclusi storni, movimenti stornati
  // e incassi delle pratiche assicurative.
  const paidSql = (insurance, household) => `SELECT COALESCE(SUM(CASE e.kind WHEN 'payment' THEN e.amount_cents ELSE -e.amount_cents END), 0) AS total
    FROM account_entries e
    WHERE ${household ? 'e.patient_id IN (SELECT patient_id FROM patient_household_members WHERE household_id = ?)' : 'e.patient_id = ?'}
      AND e.date >= ? AND e.reverses_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id)
      AND ((e.kind = 'payment' AND e.subtype IS NULL) OR (e.kind = 'debit' AND e.subtype = 'refund'))
      ${insurance ? 'AND NOT EXISTS (SELECT 1 FROM insurance_claims c WHERE c.payment_entry_id = e.id)' : ''}`;
  function paidSince(plan) {
    const household = plan.scope === 'household';
    const insurance = Boolean(tableExists.get('insurance_claims'));
    const statement = prepared(`paid:${insurance}:${household}`, () => paidSql(insurance, household));
    return Math.max(0, statement.get(household ? plan.householdId : plan.patientId, plan.startDate).total);
  }
  // Voci di un piano di cura con il valore e lo stato di esecuzione (visita completata o Cartella).
  function treatmentLines(planId) {
    if (!tableExists.get('treatment_plan_lines')) return [];
    const visits = Boolean(tableExists.get('completed_appointment_procedures'));
    const chart = Boolean(tableExists.get('clinical_procedures'))
      && db.prepare('PRAGMA table_info(clinical_procedures)').all().some(column => column.name === 'plan_position');
    const done = [
      visits && 'EXISTS (SELECT 1 FROM completed_appointment_procedures d WHERE d.plan_id = l.plan_id AND d.position = l.position)',
      chart && `EXISTS (SELECT 1 FROM clinical_procedures c WHERE c.plan_id = l.plan_id AND c.plan_position = l.position
        AND c.status = 'done' AND c.voided_at IS NULL)`,
    ].filter(Boolean).join(' OR ') || '0';
    return prepared(`lines:${visits}:${chart}`, () => `SELECT l.position, l.code, COALESCE(l.label, l.code) AS label,
      l.quantity * l.unit_cents AS totalCents, (${done}) AS done FROM treatment_plan_lines l WHERE l.plan_id = ? ORDER BY l.position`)
      .all(planId).map(line => ({ ...line, done: Boolean(line.done) }));
  }
  function treatmentPlans(patientId) {
    if (!tableExists.get('treatment_plans')) return [];
    const declined = db.prepare('PRAGMA table_info(treatment_plans)').all().some(column => column.name === 'declined_at');
    return prepared(`plans:${declined}`, () => `SELECT id, title, status FROM treatment_plans
      WHERE patient_id = ? ${declined ? 'AND declined_at IS NULL' : ''} ORDER BY created_at DESC, rowid DESC`)
      .all(patientId).map(plan => {
        const lines = treatmentLines(plan.id);
        return { ...plan, totalCents: lines.reduce((sum, line) => sum + line.totalCents, 0),
          doneCents: lines.reduce((sum, line) => sum + (line.done ? line.totalCents : 0), 0) };
      }).filter(plan => plan.totalCents > 0);
  }
  const close = db.prepare(`UPDATE account_payment_plans SET status = 'closed', version = version + 1
    WHERE id = ? AND version = ? AND status = 'active'`);

  function describe(plan, today) {
    let earnedCents;
    let lines;
    if (plan.scope === 'procedures') {
      lines = treatmentLines(plan.treatmentPlanId);
      // Anticipo sempre esigibile; il resto matura con le prestazioni eseguite.
      earnedCents = plan.downPaymentCents + lines.reduce((sum, line) => sum + (line.done ? line.totalCents : 0), 0);
    }
    const installments = schedule(plan, paidSince(plan), today, { earnedCents });
    const paidCents = installments.reduce((sum, item) => sum + item.paidCents, 0);
    const dueCents = installments.reduce((sum, item) => sum + item.amountCents, 0);
    const interestCents = installments.reduce((sum, item) => sum + (item.interestCents ?? 0), 0);
    return { ...plan, paidCents, dueCents, interestCents, remainingCents: dueCents - paidCents,
      overdue: installments.filter(item => item.status === 'overdue').length, schedule: installments,
      ...(lines && { earnedCents, lines }) };
  }

  function list(patientId, today = studioToday()) {
    return readPlans(patientId).map(plan => {
      const role = plan.patientId === patientId ? 'patient' : plan.guarantorId === patientId ? 'guarantor' : 'household';
      return { ...describe(plan, today), role };
    });
  }

  function listAll(today = studioToday()) {
    return prepared('report', () => `SELECT ${planFields} FROM account_payment_plans pp
      JOIN patients p ON p.id = pp.patient_id LEFT JOIN patients g ON g.id = pp.guarantor_id
      ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, pp.created_at DESC, pp.id`)
      .all().map(plan => describe(plan, today));
  }

  // Opzioni del modulo: garanti possibili (paziente e membri del nucleo) e piani di cura con valore.
  function options(patientId) {
    const household = householdOf(patientId);
    const people = household ? householdMembers(household) : [patientName.get(patientId)].filter(Boolean).map(row => ({ ...row }));
    return { guarantors: people, treatmentPlans: treatmentPlans(patientId), household: Boolean(household) };
  }

  function create(patientId, body) {
    if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati del piano di rateizzazione.');
    const { installments, firstDue, scope = 'patient', frequency = 'monthly', downPaymentCents = 0, aprBasisPoints = 0 } = body;
    if (!planScopes.includes(scope)) throw new TypeError('Scegli il tipo di piano.');
    if (!Object.hasOwn(planFrequencies, frequency)) throw new TypeError('Scegli la frequenza delle rate.');
    if (!Number.isInteger(installments) || installments < 2 || installments > 60) throw new TypeError('Scegli da 2 a 60 rate.');
    if (!Number.isSafeInteger(downPaymentCents) || downPaymentCents < 0) throw new TypeError('Inserisci un anticipo valido in centesimi interi.');
    if (!Number.isInteger(aprBasisPoints) || aprBasisPoints < 0 || aprBasisPoints > 5000) {
      throw new TypeError('Inserisci un interesse annuo tra 0 e 50%.');
    }
    requireDate(firstDue);
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (note.length > 300 || /[\u0000-\u001f\u007f]/.test(note)) throw new TypeError('Inserisci una nota di massimo 300 caratteri.');
    return write(() => {
      const household = householdOf(patientId);
      const guarantorId = body.guarantorId ?? patientId;
      const allowed = household ? householdMembers(household).map(person => person.id) : [patientId];
      if (typeof guarantorId !== 'string' || !allowed.includes(guarantorId)) {
        throw new PaymentPlanError(400, 'Il garante deve essere il paziente o un membro del suo nucleo.');
      }
      let totalCents = body.totalCents;
      let treatmentPlanId = null;
      if (scope === 'procedures') {
        const plan = treatmentPlans(patientId).find(item => item.id === body.treatmentPlanId);
        if (!plan) throw new PaymentPlanError(400, 'Scegli un piano di cura del paziente con prestazioni da pagare.');
        treatmentPlanId = plan.id;
        totalCents = plan.totalCents;
      }
      if (scope === 'household') {
        if (!household) throw new PaymentPlanError(400, 'Il paziente non fa parte di un nucleo familiare.');
        if (activeHousehold.get(household)) throw new PaymentPlanError(409, 'Il nucleo ha già un piano di rateizzazione attivo.');
      } else if (activeCount.get(patientId).total > 0) {
        throw new PaymentPlanError(409, 'Il paziente ha già un piano di rateizzazione attivo.');
      }
      if (!Number.isSafeInteger(totalCents) || totalCents < 1) throw new TypeError('Inserisci un importo positivo in centesimi interi.');
      if (downPaymentCents >= totalCents) throw new TypeError('L’anticipo deve essere minore dell’importo del piano.');
      if (totalCents - downPaymentCents < installments) throw new TypeError('L’importo è troppo basso per il numero di rate.');
      const id = randomUUID();
      // Data di inizio nel fuso dello studio: conta i pagamenti registrati da quel giorno.
      insert.run(id, patientId, totalCents, installments, firstDue, studioToday(), note, new Date().toISOString(), scope,
        guarantorId === patientId ? null : guarantorId, scope === 'household' ? household : null, treatmentPlanId,
        downPaymentCents, aprBasisPoints, frequency);
      return id;
    });
  }

  function closePlan(patientId, planId, version) {
    if (!Number.isSafeInteger(version)) throw new TypeError('Ricarica il piano. La versione non è valida.');
    if (!readPlans(patientId).some(item => item.id === planId)) return 'missing';
    return close.run(planId, version).changes ? 'closed' : 'stale';
  }

  return { list, listAll, options, create, close: closePlan };
}
