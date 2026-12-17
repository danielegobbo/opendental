import { randomUUID } from 'node:crypto';

export class PatientError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

const fold = value => value.normalize('NFKD').replace(/\p{M}/gu, '').toUpperCase().replace(/\s+/gu, ' ').trim();
const digits = value => value.replace(/\D/g, '');
const languageCodes = new Set(['', 'it-IT', 'pt-AO', 'pt-PT']);
const contactChannels = new Set(['', 'phone', 'email', 'sms', 'in-person']);
const extendedFields = ['sex', 'email', 'address', 'city', 'postalCode', 'country', 'preferredLanguage', 'preferredContactChannel',
  'preferredConfirmationChannel', 'preferredRecallChannel', 'reference', 'referralSource', 'deceasedOn',
  'consentSms', 'consentEmail', 'consentMarketing', 'feeScheduleId'];
const consentValues = new Set(['', 'yes', 'no']);
// Sesso amministrativo, come il campo Gender di Open Dental e Patient.gender di FHIR.
export const patientSexValues = ['', 'female', 'male', 'other', 'unknown'];
const consentColumns = [['consentSms', 'consent_sms'], ['consentEmail', 'consent_email'], ['consentMarketing', 'consent_marketing']];

// Consenso alla comunicazione: non indicato (''), dato ('yes') o negato ('no').
function consent(value, label) {
  const choice = value ?? '';
  if (!consentValues.has(choice)) throw new TypeError(label + ': scegli consenso dato, negato o non indicato.');
  return choice;
}
const profileFields = ['firstName', 'lastName', 'birthDate', 'phone', ...extendedFields];

function field(value, label, maximum) {
  if (typeof value !== 'string' || value.trim().length > maximum || /\p{Cc}/u.test(value)) {
    throw new TypeError(label + ': inserisci un testo di massimo ' + maximum + ' caratteri senza caratteri di controllo.');
  }
  return value.trim();
}

function contactChannel(value = '') {
  const channel = value ?? '';
  if (!contactChannels.has(channel)) throw new TypeError('Seleziona un canale di contatto valido.');
  return channel;
}

function extension(input, today = '9999-12-31') {
  const deceasedOn = input.deceasedOn ?? '';
  if (deceasedOn !== '' && (typeof deceasedOn !== 'string' || searchBirthDate(deceasedOn) !== deceasedOn || deceasedOn > today
    || (input.birthDate && deceasedOn < input.birthDate))) {
    throw new TypeError('Data del decesso non valida: usa AAAA-MM-GG, non futura e non anteriore alla nascita.');
  }
  const email = field(input.email ?? '', 'E-mail', 160);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) throw new TypeError('Inserisci un indirizzo e-mail valido.');
  const preferredLanguage = input.preferredLanguage ?? '';
  if (!languageCodes.has(preferredLanguage)) throw new TypeError('Seleziona una lingua di contatto valida.');
  const sex = input.sex ?? '';
  if (!patientSexValues.includes(sex)) throw new TypeError('Seleziona un sesso valido.');
  return {
    sex, email, preferredLanguage,
    preferredContactChannel: contactChannel(input.preferredContactChannel),
    preferredConfirmationChannel: contactChannel(input.preferredConfirmationChannel),
    preferredRecallChannel: contactChannel(input.preferredRecallChannel),
    address: field(input.address ?? '', 'Indirizzo', 140),
    city: field(input.city ?? '', 'Città', 80),
    postalCode: field(input.postalCode ?? '', 'Codice postale', 20),
    country: field(input.country ?? '', 'Paese', 80),
    reference: field(input.reference ?? '', 'Numero scheda', 32),
    referralSource: field(input.referralSource ?? '', 'Fonte di invio', 80),
    deceasedOn,
    consentSms: consent(input.consentSms, 'Consenso SMS'),
    consentEmail: consent(input.consentEmail, 'Consenso e-mail'),
    consentMarketing: consent(input.consentMarketing, 'Consenso comunicazioni promozionali'),
    // Listino del paziente (vuoto = listino dell'operatore o dello studio).
    feeScheduleId: field(input.feeScheduleId ?? '', 'Listino', 40),
  };
}

