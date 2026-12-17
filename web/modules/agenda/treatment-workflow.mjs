import { randomUUID } from 'node:crypto';
import { studioClock } from '../studio/clock.mjs';

export class TreatmentWorkflowError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function attachTreatmentWorkflow(db, { write, getAppointment, treatment, clinical, account, insurance,
  checkRules, onCompleted = () => {}, typeProcedures = () => [] }) {
  const clock = studioClock(db);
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
    CREATE TEMP VIEW IF NOT EXISTS pending_treatment_plan_lines AS
      SELECT line.plan_id, line.position, line.code, line.quantity FROM treatment_plan_lines AS line
      WHERE NOT EXISTS (SELECT 1 FROM completed_appointment_procedures AS done
        WHERE done.plan_id = line.plan_id AND done.position = line.position)
        AND NOT EXISTS (SELECT 1 FROM clinical_procedures AS done
          WHERE done.plan_id = line.plan_id AND done.plan_position = line.position
            AND done.source = 'chart' AND done.status = 'done' AND done.voided_at IS NULL);
  `);

  const linked = db.prepare('SELECT plan_id AS planId FROM appointment_treatment_plans WHERE appointment_id = ?');
  const bookedPlans = db.prepare(`
    SELECT link.plan_id AS planId FROM appointment_treatment_plans AS link
    JOIN appointments AS visit ON visit.id = link.appointment_id
    WHERE visit.patient_id = ? AND visit.id <> ? AND visit.status = 'scheduled' AND visit.completed_at IS NULL
  `);
  const pendingPositions = db.prepare('SELECT position FROM pending_treatment_plan_lines WHERE plan_id = ?');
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
  const chartFields = `id, code, COALESCE(label, code) AS label, date, quantity, unit_cents AS unitCents, charge_id AS chargeId`;
  const pendingChart = db.prepare(`SELECT ${chartFields} FROM clinical_procedures
    WHERE patient_id = ? AND source = 'chart' AND status = 'done' AND charge_id IS NULL AND voided_at IS NULL AND unit_cents IS NOT NULL
    ORDER BY date, rowid`);
  const chartProcedure = db.prepare(`SELECT ${chartFields} FROM clinical_procedures
    WHERE patient_id = ? AND id = ? AND source = 'chart' AND status = 'done' AND voided_at IS NULL AND unit_cents IS NOT NULL`);
  const setChartCharge = db.prepare('UPDATE clinical_procedures SET charge_id = ? WHERE id = ? AND charge_id IS NULL');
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
        const pending = new Set(pendingPositions.all(plan.id).map(row => row.position));
        const lines = plan.lines.map((line, position) => ({ ...line, position })).filter(line => pending.has(line.position));
        return { id: plan.id, title: plan.title, lines };
      })
      .filter(plan => plan.lines.length);
  }

  // Il chiamante ha già aperto la transazione di scrittura.
  function linkBookablePlan(visit, planId) {
    if (!availablePlans(visit).some(plan => plan.id === planId)) {
      throw new TreatmentWorkflowError(409, 'Scegli un piano accettato con prestazioni da eseguire e senza una visita aperta.');
    }
    link.run(visit.id, planId);
  }

  function detail(id, { includeInsurance = false } = {}) {
    const visit = getVisit(id);
    const planId = linked.get(id)?.planId ?? null;
    return {
      version: visit.version, status: visit.status, planId,
      plans: visit.status === 'scheduled' ? availablePlans(visit) : [],
      ...(includeInsurance && { insuranceWarnings: planId && visit.status === 'scheduled' ? insurance.appointmentWarnings(visit) : [] }),
      ...(visit.status === 'scheduled' && !visit.completedAt && (() => {
        const catalog = account.listProcedures({ pricing: { patientId: visit.patientId, providerId: visit.providerId } })
          .map(({ code, label, priceCents }) => ({ code, label, priceCents }));
        // Prestazioni predefinite del tipo di appuntamento (G02), proposte se sono nel listino.
        const codes = new Set(catalog.map(item => item.code));
        return { catalog, typeProcedures: (visit.typeId ? typeProcedures(visit.typeId) : []).filter(code => codes.has(code)) };
      })()),
    };
  }

  function assign(id, version, planId, options) {
    return write(() => {
      const visit = requireOpenVisit(id, version);
      if (planId === null) {
        unlink.run(id);
      } else {
        linkBookablePlan(visit, planId);
        checkRules(visit, planId);
      }
      bump.run(id);
      return detail(id, options);
    });
  }

  // Completa la visita con le voci eseguite del piano collegato e/o con prestazioni aggiunte dal listino,
  // che restano in Cartella da addebitare come quelle inserite direttamente.
  function complete(id, version, positions = [], extras = [], actor) {
    if (!Array.isArray(positions) || positions.length > 30
      || positions.some(position => !Number.isInteger(position) || position < 0)) {
      throw new TreatmentWorkflowError(400, 'Seleziona le prestazioni eseguite del piano collegato.');
    }
    if (!Array.isArray(extras) || extras.length > 20 || extras.some(item => !item || typeof item !== 'object')) {
      throw new TreatmentWorkflowError(400, 'Indica al massimo 20 prestazioni aggiuntive valide.');
    }
    if (positions.length + extras.length === 0) {
      throw new TreatmentWorkflowError(400, 'Seleziona almeno una prestazione eseguita.');
    }
    return write(() => {
      const visit = requireOpenVisit(id, version);
      // Giorno locale della visita: la prestazione eseguita porta la data dello studio.
      const date = clock.dateOfMinute(visit.startMinute);
      if (date > clock.today()) {
        throw new TreatmentWorkflowError(409, 'Non puoi completare un appuntamento con data futura.');
      }
      const planId = linked.get(id)?.planId;
      const plan = availablePlans(visit).find(item => item.id === planId);
      const selected = new Set(positions);
      const lines = plan?.lines.filter(line => selected.has(line.position)) ?? [];
      if (lines.length !== positions.length) {
        throw new TreatmentWorkflowError(400, 'Seleziona le prestazioni eseguite del piano collegato.');
      }
      for (const { code, tooth = '', surfaces = '' } of extras) {
        clinical.addProcedure(visit.patientId, { code, tooth, surfaces, date, note: '', providerId: visit.providerId ?? null });
      }
      for (const { position, code, tooth, surfaces = '', quantity, unitCents, label } of lines) {
        const description = label ?? account.findActiveProcedure(code)?.label ?? code;
        const lineId = randomUUID();
        recordCompleted.run(lineId, id, planId, position, code, description, date, quantity, unitCents);
        // La voce già presente in Cartella come da eseguire passa a eseguita: una sola prestazione per voce.
        const providerId = visit.providerId ?? null;
        if (!clinical.completePlannedLine(visit.patientId, planId, position,
          { code, label: description, quantity, date, providerId, completedLineId: lineId }, actor)) {
          clinical.recordProcedure(visit.patientId, { code, label: description, tooth, surfaces, quantity, date, providerId },
            { completedLineId: lineId });
        }
      }
      completeVisit.run(new Date().toISOString(), id);
      onCompleted(id);
      return detail(id);
    });
  }

  function charge(patientId, id) {
    return write(() => {
      const chart = chartProcedure.get(patientId, id);
      if (chart) {
        if (chart.chargeId) return;
        const entry = account.recordCompletedCharge(patientId, chart);
        setChartCharge.run(entry.id, id);
        return;
      }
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
    // Prestazioni da addebitare: quelle delle visite completate e quelle inserite in Cartella, non annullate.
    pendingCharges: patientId => [...pendingForPatient.all(patientId), ...pendingChart.all(patientId)]
      .sort((a, b) => a.date.localeCompare(b.date)),
  };
}
