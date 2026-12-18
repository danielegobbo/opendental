import { PatientError } from './registry.mjs';

// Campi della sintesi del paziente (DisplayFields del modulo Family): chiave e ordine predefinito.
// Gli stati (unita, deceduto, archiviato, inattivo) compaiono sempre e non sono configurabili.
export const summaryFields = [
  'patientNumber', 'reference', 'middleName', 'preferredName', 'title', 'salutation', 'birthDate', 'sex', 'preferredPronoun',
  'phone', 'phoneHome', 'phoneWork', 'email', 'additionalEmails', 'address', 'addressNote', 'firstVisit', 'arriveEarlyMinutes',
  'billingTypeId', 'primaryProviderId', 'secondaryProviderId', 'preferredLanguage', 'preferredContactChannel',
  'preferredConfirmationChannel', 'preferredRecallChannel', 'referralSource', 'feeScheduleId', 'consents', 'guardians',
  'patientClassId', 'creditTypeId', 'siteId', 'schedulingRestricted', 'messageOptOuts',
];

// Tabelle di sola anagrafica: si eliminano con la scheda. Ogni altra riga collegata al paziente blocca l'eliminazione.
const registrationTables = new Set(['patient_registration', 'patient_registration_events', 'patient_photos', 'patient_field_values']);
const quoted = name => '"' + name.replaceAll('"', '""') + '"';
const isDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && new Date(value + 'T00:00:00Z').toISOString().startsWith(value);

