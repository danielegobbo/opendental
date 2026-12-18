import { randomUUID } from 'node:crypto';
import { PatientError } from './registry.mjs';

// Piani sconto (DiscountPlan): sconto percentuale oppure listino collegato. Un paziente ha al più un piano valido
// in ogni giorno: i periodi di assegnazione non si sovrappongono.
const isDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && new Date(value + 'T00:00:00Z').toISOString().startsWith(value);

function text(value, max) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string' || value.trim().length > max || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value)) {
    throw new TypeError('Controlla nome e note del piano sconto: testi troppo lunghi o con caratteri non validi.');
  }
  return value.trim();
}

export function attachDiscountPlans(db, { write, registry, today }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS discount_plans (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
      kind TEXT NOT NULL CHECK (kind IN ('percent', 'fee-schedule')),
      percent INTEGER CHECK (percent IS NULL OR percent BETWEEN 1 AND 100),
      fee_schedule_id TEXT REFERENCES fee_schedules(id),
      note TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      CHECK ((kind = 'percent' AND percent IS NOT NULL) OR (kind = 'fee-schedule' AND fee_schedule_id IS NOT NULL))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS patient_discount_plans (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      plan_id TEXT NOT NULL REFERENCES discount_plans(id),
      start_date TEXT NOT NULL,
      end_date TEXT,
      created_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      CHECK (end_date IS NULL OR end_date >= start_date)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_discount_plans_patient ON patient_discount_plans (patient_id, start_date);
  `);
  const planColumns = `p.id, p.name, p.kind, p.percent, p.fee_schedule_id AS feeScheduleId, s.name AS feeScheduleName,
    p.note, p.active, p.version`;
  const publicPlan = ({ percent, feeScheduleId, feeScheduleName, active, ...row }) => ({
    ...row, active: Boolean(active),
    ...(percent !== null && { percent }),
    ...(feeScheduleId !== null && { feeScheduleId, feeScheduleName: feeScheduleName ?? '' }),
  });
  const allPlans = db.prepare(`SELECT ${planColumns} FROM discount_plans p LEFT JOIN fee_schedules s ON s.id = p.fee_schedule_id
    ORDER BY p.active DESC, p.name, p.id`);
  const planById = db.prepare(`SELECT ${planColumns} FROM discount_plans p LEFT JOIN fee_schedules s ON s.id = p.fee_schedule_id
    WHERE p.id = ?`);
  const scheduleById = db.prepare('SELECT id, active FROM fee_schedules WHERE id = ?');
  const insertPlan = db.prepare(`INSERT INTO discount_plans (id, name, kind, percent, fee_schedule_id, note, active)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const updatePlan = db.prepare(`UPDATE discount_plans SET name = ?, kind = ?, percent = ?, fee_schedule_id = ?, note = ?, active = ?,
    version = version + 1 WHERE id = ? AND version = ?`);
  const assignments = db.prepare(`SELECT a.id, a.plan_id AS planId, a.start_date AS startDate, a.end_date AS endDate, a.version,
      p.name AS planName, p.kind, p.percent, p.fee_schedule_id AS feeScheduleId, s.name AS feeScheduleName
    FROM patient_discount_plans a JOIN discount_plans p ON p.id = a.plan_id LEFT JOIN fee_schedules s ON s.id = p.fee_schedule_id
    WHERE a.patient_id = ? ORDER BY a.start_date DESC, a.id`);
  const overlapping = db.prepare(`SELECT 1 FROM patient_discount_plans WHERE patient_id = $patientId
    AND start_date <= COALESCE($end, '9999-12-31') AND COALESCE(end_date, '9999-12-31') >= $start LIMIT 1`);
  const insertAssignment = db.prepare(`INSERT INTO patient_discount_plans (id, patient_id, plan_id, start_date, end_date, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const assignmentById = db.prepare('SELECT version FROM patient_discount_plans WHERE patient_id = ? AND id = ?');
  const deleteAssignment = db.prepare('DELETE FROM patient_discount_plans WHERE patient_id = ? AND id = ? AND version = ?');

  function planInput(body) {
    if (!body || typeof body !== 'object') throw new TypeError('Dati del piano sconto non validi.');
    const name = text(body.name, 80);
    if (!name) throw new TypeError('Inserisci il nome del piano sconto.');
    if (!['percent', 'fee-schedule'].includes(body.kind)) throw new TypeError('Scegli se il piano applica una percentuale o un listino.');
    if (body.active !== undefined && typeof body.active !== 'boolean') throw new TypeError('Indica se il piano è attivo.');
    let percent = null;
    let feeScheduleId = null;
    if (body.kind === 'percent') {
      if (!Number.isSafeInteger(body.percent) || body.percent < 1 || body.percent > 100) {
        throw new TypeError('Inserisci una percentuale di sconto intera tra 1 e 100.');
      }
      percent = body.percent;
    } else {
      const schedule = typeof body.feeScheduleId === 'string' ? scheduleById.get(body.feeScheduleId) : null;
      if (!schedule) throw new TypeError('Scegli il listino collegato al piano.');
      feeScheduleId = schedule.id;
    }
    return { name, kind: body.kind, percent, feeScheduleId, note: text(body.note, 500), active: body.active ?? true };
  }

  function listFor(patientId) {
    const date = today();
    return assignments.all(patientId).map(({ percent, feeScheduleId, feeScheduleName, ...row }) => ({
      ...row, ...(percent !== null && { percent }), ...(feeScheduleId !== null && { feeScheduleId, feeScheduleName: feeScheduleName ?? '' }),
      current: row.startDate <= date && (row.endDate === null || row.endDate >= date),
    }));
  }

  return {
    plans: {
      list: () => allPlans.all().map(publicPlan),
      save(body) {
        const input = planInput(body);
        return write(() => {
          const values = [input.name, input.kind, input.percent, input.feeScheduleId, input.note, Number(input.active)];
          if (body.id === undefined || body.id === null) {
            insertPlan.run(randomUUID(), ...values);
            return 'created';
          }
          if (typeof body.id !== 'string' || !planById.get(body.id)) return 'missing';
          if (!Number.isSafeInteger(body.version)) throw new TypeError('Versione del piano sconto mancante.');
          return updatePlan.run(...values, body.id, body.version).changes ? 'updated' : 'stale';
        });
      },
    },
    list: listFor,
    current: patientId => listFor(patientId).find(row => row.current) ?? null,
    assign(patientId, body) {
      return write(() => {
        if (!registry.get(patientId)) throw new PatientError(404, 'Paziente non trovato.');
        if (!body || typeof body !== 'object') throw new TypeError('Dati del piano sconto non validi.');
        const plan = typeof body.planId === 'string' ? planById.get(body.planId) : null;
        if (!plan || !plan.active) throw new TypeError('Scegli un piano sconto attivo.');
        if (!isDate(body.startDate)) throw new TypeError('Inserisci la data di inizio del piano sconto.');
        const endDate = body.endDate === undefined || body.endDate === null || body.endDate === '' ? null : body.endDate;
        if (endDate !== null && !isDate(endDate)) throw new TypeError('Data di fine del piano sconto non valida.');
        if (endDate !== null && endDate < body.startDate) throw new TypeError('La data di fine precede quella di inizio.');
        if (overlapping.get({ $patientId: patientId, $start: body.startDate, $end: endDate })) {
          throw new PatientError(409, 'Il paziente ha già un piano sconto in quel periodo: rimuovilo prima di assegnarne un altro.');
        }
        const id = randomUUID();
        insertAssignment.run(id, patientId, plan.id, body.startDate, endDate, new Date().toISOString());
        return id;
      });
    },
    remove(patientId, id, version) {
      return write(() => {
        const current = assignmentById.get(patientId, id);
        if (!current) throw new PatientError(404, 'Assegnazione del piano sconto non trovata.');
        if (version !== current.version || !deleteAssignment.run(patientId, id, version).changes) {
          throw new PatientError(409, 'Il piano sconto è cambiato. Aggiorna e riprova.');
        }
      });
    },
  };
}
