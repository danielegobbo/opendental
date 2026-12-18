import { randomUUID } from 'node:crypto';
import { PatientError } from './registry.mjs';

const kinds = ['family', 'guardian', 'emergency'];
// Grado di parentela o ruolo (GuardianRelationship del desktop), facoltativo.
export const relationshipDegrees = ['', 'father', 'mother', 'stepfather', 'stepmother', 'grandfather', 'grandmother', 'grandparent',
  'parent', 'guardian', 'caregiver', 'sitter', 'sibling', 'child', 'spouse', 'other'];

export function attachPatientRelationships(db, { write, registry, definitions }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS patient_relationships (
      id TEXT PRIMARY KEY NOT NULL,
      source_id TEXT NOT NULL REFERENCES patients(id),
      related_id TEXT REFERENCES patients(id),
      kind TEXT NOT NULL CHECK (kind IN ('family','guardian','emergency')),
      name TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      CHECK (related_id IS NULL OR source_id <> related_id),
      CHECK ((related_id IS NULL AND name <> '') OR (related_id IS NOT NULL AND name = '' AND phone = '' AND email = '')),
      UNIQUE(source_id, related_id, kind)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_relationships_related ON patient_relationships(related_id);
  `);
  if (!db.prepare('PRAGMA table_info(patient_relationships)').all().some(column => column.name === 'degree')) {
    db.exec("ALTER TABLE patient_relationships ADD COLUMN degree TEXT NOT NULL DEFAULT ''");
  }
  const all = db.prepare(`
    SELECT r.id, r.kind, r.version, r.degree,
      CASE WHEN r.source_id = ? THEN r.related_id ELSE r.source_id END AS patientId,
      CASE WHEN r.source_id = ? THEN 'outgoing' ELSE 'incoming' END AS direction,
      COALESCE(p.first_name || ' ' || p.last_name, r.name) AS name,
      COALESCE(p.phone, r.phone) AS phone, COALESCE(pr.email, r.email) AS email,
      pr.archived_at AS archivedAt
    FROM patient_relationships r
    LEFT JOIN patients p ON p.id = CASE WHEN r.source_id = ? THEN r.related_id ELSE r.source_id END
    LEFT JOIN patient_registration pr ON pr.patient_id = p.id
    WHERE r.source_id = ? OR r.related_id = ?
    ORDER BY r.kind, name, r.id
  `);
  const byId = db.prepare(`SELECT source_id AS sourceId, related_id AS relatedId, kind, version
    FROM patient_relationships WHERE id = ? AND (source_id = ? OR related_id = ?)`);
  const insert = db.prepare(`INSERT INTO patient_relationships (id, source_id, related_id, kind, name, phone, email, degree)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source_id, related_id, kind) DO NOTHING`);
  const edit = db.prepare(`UPDATE patient_relationships SET kind = ?, name = ?, phone = ?, email = ?, degree = ?, version = version + 1 WHERE id = ?`);
  const editDegree = db.prepare('UPDATE patient_relationships SET degree = ?, version = version + 1 WHERE id = ?');
  const guardianLink = db.prepare(`SELECT id, degree FROM patient_relationships WHERE source_id = ? AND related_id = ? AND kind = 'guardian'`);
  const remove = db.prepare('DELETE FROM patient_relationships WHERE id = ?');
  const contactDuplicate = db.prepare(`SELECT id FROM patient_relationships
    WHERE source_id = ? AND related_id IS NULL AND kind = ? AND registry_fold(name) = registry_fold(?) AND id <> ?`);
  const guardianCycle = db.prepare(`
    WITH RECURSIVE guardians(id) AS (
      SELECT ?
      UNION
      SELECT r.related_id FROM patient_relationships r JOIN guardians g ON g.id = r.source_id
      WHERE r.kind = 'guardian' AND r.related_id IS NOT NULL
    ) SELECT id FROM guardians WHERE id = ?
  `);

  // Gradi in Definizioni: voci attive, predefinite o aggiunte dallo studio; senza Definizioni, i gradi predefiniti.
  function readDegree(value, current = null) {
    const degree = value ?? '';
    const valid = degree === '' || degree === current
      || (definitions ? definitions.isActive('relationship-degree', degree) : relationshipDegrees.includes(degree));
    if (typeof degree !== 'string' || !valid) throw new PatientError(400, 'Scegli un grado di parentela valido.');
    return degree;
  }

  function list(id) {
    return all.all(id, id, id, id, id);
  }

  function value(input, max) {
    if (typeof input !== 'string' || input.trim().length > max || /\p{Cc}/u.test(input)) {
      throw new PatientError(400, 'Controlla i dati del contatto.');
    }
    return input.trim();
  }

  function contact(sourceId, body, excluded = '') {
    const name = value(body.name ?? '', 120);
    const phone = value(body.phone ?? '', 40);
    const email = value(body.email ?? '', 160);
    if (!name || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email))) {
      throw new PatientError(400, 'Controlla i dati del contatto.');
    }
    if (contactDuplicate.get(sourceId, body.kind, name, excluded)) throw new PatientError(409, 'Il collegamento esiste già.');
    return { name, phone, email };
  }

  function record(sourceId, relatedId, event, actor) {
    registry.event(sourceId, event, [], actor);
    if (relatedId) registry.event(relatedId, event, [], actor);
  }

  function find(patientId, id, version) {
    const item = byId.get(id, patientId, patientId);
    if (!item) throw new PatientError(404, 'Collegamento non trovato.');
    if (item.version !== version) throw new PatientError(409, 'Il collegamento è cambiato. Ricarica e riprova.');
    return item;
  }

  return {
    list,
    add(patientId, body, actor) {
      return write(() => {
        const { kind, relatedId = null } = body;
        if (!kinds.includes(kind)) throw new PatientError(400, 'Seleziona un tipo di collegamento valido.');
        if (!registry.get(patientId)) throw new PatientError(404, 'Paziente non trovato.');
        let source = patientId;
        let target = relatedId;
        let details = { name: '', phone: '', email: '' };
        if (target === null) details = contact(source, body);
        else {
          if (typeof target !== 'string' || target === source || !registry.get(target)) {
            throw new PatientError(400, 'Seleziona un altro paziente.');
          }
          if (kind === 'guardian' && guardianCycle.get(target, source)) {
            throw new PatientError(409, 'Questo collegamento creerebbe un ciclo di tutela.');
          }
          if (kind === 'family' && source > target) [source, target] = [target, source];
        }
        const id = randomUUID();
        if (!insert.run(id, source, target, kind, details.name, details.phone, details.email, readDegree(body.degree)).changes) {
          throw new PatientError(409, 'Il collegamento esiste già.');
        }
        record(source, target, 'relationship-added', actor);
        return list(patientId).find(item => item.id === id);
      });
    },
    update(patientId, id, version, body, actor) {
      return write(() => {
        const current = find(patientId, id, version);
        const degree = readDegree(body.degree, current.degree ?? null);
        // Con un paziente collegato si cambia solo il grado: i recapiti si modificano nella sua scheda.
        if (current.relatedId) {
          if (body.kind !== undefined && body.kind !== current.kind) throw new PatientError(400, 'Modifica i recapiti nella scheda della persona collegata.');
          editDegree.run(degree, id);
          record(patientId, null, 'relationship-updated', actor);
          return list(patientId).find(item => item.id === id);
        }
        if (!kinds.includes(body.kind)) throw new PatientError(400, 'Seleziona un tipo di collegamento valido.');
        const { name, phone, email } = contact(patientId, body, id);
        edit.run(body.kind, name, phone, email, degree, id);
        record(patientId, null, 'relationship-updated', actor);
        return list(patientId).find(item => item.id === id);
      });
    },
    // Tutore predefinito del nucleo: crea il collegamento o ne aggiorna il grado; null se era già così.
    setGuardianWithin(childId, guardianId, degree, actor) {
      return write(() => {
        if (childId === guardianId) return null;
        const existing = guardianLink.get(childId, guardianId);
        if (existing) {
          if (existing.degree === degree) return null;
          editDegree.run(readDegree(degree), existing.id);
          record(childId, null, 'relationship-updated', actor);
          return existing.id;
        }
        if (guardianCycle.get(guardianId, childId)) return null;
        const id = randomUUID();
        insert.run(id, childId, guardianId, 'guardian', '', '', '', readDegree(degree));
        record(childId, guardianId, 'relationship-added', actor);
        return id;
      });
    },
    // Tutori del paziente con il grado, per la sintesi della scheda e la finestra dell'appuntamento.
    guardiansOf(patientId) {
      return list(patientId).filter(item => item.kind === 'guardian' && item.direction === 'outgoing')
        .map(({ patientId: id, name, degree }) => ({ id, name, degree }));
    },
    remove(patientId, id, version, actor) {
      return write(() => {
        const current = find(patientId, id, version);
        remove.run(id);
        record(current.sourceId, current.relatedId, 'relationship-removed', actor);
      });
    },
  };
}
