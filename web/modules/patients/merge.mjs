import { PatientError } from './registry.mjs';

// Tabelle con regole proprie: chiavi uniche sul paziente o dati da riconciliare con la scheda di destinazione.
const handled = new Set([
  'patient_registration', 'patient_registration_events', 'patient_photos', 'clinical_profiles', 'clinical_profile_revisions',
  'clinical_teeth', 'patient_household_members', 'patient_households', 'patient_household_history', 'patient_relationships',
  'patient_clones', 'patient_field_values',
]);
// Campi anagrafici (e il listino del paziente) copiati dalla scheda unita solo se vuoti nella destinazione.
const contactFields = ['phone', 'phoneHome', 'phoneWork', 'birthDate', 'sex', 'email', 'additionalEmail1', 'additionalEmail2',
  'additionalEmail3', 'middleName', 'preferredName', 'title', 'salutation', 'address', 'address2', 'city', 'province',
  'postalCode', 'country', 'addressNote', 'firstVisit', 'arriveEarlyMinutes', 'reference', 'referralSource', 'deceasedTime',
  'billingTypeId', 'primaryProviderId', 'secondaryProviderId', 'preferredPronoun', 'feeScheduleId'];
const quoted = name => '"' + name.replaceAll('"', '""') + '"';

// Colonne che referenziano patients(id), lette dallo schema: le tabelle aggiunte in futuro sono incluse.
function patientReferences(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
  const references = [];
  for (const { name } of tables) {
    if (handled.has(name)) continue;
    const columns = db.prepare(`PRAGMA foreign_key_list(${quoted(name)})`).all()
      .filter(key => key.table === 'patients' && key.to === 'id').map(key => key.from);
    if (!columns.length) continue;
    // Una chiave unica sul solo paziente impedirebbe lo spostamento: la tabella richiede una regola dedicata.
    const info = db.prepare(`PRAGMA table_info(${quoted(name)})`).all();
    const primary = info.filter(column => column.pk).map(column => column.name);
    const uniques = db.prepare(`PRAGMA index_list(${quoted(name)})`).all().filter(index => index.unique)
      .map(index => db.prepare(`PRAGMA index_info(${quoted(index.name)})`).all().map(column => column.name));
    const alone = new Set(uniques.filter(keys => keys.length === 1).flat());
    if (primary.length === 1) alone.add(primary[0]);
    for (const column of columns) {
      const blocking = uniques.some(keys => keys.includes(column) && !keys.some(key => key !== column && alone.has(key)));
      if (blocking) throw new Error('Unione dei pazienti: regola mancante per ' + name + '.' + column);
      references.push({ table: name, column });
    }
  }
  return references;
}