// Va collegato dopo tutti i moduli: legge dallo schema le tabelle che citano un paziente.
export function attachPatientTools(db, { write, registry, zonedMinute, timeZone }) {
  db.exec(`CREATE TABLE IF NOT EXISTS patient_summary_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      fields TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;`);
  const readSettings = db.prepare('SELECT fields, version FROM patient_summary_settings WHERE id = 1');
  const insertSettings = db.prepare('INSERT INTO patient_summary_settings (id, fields, version) VALUES (1, ?, 2)');
  const updateSettings = db.prepare('UPDATE patient_summary_settings SET fields = ?, version = version + 1 WHERE id = 1 AND version = ?');

  function summary() {
    const row = readSettings.get();
    if (!row) return { fields: [...summaryFields], available: [...summaryFields], version: 1 };
    // Campi aggiunti in versioni successive non ancora scelti: restano fuori finché non si selezionano.
    const fields = JSON.parse(row.fields).filter(key => summaryFields.includes(key));
    return { fields, available: [...summaryFields], version: row.version };
  }

  // Colonne che citano patients(id), con o senza chiave esterna dichiarata (gli appuntamenti la aggiungono per migrazione).
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  const references = [];
  for (const { name } of tables) {
    if (registrationTables.has(name) || name === 'patients') continue;
    const columns = new Set(db.prepare(`PRAGMA foreign_key_list(${quoted(name)})`).all()
      .filter(key => key.table === 'patients').map(key => key.from));
    if (name === 'appointments') columns.add('patient_id');
    for (const column of columns) {
      references.push({ table: name, column, count: db.prepare(`SELECT count(*) AS total FROM ${quoted(name)} WHERE ${quoted(column)} = ?`) });
    }
  }
  const duplicatesOf = db.prepare('SELECT count(*) AS total FROM patient_registration WHERE duplicate_of = ?');
  const deleteRegistration = [...registrationTables].filter(name => tables.some(table => table.name === name))
    .map(name => db.prepare(`DELETE FROM ${quoted(name)} WHERE patient_id = ?`));
  const deletePatient = db.prepare('DELETE FROM patients WHERE id = ?');

  function blockers(id) {
    const found = [];
    for (const { table, column, count } of references) {
      const total = count.get(id).total;
      if (total) found.push({ table, column, count: total });
    }
    const duplicates = duplicatesOf.get(id).total;
    if (duplicates) found.push({ table: 'patient_registration', column: 'duplicate_of', count: duplicates });
    return found;
  }

  // Pazienti attivi senza visite (appuntamenti prenotati o completati) né prestazioni dalla data indicata,
  // esclusi quelli registrati dopo quella data.
  const hasProcedures = tables.some(table => table.name === 'clinical_procedures');
  const candidates = db.prepare(`
    SELECT p.id, p.first_name AS firstName, p.last_name AS lastName,
      (SELECT MAX(a.start_minute) FROM appointments a WHERE a.patient_id = p.id
        AND (a.status = 'scheduled' OR a.completed_at IS NOT NULL)) AS lastVisitMinute
    FROM patients p LEFT JOIN patient_registration r ON r.patient_id = p.id
    WHERE r.archived_at IS NULL AND COALESCE(r.inactive, 0) = 0 AND r.merged_at IS NULL AND COALESCE(r.deceased_on, '') = ''
      AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.patient_id = p.id AND a.start_minute >= $since
        AND (a.status = 'scheduled' OR a.completed_at IS NOT NULL))
      ${hasProcedures ? 'AND NOT EXISTS (SELECT 1 FROM clinical_procedures c WHERE c.patient_id = p.id AND c.date >= $date)' : ''}
      AND NOT EXISTS (SELECT 1 FROM patient_registration_events e WHERE e.patient_id = p.id AND e.action LIKE 'created%'
        AND e.occurred_at >= $sinceIso)
    ORDER BY p.last_name, p.first_name, p.id
    LIMIT 1000`);

  function statusCandidates(since) {
    if (!isDate(since)) throw new TypeError('Inserisci la data da cui cercare le visite.');
    const sinceMinute = zonedMinute(since, 0, timeZone());
    return candidates.all({ $since: sinceMinute, ...(hasProcedures && { $date: since }), $sinceIso: new Date(sinceMinute * 60_000).toISOString() })
      .map(({ lastVisitMinute, ...row }) => ({ ...row, ...(lastVisitMinute !== null && { lastVisitMinute }) }));
  }

  return {
    summary,
    saveSummary(body) {
      if (!body || typeof body !== 'object' || !Array.isArray(body.fields)) throw new TypeError('Scegli i campi della sintesi.');
      if (!Number.isSafeInteger(body.version)) throw new TypeError('Versione delle impostazioni mancante.');
      const fields = [...new Set(body.fields)];
      if (fields.length !== body.fields.length || fields.some(key => !summaryFields.includes(key))) {
        throw new TypeError('Campo della sintesi non valido.');
      }
      return write(() => {
        const row = readSettings.get();
        if ((row?.version ?? 1) !== body.version) return 'stale';
        if (row) updateSettings.run(JSON.stringify(fields), body.version);
        else insertSettings.run(JSON.stringify(fields));
        return 'updated';
      });
    },
    blockers,
    // Eliminazione definitiva di una scheda senza dati collegati: resta la voce dell'audit.
    remove(id, version) {
      return write(() => {
        const patient = registry.get(id);
        if (!patient) throw new PatientError(404, 'Paziente non trovato.');
        if (patient.version !== version) throw new PatientError(409, 'La scheda è cambiata. Ricarica e riprova.');
        const found = blockers(id);
        if (found.length) throw Object.assign(new PatientError(409, 'La scheda ha dati collegati: archiviala invece di eliminarla.'), { details: { blockers: found } });
        for (const statement of deleteRegistration) statement.run(id);
        deletePatient.run(id);
        return { id, firstName: patient.firstName, lastName: patient.lastName };
      });
    },
    statusCandidates,
    // Ogni scheda cambia stato in una propria transazione: quelle cambiate o non più idonee restano escluse.
    applyStatus({ since, status, ids }, actor) {
      if (!['inactive', 'archived'].includes(status)) throw new TypeError('Scegli lo stato da assegnare: inattivo o archiviato.');
      if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || ids.some(id => typeof id !== 'string')) {
        throw new TypeError('Seleziona i pazienti a cui cambiare stato.');
      }
      const eligible = new Map(statusCandidates(since).map(row => [row.id, row]));
      const changed = [];
      const skipped = [];
      for (const id of new Set(ids)) {
        const row = eligible.get(id);
        const version = row && registry.get(id)?.version;
        if (!row || !version) {
          skipped.push({ id, reason: 'Non più idoneo.' });
          continue;
        }
        try {
          registry.setStatus(id, version, status, actor);
          changed.push(id);
        } catch (error) {
          if (!(error instanceof PatientError)) throw error;
          skipped.push({ id, name: row.firstName + ' ' + row.lastName, reason: error.message });
        }
      }
      return { changed, skipped };
    },
  };
}
