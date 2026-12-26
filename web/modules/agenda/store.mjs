import { attachCarriers } from '../insurance/carriers.mjs';
import { attachLaboratory } from '../clinical/laboratory.mjs';
import { attachPatientAlerts } from '../patients/alerts.mjs';
import { attachProblemStore } from '../clinical/problems.mjs';
import { attachMedicationStore } from '../clinical/medications.mjs';
import { attachMessageTemplates } from '../recalls/templates.mjs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { attachAuditStore } from '../auth/audit.mjs';
import { attachApiTokens } from '../auth/api-tokens.mjs';
import { attachReportStore } from '../reports/store.mjs';
import { attachExchangeStore } from '../exchange/store.mjs';
import { attachHouseholdAccount } from '../account/household.mjs';
import { attachInsuranceStore } from '../insurance/store.mjs';
import { attachAppointmentInsurance } from './appointment-insurance.mjs';
import { attachRecallStore } from '../recalls/store.mjs';
import { attachDocumentStore } from '../documents/store.mjs';
import { attachCaptures } from '../documents/captures.mjs';
import { createAcquisitions } from '../documents/acquisitions.mjs';
import { attachImagingDevices } from '../documents/imaging-devices.mjs';
import { attachDocumentPreferences } from '../documents/preferences.mjs';
import { attachDocumentForms } from '../documents/forms.mjs';
import { attachSubmissions } from '../submissions/queue.mjs';
import { attachElectronicClaims } from '../insurance/electronic.mjs';
import { attachSdi } from '../account/sdi.mjs';
import { attachMounts } from '../documents/mounts.mjs';
import { attachDocumentMoves } from '../documents/moves.mjs';
import { attachPerioStore } from '../clinical/perio.mjs';
import { attachPrescriptionStore } from '../clinical/prescriptions.mjs';
import { attachChartViews } from '../clinical/chart-views.mjs';
import { attachCareNotes } from '../clinical/care-notes.mjs';
import { attachExamSheets } from '../clinical/exam-sheets.mjs';
import { attachToothChart } from '../clinical/tooth-chart.mjs';
import { attachTimeline } from '../clinical/timeline.mjs';
import { attachAccountStore } from '../account/store.mjs';
import { attachTreatmentStore } from '../treatment/store.mjs';
import { attachClinicalStore } from '../clinical/store.mjs';
import { attachPatientStore } from '../patients/store.mjs';
import { attachPatientRegistry, PatientError } from '../patients/registry.mjs';
import { attachPatientRelationships } from '../patients/relationships.mjs';
import { attachPatientHouseholds, statementRecipientReader } from '../patients/households.mjs';
import { sqliteSessions } from '../auth/session.mjs';
import { attachAccess } from '../auth/access.mjs';
import { attachPatientMerge } from '../patients/merge.mjs';
import { attachPatientClones } from '../patients/clones.mjs';
import { attachPatientFields } from '../patients/fields.mjs';
import { attachReferrals } from '../patients/referrals.mjs';
import { attachDiscountPlans } from '../patients/discount-plans.mjs';
import { attachPatientTools } from '../patients/tools.mjs';
import { placementConflicts } from './placement.mjs';
import { attachTreatmentWorkflow } from './treatment-workflow.mjs';
import { attachAppointmentRules } from './appointment-rules.mjs';
import { attachProduction } from './production.mjs';
import { attachConfirmations } from './confirmations.mjs';
import { attachAppointmentHistory } from './history.mjs';
import { attachAvailability, AvailabilityError } from './availability.mjs';
import { attachConflicts } from './conflicts.mjs';
import { attachPlannedTracker, attachRecallBooking } from './booking-queues.mjs';
import { attachWaitlist } from './waitlist.mjs';
import { attachTasks } from '../tasks/store.mjs';
import { attachIntercom } from '../intercom/store.mjs';
import { attachTimeclock } from '../timeclock/store.mjs';
import { attachBilling } from '../billing/store.mjs';
import { attachDeposits } from '../deposits/store.mjs';
import { attachInventory } from '../inventory/store.mjs';
import { attachPlannedVisits } from './planned-visits.mjs';
import { attachPatientNotes } from './patient-notes.mjs';
import { attachStaff } from './staff.mjs';
import { attachOrthoChart } from '../clinical/ortho-chart.mjs';
import { attachReminders } from './reminders.mjs';
import { attachArrivals } from './arrivals.mjs';
import { attachCheckin } from './checkin.mjs';
import { attachSavedViews } from './saved-views.mjs';
import { attachCommunicationSettings } from '../communications/settings.mjs';
import { attachOutbox } from '../communications/outbox.mjs';
import { attachPatientMessages } from '../communications/messages.mjs';
import { attachMailbox } from '../communications/mailbox.mjs';
import { attachBackupRuns } from '../maintenance/copies.mjs';
import { attachOnlineBooking } from '../communications/booking.mjs';
import { attachAsapOffers } from '../communications/asap-offers.mjs';
import { attachStudio, weekdayIndex } from '../studio/store.mjs';
import { addDays, today as studioDate, zonedMinute } from './public/studio-zone.mjs';
import { attachProgramLinks } from '../interop/program-links.mjs';
import { attachHl7Interface } from '../interop/hl7-interface.mjs';
import { attachFhirReads } from '../interop/fhir.mjs';

function publicAppointment({ providerId, unscheduled, typeId, note, brokenKind, brokenOutcome, hygienistId, assistantId, isHygiene, color,
  isNewPatient, timeLocked, requestedArrival, ...appointment }) {
  return { ...appointment, ...(providerId && { providerId }), ...(typeId && { typeId }), ...(note && { note }), ...(unscheduled && { unscheduled: true }),
    ...(brokenKind && { brokenKind }), ...(brokenOutcome && { brokenOutcome }),
    ...(hygienistId && { hygienistId }), ...(assistantId && { assistantId }), ...(isHygiene && { isHygiene: true }), ...(color && { color }),
    ...(isNewPatient && { isNewPatient: true }), ...(timeLocked && { timeLocked: true }),
    ...(Number.isSafeInteger(requestedArrival) && { requestedArrival }) };
}

