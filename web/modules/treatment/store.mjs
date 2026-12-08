import { randomUUID } from 'node:crypto';
import { demoProcedure } from '../account/catalog.mjs';

const priorities = new Set(['low', 'normal', 'high']);
const fdi = /^(?:[1-4][1-8]|[5-8][1-5])$/;

function readTitle(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title || title.length > 120 || /[\u0000-\u001f\u007f]/.test(title)) {
    throw new TypeError('Inserisci un titolo valido di massimo 120 caratteri.');
  }
  return title;
}

function readLine(line, index, findProcedure) {
  if (!line || typeof line !== 'object' || Array.isArray(line)) {
    throw new TypeError(`Voce ${index + 1}: dati non validi.`);
  }
  const { code, tooth = '', priority, quantity } = line;
  const procedure = findProcedure(code);
  const unitCents = line.unitCents === undefined ? procedure?.priceCents : line.unitCents;
  if (!procedure || !priorities.has(priority)) {
    throw new TypeError(`Voce ${index + 1}: scegli prestazione e priorità valide.`);
  }
  if (typeof tooth !== 'string' || (tooth !== '' && !fdi.test(tooth))) {
    throw new TypeError(`Voce ${index + 1}: scegli un dente con numerazione FDI valida.`);
  }
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000
    || !Number.isSafeInteger(unitCents) || unitCents < 1 || unitCents > 100_000_000) {
    throw new TypeError(`Voce ${index + 1}: inserisci una quantità e un prezzo unitario validi.`);
  }
  const phase = line.phase ?? null;
  if (phase !== null && (!Number.isInteger(phase) || phase < 1 || phase > 9)) {
    throw new TypeError(`Voce ${index + 1}: scegli una fase da 1 a 9.`);
  }
  return { code, label: procedure.label, tooth, priority, quantity, unitCents, totalCents: quantity * unitCents, ...(phase !== null && { phase }) };
}

