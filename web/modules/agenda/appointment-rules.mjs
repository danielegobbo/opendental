import { randomUUID } from 'node:crypto';
import { appointmentEnd } from './placement.mjs';
import { TreatmentWorkflowError } from './treatment-workflow.mjs';

const codePattern = /^[A-Z0-9][A-Z0-9._-]{0,63}$/;
const normalizeCode = value => typeof value === 'string' ? value.trim().toUpperCase() : '';

export function attachAppointmentRules(db, write) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS appointment_rules (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      start_code TEXT NOT NULL,
      end_code TEXT NOT NULL CHECK (end_code >= start_code),
      block_double_booking INTEGER NOT NULL CHECK (block_double_booking IN (0, 1)),
      active INTEGER NOT NULL CHECK (active IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1
    ) STRICT;
  `);
  const rows = db.prepare(`SELECT id, name, start_code AS startCode, end_code AS endCode,
    block_double_booking AS blockDoubleBooking, active, version FROM appointment_rules ORDER BY name, id`);
  const duplicate = db.prepare('SELECT 1 FROM appointment_rules WHERE name = ? AND id <> ?');
  const insert = db.prepare(`INSERT INTO appointment_rules (id, name, start_code, end_code, block_double_booking, active)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const update = db.prepare(`UPDATE appointment_rules SET name = ?, start_code = ?, end_code = ?,
    block_double_booking = ?, active = ?, version = version + 1 WHERE id = ? AND version = ?`);
  const conflict = db.prepare(`
    SELECT rule.name FROM appointment_rules AS rule
    WHERE rule.active = 1 AND rule.block_double_booking = 1
      AND EXISTS (
        SELECT 1 FROM pending_treatment_plan_lines AS line
        WHERE line.plan_id = COALESCE($planId, (SELECT plan_id FROM appointment_treatment_plans WHERE appointment_id = $id))
          AND line.code BETWEEN rule.start_code AND rule.end_code
      )
      AND EXISTS (
        SELECT 1 FROM appointments AS visit
        JOIN appointment_treatment_plans AS link ON link.appointment_id = visit.id
        JOIN pending_treatment_plan_lines AS line ON line.plan_id = link.plan_id
        WHERE visit.id <> $id AND visit.status = 'scheduled' AND visit.completed_at IS NULL
          AND visit.start_minute < $end AND visit.start_minute + length(visit.pattern) * 5 > $start
          AND (visit.provider_id IN ($provider, $hygienist) OR visit.hygienist_id IN ($provider, $hygienist))
          AND line.code BETWEEN rule.start_code AND rule.end_code
      )
    ORDER BY rule.name, rule.id LIMIT 1
  `);

  function list() {
    return rows.all().map(row => ({ ...row, active: Boolean(row.active), blockDoubleBooking: Boolean(row.blockDoubleBooking) }));
  }

  function save(body) {
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > 60 || /\p{Cc}/u.test(name)) {
      throw new TypeError('Nome: da 1 a 60 caratteri senza caratteri di controllo.');
    }
    const startCode = normalizeCode(body.startCode);
    const endCode = normalizeCode(body.endCode) || startCode;
    if (!codePattern.test(startCode) || !codePattern.test(endCode) || endCode < startCode
      || (body.endCode != null && typeof body.endCode !== 'string')) {
      throw new TypeError('Intervallo di codici di prestazione non valido.');
    }
    const { id, version, blockDoubleBooking, active = true } = body;
    if (typeof blockDoubleBooking !== 'boolean' || typeof active !== 'boolean'
      || (id !== undefined && (typeof id !== 'string' || !Number.isSafeInteger(version) || version < 1))) {
      throw new TypeError('Regola di prenotazione non valida.');
    }
    write(() => {
      if (duplicate.get(name, id ?? '')) throw new TreatmentWorkflowError(409, 'Esiste già una regola di prenotazione con questo nome.');
      const values = [name, startCode, endCode, Number(blockDoubleBooking), Number(active)];
      if (id === undefined) insert.run(randomUUID(), ...values);
      else if (!update.run(...values, id, version).changes) {
        throw new TreatmentWorkflowError(409, 'La regola di prenotazione è cambiata. Aggiorna la tabella e riprova.');
      }
    });
  }

  function check(visit, planId = null) {
    const { id = '', providerId = null, hygienistId = null, startMinute } = visit;
    if ((!id && !planId) || (!providerId && !hygienistId)) return;
    const rule = conflict.get({ id, planId, provider: providerId, hygienist: hygienistId,
      start: startMinute, end: appointmentEnd(visit) });
    if (rule) throw new TreatmentWorkflowError(409, 'Doppia prenotazione bloccata dalla regola «' + rule.name + '».');
  }

  return { list, save, check };
}
