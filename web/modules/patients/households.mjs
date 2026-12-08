import { randomUUID } from 'node:crypto';
import { PatientError } from './registry.mjs';

export function attachPatientHouseholds(db, { write, registry }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS patient_households (
      id TEXT PRIMARY KEY NOT NULL,
      contact_id TEXT NOT NULL REFERENCES patients(id),
      version INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE TABLE IF NOT EXISTS patient_household_members (
      patient_id TEXT PRIMARY KEY NOT NULL REFERENCES patients(id),
      household_id TEXT NOT NULL REFERENCES patient_households(id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_household_member_group ON patient_household_members(household_id);
  `);
  const membership = db.prepare(`SELECT h.id, h.contact_id AS contactId, h.version FROM patient_households h
    JOIN patient_household_members m ON m.household_id = h.id WHERE m.patient_id = ?`);
  const members = db.prepare(`SELECT p.id, p.first_name AS firstName, p.last_name AS lastName,
    p.birth_date AS birthDate, r.archived_at AS archivedAt
    FROM patient_household_members m JOIN patients p ON p.id = m.patient_id
    LEFT JOIN patient_registration r ON r.patient_id = p.id WHERE m.household_id = ?
    ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE, p.id`);
  const create = db.prepare('INSERT INTO patient_households (id, contact_id) VALUES (?, ?)');
  const join = db.prepare('INSERT INTO patient_household_members (patient_id, household_id) VALUES (?, ?)');
  const leave = db.prepare('DELETE FROM patient_household_members WHERE patient_id = ?');
  const dissolve = db.prepare('DELETE FROM patient_households WHERE id = ?');
  const touch = db.prepare('UPDATE patient_households SET version = version + 1 WHERE id = ?');
  const setContact = db.prepare('UPDATE patient_households SET contact_id = ?, version = version + 1 WHERE id = ?');

  function get(patientId) {
    const household = membership.get(patientId);
    return household ? { ...household, members: members.all(household.id) } : null;
  }

  function requireActive(id) {
    const patient = registry.get(id);
    if (!patient || patient.archivedAt) throw new PatientError(400, 'Seleziona un paziente attivo.');
  }

  return {
    get,
    isContact(patientId) {
      return membership.get(patientId)?.contactId === patientId;
    },
    create(patientId, actor) {
      return write(() => {
        requireActive(patientId);
        if (membership.get(patientId)) throw new PatientError(409, 'Il paziente appartiene già a un nucleo familiare.');
        const id = randomUUID();
        create.run(id, patientId);
        join.run(patientId, id);
        registry.event(patientId, 'household-created', [], actor);
        return get(patientId);
      });
    },
    change(patientId, { action, version, memberId }, actor) {
      return write(() => {
        const household = get(patientId);
        if (!household) throw new PatientError(404, 'Nucleo familiare non trovato.');
        if (household.version !== version) throw new PatientError(409, 'Il nucleo familiare è cambiato. Ricarica e riprova.');
        if (action === 'add') {
          requireActive(memberId);
          if (membership.get(memberId)) throw new PatientError(409, 'Il paziente appartiene già a un nucleo familiare.');
          join.run(memberId, household.id);
          touch.run(household.id);
          registry.event(memberId, 'household-joined', [], actor);
        } else {
          if (!household.members.some(member => member.id === memberId)) {
            throw new PatientError(404, 'Il paziente non appartiene a questo nucleo familiare.');
          }
          if (action === 'contact') {
            requireActive(memberId);
            if (memberId === household.contactId) return household;
            setContact.run(memberId, household.id);
            registry.event(household.contactId, 'household-contact-changed', [], actor);
            registry.event(memberId, 'household-contact-changed', [], actor);
          } else if (action === 'remove') {
            if (household.contactId === memberId && household.members.length > 1) {
              throw new PatientError(409, 'Assegna un altro referente prima di rimuovere questa persona.');
            }
            leave.run(memberId);
            if (household.members.length === 1) dissolve.run(household.id);
            else touch.run(household.id);
            registry.event(memberId, 'household-left', [], actor);
          } else {
            throw new PatientError(400, 'Scegli un’azione e un membro del nucleo validi.');
          }
        }
        if (memberId !== patientId && action !== 'contact') registry.event(patientId, 'household-updated', [], actor);
        return get(patientId);
      });
    },
  };
}