export function attachTreatmentStore(db, findProcedure = demoProcedure) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS treatment_plans (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      title TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('proposed', 'accepted')),
      version INTEGER NOT NULL CHECK (version IN (1, 2)),
      created_at TEXT NOT NULL,
      accepted_at TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS treatment_plans_patient ON treatment_plans (patient_id, created_at);
    CREATE TABLE IF NOT EXISTS treatment_plan_lines (
      plan_id TEXT NOT NULL REFERENCES treatment_plans(id),
      position INTEGER NOT NULL CHECK (position >= 0),
      code TEXT NOT NULL,
      label TEXT,
      tooth TEXT NOT NULL,
      priority TEXT NOT NULL CHECK (priority IN ('low', 'normal', 'high')),
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
      unit_cents INTEGER NOT NULL CHECK (unit_cents BETWEEN 1 AND 100000000),
      PRIMARY KEY (plan_id, position)
    ) STRICT;
  `);
  write(() => {
    const lineColumns = db.prepare('PRAGMA table_info(treatment_plan_lines)').all().map(column => column.name);
    if (!lineColumns.includes('label')) db.exec('ALTER TABLE treatment_plan_lines ADD COLUMN label TEXT');
    if (!lineColumns.includes('phase')) db.exec('ALTER TABLE treatment_plan_lines ADD COLUMN phase INTEGER CHECK (phase BETWEEN 1 AND 9)');
    const planColumns = db.prepare('PRAGMA table_info(treatment_plans)').all().map(column => column.name);
    // Il rifiuto lascia lo stato SQL "proposed" (vincolo storico) e si riconosce da declined_at.
    if (!planColumns.includes('declined_at')) db.exec('ALTER TABLE treatment_plans ADD COLUMN declined_at TEXT');
    if (!planColumns.includes('decline_reason')) db.exec('ALTER TABLE treatment_plans ADD COLUMN decline_reason TEXT');
  });

  const readRows = db.prepare(`
    SELECT
      plan.id, plan.patient_id AS patientId, plan.title, plan.status, plan.version,
      plan.created_at AS createdAt, plan.accepted_at AS acceptedAt, plan.declined_at AS declinedAt, plan.decline_reason AS declineReason,
      line.position, line.code, line.label, line.tooth, line.priority, line.quantity, line.unit_cents AS unitCents, line.phase
    FROM treatment_plans AS plan
    JOIN treatment_plan_lines AS line ON line.plan_id = plan.id
    WHERE plan.patient_id = ?
    ORDER BY plan.created_at DESC, plan.rowid DESC, line.position
  `);
  const insertPlan = db.prepare(`
    INSERT INTO treatment_plans (id, patient_id, title, status, version, created_at) VALUES (?, ?, ?, 'proposed', 1, ?)
  `);
  const insertLine = db.prepare(`
    INSERT INTO treatment_plan_lines (plan_id, position, code, label, tooth, priority, quantity, unit_cents, phase)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const exists = db.prepare('SELECT 1 FROM treatment_plans WHERE patient_id = ? AND id = ?');
  const acceptProposed = db.prepare(`
    UPDATE treatment_plans SET status = 'accepted', version = version + 1, accepted_at = ?
    WHERE patient_id = ? AND id = ? AND version = ? AND status = 'proposed' AND declined_at IS NULL
  `);
  const declineProposed = db.prepare(`
    UPDATE treatment_plans SET version = version + 1, declined_at = ?, decline_reason = ?
    WHERE patient_id = ? AND id = ? AND version = ? AND status = 'proposed' AND declined_at IS NULL
  `);
  // Avanzamento dalle prestazioni completate in Agenda, se il flusso appuntamenti è collegato.
  let completedLines;
  function completedFor(patientId) {
    completedLines ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'completed_appointment_procedures'").get()
      ? db.prepare(`SELECT DISTINCT c.plan_id AS planId, c.position FROM completed_appointment_procedures c
          JOIN treatment_plans p ON p.id = c.plan_id WHERE p.patient_id = ?`)
      : null;
    return new Set((completedLines?.all(patientId) ?? []).map(row => row.planId + ':' + row.position));
  }

  function write(operation) {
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

  function list(patientId) {
    const plans = new Map();
    const done = completedFor(patientId);
    for (const { position, code, label, tooth, priority, quantity, unitCents, phase, declinedAt, declineReason, ...row } of readRows.all(patientId)) {
      if (!plans.has(row.id)) {
        plans.set(row.id, {
          ...row, ...(declinedAt !== null && { status: 'declined', declinedAt, declineReason }), lines: [], totalCents: 0,
        });
      }
      const plan = plans.get(row.id);
      const totalCents = quantity * unitCents;
      const completed = done.has(row.id + ':' + position);
      plan.lines.push({ code, ...(label !== null && { label }), tooth, priority, quantity, unitCents, totalCents,
        ...(phase !== null && { phase }), ...(completed && { completed }) });
      plan.totalCents += totalCents;
      if (completed) plan.completedCents = (plan.completedCents ?? 0) + totalCents;
    }
    return [...plans.values()];
  }

  function create(patientId, body) {
    const title = readTitle(body?.title);
    if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 30) {
      throw new TypeError('Aggiungi da 1 a 30 prestazioni al piano.');
    }
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    return write(() => {
      const lines = Array.from(body.lines, (line, index) => readLine(line, index, findProcedure));
      const totalCents = lines.reduce((total, line) => total + line.totalCents, 0);
      insertPlan.run(id, patientId, title, createdAt);
      lines.forEach(({ code, label, tooth, priority, quantity, unitCents, phase = null }, index) => {
        insertLine.run(id, index, code, label, tooth, priority, quantity, unitCents, phase);
      });
      return { id, patientId, title, status: 'proposed', version: 1, createdAt, acceptedAt: null, lines, totalCents };
    });
  }

  function accept(patientId, body) {
    const { planId, version } = body ?? {};
    if (typeof planId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(planId)
      || !Number.isSafeInteger(version) || version < 1) {
      throw new TypeError('Identificativo o versione del piano non validi.');
    }
    return write(() => {
      const result = acceptProposed.run(new Date().toISOString(), patientId, planId, version);
      if (result.changes === 1) return 'accepted';
      return exists.get(patientId, planId) ? 'stale' : 'missing';
    });
  }

  function decline(patientId, body) {
    const { planId, version } = body ?? {};
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
    if (typeof planId !== 'string' || !Number.isSafeInteger(version) || version < 1) {
      throw new TypeError('Identificativo o versione del piano non validi.');
    }
    if (!reason || reason.length > 300 || /[\u0000-\u001f\u007f]/.test(reason)) {
      throw new TypeError('Indica il motivo del rifiuto, massimo 300 caratteri.');
    }
    return write(() => {
      const result = declineProposed.run(new Date().toISOString(), reason, patientId, planId, version);
      if (result.changes === 1) return 'declined';
      return exists.get(patientId, planId) ? 'stale' : 'missing';
    });
  }

  return { list, create, accept, decline };
}
