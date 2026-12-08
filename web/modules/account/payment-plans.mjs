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

// Scadenzario: rate uguali, il resto in centesimi sull'ultima. I pagamenti dalla data del piano coprono le rate in ordine.
export function schedule({ totalCents, installments, firstDue }, paidCents, today) {
  const base = Math.floor(totalCents / installments);
  let left = paidCents;
  return Array.from({ length: installments }, (_, index) => {
    const amountCents = index === installments - 1 ? totalCents - base * (installments - 1) : base;
    const covered = Math.min(left, amountCents);
    left -= covered;
    const dueDate = addMonths(firstDue, index);
    const status = covered === amountCents ? 'paid' : dueDate < today ? 'overdue' : covered > 0 ? 'partial' : 'due';
    return { number: index + 1, dueDate, amountCents, paidCents: covered, status };
  });
}

export class PaymentPlanError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function attachPaymentPlans(db, write) {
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
  const insert = db.prepare(`INSERT INTO account_payment_plans (id, patient_id, total_cents, installments, first_due, start_date, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const read = db.prepare(`SELECT id, total_cents AS totalCents, installments, first_due AS firstDue, start_date AS startDate, note, status,
    created_at AS createdAt, version FROM account_payment_plans WHERE patient_id = ? ORDER BY created_at DESC, rowid DESC`);
  const activeCount = db.prepare("SELECT COUNT(*) AS total FROM account_payment_plans WHERE patient_id = ? AND status = 'active'");
  const paidSince = db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS total FROM account_entries
    WHERE patient_id = ? AND kind = 'payment' AND subtype IS NULL AND date >= ?`);
  const close = db.prepare(`UPDATE account_payment_plans SET status = 'closed', version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ? AND status = 'active'`);
  const exists = db.prepare('SELECT 1 FROM account_payment_plans WHERE patient_id = ? AND id = ?');

  function list(patientId, today = new Date().toISOString().slice(0, 10)) {
    return read.all(patientId).map(plan => {
      const installments = schedule(plan, paidSince.get(patientId, plan.startDate).total, today);
      const paidCents = installments.reduce((sum, item) => sum + item.paidCents, 0);
      return { ...plan, paidCents, remainingCents: plan.totalCents - paidCents,
        overdue: installments.filter(item => item.status === 'overdue').length, schedule: installments };
    });
  }

  function create(patientId, body) {
    if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati del piano di rateizzazione.');
    const { totalCents, installments, firstDue } = body;
    if (!Number.isSafeInteger(totalCents) || totalCents < 1) throw new TypeError('Inserisci un importo positivo in centesimi interi.');
    if (!Number.isInteger(installments) || installments < 2 || installments > 60) throw new TypeError('Scegli da 2 a 60 rate.');
    if (totalCents < installments) throw new TypeError('L’importo è troppo basso per il numero di rate.');
    requireDate(firstDue);
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (note.length > 300 || /[\u0000-\u001f\u007f]/.test(note)) throw new TypeError('Inserisci una nota di massimo 300 caratteri.');
    return write(() => {
      if (activeCount.get(patientId).total > 0) throw new PaymentPlanError(409, 'Il paziente ha già un piano di rateizzazione attivo.');
      const id = randomUUID();
      const now = new Date().toISOString();
      insert.run(id, patientId, totalCents, installments, firstDue, now.slice(0, 10), note, now);
      return id;
    });
  }

  function closePlan(patientId, planId, version) {
    if (!Number.isSafeInteger(version)) throw new TypeError('Ricarica il piano. La versione non è valida.');
    if (close.run(patientId, planId, version).changes) return 'closed';
    return exists.get(patientId, planId) ? 'stale' : 'missing';
  }

  return { list, create, close: closePlan };
}
