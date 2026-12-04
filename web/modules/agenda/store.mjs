import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { attachAuditStore } from '../auth/audit.mjs';
import { attachReportStore } from '../reports/store.mjs';
import { attachExchangeStore } from '../exchange/store.mjs';
import { attachInsuranceStore } from '../insurance/store.mjs';
import { attachRecallStore } from '../recalls/store.mjs';
import { attachDocumentStore } from '../documents/store.mjs';
import { attachAccountStore } from '../account/store.mjs';
import { attachTreatmentStore } from '../treatment/store.mjs';
import { attachClinicalStore } from '../clinical/store.mjs';
import { attachPatientStore } from '../patients/store.mjs';
import { placementConflicts } from './placement.mjs';

export function createAgendaStore(filename = ':memory:') {
  const db = new DatabaseSync(filename);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS appointments (
      id TEXT PRIMARY KEY NOT NULL,
      patient_name TEXT NOT NULL,
      operatory_id TEXT NOT NULL,
      start_minute INTEGER NOT NULL,
      pattern TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('scheduled', 'broken')),
      version INTEGER NOT NULL CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS appointments_placement
      ON appointments (operatory_id, status, start_minute);
  `);

  const patients = attachPatientStore(db);
  const clinical = attachClinicalStore(db);
  const treatment = attachTreatmentStore(db);
  const account = attachAccountStore(db);
  const documents = attachDocumentStore(db);
  const recalls = attachRecallStore(db);
  const insurance = attachInsuranceStore(db);
  write(() => {
    const columns = db.prepare('PRAGMA table_info(appointments)').all();
    if (!columns.some(column => column.name === 'patient_id')) {
      db.exec('ALTER TABLE appointments ADD COLUMN patient_id TEXT REFERENCES patients(id)');
    }
    db.exec('CREATE INDEX IF NOT EXISTS appointments_patient ON appointments(patient_id, start_minute)');
  });

  const reports = attachReportStore(db);
  const exchange = attachExchangeStore(db);
  const audit = attachAuditStore(db);

  const columns = `id, patient_id AS patientId, patient_name AS patientName, operatory_id AS operatoryId,
    start_minute AS startMinute, pattern, status, version`;
  const byId = db.prepare(`SELECT ${columns} FROM appointments WHERE id = ?`);
  const byInterval = db.prepare(`
    SELECT ${columns} FROM appointments
    WHERE start_minute < ? AND start_minute + length(pattern) * 5 > ?
    ORDER BY start_minute, operatory_id, id
  `);
  const byPatient = db.prepare(`
    SELECT ${columns} FROM appointments WHERE patient_id = ?
    ORDER BY start_minute DESC, id
  `);
  const scheduledForOperatory = db.prepare(`
    SELECT ${columns} FROM appointments
    WHERE operatory_id = ? AND status = 'scheduled' AND start_minute < ? + length(?) * 5
    ORDER BY start_minute, id
  `);
  const insert = db.prepare(`
    INSERT INTO appointments (id, patient_id, patient_name, operatory_id, start_minute, pattern, status, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1)
  `);
  const update = db.prepare(`
    UPDATE appointments
    SET patient_id = ?, patient_name = ?, operatory_id = ?, start_minute = ?, pattern = ?, status = ?, version = version + 1
    WHERE id = ?
  `);
  const deleteById = db.prepare('DELETE FROM appointments WHERE id = ?');

  // Acquire the write lock before reading versions or checking reservations.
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

  function list(startMinute, endMinute) {
    return byInterval.all(endMinute, startMinute).map(row => ({ ...row }));
  }

  function save(candidate, { allowOverlap = false } = {}) {
    const { id, version } = candidate;
    return write(() => {
      let proposed = candidate;
      if (id !== undefined) {
        const existing = byId.get(id);
        if (!existing) return { missing: true };
        if (existing.version !== version) return { stale: true };
        if (existing.status === 'broken') return { broken: true };
        proposed = { ...existing, ...candidate };
      }

      const { patientId = null, patientName, operatoryId, startMinute, pattern, status } = proposed;
      if (status === 'scheduled') {
        const conflicts = placementConflicts(proposed, {
          reservations: allowOverlap ? [] : scheduledForOperatory.all(operatoryId, startMinute, pattern),
          blockouts: [],
          allowOverlap,
        });
        if (conflicts.length > 0) return { conflicts };
      }

      const appointmentId = id ?? randomUUID();
      if (id === undefined) {
        insert.run(appointmentId, patientId, patientName, operatoryId, startMinute, pattern, status);
      } else {
        update.run(patientId, patientName, operatoryId, startMinute, pattern, status, id);
      }
      return {
        appointment: {
          id: appointmentId, patientId, patientName, operatoryId, startMinute, pattern, status,
          version: id === undefined ? 1 : version + 1,
        },
      };
    });
  }

  function remove(id, version) {
    return write(() => {
      const existing = byId.get(id);
      if (!existing) return { missing: true };
      if (existing.version !== version) return { stale: true };
      deleteById.run(id);
      return { removed: true };
    });
  }

  return { patients, clinical, treatment, account, documents, recalls, insurance, reports, exchange, audit, list, listByPatient: id => byPatient.all(id), save, remove, close: () => db.close() };
}
