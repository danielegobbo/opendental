import { randomUUID } from 'node:crypto';

export class TreatmentWorkflowError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function attachTreatmentWorkflow(db, { write, getAppointment, treatment, clinical, account }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS appointment_treatment_plans (
      appointment_id TEXT PRIMARY KEY REFERENCES appointments(id) ON DELETE CASCADE,
      plan_id TEXT NOT NULL REFERENCES treatment_plans(id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS completed_appointment_procedures (
      id TEXT PRIMARY KEY NOT NULL,
      appointment_id TEXT NOT NULL REFERENCES appointments(id),
      plan_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      code TEXT NOT NULL,
      label TEXT NOT NULL,
      date TEXT NOT NULL,
      quantity INTEGER NOT NULL,
      unit_cents INTEGER NOT NULL,
      charge_id TEXT REFERENCES account_entries(id),
      UNIQUE (plan_id, position),
      FOREIGN KEY (plan_id, position) REFERENCES treatment_plan_lines(plan_id, position)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS completed_procedures_appointment
      ON completed_appointment_procedures (appointment_id);
  `);

  const linked = db.prepare('SELECT plan_id AS planId FROM appointment_treatment_plans WHERE appointment_id = ?');
  const bookedPlans = db.prepare(`
    SELECT link.plan_id AS planId FROM appointment_treatment_plans AS link
    JOIN appointments AS visit ON visit.id = link.appointment_id
    WHERE visit.patient_id = ? AND visit.id <> ? AND visit.status = 'scheduled' AND visit.completed_at IS NULL
  `);
  const completedPositions = db.prepare(`
    SELECT position FROM completed_appointment_procedures WHERE plan_id = ?
  `);
  const link = db.prepare(`
    INSERT INTO appointment_treatment_plans (appointment_id, plan_id) VALUES (?, ?)
    ON CONFLICT (appointment_id) DO UPDATE SET plan_id = excluded.plan_id
  `);
  const unlink = db.prepare('DELETE FROM appointment_treatment_plans WHERE appointment_id = ?');
  const bump = db.prepare('UPDATE appointments SET version = version + 1 WHERE id = ?');
  const completeVisit = db.prepare(`
    UPDATE appointments SET completed_at = ?, version = version + 1 WHERE id = ?
  `);
  const recordCompleted = db.prepare(`
    INSERT INTO completed_appointment_procedures
      (id, appointment_id, plan_id, position, code, label, date, quantity, unit_cents)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const chargeFields = 'done.id, done.code, done.label, done.date, done.quantity, done.unit_cents AS unitCents, done.charge_id AS chargeId';
  const pendingForPatient = db.prepare(`
    SELECT ${chargeFields} FROM completed_appointment_procedures AS done
    JOIN appointments AS visit ON visit.id = done.appointment_id
    WHERE visit.patient_id = ? AND done.charge_id IS NULL ORDER BY done.date, done.rowid
  `);
  const chargeForPatient = db.prepare(`
    SELECT ${chargeFields} FROM completed_appointment_procedures AS done
    JOIN appointments AS visit ON visit.id = done.appointment_id
    WHERE visit.patient_id = ? AND done.id = ?
  `);
  const setCharge = db.prepare('UPDATE completed_appointment_procedures SET charge_id = ? WHERE id = ?');

  function getVisit(id) {
    const visit = getAppointment(id);
    if (!visit || !visit.patientId) throw new TreatmentWorkflowError(404, 'Appuntamento non trovato.');
    return visit;
  }

  function requireOpenVisit(id, version) {
    const visit = getVisit(id);
    if (visit.status !== 'scheduled' || visit.version !== version) {
      throw new TreatmentWorkflowError(409, 'L’appuntamento è cambiato. Aggiorna l’agenda e riprova.');
    }
    return visit;
  }

  function availablePlans(visit, plans = treatment.list(visit.patientId)) {
    const unavailable = new Set(bookedPlans.all(visit.patientId, visit.id ?? '').map(row => row.planId));
    return plans
      .filter(plan => plan.status === 'accepted' && !unavailable.has(plan.id))
      .map(plan => {
        const done = new Set(completedPositions.all(plan.id).map(row => row.position));
        const lines = plan.lines.map((line, position) => ({ ...line, position })).filter(line => !done.has(line.position));
        return { id: plan.id, title: plan.title, lines };
      })
      .filter(plan => plan.lines.length);
  }

  // The caller holds the appointment write transaction.
  function linkBookablePlan(visit, planId) {
    if (!availablePlans(visit).some(plan => plan.id === planId)) {
      throw new TreatmentWorkflowError(409, 'Scegli un piano accettato con prestazioni da eseguire e senza una visita aperta.');
    }
    link.run(visit.id, planId);
  }

  function detail(id) {
    const visit = getVisit(id);
    return {
      version: visit.version, status: visit.status, planId: linked.get(id)?.planId ?? null,
      plans: visit.status === 'scheduled' ? availablePlans(visit) : [],
    };
  }

  function assign(id, version, planId) {
    write(() => {
      const visit = requireOpenVisit(id, version);
      if (planId === null) {
        unlink.run(id);
      } else {
        linkBookablePlan(visit, planId);
      }
      bump.run(id);
    });
    return detail(id);
  }

  function complete(id, version, positions) {
    if (!Array.isArray(positions) || positions.length < 1 || positions.length > 30
      || positions.some(position => !Number.isInteger(position) || position < 0)) {
      throw new TreatmentWorkflowError(400, 'Seleziona le prestazioni eseguite del piano collegato.');
    }
    return write(() => {
      const visit = requireOpenVisit(id, version);
      const planId = linked.get(id)?.planId;
      const plan = availablePlans(visit).find(item => item.id === planId);
      const selected = new Set(positions);
      const lines = plan?.lines.filter(line => selected.has(line.position)) ?? [];
      if (lines.length !== positions.length) {
        throw new TreatmentWorkflowError(400, 'Seleziona le prestazioni eseguite del piano collegato.');
      }
      const date = new Date(visit.startMinute * 60_000).toISOString().slice(0, 10);
      for (const { position, code, tooth, quantity, unitCents, label } of lines) {
        const description = label ?? account.findActiveProcedure(code)?.label ?? code;
        clinical.recordProcedure(visit.patientId, { code, label: description, tooth, quantity, date });
        recordCompleted.run(randomUUID(), id, planId, position, code, description, date, quantity, unitCents);
      }
      completeVisit.run(new Date().toISOString(), id);
      return detail(id);
    });
  }

  function charge(patientId, id) {
    return write(() => {
      const completed = chargeForPatient.get(patientId, id);
      if (!completed) throw new TreatmentWorkflowError(404, 'Prestazione eseguita non trovata.');
      if (completed.chargeId) return;
      const entry = account.recordCompletedCharge(patientId, completed);
      setCharge.run(entry.id, id);
    });
  }

  return {
    detail, assign, complete, charge, linkBookablePlan,
    bookablePlanIds: (patientId, plans) => availablePlans({ patientId }, plans).map(plan => plan.id),
    pendingCharges: patientId => pendingForPatient.all(patientId),
  };
}