// programLinkSchemes: schemi dei protocolli personalizzati ammessi per i collegamenti a programmi terzi.
export function createAgendaStore(filename = ':memory:', { defaultTimeZone, defaultCurrency, programLinkSchemes = [] } = {}) {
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
  // Prima della Contabilità: la data di blocco contabile è nelle impostazioni dello studio.
  const studio = attachStudio(db, { defaultTimeZone, defaultCurrency });
  const account = attachAccountStore(db);
  const clinical = attachClinicalStore(db, account.findActiveProcedure);
  const toothChart = attachToothChart(db, { write });
  const careNotes = attachCareNotes(db, { write });
  const examSheets = attachExamSheets(db, { write });
  const perio = attachPerioStore(db);
  const problems = attachProblemStore(db);
  const medications = attachMedicationStore(db);
  const messageTemplates = attachMessageTemplates(db, write);
  const prescriptions = attachPrescriptionStore(db, { readAllergies: patientId => clinical.get(patientId).profile.allergies });
  const treatment = attachTreatmentStore(db, account.findActiveProcedure, { onLinesSaved: clinical.relinkPlan });
  const recalls = attachRecallStore(db);
  const insurance = attachInsuranceStore(db, { account, findProcedure: account.findActiveProcedure,
    appointmentCoverageIds: (id, coverages) => appointmentInsurance.coverageIds(id, coverages), definitions: studio.definitions });
  // Categorie del listino: i nomi già usati diventano Definizioni; rinominare una voce aggiorna listino e piani.
  studio.definitions.adopt('procedure-category', [
    ...db.prepare("SELECT DISTINCT category FROM account_procedure_prices WHERE category <> ''").all().map(row => row.category),
    ...db.prepare(`SELECT DISTINCT json_extract(rule.value, '$.category') AS category FROM insurance_plans,
      json_each(insurance_plans.terms, '$.categoryRules') AS rule`).all().map(row => row.category),
  ]);
  const renameCategory = db.prepare('UPDATE account_procedure_prices SET category = ?, version = version + 1 WHERE category = ?');
  const plansWithCategory = db.prepare(`SELECT id, terms FROM insurance_plans WHERE EXISTS (SELECT 1 FROM json_each(terms, '$.categoryRules') AS rule
    WHERE json_extract(rule.value, '$.category') = ?)`);
  const renamePlanTerms = db.prepare('UPDATE insurance_plans SET terms = ?, version = version + 1 WHERE id = ?');
  studio.definitions.onRename('procedure-category', (previous, next) => {
    renameCategory.run(next, previous);
    for (const plan of plansWithCategory.all(previous)) {
      const terms = JSON.parse(plan.terms);
      terms.categoryRules = terms.categoryRules.map(rule => rule.category === previous ? { ...rule, category: next } : rule);
      renamePlanTerms.run(JSON.stringify(terms), plan.id);
    }
  });
  write(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS agenda_providers (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE
      ) STRICT;
    `);
    const columns = db.prepare('PRAGMA table_info(appointments)').all();
    if (!columns.some(column => column.name === 'patient_id')) {
      db.exec('ALTER TABLE appointments ADD COLUMN patient_id TEXT REFERENCES patients(id)');
    }
    if (!columns.some(column => column.name === 'completed_at')) db.exec('ALTER TABLE appointments ADD COLUMN completed_at TEXT');
    // Visite disdette: collegamento al nuovo appuntamento oppure chiusura dall'elenco da riprogrammare.
    if (!columns.some(column => column.name === 'rescheduled_to')) {
      db.exec('ALTER TABLE appointments ADD COLUMN rescheduled_to TEXT');
      db.exec('ALTER TABLE appointments ADD COLUMN unscheduled_closed_at TEXT');
    }
    if (!columns.some(column => column.name === 'provider_id')) db.exec('ALTER TABLE appointments ADD COLUMN provider_id TEXT REFERENCES agenda_providers(id)');
    if (!columns.some(column => column.name === 'type_id')) db.exec('ALTER TABLE appointments ADD COLUMN type_id TEXT REFERENCES studio_appointment_types(id)');
    if (!columns.some(column => column.name === 'note')) db.exec("ALTER TABLE appointments ADD COLUMN note TEXT NOT NULL DEFAULT ''");
    // Disdetta: mancato o disdetto e destinazione (da riprogrammare, lasciato in agenda, tolto dall'agenda).
    // NULL per le disdette precedenti: restano in agenda e nell'elenco da riprogrammare, come prima.
    if (!columns.some(column => column.name === 'broken_kind')) {
      db.exec("ALTER TABLE appointments ADD COLUMN broken_kind TEXT CHECK (broken_kind IN ('missed', 'cancelled'))");
      db.exec("ALTER TABLE appointments ADD COLUMN broken_outcome TEXT CHECK (broken_outcome IN ('unscheduled', 'kept', 'removed'))");
    }
    // Scheda dell'appuntamento come nel desktop: igienista e assistente, visita di igiene, colore proprio,
    // nuovo paziente, orario bloccato e ora di arrivo richiesta (minuto UTC, come l'inizio).
    if (!columns.some(column => column.name === 'hygienist_id')) {
      db.exec('ALTER TABLE appointments ADD COLUMN hygienist_id TEXT REFERENCES agenda_providers(id)');
      db.exec('ALTER TABLE appointments ADD COLUMN assistant_id TEXT REFERENCES agenda_providers(id)');
      db.exec('ALTER TABLE appointments ADD COLUMN is_hygiene INTEGER NOT NULL DEFAULT 0 CHECK (is_hygiene IN (0, 1))');
      db.exec('ALTER TABLE appointments ADD COLUMN color TEXT');
      db.exec('ALTER TABLE appointments ADD COLUMN is_new_patient INTEGER NOT NULL DEFAULT 0 CHECK (is_new_patient IN (0, 1))');
      db.exec('ALTER TABLE appointments ADD COLUMN time_locked INTEGER NOT NULL DEFAULT 0 CHECK (time_locked IN (0, 1))');
      db.exec('ALTER TABLE appointments ADD COLUMN requested_arrival INTEGER');
    }
    db.exec('CREATE INDEX IF NOT EXISTS appointments_patient ON appointments(patient_id, start_minute)');
    db.exec('CREATE INDEX IF NOT EXISTS appointments_provider ON appointments(provider_id, status, start_minute)');
    db.exec('CREATE INDEX IF NOT EXISTS appointments_hygienist ON appointments(hygienist_id, status, start_minute) WHERE hygienist_id IS NOT NULL');
    // Valori dei campi aggiuntivi dell'appuntamento: una riga per coppia appuntamento-campo, eliminata con l'appuntamento.
    db.exec(`CREATE TABLE IF NOT EXISTS appointment_custom_fields (
      appointment_id TEXT NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
      field_id TEXT NOT NULL REFERENCES studio_appointment_fields(id) ON DELETE RESTRICT,
      value TEXT NOT NULL CHECK (json_valid(value)),
      PRIMARY KEY (appointment_id, field_id)
    ) STRICT`);
    db.exec('CREATE INDEX IF NOT EXISTS appointment_custom_fields_field ON appointment_custom_fields(field_id)');
  });
  const appointmentInsurance = attachAppointmentInsurance(db, { insurance, list, write });
  const laboratory = attachLaboratory(db, write);
  const chartViews = attachChartViews(db, write);
  const timeline = attachTimeline(db, { communications: account.family.communications });
  const availability = attachAvailability(db, write);
  const waitlist = attachWaitlist(db, write);
  const savedViews = attachSavedViews(db, write);

  const reports = attachReportStore(db, { paymentPlans: account.paymentPlans, estimateLines: insurance.planLineEstimates });
  const documents = attachDocumentStore(db, { withAppointments: true, providers: () => availability.providers() });
  const documentForms = attachDocumentForms(db, write, { documents });
  const tasks = attachTasks(db, write, { definitions: studio.definitions });
  const timeclock = attachTimeclock(db, write, { definitions: studio.definitions });
  const intercom = attachIntercom(db, write, { definitions: studio.definitions });
  const mounts = attachMounts(db, {
    documents, defaultScale: documents.defaultScale, providers: () => availability.providers(), patient: id => patients.get(id), studioName: () => studio.profile.get().name,
  });
  const exchange = attachExchangeStore(db, {
    availability, onAppointmentImported: (id, status, patientId, startMinute) => {
      appointmentInsurance.assign({ id, patientId, startMinute });
      hl7.appointmentChanged(id, status === 'broken' ? 'S15' : 'S12');
    },
  });
  const audit = attachAuditStore(db);
  const apiTokens = attachApiTokens(db);
  // Sessioni di accesso nello stesso archivio: restano valide dopo un riavvio.
  const sessions = sqliteSessions(db);
  const access = attachAccess(db, write, { sessions });

  const columns = `id, patient_id AS patientId, patient_name AS patientName, operatory_id AS operatoryId,
    start_minute AS startMinute, pattern, CASE WHEN completed_at IS NOT NULL THEN 'completed' ELSE status END AS status, version,
    provider_id AS providerId, type_id AS typeId, note, broken_kind AS brokenKind, broken_outcome AS brokenOutcome,
    hygienist_id AS hygienistId, assistant_id AS assistantId, is_hygiene AS isHygiene, color, is_new_patient AS isNewPatient,
    time_locked AS timeLocked, requested_arrival AS requestedArrival,
    status = 'broken' AND completed_at IS NULL AND rescheduled_to IS NULL AND unscheduled_closed_at IS NULL
      AND COALESCE(broken_outcome, 'unscheduled') = 'unscheduled' AND patient_id IS NOT NULL AS unscheduled`;
  const byId = db.prepare(`SELECT ${columns} FROM appointments WHERE id = ?`);
  const fieldValuesRead = db.prepare('SELECT field_id AS fieldId, value FROM appointment_custom_fields WHERE appointment_id = ? ORDER BY field_id');
  const fieldValuesInsert = db.prepare('INSERT INTO appointment_custom_fields (appointment_id, field_id, value) VALUES (?, ?, ?)');
  const fieldValuesUpsert = db.prepare(`INSERT INTO appointment_custom_fields (appointment_id, field_id, value) VALUES (?, ?, ?)
    ON CONFLICT (appointment_id, field_id) DO UPDATE SET value = excluded.value`);
  const fieldValuesDelete = db.prepare('DELETE FROM appointment_custom_fields WHERE appointment_id = ? AND field_id = ?');
  function fieldValuesOf(appointmentId) {
    const values = {};
    for (const row of fieldValuesRead.all(appointmentId)) values[row.fieldId] = JSON.parse(row.value);
    return values;
  }
  // I campi aggiuntivi compaiono nella risposta solo se l'appuntamento ha almeno un valore salvato.
  function publicRecord(row) {
    if (!row) return null;
    const appointment = publicAppointment(row);
    const values = fieldValuesOf(appointment.id);
    return Object.keys(values).length ? { ...appointment, customFields: values } : appointment;
  }
  function customFieldValue(field, raw) {
    if (raw === null || raw === undefined) return undefined;
    if (field.type === 'text') {
      if (typeof raw !== 'string' || /[\u0000-\u0008\u000B-\u001F\u007F]/u.test(raw)) {
        throw new TypeError(`Il campo aggiuntivo «${field.name}» accetta un testo di massimo 255 caratteri.`);
      }
      const text = raw.trim();
      if (text.length > 255) throw new TypeError(`Il campo aggiuntivo «${field.name}» accetta un testo di massimo 255 caratteri.`);
      return text === '' ? undefined : text;
    }
    if (field.type === 'list') {
      if (typeof raw !== 'string') throw new TypeError(`Scegli una delle scelte del campo aggiuntivo «${field.name}».`);
      const text = raw.trim();
      if (text === '') return undefined;
      if (!field.choices.includes(text)) throw new TypeError(`Scegli una delle scelte del campo aggiuntivo «${field.name}».`);
      return text;
    }
    if (typeof raw !== 'boolean') throw new TypeError(`Il campo aggiuntivo «${field.name}» accetta solo sì o no.`);
    return raw;
  }
  // Validazione dei valori inviati e calcolo della differenza per lo storico. Un campo disattivato conserva i valori
  // già salvati: si rifiuta solo un tentativo di cambiarli. La copia e la riprogrammazione riportano i valori esistenti.
  function prepareCustomFields(input, current, { copyFrom = null } = {}) {
    const toSet = new Map();
    const toDelete = new Set();
    if (copyFrom) {
      for (const [fieldId, value] of Object.entries(fieldValuesOf(copyFrom))) toSet.set(fieldId, value);
    }
    if (input !== undefined) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Dati dei campi aggiuntivi non validi.');
      for (const [fieldId, raw] of Object.entries(input)) {
        const field = studio.appointmentFields.get(fieldId);
        if (!field) throw new TypeError('Campo aggiuntivo non trovato.');
        const value = customFieldValue(field, raw);
        const before = current[fieldId];
        if (!field.active) {
          if (value !== before) throw new TypeError(`Il campo aggiuntivo «${field.name}» è disattivato e non si può modificare.`);
          continue;
        }
        if (value === before) continue;
        if (value === undefined) {
          toSet.delete(fieldId);
          toDelete.add(fieldId);
        } else {
          toDelete.delete(fieldId);
          toSet.set(fieldId, value);
        }
      }
    }
    const changes = {};
    for (const [fieldId, value] of toSet) {
      const before = current[fieldId];
      if (before !== value) changes[fieldId] = [before === undefined ? null : before, value];
    }
    for (const fieldId of toDelete) {
      if (Object.hasOwn(current, fieldId)) changes[fieldId] = [current[fieldId], null];
    }
    return { toSet, toDelete, changes };
  }
  const byInterval = db.prepare(`
    SELECT ${columns} FROM appointments
    WHERE start_minute < ? AND start_minute + length(pattern) * 5 > ?
    ORDER BY start_minute, operatory_id, id
  `);
  const byPatient = db.prepare(`
    SELECT ${columns} FROM appointments WHERE patient_id = ?
    ORDER BY start_minute DESC, id
  `);
  // Lo stesso paziente non può avere due visite sovrapposte, anche su poltrone diverse.
  const patientOverlap = db.prepare(`
    SELECT id FROM appointments
    WHERE patient_id = $patientId AND status = 'scheduled' AND completed_at IS NULL AND id <> $id
      AND start_minute < $end AND start_minute + length(pattern) * 5 > $start
    ORDER BY start_minute LIMIT 1
  `);
  const scheduledForOperatory = db.prepare(`
    SELECT ${columns} FROM appointments
    WHERE operatory_id = ? AND status = 'scheduled' AND start_minute < ? + length(?) * 5
    ORDER BY start_minute, id
  `);
  const insert = db.prepare(`
    INSERT INTO appointments (id, patient_id, patient_name, operatory_id, start_minute, pattern, status, provider_id, type_id, note,
      hygienist_id, assistant_id, is_hygiene, color, is_new_patient, time_locked, requested_arrival, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
  `);
  const update = db.prepare(`
    UPDATE appointments
    SET patient_id = ?, patient_name = ?, operatory_id = ?, start_minute = ?, pattern = ?, status = ?, provider_id = ?, type_id = ?, note = ?,
      broken_kind = ?, broken_outcome = ?, hygienist_id = ?, assistant_id = ?, is_hygiene = ?, color = ?, is_new_patient = ?,
      time_locked = ?, requested_arrival = ?, version = version + 1
    WHERE id = ?
  `);
  const deleteById = db.prepare('DELETE FROM appointments WHERE id = ?');
  const workflow = attachTreatmentWorkflow(db, { write, getAppointment: id => byId.get(id), treatment, clinical, account, insurance,
    checkRules: (visit, planId) => appointmentRules.check(visit, planId),
    onCompleted: id => hl7.appointmentChanged(id, 'S14'), typeProcedures: id => studio.appointmentTypes.get(id)?.procedureCodes ?? [] });
  const appointmentRules = attachAppointmentRules(db, write);
  const production = attachProduction(db);
  const confirmations = attachConfirmations(db, { write, getAppointment: id => byId.get(id) });
  const appointmentHistory = attachAppointmentHistory(db);
  const reminders = attachReminders(db, {
    write, getAppointment: id => byId.get(id), confirmations,
    getPatientLanguage: id => patientRegistry.get(id)?.preferredLanguage,
  });
  const arrivals = attachArrivals(db, { write, getAppointment: id => byId.get(id), recordChange: appointmentHistory.recordChange });
  const futureVisits = db.prepare(`SELECT id FROM appointments WHERE patient_id = ? AND status = 'scheduled'
    AND completed_at IS NULL AND start_minute + length(pattern) * 5 > ? LIMIT 1`);
  const renameVisits = db.prepare('UPDATE appointments SET patient_name = ? WHERE patient_id = ?');
  // Recapito cambiato: i promemoria del canale si annullano (la regola li ricrea); restano le disattivazioni manuali.
  const revokePatientReminders = db.prepare(`DELETE FROM agenda_reminders WHERE channel = ? AND source <> 'off' AND appointment_id IN
    (SELECT id FROM appointments WHERE patient_id = ? AND status = 'scheduled' AND completed_at IS NULL)`);
  const patientRegistry = attachPatientRegistry(db, {
    write, patients,
    hasFutureVisits: id => Boolean(futureVisits.get(id, Math.floor(Date.now() / 60_000))),
    isHouseholdContact: id => patientHouseholds.isContact(id) || patientHouseholds.isGuarantor(id),
    onChanged(previous, next) {
      if (previous.firstName !== next.firstName || previous.lastName !== next.lastName) {
        renameVisits.run(next.firstName + ' ' + next.lastName, next.id);
      }
      for (const channel of [previous.phone !== next.phone && 'sms', (previous.email ?? '') !== (next.email ?? '') && 'email']) {
        if (!channel) continue;
        revokePatientReminders.run(channel, next.id);
        outbox.addressChangedWithin(next.id, channel);
      }
    },
    onSaved: (id, kind) => hl7.patientChanged(id, kind),
  });
  const checkin = attachCheckin(db, {
    write, getAppointment: id => byId.get(id), getPatient: id => patientRegistry.get(id), arrivals,
    timeZone: () => studio.settings.get().timeZone, studioName: () => studio.profile.get().name,
    audit: entry => audit.add(entry),
  });
  const imagingDevices = attachImagingDevices(db, { isFolder: documents.isFolder });
  const documentPreferences = attachDocumentPreferences(db);
  const acquisitions = createAcquisitions({ registry: patientRegistry, mounts, isFolder: documents.isFolder });
  const captures = attachCaptures(db, write, { documents, registry: patientRegistry, mounts, acquisitions, devices: imagingDevices });
  const documentMoves = attachDocumentMoves(db, write, { documents, mounts, registry: patientRegistry });
  // Fonti di invio: i testi già registrati nelle schede diventano Definizioni; rinominare una voce aggiorna le schede.
  studio.definitions.adopt('referral-source', db.prepare("SELECT DISTINCT referral_source AS name FROM patient_registration WHERE referral_source <> ''")
    .all().map(row => row.name));
  const renameReferralSource = db.prepare('UPDATE patient_registration SET referral_source = ? WHERE referral_source = ?');
  studio.definitions.onRename('referral-source', (previous, next) => renameReferralSource.run(next, previous));
  const patientRelationships = attachPatientRelationships(db, { write, registry: patientRegistry, definitions: studio.definitions });
  // Invii elettronici: pratiche all'intermediario assicurativo e fatture allo SdI, con una coda comune.
  const submissions = attachSubmissions(db, write);
  const electronicClaims = attachElectronicClaims(db, write, { submissions, insurance });
  const sdi = attachSdi(db, write, { invoices: account.invoices, submissions });
  const patientAlerts = attachPatientAlerts(db);
  const carriers = attachCarriers(db);
  const patientHouseholds = attachPatientHouseholds(db, { write, registry: patientRegistry, relationships: patientRelationships, definitions: studio.definitions });

  // Acquire the write lock before reading versions or checking reservations.
  // Dentro una transazione già aperta l'operazione vi partecipa: un errore annulla tutta la transazione esterna.
  function write(operation) {
    if (db.isTransaction) return operation();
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
    return byInterval.all(endMinute, startMinute).map(publicRecord);
  }

  // Viste dell'agenda: le disdette inviate a «Da riprogrammare» o tolte dall'agenda non occupano la griglia.
  function agendaList(startMinute, endMinute) {
    return list(startMinute, endMinute).filter(item => item.status !== 'broken' || !['unscheduled', 'removed'].includes(item.brokenOutcome));
  }

  // Giorni e fascia giornaliera nel fuso dello studio (firstDate è il primo giorno locale); senza fuso, giorni UTC.
  function findOpenings({ from, to, providerId, anyProvider, operatoryIds, duration, dailyStart, dailyEnd, typeId = null,
    notBefore = from, notAfter = to, appointmentId, firstDate, timeZone, openingHours, held = [], step = 5, limit = 12, distinctTimes = false }) {
    if (providerId) availability.requireActiveProvider(providerId);
    if (appointmentId && byId.get(appointmentId)?.status !== 'scheduled') {
      throw new AvailabilityError(404, 'Appuntamento non trovato.');
    }
    const pattern = 'X'.repeat(duration / 5);
    const reservations = list(from, to).filter(booking => booking.status === 'scheduled' || booking.status === 'completed');
    const { windows, providers } = availability.list(from, to);
    const providerIds = anyProvider ? providers.filter(provider => provider.active).map(provider => provider.id) : [providerId];
    // Stesse regole della prenotazione: blocchi non prenotabili e blocchi che ammettono solo alcuni tipi di appuntamento.
    // Per lo spostamento vale il tipo della visita.
    const visitType = appointmentId ? byId.get(appointmentId).typeId ?? null : typeId;
    const blocks = windows
      .filter(window => window.kind === 'block' && window.operatoryId)
      .map(window => ({ ...window, noSchedule: Boolean(window.blocking), allowedTypes: availability.allowedTypes(window) }))
      .filter(window => window.noSchedule || window.allowedTypes.length > 0);
    const slots = [];
    const days = [];
    if (firstDate && timeZone) {
      for (let date = firstDate; zonedMinute(date, 0, timeZone) < to; date = addDays(date, 1)) days.push(date);
    } else {
      for (let day = from; day < to; day += 1440) days.push(new Date(day * 60_000).toISOString().slice(0, 10));
    }
    const zone = firstDate && timeZone ? timeZone : 'UTC';
    for (const date of days) {
      // Orari di apertura dello studio: giorni chiusi esclusi, fascia richiesta limitata all'apertura.
      const open = openingHours ? openingHours[weekdayIndex(date)] : { start: dailyStart, end: dailyEnd };
      if (!open) continue;
      const dayStart = Math.max(dailyStart, open.start);
      const dayEnd = Math.min(dailyEnd, open.end);
      for (let minute = dayStart; minute + duration <= dayEnd; minute += step) {
        const startMinute = zonedMinute(date, minute, zone);
        if (startMinute < notBefore || startMinute + duration > notAfter) continue;
        const availableProviders = providerIds.filter(providerId => providerFits({ id: appointmentId, startMinute, providerId, pattern }));
        if (!availableProviders.length) continue;
        const taken = held.filter(slot => slot.startMinute < startMinute + duration && slot.startMinute + slot.duration > startMinute);
        chairs: for (const operatoryId of operatoryIds) {
          if (taken.some(slot => slot.operatoryId === operatoryId)) continue;
          if (placementConflicts({ id: appointmentId, startMinute, operatoryId, pattern, typeId: visitType },
            { reservations, blockouts: blocks }).length) continue;
          for (const providerId of availableProviders) {
            if (providerId && taken.some(slot => slot.providerId === providerId)) continue;
            slots.push({ startMinute, operatoryId, providerId, duration });
            if (slots.length === limit) return slots;
            if (distinctTimes) break chairs;
          }
        }
      }
    }
    return slots;
  }

  function providerFits(appointment) {
    try {
      availability.checkProvider(appointment, false);
      return true;
    } catch (error) {
      if (error instanceof AvailabilityError && error.status === 409) return false;
      throw error;
    }
  }

  function findWaitlistMatches({ startMinute, operatoryId, duration, now }) {
    const end = startMinute + duration;
    const from = Math.max(startMinute, now);
    const matches = [];
    for (const entry of waitlist.matchesFor(from, end)) {
      const pattern = 'X'.repeat(entry.duration / 5);
      const earliest = startMinute + Math.ceil((Math.max(from, entry.fromMinute) - startMinute) / 5) * 5;
      const limit = Math.min(end, entry.toMinute);
      for (let minute = earliest; minute + entry.duration <= limit; minute += 5) {
        // Il tipo della visita in attesa conta per i blocchi che ammettono solo alcuni tipi.
        const candidate = { id: entry.appointmentId, providerId: entry.providerId, operatoryId, startMinute: minute, pattern,
          typeId: byId.get(entry.appointmentId)?.typeId ?? null };
        if (placementConflicts(candidate, {
          reservations: scheduledForOperatory.all(operatoryId, minute, pattern),
          blockouts: availability.chairBlocks(candidate),
        }).length || !providerFits(candidate)) continue;
        matches.push({ ...entry, slotStartMinute: minute });
        break;
      }
      if (matches.length === 12) break;
    }
    return matches;
  }

  function save(candidate, options = {}) {
    return write(() => saveWithin(candidate, options));
  }

  // The caller holds the write transaction.
  function saveWithin(candidate, { allowOverlap = false, planId, actor, waitlistId, includeInsurance = false, insuranceSelection, customFieldsSource = null } = {}) {
    const { id, version } = candidate;
    {
      let proposed = candidate;
      let existing;
      if (id !== undefined) {
        existing = byId.get(id);
        if (!existing) return { missing: true };
        if (existing.version !== version) return { stale: true };
        if (existing.status === 'broken') return { broken: true };
        if (existing.status === 'completed') return { completed: true };
        proposed = { ...existing, ...candidate };
      }
      const hasCustomInput = Object.hasOwn(candidate, 'customFields');
      const customUpdate = hasCustomInput || (id === undefined && customFieldsSource)
        ? prepareCustomFields(hasCustomInput ? candidate.customFields : undefined, id === undefined ? {} : fieldValuesOf(id),
          { copyFrom: id === undefined ? customFieldsSource : null })
        : null;

      const { patientId = null, operatoryId, startMinute, pattern, status, providerId = null, typeId = null, note = '' } = proposed;
      const brokenKind = status === 'broken' ? proposed.brokenKind ?? null : null;
      const brokenOutcome = status === 'broken' ? proposed.brokenOutcome ?? null : null;
      const { hygienistId = null, assistantId = null, color = null } = proposed;
      const [isHygiene, isNewPatient, timeLocked] = [proposed.isHygiene, proposed.isNewPatient, proposed.timeLocked].map(flag => flag ? 1 : 0);
      // Ora di arrivo richiesta: segue lo spostamento della visita se non viene indicata di nuovo.
      let requestedArrival = proposed.requestedArrival ?? null;
      if (existing && requestedArrival !== null && !Object.hasOwn(candidate, 'requestedArrival')) {
        requestedArrival += startMinute - existing.startMinute;
      }
      let { patientName } = proposed;
      if (status === 'scheduled') {
        // Orario bloccato: niente spostamenti di orario né cambi di durata finché non viene sbloccato.
        if (existing?.timeLocked && timeLocked && (existing.startMinute !== startMinute || existing.pattern !== pattern)) return { timeLocked: true };
        if (requestedArrival !== null && (requestedArrival > startMinute || requestedArrival < startMinute - 720)) return { arrivalInvalid: true };
        if (patientId && (id === undefined || existing.startMinute !== startMinute)) {
          const patient = patientRegistry.get(patientId);
          if (patient?.archivedAt) throw new PatientError(409, 'Riattiva il paziente prima di prenotare.');
          // Prenotazione limitata in anagrafica (PatRestriction del desktop): nessun nuovo appuntamento finché resta.
          if (id === undefined && patient?.schedulingRestricted === 'yes') {
            throw new PatientError(409, 'La prenotazione del paziente è limitata: togli la limitazione in anagrafica dopo la verifica.', { code: 'scheduling-restricted' });
          }
          if (patient) patientName = patient.firstName + ' ' + patient.lastName;
        }
        if (!existing || ['startMinute', 'operatoryId', 'pattern', 'providerId', 'hygienistId']
          .some(field => existing[field] !== proposed[field])) {
          appointmentRules.check(proposed, planId);
        }
        const conflicts = placementConflicts(proposed, {
          reservations: allowOverlap ? [] : scheduledForOperatory.all(operatoryId, startMinute, pattern),
          blockouts: availability.chairBlocks(proposed),
          allowOverlap,
        });
        if (conflicts.length > 0) return { conflicts };
        for (const [field, person] of [['providerId', providerId], ['hygienistId', hygienistId], ['assistantId', assistantId]]) {
          if (person && (id === undefined || existing[field] !== person)) availability.requireRole(person, field);
        }
        availability.checkProvider(proposed, allowOverlap);
        // Dopo poltrona e operatore: il paziente occupato in un'altra poltrona nella stessa fascia.
        const busy = patientId && !allowOverlap && patientOverlap.get({ patientId, id: id ?? '', start: startMinute, end: startMinute + pattern.length * 5 });
        if (busy) return { conflicts: [{ kind: 'patient', id: busy.id }] };
      }

      const appointmentId = id ?? randomUUID();
      // La lista d'attesa riguarda visite esistenti: in creazione la richiesta non corrisponde e il modulo risponde 409.
      if (waitlistId) waitlist.fulfill(waitlistId, proposed, existing?.startMinute);
      const historyMark = appointmentHistory.mark();
      if (id === undefined) {
        insert.run(appointmentId, patientId, patientName, operatoryId, startMinute, pattern, status, providerId, typeId, note,
          hygienistId, assistantId, isHygiene, color, isNewPatient, timeLocked, requestedArrival);
        if (customUpdate) {
          for (const [fieldId, value] of customUpdate.toSet) fieldValuesInsert.run(appointmentId, fieldId, JSON.stringify(value));
          appointmentHistory.recordCustomFields(historyMark, appointmentId, customUpdate.changes);
        }
        if (planId !== undefined) workflow.linkBookablePlan({ id: appointmentId, patientId }, planId);
        hl7.appointmentChanged(appointmentId, 'S12');
      } else {
        update.run(patientId, patientName, operatoryId, startMinute, pattern, status, providerId, typeId, note, brokenKind, brokenOutcome,
          hygienistId, assistantId, isHygiene, color, isNewPatient, timeLocked, requestedArrival, id);
        if (customUpdate) {
          for (const [fieldId, value] of customUpdate.toSet) fieldValuesUpsert.run(id, fieldId, JSON.stringify(value));
          for (const fieldId of customUpdate.toDelete) fieldValuesDelete.run(id, fieldId);
          appointmentHistory.recordCustomFields(historyMark, id, customUpdate.changes);
        }
        if (existing.startMinute !== startMinute) confirmations.resetAfterMove(id, actor);
        if (existing.startMinute !== startMinute || status === 'broken') arrivals.invalidate(id);
        if (status === 'broken') reminders.invalidate(id);
        else if (existing.startMinute !== startMinute) reminders.reschedule(id, startMinute);
        waitlist.sync(id, providerId, pattern.length * 5);
        hl7.appointmentChanged(id, status === 'broken' ? 'S15' : 'S14');
      }
      if (!existing || existing.startMinute !== startMinute || insuranceSelection !== undefined) {
        appointmentInsurance.assign({ id: appointmentId, patientId, startMinute }, insuranceSelection);
      }
      const savedCustomFields = fieldValuesOf(appointmentId);
      return {
        ...(includeInsurance && planId !== undefined && {
          insuranceWarnings: insurance.appointmentWarnings({ id: appointmentId, patientId, startMinute }),
        }),
        appointment: publicAppointment({
          id: appointmentId, patientId, patientName, operatoryId, startMinute, pattern, status,
          version: id === undefined ? 1 : version + 1, providerId, typeId, note, brokenKind, brokenOutcome,
          hygienistId, assistantId, isHygiene, color, isNewPatient, timeLocked, requestedArrival,
          unscheduled: status === 'broken' && Boolean(patientId) && (brokenOutcome ?? 'unscheduled') === 'unscheduled',
          ...(Object.keys(savedCustomFields).length && { customFields: savedCustomFields }),
        }),
      };
    }
  }

  const unscheduledRows = db.prepare(`
    SELECT a.id, a.patient_id AS patientId, a.patient_name AS patientName, a.operatory_id AS operatoryId,
      a.start_minute AS startMinute, a.pattern, a.provider_id AS providerId, a.version, a.broken_kind AS brokenKind
    FROM appointments a LEFT JOIN patient_registration r ON r.patient_id = a.patient_id
    WHERE a.status = 'broken' AND a.completed_at IS NULL AND a.rescheduled_to IS NULL AND a.unscheduled_closed_at IS NULL
      AND COALESCE(a.broken_outcome, 'unscheduled') = 'unscheduled' AND a.patient_id IS NOT NULL AND r.archived_at IS NULL
    ORDER BY a.start_minute DESC LIMIT 200`);
  const markRescheduled = db.prepare('UPDATE appointments SET rescheduled_to = ?, version = version + 1 WHERE id = ? AND version = ?');
  // Se l'appuntamento di riprogrammazione viene eliminato, la visita disdetta torna nell'elenco da riprogrammare.
  const unlinkRescheduled = db.prepare('UPDATE appointments SET rescheduled_to = NULL, version = version + 1 WHERE rescheduled_to = ?');
  const closeUnscheduled = db.prepare(`UPDATE appointments SET unscheduled_closed_at = ?, version = version + 1
    WHERE id = ? AND version = ? AND status = 'broken' AND rescheduled_to IS NULL AND unscheduled_closed_at IS NULL
      AND COALESCE(broken_outcome, 'unscheduled') = 'unscheduled'`);
  const brokenState = db.prepare("SELECT status, version, rescheduled_to AS rescheduledTo, unscheduled_closed_at AS closedAt, patient_id AS patientId, pattern, provider_id AS providerId, COALESCE(broken_outcome, 'unscheduled') AS outcome FROM appointments WHERE id = ?");

  // Elenco delle visite disdette ancora da riprogrammare (come l'Unscheduled List di Open Dental).
  function unscheduled() {
    return unscheduledRows.all().map(publicRecord);
  }

  // Crea il nuovo appuntamento e collega la visita disdetta nella stessa transazione.
  function reschedule(id, version, { operatoryId, startMinute, providerId = null, pattern }, { actor } = {}) {
    return write(() => {
      const broken = brokenState.get(id);
      if (!broken) return { missing: true };
      if (broken.version !== version) return { stale: true };
      if (broken.status !== 'broken' || broken.rescheduledTo || broken.closedAt || !broken.patientId || broken.outcome !== 'unscheduled') {
        return { notUnscheduled: true };
      }
      const result = saveWithin({ patientId: broken.patientId, operatoryId, startMinute, providerId,
        pattern: pattern ?? broken.pattern, status: 'scheduled' }, { actor, customFieldsSource: id });
      if (result.appointment) {
        markRescheduled.run(result.appointment.id, id, version);
        recallBooking.move(id, result.appointment.id);
      }
      return result;
    });
  }

  function closeUnscheduledVisit(id, version) {
    if (closeUnscheduled.run(new Date().toISOString(), id, version).changes) return 'closed';
    const broken = brokenState.get(id);
    return !broken ? 'missing' : broken.version !== version ? 'stale' : 'not-unscheduled';
  }

  function remove(id, version) {
    return write(() => {
      const existing = byId.get(id);
      if (!existing) return { missing: true };
      if (existing.version !== version) return { stale: true };
      if (existing.status === 'completed') return { completed: true };
      unlinkRescheduled.run(id);
      const mark = appointmentHistory.mark();
      const customBefore = fieldValuesOf(id);
      hl7.appointmentChanged(id, 'S17');
      deleteById.run(id);
      if (Object.keys(customBefore).length) {
        appointmentHistory.recordCustomFields(mark, id,
          Object.fromEntries(Object.entries(customBefore).map(([fieldId, value]) => [fieldId, [value, null]])), 'deleted');
      }
      return { removed: true };
    });
  }

  // Comunicazioni: impostazioni, coda dei messaggi in uscita, conversazioni e prenotazione online.
  const communicationSettings = attachCommunicationSettings(db, write, { appointmentType: id => studio.appointmentTypes.get(id) });
  const outbox = attachOutbox(db, write, {
    recordDelivery(item) {
      const entry = { channel: item.channel, outcome: 'message-left', note: item.note };
      try {
        recalls.addCommunication(item.patientId, { ...entry, recallId: item.recallId });
      } catch {
        recalls.addCommunication(item.patientId, entry);
      }
    },
  });
  const nextVisit = db.prepare(`SELECT id FROM appointments WHERE patient_id = ? AND status = 'scheduled' AND completed_at IS NULL
    AND start_minute > ? ORDER BY start_minute LIMIT 1`);
  // SMS di conferma dalla scheda (C05): la risposta «C» conferma la visita da cui è partito, finché è aperta e non finita.
  // Una sola richiesta per paziente (la più recente); il paziente della richiesta è quello della visita.
  write(() => db.exec(`CREATE TABLE IF NOT EXISTS appointment_confirmation_requests (
    appointment_id TEXT PRIMARY KEY NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
    requested_at TEXT NOT NULL
  ) STRICT`));
  const clearPatientRequests = db.prepare(`DELETE FROM appointment_confirmation_requests
    WHERE appointment_id IN (SELECT id FROM appointments WHERE patient_id = ?)`);
  const insertConfirmationRequest = db.prepare('INSERT INTO appointment_confirmation_requests (appointment_id, requested_at) VALUES (?, ?)');
  const requestedVisit = db.prepare(`SELECT a.id FROM appointment_confirmation_requests AS r JOIN appointments AS a ON a.id = r.appointment_id
    WHERE a.patient_id = ? AND a.status = 'scheduled' AND a.completed_at IS NULL AND a.start_minute + length(a.pattern) * 5 > ?
    ORDER BY r.requested_at DESC LIMIT 1`);

  const messages = attachPatientMessages(db, write, {
    outbox,
    // Risposta C/CONFERMO: conferma il prossimo appuntamento futuro e ferma gli altri promemoria.
    confirmNext(patientId, now) {
      const visit = requestedVisit.get(patientId, now) ?? nextVisit.get(patientId, now);
      clearPatientRequests.run(patientId);
      if (!visit) return 'no-appointment';
      if (confirmations.statusOf(visit.id) === 'confirmed') return 'already-confirmed';
      confirmations.confirmFromReminder(visit.id, { sub: 'patient-message', name: 'Conferma da messaggio' });
      reminders.markAppointmentConfirmed(visit.id);
      return 'confirmed';
    },
    revokeConsent: (patientId, channel) => patientRegistry.revokeConsentWithin(patientId, channel, { name: 'Messaggio del paziente (STOP)' }),
  });
  const mailbox = attachMailbox(db, write, { studio, documents });
  const backupRuns = attachBackupRuns(db, write);
  const onlineBooking = attachOnlineBooking(db, write, { book: candidate => saveWithin(candidate) });
  const asapOffers = attachAsapOffers(db, write, {
    findWaitlistMatches, saveWithin, getAppointment: id => { const row = byId.get(id); return row ? publicRecord(row) : null; },
    patientRegistry, studio, sendMessageWithin: messages.sendWithin,
  });

  const householdAccount = attachHouseholdAccount(db);
  const statementRecipient = statementRecipientReader(db);
  const hl7 = attachHl7Interface(db, { write, registry: patientRegistry });
  // Dopo tutti i moduli: l'unione dei pazienti legge dallo schema le tabelle collegate ai pazienti.
  // Prima dell'unione dei pazienti: l'unione legge all’avvio le tabelle che citano un paziente.
  const plannedVisits = attachPlannedVisits(db, { write, saveWithin });
  const patientNotes = attachPatientNotes(db, write);
  const staff = attachStaff(db, write);
  const orthoChart = attachOrthoChart(db, write);
  // Invii e piani sconto prima dell'unione: le loro righe seguono la scheda unita.
  const referrals = attachReferrals(db, { write, registry: patientRegistry });
  const discountPlans = attachDiscountPlans(db, { write, registry: patientRegistry, today: () => studioDate(studio.settings.get().timeZone) });
  const patientClones = attachPatientClones(db, { write, registry: patientRegistry });
  const patientFields = attachPatientFields(db, { write, registry: patientRegistry, today: () => studioDate(studio.settings.get().timeZone) });
  // Prima dell'unione e dell'eliminazione dei pazienti, che leggono dallo schema le tabelle con un paziente.
  const billing = attachBilling(db, write, { statement: account.statement, definitions: studio.definitions });
  const deposits = attachDeposits(db, write);
  const inventory = attachInventory(db, write, { definitions: studio.definitions });
  const patientMerge = attachPatientMerge(db, { write, registry: patientRegistry, clinical, households: patientHouseholds, careNotes });
  // Dopo l'unione: l'eliminazione controlla ogni tabella che cita il paziente.
  const patientTools = attachPatientTools(db, { write, registry: patientRegistry, zonedMinute,
    timeZone: () => studio.settings.get().timeZone });
  // Interoperabilità: collegamenti a programmi terzi, interfaccia HL7 v2 e letture FHIR R4.
  const programLinks = attachProgramLinks(db, { write, allowedSchemes: programLinkSchemes });
  const fhir = attachFhirReads(db);
  const listByPatient = id => byPatient.all(id).map(publicRecord);
  const recallBooking = attachRecallBooking(db, { write, saveWithin, findOpenings, listByPatient, studio });
  const planned = attachPlannedTracker(db);
  // Griglia dei richiami nella scheda: ogni richiamo con il prossimo appuntamento prenotato collegato.
  const recallVisits = db.prepare(`SELECT link.recall_id AS recallId, MIN(visit.start_minute) AS startMinute
    FROM appointment_recalls link JOIN appointments visit ON visit.id = link.appointment_id
    WHERE visit.patient_id = ? AND visit.status = 'scheduled' AND visit.completed_at IS NULL GROUP BY link.recall_id`);
  const recallGrid = patientId => {
    const visits = new Map(recallVisits.all(patientId).map(row => [row.recallId, row.startMinute]));
    return recalls.get(patientId).recalls.map(recall => ({ ...recall,
      ...(visits.has(recall.id) && { appointmentStartMinute: visits.get(recall.id) }) }));
  };
  return { studio, appointmentRules, billing, deposits, inventory, tasks, intercom, timeclock, patients, patientRegistry, patientRelationships, patientAlerts, carriers, patientHouseholds, patientMerge, patientClones, patientFields, referrals, discountPlans, patientTools, clinical, laboratory, perio, problems, medications, messageTemplates, mounts, prescriptions, treatment, account, householdAccount, statementRecipient, workflow, production,
    requestConfirmation: (appointmentId, patientId) => write(() => {
      clearPatientRequests.run(patientId);
      insertConfirmationRequest.run(appointmentId, new Date().toISOString());
    }),
    confirmations, appointmentHistory, documents, documentForms, documentMoves, captures, submissions, electronicClaims, sdi, acquisitions, imagingDevices, documentPreferences, recalls, insurance, appointmentInsurance, reports, exchange,
    audit, apiTokens, sessions, access, programLinks, hl7, fhir, availability, conflicts: attachConflicts({ list, studio, availability }),
    waitlist, reminders, arrivals, checkin, savedViews, communicationSettings, outbox, messages, mailbox, backupRuns, onlineBooking, asapOffers, findOpenings, findWaitlistMatches,
    chartViews, timeline, toothChart, careNotes, examSheets, list, agendaList, listByPatient, planned, recallBooking, recallGrid, plannedVisits, patientNotes, staff, orthoChart, get: id => { const row = byId.get(id); return row ? publicRecord(row) : null; }, save, remove, unscheduled, reschedule, closeUnscheduledVisit, close: () => db.close() };
}
