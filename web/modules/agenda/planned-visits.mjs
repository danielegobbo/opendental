import { randomUUID } from 'node:crypto';
import { AvailabilityError } from './availability.mjs';

// Visite pianificate (E01, «Planned» del desktop): struttura di una visita futura senza giorno né ora, collegata
// al paziente e, se indicato, a un piano di cura accettato. Si posano in agenda dal pinboard: la prenotazione
// crea l'appuntamento con le regole consuete e segna la pianificata come prenotata nella stessa transazione.
// I campi sono già validati dal server con le regole della creazione di un appuntamento.
export const plannedFields = ['pattern', 'typeId', 'note', 'providerId', 'hygienistId', 'assistantId', 'isHygiene', 'isNewPatient', 'color'];

export class PlannedVisitError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'PlannedVisitError';
    this.status = status;
  }
}

export function attachPlannedVisits(db, { write, saveWithin }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS planned_visits (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      plan_id TEXT REFERENCES treatment_plans(id) ON DELETE SET NULL,
      fields TEXT NOT NULL CHECK (json_valid(fields)),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      appointment_id TEXT REFERENCES appointments(id) ON DELETE SET NULL,
      scheduled_at TEXT,
      removed_at TEXT,
      version INTEGER NOT NULL CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS planned_visits_patient ON planned_visits(patient_id, created_at);
  `);
  const columns = `visit.id, visit.patient_id AS patientId, visit.plan_id AS planId, visit.fields, visit.created_by AS createdBy,
    visit.created_at AS createdAt, visit.appointment_id AS appointmentId, visit.scheduled_at AS scheduledAt,
    visit.removed_at AS removedAt, visit.version, patient.first_name || ' ' || patient.last_name AS patientName,
    plan.title AS planTitle`;
  const from = `FROM planned_visits visit JOIN patients patient ON patient.id = visit.patient_id
    LEFT JOIN treatment_plans plan ON plan.id = visit.plan_id`;
  const byId = db.prepare(`SELECT ${columns} ${from} WHERE visit.id = ?`);
  // Aperte: né prenotate né tolte. Senza paziente indicato, tutte le aperte dello studio, dalla più vecchia.
  const open = db.prepare(`SELECT ${columns} ${from}
    WHERE visit.scheduled_at IS NULL AND visit.removed_at IS NULL AND (?1 IS NULL OR visit.patient_id = ?1)
    ORDER BY visit.created_at, visit.id`);
  const insert = db.prepare(`INSERT INTO planned_visits (id, patient_id, plan_id, fields, created_by, created_at, version)
    VALUES (?, ?, ?, ?, ?, ?, 1)`);
  const markRemoved = db.prepare(`UPDATE planned_visits SET removed_at = ?, version = version + 1
    WHERE id = ? AND version = ? AND scheduled_at IS NULL AND removed_at IS NULL`);
  const markScheduled = db.prepare(`UPDATE planned_visits SET appointment_id = ?, scheduled_at = ?, version = version + 1
    WHERE id = ? AND version = ? AND scheduled_at IS NULL AND removed_at IS NULL`);

  function publicVisit(row) {
    if (!row) return null;
    const { fields, planId, planTitle, appointmentId, scheduledAt, removedAt, ...rest } = row;
    return {
      ...rest, ...JSON.parse(fields), minutes: JSON.parse(fields).pattern.length * 5,
      ...(planId !== null && { planId, planTitle }),
      ...(appointmentId !== null && { appointmentId }),
      ...(scheduledAt !== null && { scheduledAt }),
      ...(removedAt !== null && { removedAt }),
    };
  }

  const get = id => publicVisit(byId.get(id));
  const list = ({ patientId = null } = {}) => open.all(patientId).map(publicVisit);

  function create({ patientId, planId = null, fields }, actor) {
    const kept = Object.fromEntries(plannedFields.filter(key => fields[key] !== undefined && fields[key] !== null && fields[key] !== '' && fields[key] !== false)
      .map(key => [key, fields[key]]));
    return write(() => {
      if (planId !== null) {
        const plan = db.prepare('SELECT patient_id AS patientId, status FROM treatment_plans WHERE id = ?').get(planId);
        if (!plan || plan.patientId !== patientId || plan.status !== 'accepted') {
          throw new PlannedVisitError(400, 'Scegli un piano di cura accettato del paziente.');
        }
      }
      const id = randomUUID();
      insert.run(id, patientId, planId, JSON.stringify(kept), actor || 'sconosciuto', new Date().toISOString());
      return get(id);
    });
  }

  function remove(id, version) {
    return write(() => {
      const current = get(id);
      if (!current) throw new PlannedVisitError(404, 'Visita pianificata non trovata.');
      if (markRemoved.run(new Date().toISOString(), id, version).changes !== 1) {
        throw new PlannedVisitError(409, 'La visita pianificata è cambiata o è già stata prenotata: aggiorna l’elenco.');
      }
      return get(id);
    });
  }

  // Prenota la visita pianificata: appuntamento e segno di prenotazione nella stessa transazione.
  function schedule(candidate, id, version, options) {
    return write(() => {
      const current = get(id);
      if (!current || current.scheduledAt || current.removedAt || current.version !== version) {
        throw new AvailabilityError(409, 'La visita pianificata è cambiata o è già stata prenotata: aggiorna l’elenco.');
      }
      const result = saveWithin(candidate, options);
      if (result.appointment) markScheduled.run(result.appointment.id, new Date().toISOString(), id, version);
      return result;
    });
  }

  return { get, list, create, remove, schedule };
}
