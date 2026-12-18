import { PatientError } from './registry.mjs';

// Campi anagrafici copiati dal paziente principale al clone (Patients.SynchClonesWithPatient del desktop).
// Restano propri del clone l'operatore primario e secondario, il listino e le note.
export const cloneSyncFields = ['middleName', 'preferredName', 'title', 'salutation', 'birthDate', 'sex', 'preferredPronoun',
  'phone', 'phoneHome', 'phoneWork', 'email', 'address', 'address2', 'city', 'province', 'postalCode', 'country',
  'addressNote', 'billingTypeId', 'preferredLanguage'];

// Il clone riporta nome e cognome in maiuscolo, come nel desktop, per distinguerlo dalla scheda principale nelle ricerche.
function cloneNames(master) {
  return { firstName: master.firstName.toLocaleUpperCase('it-IT'), lastName: master.lastName.toLocaleUpperCase('it-IT') };
}

// Cloni del paziente (Add Clone, Sync, Break): una scheda copia, di solito per un altro operatore primario,
// collegata alla principale. Un clone non può avere cloni né essere a sua volta principale.
export function attachPatientClones(db, { write, registry }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS patient_clones (
      clone_id TEXT PRIMARY KEY NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      master_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      actor TEXT NOT NULL,
      CHECK (clone_id <> master_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_clones_master ON patient_clones(master_id);
  `);
  const masterOf = db.prepare('SELECT master_id AS masterId FROM patient_clones WHERE clone_id = ?');
  const clonesOf = db.prepare('SELECT clone_id AS cloneId, created_at AS createdAt FROM patient_clones WHERE master_id = ? ORDER BY created_at, clone_id');
  const link = db.prepare('INSERT INTO patient_clones (clone_id, master_id, created_at, actor) VALUES (?, ?, ?, ?)');
  const unlink = db.prepare('DELETE FROM patient_clones WHERE clone_id = ?');

  const brief = patient => patient && {
    id: patient.id, firstName: patient.firstName, lastName: patient.lastName, birthDate: patient.birthDate,
    primaryProviderId: patient.primaryProviderId ?? '', archived: Boolean(patient.archivedAt), version: patient.version,
  };
  function requirePatient(id) {
    const patient = registry.get(id);
    if (!patient) throw new PatientError(404, 'Paziente non trovato.');
    return patient;
  }
  // Scheda principale del gruppo: la scheda stessa se non è un clone.
  function masterId(id) {
    return masterOf.get(id)?.masterId ?? id;
  }

  function list(patientId) {
    requirePatient(patientId);
    const ownMaster = masterOf.get(patientId)?.masterId ?? null;
    const master = requirePatient(ownMaster ?? patientId);
    return {
      isClone: ownMaster !== null,
      master: brief(master),
      clones: clonesOf.all(master.id).map(({ cloneId, createdAt }) => ({ ...brief(registry.get(cloneId)), createdAt })),
    };
  }

  function syncedFields(master, clone) {
    const values = { ...cloneNames(master) };
    for (const field of cloneSyncFields) values[field] = master[field] ?? '';
    return Object.fromEntries(Object.entries(values).filter(([field, value]) => (clone[field] ?? '') !== value));
  }

  // Il clone è un duplicato voluto: le schede simili già note vengono accettate senza chiedere conferma.
  function accepting(save, known) {
    try {
      return save(known);
    } catch (error) {
      const duplicates = error instanceof PatientError && error.details?.duplicates;
      if (!duplicates) throw error;
      return save([...known, ...duplicates.map(patient => patient.id)]);
    }
  }

  return {
    list,
    masterId,
    isLinked: id => Boolean(masterOf.get(id) || clonesOf.all(id).length),
    create(patientId, { primaryProviderId = '' } = {}, actor) {
      return write(() => {
        const master = requirePatient(patientId);
        if (masterOf.get(patientId)) throw new PatientError(409, 'La scheda è un clone: crea il clone dalla scheda principale.');
        if (master.archivedAt || master.mergedAt) throw new PatientError(409, 'La scheda principale deve essere attiva.');
        if (typeof primaryProviderId !== 'string') throw new TypeError('Scegli un operatore primario valido.');
        const body = { ...cloneNames(master), primaryProviderId };
        for (const field of cloneSyncFields) if (master[field] !== undefined && master[field] !== null) body[field] = master[field];
        const clone = accepting(duplicateIds => registry.register({ ...body, duplicateIds }, actor), [master.id]);
        link.run(clone.id, master.id, new Date().toISOString(), actor?.name ?? 'Demo locale');
        registry.event(master.id, 'clone-created', [], actor);
        registry.event(clone.id, 'clone-linked', [], actor);
        return { clone: brief(registry.get(clone.id)), ...list(master.id) };
      });
    },
    // Sincronizza: copia nei cloni (o nel solo clone indicato) i dati anagrafici della scheda principale.
    sync(patientId, actor) {
      return write(() => {
        requirePatient(patientId);
        const master = requirePatient(masterId(patientId));
        const targets = masterOf.get(patientId) ? [patientId] : clonesOf.all(master.id).map(row => row.cloneId);
        if (!targets.length) throw new PatientError(404, 'Il paziente non ha cloni da sincronizzare.');
        const updated = [];
        for (const id of targets) {
          const clone = registry.get(id);
          if (clone.archivedAt) continue;
          const changes = syncedFields(master, clone);
          if (!Object.keys(changes).length) continue;
          accepting(duplicateIds => registry.update(id, clone.version, { ...changes, duplicateIds }, actor), [master.id, ...targets]);
          updated.push(id);
        }
        return { updated, ...list(master.id) };
      });
    },
    // Interrompi: il clone resta una scheda indipendente.
    break(patientId, cloneId, actor) {
      return write(() => {
        requirePatient(patientId);
        const id = cloneId ?? patientId;
        const master = masterOf.get(id)?.masterId;
        if (!master || (id !== patientId && master !== patientId)) throw new PatientError(404, 'Collegamento clone non trovato.');
        unlink.run(id);
        registry.event(master, 'clone-unlinked', [], actor);
        registry.event(id, 'clone-unlinked', [], actor);
        return list(patientId === id ? master : patientId);
      });
    },
  };
}