// Data di nascita cercata come GG/MM/AAAA (anche con - o .) oppure AAAA-MM-GG.
function searchBirthDate(query) {
  const text = String(query).trim();
  const local = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text);
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const [year, month, day] = local ? [local[3], local[2], local[1]] : iso ? [iso[1], iso[2], iso[3]] : [];
  if (!year) return '';
  const date = year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0');
  const time = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? date : '';
}

// onSaved(id, 'created' | 'updated') segnala, dentro la transazione, le anagrafiche registrate o modificate (interfaccia HL7).
export function attachPatientRegistry(db, { write, patients, hasFutureVisits, isHouseholdContact, onChanged, onSaved = () => {} }) {
  db.function('registry_fold', { deterministic: true }, fold);
  db.function('registry_digits', { deterministic: true }, digits);
  write(() => {
    db.exec(`
    CREATE TABLE IF NOT EXISTS patient_registration (
      patient_id TEXT PRIMARY KEY NOT NULL REFERENCES patients(id),
      version INTEGER NOT NULL DEFAULT 1,
      email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT '',
      postal_code TEXT NOT NULL DEFAULT '',
      country TEXT NOT NULL DEFAULT '',
      preferred_language TEXT NOT NULL DEFAULT '',
      preferred_contact_channel TEXT NOT NULL DEFAULT '' CHECK (preferred_contact_channel IN ('', 'phone', 'email', 'sms', 'in-person')),
      preferred_confirmation_channel TEXT NOT NULL DEFAULT '' CHECK (preferred_confirmation_channel IN ('', 'phone', 'email', 'sms', 'in-person')),
      preferred_recall_channel TEXT NOT NULL DEFAULT '' CHECK (preferred_recall_channel IN ('', 'phone', 'email', 'sms', 'in-person')),
      reference TEXT NOT NULL DEFAULT '',
      reference_key TEXT UNIQUE,
      archived_at TEXT,
      inactive INTEGER NOT NULL DEFAULT 0 CHECK (inactive IN (0, 1)),
      duplicate_of TEXT REFERENCES patients(id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS patient_registration_events (
      sequence INTEGER PRIMARY KEY,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      action TEXT NOT NULL,
      fields TEXT NOT NULL,
      actor TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_registration_events_patient ON patient_registration_events(patient_id, sequence DESC);
  `);
    const columns = db.prepare('PRAGMA table_info(patient_registration)').all();
    if (!columns.some(column => column.name === 'duplicate_of')) {
      db.exec('ALTER TABLE patient_registration ADD COLUMN duplicate_of TEXT REFERENCES patients(id)');
    }
    for (const column of ['preferred_contact_channel', 'preferred_confirmation_channel', 'preferred_recall_channel']) {
      if (!columns.some(item => item.name === column)) {
        db.exec(`ALTER TABLE patient_registration ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''
          CHECK (${column} IN ('', 'phone', 'email', 'sms', 'in-person'))`);
      }
    }
    if (!columns.some(column => column.name === 'referral_source')) {
      db.exec("ALTER TABLE patient_registration ADD COLUMN referral_source TEXT NOT NULL DEFAULT ''");
    }
    if (!columns.some(column => column.name === 'deceased_on')) {
      db.exec("ALTER TABLE patient_registration ADD COLUMN deceased_on TEXT NOT NULL DEFAULT ''");
    }
    for (const [, column] of consentColumns) {
      if (!columns.some(item => item.name === column)) {
        db.exec(`ALTER TABLE patient_registration ADD COLUMN ${column} TEXT NOT NULL DEFAULT '' CHECK (${column} IN ('', 'yes', 'no'))`);
      }
    }
    if (!columns.some(column => column.name === 'fee_schedule_id')) {
      db.exec("ALTER TABLE patient_registration ADD COLUMN fee_schedule_id TEXT NOT NULL DEFAULT ''");
    }
    // Scheda unita a un'altra: resta archiviata, senza dati collegati, e non può essere riattivata.
    if (!columns.some(column => column.name === 'merged_at')) db.exec('ALTER TABLE patient_registration ADD COLUMN merged_at TEXT');
    if (!columns.some(column => column.name === 'inactive')) {
      db.exec('ALTER TABLE patient_registration ADD COLUMN inactive INTEGER NOT NULL DEFAULT 0 CHECK (inactive IN (0, 1))');
    }
    if (!columns.some(column => column.name === 'sex')) {
      db.exec("ALTER TABLE patient_registration ADD COLUMN sex TEXT NOT NULL DEFAULT '' CHECK (sex IN ('', 'female', 'male', 'other', 'unknown'))");
    }
    db.exec('CREATE INDEX IF NOT EXISTS patient_registration_duplicate ON patient_registration(duplicate_of)');
  });

  const baseColumns = 'p.id, p.patient_number AS patientNumber, p.first_name AS firstName, p.last_name AS lastName, p.birth_date AS birthDate, p.phone';
  const summaryColumns = `${baseColumns}, COALESCE(r.email, '') AS email, COALESCE(r.reference, '') AS reference, r.archived_at AS archivedAt,
    COALESCE(r.inactive, 0) AS inactive, COALESCE(r.deceased_on, '') AS deceasedOn`;
  const joined = 'FROM patients p LEFT JOIN patient_registration r ON r.patient_id = p.id';
  const profile = db.prepare(`SELECT ${summaryColumns}, COALESCE(r.version, 1) AS version, r.duplicate_of AS duplicateOf,
    r.merged_at AS mergedAt,
    COALESCE(r.address, '') AS address, COALESCE(r.city, '') AS city, COALESCE(r.postal_code, '') AS postalCode,
    COALESCE(r.country, '') AS country, COALESCE(r.preferred_language, '') AS preferredLanguage,
    COALESCE(r.preferred_contact_channel, '') AS preferredContactChannel,
    COALESCE(r.preferred_confirmation_channel, '') AS preferredConfirmationChannel,
    COALESCE(r.preferred_recall_channel, '') AS preferredRecallChannel,
    COALESCE(r.referral_source, '') AS referralSource, COALESCE(r.consent_sms, '') AS consentSms,
    COALESCE(r.consent_email, '') AS consentEmail, COALESCE(r.consent_marketing, '') AS consentMarketing,
    COALESCE(r.sex, '') AS sex, COALESCE(r.fee_schedule_id, '') AS feeScheduleId ${joined} WHERE p.id = ?`);
  const guarantorCondition = `EXISTS (
    SELECT 1 FROM patient_household_members m JOIN patient_households h ON h.id = m.household_id
    WHERE m.patient_id = p.id AND COALESCE((
      SELECT g.patient_id FROM patient_household_guarantors g
      WHERE g.household_id = h.id AND g.superseded_at IS NULL AND g.valid_from <= $today
      ORDER BY g.valid_from DESC, g.created_at DESC LIMIT 1), h.contact_id) = p.id)`;
  const searchQuery = withGuarantor => `SELECT ${summaryColumns} ${joined}
    WHERE ($status = 'all'
        OR ($status = 'deceased' AND COALESCE(r.deceased_on, '') <> '')
        OR ($status = 'inactive' AND r.archived_at IS NULL AND COALESCE(r.deceased_on, '') = '' AND COALESCE(r.inactive, 0) = 1)
        OR ($status = 'active' AND r.archived_at IS NULL AND COALESCE(r.deceased_on, '') = '' AND COALESCE(r.inactive, 0) = 0)
        OR ($status = 'archived' AND r.archived_at IS NOT NULL))
      AND ($term = ''
        OR instr(registry_fold(p.first_name || ' ' || p.last_name), $term) > 0
        OR instr(registry_fold(p.last_name || ' ' || p.first_name), $term) > 0
        OR instr(registry_fold(p.phone), $term) > 0
        OR instr(registry_fold(COALESCE(r.email, '')), $term) > 0
        OR instr(COALESCE(r.reference_key, ''), $term) > 0
        OR ($phone <> '' AND instr(registry_digits(p.phone), $phone) > 0)
        OR ($birthDate <> '' AND p.birth_date = $birthDate)
        OR ($number <> '' AND CAST(p.patient_number AS TEXT) = $number))
      AND ($fFirstName = '' OR instr(registry_fold(p.first_name), $fFirstName) > 0)
      AND ($fLastName = '' OR instr(registry_fold(p.last_name), $fLastName) > 0)
      AND ($fPhoneGiven = 0 OR ($fPhone <> '' AND instr(registry_digits(p.phone), $fPhone) > 0))
      AND ($fAddress = '' OR instr(registry_fold(COALESCE(r.address, '')), $fAddress) > 0)
      AND ($fCity = '' OR instr(registry_fold(COALESCE(r.city, '')), $fCity) > 0)
      AND ($fPostalCode = '' OR instr(registry_fold(COALESCE(r.postal_code, '')), $fPostalCode) > 0)
      AND ($fReference = '' OR instr(COALESCE(r.reference_key, ''), $fReference) > 0)
      AND ($fEmail = '' OR instr(registry_fold(COALESCE(r.email, '')), $fEmail) > 0)
      AND ($fBirthDate = '' OR p.birth_date = $fBirthDate)
      ${withGuarantor ? 'AND ' + guarantorCondition : ''}
    ORDER BY ($number <> '' AND CAST(p.patient_number AS TEXT) = $number) DESC,
      registry_fold(p.last_name), registry_fold(p.first_name), p.id LIMIT 26 OFFSET $offset`;
  let searchAll;
  let searchGuarantor;
  const householdsCheck = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'patient_households'");
  const duplicates = db.prepare(`SELECT ${summaryColumns} ${joined}
    WHERE p.id <> $id
      AND ($candidate IS NULL OR p.id = $candidate)
      AND p.id NOT IN (SELECT value FROM json_each($reviewed))
      AND registry_fold(p.first_name) = $firstName AND registry_fold(p.last_name) = $lastName
      AND ((p.birth_date = $birthDate OR p.birth_date = '' OR $birthDate = '')
        OR ($phone <> '' AND registry_digits(p.phone) = $phone)
        OR ($email <> '' AND registry_fold(COALESCE(r.email, '')) = $email))
    ORDER BY r.archived_at IS NOT NULL, p.id LIMIT 12`);
  const referenceOwner = db.prepare('SELECT patient_id FROM patient_registration WHERE reference_key = ?');
  const incomingDuplicates = db.prepare('SELECT patient_id FROM patient_registration WHERE duplicate_of = ? LIMIT 1');
  const duplicateLink = db.prepare('UPDATE patient_registration SET duplicate_of = ? WHERE patient_id = ?');
  const put = db.prepare(`INSERT INTO patient_registration
    (patient_id, version, email, address, city, postal_code, country, preferred_language,
      preferred_contact_channel, preferred_confirmation_channel, preferred_recall_channel, reference, reference_key, archived_at, referral_source,
      deceased_on, consent_sms, consent_email, consent_marketing, sex, fee_schedule_id, inactive)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(patient_id) DO UPDATE SET
    version=excluded.version, email=excluded.email, address=excluded.address, city=excluded.city,
    postal_code=excluded.postal_code, country=excluded.country, preferred_language=excluded.preferred_language,
    preferred_contact_channel=excluded.preferred_contact_channel,
    preferred_confirmation_channel=excluded.preferred_confirmation_channel, preferred_recall_channel=excluded.preferred_recall_channel,
    reference=excluded.reference, reference_key=excluded.reference_key, archived_at=excluded.archived_at,
    referral_source=excluded.referral_source, deceased_on=excluded.deceased_on, consent_sms=excluded.consent_sms,
    consent_email=excluded.consent_email, consent_marketing=excluded.consent_marketing, sex=excluded.sex,
    fee_schedule_id=excluded.fee_schedule_id, inactive=excluded.inactive`);
  const record = db.prepare(`INSERT INTO patient_registration_events (patient_id, action, fields, actor, occurred_at)
    VALUES (?, ?, ?, ?, ?)`);
  const history = db.prepare(`SELECT action, fields, actor, occurred_at AS occurredAt FROM patient_registration_events
    WHERE patient_id = ? ORDER BY sequence DESC LIMIT 50`);

  function get(id) {
    const patient = profile.get(id);
    if (!patient) return null;
    if (!patient.mergedAt) delete patient.mergedAt;
    patient.inactive = Boolean(patient.inactive);
    return patient;
  }

  function current(id, version) {
    const patient = get(id);
    if (!patient) throw new PatientError(404, 'Paziente non trovato.');
    if (version !== patient.version) throw new PatientError(409, 'L’anagrafica è cambiata. Ricarica e riprova.', { code: 'stale-patient' });
    return patient;
  }

  function saveExtension(patient, version, archivedAt, inactive = Boolean(patient.inactive)) {
    const { id, email, address, city, postalCode, country, preferredLanguage, reference,
      preferredContactChannel, preferredConfirmationChannel, preferredRecallChannel, referralSource = '',
      deceasedOn = '', consentSms = '', consentEmail = '', consentMarketing = '', sex = '', feeScheduleId = '' } = patient;
    const key = reference ? fold(reference) : null;
    const owner = referenceOwner.get(key);
    if (owner && owner.patient_id !== id) throw new PatientError(409, 'Il numero scheda è già assegnato a un paziente.');
    put.run(id, version, email, address, city, postalCode, country, preferredLanguage,
      preferredContactChannel, preferredConfirmationChannel, preferredRecallChannel, reference, key, archivedAt, referralSource,
      deceasedOn, consentSms, consentEmail, consentMarketing, sex, feeScheduleId, inactive ? 1 : 0);
  }

  function possibleDuplicates(patient, reviewed = [], candidate = null) {
    const phone = digits(patient.phone);
    return duplicates.all({
      id: patient.id ?? '', firstName: fold(patient.firstName), lastName: fold(patient.lastName),
      birthDate: patient.birthDate, phone: phone.length >= 7 ? phone : '', email: fold(patient.email),
      reviewed: JSON.stringify(reviewed), candidate,
    });
  }

  function assertDuplicates(patient, acknowledged) {
    const accepted = Array.isArray(acknowledged) ? acknowledged.filter(id => typeof id === 'string') : [];
    const found = possibleDuplicates(patient, accepted);
    if (found.length) {
      throw new PatientError(409, 'Verifica i possibili duplicati prima di salvare.', { duplicates: found });
    }
    return accepted.length > 0 && possibleDuplicates(patient).length > 0;
  }

  function event(id, action, fields, actor) {
    record.run(id, action, JSON.stringify(fields), actor?.name ?? 'Demo locale', new Date().toISOString());
  }

  // Un listino nuovo deve esistere ed essere attivo; quello già assegnato resta anche se disattivato.
  let scheduleQuery;
  function requireFeeSchedule(id, previous = '') {
    if (!id || id === previous) return;
    scheduleQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'fee_schedules'").get()
      ? db.prepare("SELECT 1 FROM fee_schedules WHERE id = ? AND active = 1") : false;
    if (!scheduleQuery || !scheduleQuery.get(id)) throw new TypeError('Scegli un listino attivo.');
  }

  function register(body, actor) {
    return write(() => {
      const base = patients.validate(body);
      const extra = extension(body, patients.today?.());
      requireFeeSchedule(extra.feeScheduleId);
      const acknowledged = assertDuplicates({ ...base, ...extra }, body.duplicateIds);
      const patient = patients.create(base);
      saveExtension({ ...patient, ...extra }, 1, null, false);
      event(patient.id, acknowledged ? 'created-after-duplicate-check' : 'created', [], actor);
      onSaved(patient.id, 'created');
      return get(patient.id);
    });
  }

  function update(id, version, body, actor) {
    return write(() => {
      const previous = current(id, version);
      const merged = { ...previous, ...body };
      const next = { ...patients.validate(merged), ...extension(merged, patients.today?.()), id };
      requireFeeSchedule(next.feeScheduleId, previous.feeScheduleId);
      const fields = profileFields.filter(key => previous[key] !== next[key]);
      if (!fields.length) return previous;
      const checked = fields.some(key => ['firstName', 'lastName', 'birthDate', 'email', 'phone'].includes(key))
        && assertDuplicates(next, body.duplicateIds);
      patients.updateBase(id, next);
      saveExtension(next, version + 1, previous.archivedAt, Boolean(previous.inactive) && !next.deceasedOn);
      onChanged(previous, next);
      event(id, checked ? 'updated-after-duplicate-check' : 'updated', fields, actor);
      onSaved(id, 'updated');
      return get(id);
    });
  }

  function assertCanArchive(id) {
    if (hasFutureVisits(id)) throw new PatientError(409, 'Annulla o completa gli appuntamenti in programma prima di archiviare il paziente.');
    if (incomingDuplicates.get(id)) throw new PatientError(409, 'La scheda principale ha duplicati collegati.');
    if (isHouseholdContact(id)) throw new PatientError(409, 'Sostituisci o rimuovi il referente o il garante del nucleo prima di archiviare.');
  }

  // Stato della scheda: attivo, inattivo oppure archiviato. Il decesso resta legato alla data del decesso.
  function setStatus(id, version, status, actor) {
    if (!['active', 'inactive', 'archived'].includes(status)) throw new TypeError('Stato paziente non valido.');
    return write(() => {
      const patient = current(id, version);
      const archived = Boolean(patient.archivedAt);
      const inactive = Boolean(patient.inactive);
      if (status === 'archived') {
        if (archived) return patient;
        assertCanArchive(id);
        saveExtension(patient, version + 1, new Date().toISOString(), false);
        event(id, 'archived', [], actor);
      } else if (status === 'inactive') {
        if (archived) throw new PatientError(409, 'Riattiva il paziente prima di segnarlo come inattivo.');
        if (patient.mergedAt) throw new PatientError(409, 'La scheda è stata unita a un’altra e non può cambiare stato.');
        if (patient.deceasedOn) throw new PatientError(409, 'Il paziente è deceduto: non può essere segnato come inattivo.');
        if (inactive) return patient;
        saveExtension({ ...patient, inactive: true }, version + 1, patient.archivedAt, true);
        event(id, 'inactivated', [], actor);
      } else {
        if (!archived && !inactive) return patient;
        if (patient.mergedAt) throw new PatientError(409, 'La scheda è stata unita a un’altra e non può essere riattivata.');
        saveExtension({ ...patient, inactive: false }, version + 1, null, false);
        if (patient.duplicateOf) duplicateLink.run(null, id);
        event(id, 'reactivated', [], actor);
      }
      onSaved(id, 'updated');
      return get(id);
    });
  }

  function changeStatus(id, version, archived, actor) {
    return setStatus(id, version, typeof archived === 'string' ? archived : archived ? 'archived' : 'active', actor);
  }

  function linkDuplicate(id, version, primaryId, actor) {
    return write(() => {
      const patient = current(id, version);
      if (patient.mergedAt) throw new PatientError(409, 'La scheda è già stata unita a un’altra.');
      const primary = get(primaryId);
      if (primary?.archivedAt || !primary || !possibleDuplicates(patient, [], primaryId).length) {
        throw new PatientError(400, 'Scegli una scheda principale attiva tra i possibili duplicati.');
      }
      assertCanArchive(id);
      if (patient.duplicateOf === primaryId) return patient;
      saveExtension(patient, version + 1, patient.archivedAt ?? new Date().toISOString(), false);
      duplicateLink.run(primaryId, id);
      event(id, 'duplicate-linked', [], actor);
      event(primaryId, 'duplicate-received', [], actor);
      onSaved(id, 'updated');
      return get(id);
    });
  }

  // Importazione di anagrafiche: valida ogni riga, salta i possibili duplicati e scrive tutto o niente.
  const exportRows = db.prepare(`SELECT p.first_name AS firstName, p.last_name AS lastName, COALESCE(p.birth_date, '') AS birthDate,
    COALESCE(p.phone, '') AS phone, COALESCE(r.email, '') AS email, COALESCE(r.address, '') AS address, COALESCE(r.city, '') AS city,
    COALESCE(r.postal_code, '') AS postalCode, COALESCE(r.country, '') AS country, COALESCE(r.reference, '') AS reference
    FROM patients p LEFT JOIN patient_registration r ON r.patient_id = p.id
    WHERE r.archived_at IS NULL ORDER BY p.last_name, p.first_name`);
  function importPatients(rows, { apply = false, actor } = {}) {
    const run = () => {
      const seen = new Set();
      const results = rows.map(({ line, values }) => {
        try {
          const base = patients.validate({ birthDate: '', phone: '', ...values });
          const extra = { ...extension(values), feeScheduleId: '' };
          const key = fold(base.firstName) + '|' + fold(base.lastName) + '|' + base.birthDate;
          if (seen.has(key)) return { line, status: 'duplicate', message: 'Riga ripetuta nel file.' };
          seen.add(key);
          const found = possibleDuplicates({ ...base, ...extra });
          if (found.length) return { line, status: 'duplicate', message: 'Possibile duplicato di ' + found[0].firstName + ' ' + found[0].lastName + '.' };
          if (extra.reference && referenceOwner.get(fold(extra.reference))) {
            return { line, status: 'error', message: 'Il numero scheda è già assegnato a un paziente.' };
          }
          return { line, status: 'new', patient: { ...base, ...extra } };
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          return { line, status: 'error', message: error.message };
        }
      });
      const summary = { total: rows.length, new: 0, duplicate: 0, error: 0 };
      for (const result of results) summary[result.status]++;
      if (apply) {
        if (summary.error) throw new PatientError(409, 'Correggi le righe con errori prima di importare.', { rows: results });
        for (const result of results.filter(item => item.status === 'new')) {
          const created = patients.create(result.patient);
          saveExtension({ ...created, ...result.patient, id: created.id }, 1, null, false);
          event(created.id, 'created', ['import'], actor);
          onSaved(created.id, 'created');
          result.id = created.id;
        }
      }
      return { summary, rows: results.map(({ patient, ...rest }) => rest) };
    };
    return apply ? write(run) : run();
  }

  // Recapiti già validati copiati da una scheda unita; il chiamante tiene la transazione di scrittura.
  function fillWithin(id, values) {
    const previous = get(id);
    const next = { ...previous, ...values };
    patients.updateBase(id, next);
    saveExtension(next, previous.version + 1, previous.archivedAt);
    onChanged(previous, next);
    onSaved(id, 'updated');
    return get(id);
  }

  // Revoca del consenso a un canale da un messaggio del paziente (parola chiave STOP).
  // Chiamata nella transazione del chiamante; restituisce false se il consenso era già negato.
  function revokeConsentWithin(id, channel, actor) {
    const patient = get(id);
    const key = channel === 'email' ? 'consentEmail' : 'consentSms';
    if (!patient || patient[key] === 'no') return false;
    saveExtension({ ...patient, [key]: 'no' }, patient.version + 1, patient.archivedAt);
    event(id, 'updated', [key], actor);
    return true;
  }

  return {
    get, register, update, changeStatus, setStatus, linkDuplicate, event, importPatients, fillWithin, revokeConsentWithin,
    duplicateCandidates(id) {
      const patient = get(id);
      if (!patient) throw new PatientError(404, 'Paziente non trovato.');
      return possibleDuplicates(patient);
    },
    search(query, { status = 'active', page = 1, extended = false, filters = {}, guarantor = false } = {}) {
      const text = String(query ?? '');
      const trimmed = text.trim();
      const birthDateFilter = String(filters.birthDate ?? '').trim();
      const parsedBirthDate = birthDateFilter ? searchBirthDate(birthDateFilter) : '';
      if (birthDateFilter && !parsedBirthDate) {
        throw new TypeError('Data di nascita non valida: usa GG/MM/AAAA o AAAA-MM-GG.');
      }
      const phone = /^[\d\s+().-]+$/.test(text) ? digits(text) : '';
      const numberMatch = /^#?(\d+)$/.exec(trimmed);
      const number = numberMatch ? numberMatch[1].replace(/^0+(?=\d)/, '') : '';
      const phoneFilterText = String(filters.phone ?? '').trim();
      if (guarantor && !householdsCheck.get()) return { patients: [], hasMore: false };
      const statement = guarantor
        ? (searchGuarantor ??= db.prepare(searchQuery(true)))
        : (searchAll ??= db.prepare(searchQuery(false)));
      const filterText = key => fold(String(filters[key] ?? '').trim());
      const rows = statement.all({
        term: fold(text), status, phone: phone.length >= 4 ? phone : '', birthDate: searchBirthDate(text), number,
        offset: (page - 1) * 25,
        fFirstName: filterText('firstName'), fLastName: filterText('lastName'),
        fPhoneGiven: phoneFilterText ? 1 : 0, fPhone: phoneFilterText ? digits(phoneFilterText) : '',
        fAddress: filterText('address'), fCity: filterText('city'), fPostalCode: filterText('postalCode'),
        fReference: filterText('reference'), fEmail: filterText('email'), fBirthDate: parsedBirthDate,
        ...(guarantor && { today: patients.today?.() ?? new Date().toISOString().slice(0, 10) }),
      });
      return {
        patients: rows.slice(0, 25).map(({ email, reference, archivedAt, inactive, deceasedOn, ...base }) =>
          extended
            ? { ...base, email, reference, archivedAt, inactive: Boolean(inactive), ...(deceasedOn && { deceasedOn }) }
            : base),
        hasMore: rows.length > 25,
      };
    },
    history: id => history.all(id).map(row => ({ ...row, fields: JSON.parse(row.fields) })),
    // Anagrafiche attive per l'esportazione, con le colonne dell'importazione CSV.
    exportActive: () => exportRows.all(),
  };
}