export function attachPatientMerge(db, { write, registry, clinical, households, careNotes }) {
  const references = patientReferences(db);
  const count = new Map(references.map(({ table, column }) => [table + '.' + column,
    db.prepare(`SELECT count(*) AS total FROM ${quoted(table)} WHERE ${quoted(column)} = ?`)]));
  const move = new Map(references.map(({ table, column }) => [table + '.' + column,
    db.prepare(`UPDATE ${quoted(table)} SET ${quoted(column)} = ? WHERE ${quoted(column)} = ?`)]));
  const hasTable = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  const renameVisits = hasTable('appointments') && db.prepare('UPDATE appointments SET patient_name = ? WHERE patient_id = ?');
  const revokeReminders = hasTable('agenda_reminders') && db.prepare(`DELETE FROM agenda_reminders WHERE appointment_id IN
    (SELECT id FROM appointments WHERE patient_id = ? AND status = 'scheduled' AND completed_at IS NULL)`);
  const teethMove = db.prepare(`UPDATE clinical_teeth SET patient_id = ? WHERE patient_id = ?
    AND tooth NOT IN (SELECT tooth FROM clinical_teeth WHERE patient_id = ?)`);
  const teethDrop = db.prepare('DELETE FROM clinical_teeth WHERE patient_id = ?');
  const teethCount = db.prepare('SELECT count(*) AS total FROM clinical_teeth WHERE patient_id = ?');
  const profileOf = db.prepare('SELECT medical_history AS medicalHistory, allergies, version FROM clinical_profiles WHERE patient_id = ?');
  const profileMove = db.prepare('UPDATE clinical_profiles SET patient_id = ? WHERE patient_id = ?');
  const revisionsMove = db.prepare('UPDATE clinical_profile_revisions SET patient_id = ? WHERE patient_id = ?');
  const pairDrop = db.prepare(`DELETE FROM patient_relationships WHERE (source_id = $a AND related_id = $b) OR (source_id = $b AND related_id = $a)`);
  const outgoingDrop = db.prepare(`DELETE FROM patient_relationships WHERE source_id = $from AND related_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM patient_relationships t WHERE t.source_id = $into AND t.related_id = patient_relationships.related_id
      AND t.kind = patient_relationships.kind)`);
  const incomingDrop = db.prepare(`DELETE FROM patient_relationships WHERE related_id = $from
    AND EXISTS (SELECT 1 FROM patient_relationships t WHERE t.related_id = $into AND t.source_id = patient_relationships.source_id
      AND t.kind = patient_relationships.kind)`);
  const freeTextDrop = db.prepare(`DELETE FROM patient_relationships WHERE source_id = $from AND related_id IS NULL
    AND EXISTS (SELECT 1 FROM patient_relationships t WHERE t.source_id = $into AND t.related_id IS NULL AND t.kind = patient_relationships.kind
      AND t.name = patient_relationships.name AND t.phone = patient_relationships.phone AND t.email = patient_relationships.email)`);
  const outgoingMove = db.prepare('UPDATE patient_relationships SET source_id = ?, version = version + 1 WHERE source_id = ?');
  const incomingMove = db.prepare('UPDATE patient_relationships SET related_id = ?, version = version + 1 WHERE related_id = ?');
  const relationshipCount = db.prepare('SELECT count(*) AS total FROM patient_relationships WHERE source_id = ? OR related_id = ?');
  const membership = db.prepare(`SELECT m.household_id AS householdId, h.contact_id AS contactId FROM patient_household_members m
    JOIN patient_households h ON h.id = m.household_id WHERE m.patient_id = ?`);
  const contactOf = db.prepare('SELECT id FROM patient_households WHERE contact_id = ?');
  const joinHousehold = db.prepare('UPDATE patient_household_members SET patient_id = ? WHERE patient_id = ?');
  const leaveHousehold = db.prepare('DELETE FROM patient_household_members WHERE patient_id = ?');
  const setContact = db.prepare('UPDATE patient_households SET contact_id = ?, version = version + 1 WHERE id = ?');
  const touchHousehold = db.prepare('UPDATE patient_households SET version = version + 1 WHERE id = ?');
  const duplicatesMove = db.prepare('UPDATE patient_registration SET duplicate_of = ? WHERE duplicate_of = ?');
  const ensureRegistration = db.prepare('INSERT OR IGNORE INTO patient_registration (patient_id) VALUES (?)');
  const closeSource = db.prepare(`UPDATE patient_registration SET archived_at = COALESCE(archived_at, ?), duplicate_of = ?,
    merged_at = ?, reference = '', reference_key = NULL, inactive = 0, version = version + 1 WHERE patient_id = ?`);
  const photoCount = db.prepare('SELECT count(*) AS total FROM patient_photos WHERE patient_id = ?');
  const photoMove = db.prepare('UPDATE patient_photos SET patient_id = ? WHERE patient_id = ?');
  const photoDrop = db.prepare('DELETE FROM patient_photos WHERE patient_id = ?');
  // Un solo piano sconto per giorno: periodi sovrapposti tra le due schede vanno risolti prima.
  const fieldValuesMove = hasTable('patient_field_values') && db.prepare(`INSERT INTO patient_field_values (patient_id, field_id, value, updated_at)
    SELECT ?, field_id, value, updated_at FROM patient_field_values WHERE patient_id = ? ON CONFLICT DO NOTHING`);
  const fieldValuesDrop = hasTable('patient_field_values') && db.prepare('DELETE FROM patient_field_values WHERE patient_id = ?');
  const cloneLink = hasTable('patient_clones') && db.prepare('SELECT 1 FROM patient_clones WHERE clone_id = ? OR master_id = ? LIMIT 1');
  const discountOverlap = hasTable('patient_discount_plans') && db.prepare(`SELECT 1 FROM patient_discount_plans a
    JOIN patient_discount_plans b ON b.patient_id = ? AND a.start_date <= COALESCE(b.end_date, '9999-12-31')
      AND COALESCE(a.end_date, '9999-12-31') >= b.start_date
    WHERE a.patient_id = ? LIMIT 1`);

  function load(sourceId, targetId) {
    if (sourceId === targetId) throw new PatientError(400, 'Scegli due schede diverse.');
    const source = registry.get(sourceId);
    const target = registry.get(targetId);
    if (!source || !target) throw new PatientError(404, 'Paziente non trovato.');
    if (source.mergedAt) throw new PatientError(409, 'La scheda è già stata unita a un’altra.');
    if (target.archivedAt) throw new PatientError(409, 'La scheda di destinazione deve essere attiva.');
    // Solo tra possibili duplicati o verso la scheda principale già collegata.
    const candidates = registry.duplicateCandidates(sourceId).map(patient => patient.id);
    if (source.duplicateOf !== targetId && !candidates.includes(targetId)) {
      throw new PatientError(409, 'Le due schede non risultano possibili duplicati: verifica nome, nascita e recapiti.');
    }
    return { source, target };
  }

  // Conflitti che richiedono un intervento prima dell'unione.
  function blockers(source, target) {
    const issues = [];
    const sourceHome = membership.get(source.id);
    const targetHome = membership.get(target.id);
    if (contactOf.get(source.id) && targetHome && targetHome.householdId !== sourceHome?.householdId) {
      issues.push('La scheda unita è referente di un nucleo diverso da quello della destinazione: sostituisci prima il referente.');
    }
    // Il garante esplicito segue la scheda: in un nucleo diverso da quello della destinazione resterebbe fuori dal proprio nucleo.
    if (targetHome && targetHome.householdId !== sourceHome?.householdId && households.isGuarantor(source.id)) {
      issues.push('La scheda unita è garante di un nucleo diverso da quello della destinazione: assegna prima un altro garante.');
    }
    const from = profileOf.get(source.id);
    const into = profileOf.get(target.id);
    if (from && into) {
      const merged = mergedProfile(from, into);
      if (merged.medicalHistory.length > 1500 || merged.allergies.length > 1000) {
        issues.push('Anamnesi e allergie unite superano la lunghezza massima: riassumi prima una delle due schede.');
      }
    }
    if (cloneLink && (cloneLink.get(source.id, source.id) || cloneLink.get(target.id, target.id))) {
      issues.push('Una delle due schede è collegata a un clone: interrompi prima il collegamento.');
    }
    if (discountOverlap && discountOverlap.get(target.id, source.id)) {
      issues.push('Le due schede hanno piani sconto nello stesso periodo: rimuovine uno prima dell’unione.');
    }
    return issues;
  }

  function mergedProfile(from, into) {
    const join = (a, b) => !b.trim() || a.includes(b.trim()) ? a : a.trim() ? a.trim() + '\n' + b.trim() : b.trim();
    return { medicalHistory: join(into.medicalHistory, from.medicalHistory), allergies: join(into.allergies, from.allergies) };
  }

  function counts(sourceId) {
    const moved = {};
    for (const { table, column } of references) {
      const { total } = count.get(table + '.' + column).get(sourceId);
      if (total) moved[table] = (moved[table] ?? 0) + total;
    }
    const teeth = teethCount.get(sourceId).total;
    if (teeth) moved.clinical_teeth = teeth;
    const relationships = relationshipCount.get(sourceId, sourceId).total;
    if (relationships) moved.patient_relationships = relationships;
    if (profileOf.get(sourceId)) moved.clinical_profiles = 1;
    if (membership.get(sourceId)) moved.patient_household_members = 1;
    if (photoCount.get(sourceId).total) moved.patient_photos = 1;
    return moved;
  }

  function filledFields(source, target) {
    const filled = contactFields.filter(field => !target[field] && source[field]);
    if (!target.hasPhoto && source.hasPhoto) filled.push('photo');
    return filled;
  }

  function preview(sourceId, targetId) {
    const { source, target } = load(sourceId, targetId);
    return { source, target, moved: counts(sourceId), filled: filledFields(source, target), blockers: blockers(source, target) };
  }

  function merge(sourceId, sourceVersion, targetId, targetVersion, actor) {
    return write(() => {
      const { source, target } = load(sourceId, targetId);
      if (source.version !== sourceVersion || target.version !== targetVersion) {
        throw new PatientError(409, 'Una delle schede è cambiata. Ricarica e riprova.', { code: 'stale-patient' });
      }
      const issues = blockers(source, target);
      if (issues.length) throw new PatientError(409, issues[0], { blockers: issues });
      const moved = counts(sourceId);
      // I richiami e le comunicazioni collegate cambiano paziente insieme: il controllo avviene alla conferma.
      db.exec('PRAGMA defer_foreign_keys = ON');
      if (revokeReminders) revokeReminders.run(sourceId);
      if (renameVisits) renameVisits.run(target.firstName + ' ' + target.lastName, sourceId);

      const from = profileOf.get(sourceId);
      const into = profileOf.get(targetId);
      if (from && !into) {
        profileMove.run(targetId, sourceId);
        revisionsMove.run(targetId, sourceId);
      } else if (from && into) {
        const merged = mergedProfile(from, into);
        if (merged.medicalHistory !== into.medicalHistory || merged.allergies !== into.allergies) {
          clinical.updateProfile(targetId, { ...merged, version: into.version }, actor);
        }
      }
      careNotes?.mergeWithin(sourceId, targetId, actor);
      teethMove.run(targetId, sourceId, targetId);
      teethDrop.run(sourceId);

      pairDrop.run({ a: sourceId, b: targetId });
      for (const statement of [outgoingDrop, incomingDrop, freeTextDrop]) statement.run({ from: sourceId, into: targetId });
      outgoingMove.run(targetId, sourceId);
      incomingMove.run(targetId, sourceId);

      const sourceHome = membership.get(sourceId);
      const targetHome = membership.get(targetId);
      if (sourceHome) {
        if (!targetHome) joinHousehold.run(targetId, sourceId);
        else leaveHousehold.run(sourceId);
        if (sourceHome.contactId === sourceId) setContact.run(targetId, sourceHome.householdId);
        else touchHousehold.run(sourceHome.householdId);
        households.recordMergeWithin(sourceId, targetId, sourceHome, targetHome, actor);
      }

      for (const { table, column } of references) move.get(table + '.' + column).run(targetId, sourceId);
      if (source.hasPhoto) {
        if (target.hasPhoto) photoDrop.run(sourceId);
        else photoMove.run(targetId, sourceId);
      }
      duplicatesMove.run(targetId, sourceId);
      // Campi aggiuntivi: i valori della scheda unita completano quelli vuoti della destinazione.
      if (fieldValuesMove) {
        fieldValuesMove.run(targetId, sourceId);
        fieldValuesDrop.run(sourceId);
      }

      // Recapiti mancanti nella destinazione, poi la scheda unita resta archiviata e collegata.
      const filled = filledFields(source, target);
      const now = new Date().toISOString();
      ensureRegistration.run(sourceId);
      closeSource.run(now, targetId, now, sourceId);
      if (filled.length) registry.fillWithin(targetId, Object.fromEntries(filled.map(field => [field, source[field]])));
      // Gli identificativi delle due schede restano nell'audit; lo storico dell'anagrafica elenca i campi completati.
      registry.event(sourceId, 'merged-into', [], actor);
      registry.event(targetId, 'merge-received', filled, actor);
      return { patient: registry.get(targetId), merged: registry.get(sourceId), moved, filled };
    });
  }

  return { preview, merge };
}
