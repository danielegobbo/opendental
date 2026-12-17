import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const minutesToMilliseconds = 60_000;
const schema = 'opendental-web.patient-exchange';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const timestamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const toothPattern = /^(?:[1-4][1-8]|[5-8][1-5])$/;
const statuses = new Set(['scheduled', 'broken', 'completed']);
const maxRecords = 500;
const confirmationLifetime = 15 * 60_000;

export class ExchangeError extends Error {
  constructor(message, errors = [], status) {
    super(message);
    this.errors = errors;
    this.status = status;
  }
}

const validId = value => typeof value === 'string' && uuid.test(value);
const validTimestamp = value => typeof value === 'string' && timestamp.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const recallConflict = date => `Richiamo del ${date}: la scadenza o l’identificativo sono già presenti.`;

function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)
    && Number.isFinite(Date.parse(value + 'T00:00:00.000Z'))
    && new Date(value + 'T00:00:00.000Z').toISOString().slice(0, 10) === value;
}

function readMapping(value, validKey) {
  if (!Array.isArray(value) || value.length > maxRecords) throw new ExchangeError('Associazione di destinazione non valida.');
  const targets = new Map();
  for (const entry of value) {
    const { sourceId, targetId } = entry ?? {};
    if (!validKey(sourceId) || !validKey(targetId) || targets.has(sourceId)) {
      throw new ExchangeError('Associazione di destinazione non valida.');
    }
    targets.set(sourceId, targetId);
  }
  return [...targets].sort(([left], [right]) => left.localeCompare(right));
}

function readImportOptions(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)
    || (options.includeRecalls !== undefined && typeof options.includeRecalls !== 'boolean')) {
    throw new ExchangeError('Opzioni di importazione non valide.');
  }
  const chairId = value => typeof value === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(value);
  return {
    includeRecalls: options.includeRecalls === true,
    operatories: readMapping(options.operatories ?? [], chairId),
    providers: readMapping(options.providers ?? [], validId),
  };
}

// Accumula gli errori per riga così l'anteprima può mostrare tutte le correzioni.
function readFile(data) {
  const errors = [];
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.schema !== schema || ![1, 2].includes(data.version)) {
    throw new ExchangeError('Formato di scambio non valido.');
  }
  const { version, subjectId } = data;
  const importOptions = readImportOptions(version === 2 ? data.importOptions : undefined);
  if (version === 2 && (!validId(subjectId) || !validTimestamp(data.exportedAt))) {
    throw new ExchangeError('Identificativo paziente o data di esportazione non validi.');
  }
  if (!Array.isArray(data.appointments) || !Array.isArray(data.procedures)) {
    throw new ExchangeError('Formato di scambio non valido: mancano appuntamenti o prestazioni.');
  }
  if (data.appointments.length + data.procedures.length > maxRecords) {
    throw new ExchangeError(`Il file supera il limite di ${maxRecords} record.`);
  }
  if (importOptions.includeRecalls && !Array.isArray(data.recalls)) throw new ExchangeError('Il file non contiene richiami da importare.');
  if (importOptions.includeRecalls && data.appointments.length + data.procedures.length + data.recalls.length > maxRecords) {
    throw new ExchangeError(`Il file supera il limite di ${maxRecords} record.`);
  }
  const seen = new Set();
  const appointments = data.appointments.map((entry, index) => {
    const where = `Appuntamento ${index + 1}`;
    if (!entry || typeof entry !== 'object') return errors.push(where + ': record non valido.') && null;
    const problems = [];
    if (typeof entry.id !== 'string' || !uuid.test(entry.id)) problems.push('identificativo non valido');
    else if (seen.has(entry.id)) problems.push('identificativo ripetuto nel file');
    else seen.add(entry.id);
    const ms = validTimestamp(entry.beginsAt) ? Date.parse(entry.beginsAt) : NaN;
    if (!Number.isFinite(ms) || ms % (5 * minutesToMilliseconds) !== 0
      || ms < Date.UTC(2000, 0, 1) || ms >= Date.UTC(2100, 0, 1)) {
      problems.push('inizio UTC non valido o non allineato a 5 minuti');
    }
    if (!Number.isSafeInteger(entry.durationMinutes) || entry.durationMinutes < 5 || entry.durationMinutes > 540
      || entry.durationMinutes % 5 !== 0) {
      problems.push('durata non valida (5–540 minuti, multipli di 5)');
    }
    if (typeof entry.operatoryId !== 'string' || !entry.operatoryId) problems.push('poltrona mancante');
    if (!statuses.has(entry.status)) problems.push('stato non valido');
    if (version === 2) {
      if (typeof entry.pattern !== 'string' || !/^[X/]{1,108}$/.test(entry.pattern)
        || entry.pattern.length * 5 !== entry.durationMinutes) problems.push('schema temporale non valido');
      if (entry.providerId !== null && !validId(entry.providerId)) problems.push('identificativo operatore non valido');
      if (entry.status === 'completed' ? !validTimestamp(entry.completedAt) : entry.completedAt !== null) {
        problems.push('data di completamento non valida per lo stato');
      }
    }
    if (problems.length) {
      errors.push(where + ': ' + problems.join(', ') + '.');
      return null;
    }
    return {
      id: entry.id, startMinute: ms / minutesToMilliseconds, durationMinutes: entry.durationMinutes,
      operatoryId: entry.operatoryId, status: entry.status, beginsAt: entry.beginsAt,
      pattern: version === 2 ? entry.pattern : 'X'.repeat(entry.durationMinutes / 5),
      providerId: version === 2 ? entry.providerId : null,
      completedAt: version === 2 ? entry.completedAt : null,
    };
  });
  const procedures = data.procedures.map((entry, index) => {
    const where = `Prestazione ${index + 1}`;
    if (!entry || typeof entry !== 'object') return errors.push(where + ': record non valido.') && null;
    const problems = [];
    if (typeof entry.id !== 'string' || !uuid.test(entry.id)) problems.push('identificativo non valido');
    else if (seen.has(entry.id)) problems.push('identificativo ripetuto nel file');
    else seen.add(entry.id);
    if (typeof entry.code !== 'string' || !entry.code || entry.code.length > 40) problems.push('codice mancante');
    if (typeof entry.tooth !== 'string' || (entry.tooth !== '' && !toothPattern.test(entry.tooth))) problems.push('dente FDI non valido');
    if (!validDate(entry.date)) problems.push('data non valida');
    if (version === 2) {
      if (!Number.isSafeInteger(entry.quantity) || entry.quantity < 1 || entry.quantity > 1000) problems.push('quantità non valida');
      if (typeof entry.surfaces !== 'string' || !/^[MODBLVP]{0,5}$/.test(entry.surfaces)
        || new Set(entry.surfaces).size !== entry.surfaces.length || (entry.surfaces && !entry.tooth)) {
        problems.push('superfici del dente non valide');
      }
    }
    if (problems.length) {
      errors.push(where + ': ' + problems.join(', ') + '.');
      return null;
    }
    return {
      id: entry.id, code: entry.code, tooth: entry.tooth, date: entry.date,
      quantity: version === 2 ? entry.quantity : 1, surfaces: version === 2 ? entry.surfaces : '',
    };
  });
  const recalls = importOptions.includeRecalls ? data.recalls.flatMap((entry, index) => {
    if (!validId(entry?.id) || !validDate(entry.dueDate) || !/^20/.test(entry.dueDate) || seen.has(entry.id)) {
      errors.push(`Richiamo ${index + 1}: identificativo o scadenza non validi oppure identificativo ripetuto.`);
      return [];
    }
    seen.add(entry.id);
    return [{ id: entry.id, dueDate: entry.dueDate }];
  }) : [];
  const optionalCollections = ['treatmentPlans', 'recalls'].filter(key => Array.isArray(data[key]) && data[key].length);
  return { version, subjectId, appointments, procedures, recalls, errors, optionalCollections, importOptions };
}

// onAppointmentImported(id) segnala, nella transazione, gli appuntamenti importati (interfaccia HL7).
export function attachExchangeStore(db, { availability, onAppointmentImported = () => {} } = {}) {
  const confirmationKey = randomBytes(32);
  const appointmentsFor = db.prepare(`
    SELECT id, start_minute AS startMinute, length(pattern) * 5 AS durationMinutes,
      pattern, provider_id AS providerId, completed_at AS completedAt,
      operatory_id AS operatoryId, CASE WHEN completed_at IS NOT NULL THEN 'completed' ELSE status END AS status
    FROM appointments WHERE patient_id = ? ORDER BY start_minute, id
  `);
  const proceduresFor = db.prepare(`
    SELECT id, code, tooth, date, quantity, surfaces
    FROM clinical_procedures WHERE patient_id = ? AND status NOT IN ('planned', 'referred', 'condition') ORDER BY date, id
  `);
  const appointmentById = db.prepare(`
    SELECT patient_id AS patientId, start_minute AS startMinute, length(pattern) * 5 AS durationMinutes,
      pattern, provider_id AS providerId, completed_at AS completedAt,
      operatory_id AS operatoryId, CASE WHEN completed_at IS NOT NULL THEN 'completed' ELSE status END AS status
    FROM appointments WHERE id = ?
  `);
  const procedureById = db.prepare('SELECT patient_id AS patientId, code, tooth, date, quantity, surfaces FROM clinical_procedures WHERE id = ?');
  const overlap = db.prepare(`
    SELECT id FROM appointments
    WHERE operatory_id = ? AND status = 'scheduled' AND completed_at IS NULL
      AND start_minute < ? AND start_minute + length(pattern) * 5 > ? LIMIT 1
  `);
  const patientOverlap = db.prepare(`
    SELECT id FROM appointments
    WHERE patient_id = ? AND status = 'scheduled' AND completed_at IS NULL
      AND start_minute < ? AND start_minute + length(pattern) * 5 > ? LIMIT 1
  `);
  const patientNameFor = db.prepare('SELECT first_name AS firstName, last_name AS lastName FROM patients WHERE id = ?');
  let patientRegistration;
  let recallRuleCodes;
  const insertAppointment = db.prepare(`
    INSERT INTO appointments (id, patient_id, patient_name, operatory_id, start_minute, pattern, status, version, completed_at, provider_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);
  const insertProcedure = db.prepare(`
    INSERT INTO clinical_procedures (id, patient_id, code, label, quantity, tooth, date, note, created_at, surfaces)
    VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?)
  `);
  const plansFor = db.prepare(`
    SELECT plan.id, plan.status, plan.created_at AS createdAt, line.code, line.tooth, line.quantity
    FROM treatment_plans AS plan JOIN treatment_plan_lines AS line ON line.plan_id = plan.id
    WHERE plan.patient_id = ? ORDER BY plan.created_at, plan.id, line.position
  `);
  const recallsFor = db.prepare(`
    SELECT id, due_date AS dueDate FROM patient_recalls WHERE patient_id = ? AND status = 'pending' ORDER BY due_date, id
  `);
  const recallById = db.prepare(`
    SELECT patient_id AS patientId, due_date AS dueDate, status FROM patient_recalls WHERE id = ?
  `);
  const pendingRecallForDate = db.prepare(`
    SELECT 1 FROM patient_recalls WHERE patient_id = ? AND due_date = ? AND status = 'pending' LIMIT 1
  `);
  const insertRecall = db.prepare(`
    INSERT INTO patient_recalls (id, patient_id, title, due_date, status, version, created_at)
    VALUES (?, ?, ?, ?, 'pending', 1, ?)
  `);
  const destinationProviders = db.prepare('SELECT id, name FROM agenda_providers ORDER BY name COLLATE NOCASE, id');
  const agendaRange = db.prepare(`
    SELECT id, start_minute AS startMinute, length(pattern) * 5 AS durationMinutes, operatory_id AS operatoryId,
      CASE WHEN completed_at IS NOT NULL THEN 'completed' ELSE status END AS status, patient_id AS patientId
    FROM appointments WHERE start_minute >= ? AND start_minute < ? ORDER BY start_minute, operatory_id, id
  `);

  function confirmationDigest(patientId, file) {
    return createHash('sha256').update(JSON.stringify([patientId, file])).digest('hex');
  }

  function planDigest(result) {
    return createHash('sha256').update(JSON.stringify([result.summary, result.create, result.recallRules])).digest('hex');
  }

  function sign(patientId, file, claims) {
    return createHmac('sha256', confirmationKey).update(confirmationDigest(patientId, file) + '.' + claims).digest();
  }

  function verifyConfirmation(patientId, file, result, confirmation) {
    const token = confirmation?.token;
    const invalid = 'Anteprima scaduta o modificata. Verifica di nuovo il file.';
    if (typeof token !== 'string' || !/^\d{13}\.[\da-f]{64}\.[\da-f]{64}$/.test(token)) {
      throw new ExchangeError(invalid, [], 409);
    }
    const [expires, plan, signature] = token.split('.');
    if (Date.now() > Number(expires)
      || !timingSafeEqual(sign(patientId, file, expires + '.' + plan), Buffer.from(signature, 'hex'))) {
      throw new ExchangeError(invalid, [], 409);
    }
    if (result.requiresPatientMapping && confirmation.mapPatient !== true) {
      throw new ExchangeError('Conferma l’associazione al paziente selezionato.', [], 409);
    }
    // L'eventuale ripetizione del commit è innocua se tutti i record sono già presenti identici.
    if (Object.values(result.create).some(records => records.length > 0) && plan !== planDigest(result)) {
      throw new ExchangeError(invalid, [], 409);
    }
  }

  function resolveSchedule(file, { operatoryIds, operatoryLabels, allowSchedulingMapping = false }, errors) {
    const operatories = new Map(file.importOptions.operatories);
    const providers = new Map(file.importOptions.providers);
    if ((operatories.size || providers.size) && !allowSchedulingMapping) {
      throw new ExchangeError('Operazione non consentita per il tuo ruolo.', [], 403);
    }
    const appointments = file.appointments.filter(Boolean);
    const sourceOperatories = [...new Set(appointments.map(item => item.operatoryId))];
    const sourceProviders = [...new Set(appointments.map(item => item.providerId).filter(Boolean))];
    let schedulingMapping;
    if (file.version === 2 && allowSchedulingMapping && appointments.length) {
      const localProviders = destinationProviders.all().map(row => ({ ...row }));
      const localProviderIds = new Set(localProviders.map(item => item.id));
      for (const [source, target] of operatories) {
        if (!sourceOperatories.includes(source) || !operatoryIds.includes(target)) errors.push('Associazione poltrona non valida.');
      }
      for (const [source, target] of providers) {
        if (!sourceProviders.includes(source) || !localProviderIds.has(target)) errors.push('Associazione operatore non valida.');
      }
      schedulingMapping = {
        operatories: sourceOperatories.map(sourceId => ({
          sourceId, targetId: operatories.get(sourceId) ?? (operatoryIds.includes(sourceId) ? sourceId : ''),
        })),
        providers: sourceProviders.map(sourceId => ({
          sourceId, targetId: providers.get(sourceId) ?? (localProviderIds.has(sourceId) ? sourceId : ''),
        })),
        destinations: { operatories: operatoryLabels ?? operatoryIds.map(id => ({ id, name: id })), providers: localProviders },
      };
    } else if (operatories.size || providers.size) {
      errors.push('Associazione di destinazione non valida.');
    }
    return {
      appointments: appointments.map(entry => ({
        ...entry,
        operatoryId: operatories.get(entry.operatoryId) ?? entry.operatoryId,
        providerId: providers.get(entry.providerId) ?? entry.providerId,
      })),
      schedulingMapping,
    };
  }

  function get(patientId, { include = [], version = 1 } = {}) {
    if (![1, 2].includes(version)) throw new ExchangeError('Versione di scambio non supportata.');
    // Legge tutte le raccolte dallo stesso snapshot SQLite.
    db.exec('SAVEPOINT export_patient_exchange');
    try {
      const result = {
        schema,
        version,
        exportedAt: new Date().toISOString(),
        subjectId: patientId,
        appointments: appointmentsFor.all(patientId).map(({ startMinute, pattern, providerId, completedAt, ...appointment }) => ({
          ...appointment,
          beginsAt: new Date(startMinute * minutesToMilliseconds).toISOString(),
          ...(version === 2 && { pattern, providerId, completedAt }),
        })),
        procedures: proceduresFor.all(patientId).map(({ quantity, surfaces, ...row }) => ({
          ...row, ...(version === 2 && { quantity, surfaces }),
        })),
      };
      if (include.includes('plans')) {
        const plans = new Map();
        for (const { id, status, createdAt, code, tooth, quantity } of plansFor.all(patientId)) {
          if (!plans.has(id)) plans.set(id, { id, status, createdAt, lines: [] });
          plans.get(id).lines.push({ code, tooth, quantity });
        }
        result.treatmentPlans = [...plans.values()];
      }
      if (include.includes('recalls')) result.recalls = recallsFor.all(patientId).map(row => ({ ...row }));
      return result;
    } finally {
      db.exec('RELEASE export_patient_exchange');
    }
  }

  // Anteprima: non scrive nulla. Distingue record nuovi, già presenti identici e conflitti.
  function preview(patientId, file, options) {
    const { operatoryIds, findProcedure, canImportRecalls = false } = options;
    const { includeRecalls } = file.importOptions;
    if (includeRecalls && !canImportRecalls) throw new ExchangeError('Operazione non consentita per il tuo ruolo.', [], 403);
    const errors = [...file.errors];
    const warnings = [];
    const create = { appointments: [], procedures: [], recalls: [] };
    const existing = { appointments: 0, procedures: 0, recalls: 0 };
    const requiresPatientMapping = file.subjectId !== patientId;
    if (requiresPatientMapping) {
      warnings.push('Il file è stato esportato per un altro paziente: i record verranno associati al paziente selezionato.');
    }
    if (file.optionalCollections.includes('treatmentPlans')) warnings.push('I piani di cura sono disponibili in sola esportazione.');
    if (file.optionalCollections.includes('recalls') && !includeRecalls) warnings.push('I richiami del file sono esclusi da questa importazione.');
    if (file.version === 2) {
      patientRegistration ??= db.prepare('SELECT archived_at AS archivedAt FROM patient_registration WHERE patient_id = ?');
      if (patientRegistration.get(patientId)?.archivedAt) errors.push('Riattiva il paziente prima di importare.');
    }
    const { appointments, schedulingMapping } = resolveSchedule(file, options, errors);
    const planned = [];
    for (const entry of appointments) {
      if (!operatoryIds.includes(entry.operatoryId)) {
        errors.push(`Appuntamento ${entry.beginsAt}: poltrona ${entry.operatoryId} inesistente.`);
        continue;
      }
      const current = appointmentById.get(entry.id);
      if (current) {
        const same = current.patientId === patientId && current.startMinute === entry.startMinute
          && current.durationMinutes === entry.durationMinutes && current.operatoryId === entry.operatoryId
          && current.status === entry.status && (file.version === 1 || (current.pattern === entry.pattern
            && current.providerId === entry.providerId && current.completedAt === entry.completedAt));
        if (same) existing.appointments++;
        else errors.push(`Appuntamento ${entry.beginsAt}: l’identificativo esiste già con dati diversi o per un altro paziente.`);
        continue;
      }
      const end = entry.startMinute + entry.durationMinutes;
      if (entry.status === 'scheduled') {
        const concurrent = planned.filter(other => other.startMinute < end && other.startMinute + other.durationMinutes > entry.startMinute);
        const clash = overlap.get(entry.operatoryId, end, entry.startMinute) || concurrent.some(other => other.operatoryId === entry.operatoryId);
        if (clash) {
          errors.push(`Appuntamento ${entry.beginsAt}: si sovrappone a un altro appuntamento sulla poltrona ${entry.operatoryId}.`);
          continue;
        }
        if (patientOverlap.get(patientId, end, entry.startMinute) || concurrent.length > 0) {
          errors.push(`Appuntamento ${entry.beginsAt}: il paziente ha un altro appuntamento nella stessa fascia.`);
          continue;
        }
        if (availability?.chairBlocks(entry).length) {
          errors.push(`Appuntamento ${entry.beginsAt}: la poltrona ha un blocco in questa fascia.`);
          continue;
        }
        if (entry.providerId) {
          if (availability) {
            try {
              availability.checkProvider(entry, false);
            } catch (error) {
              if (!error.status) throw error;
              errors.push(`Appuntamento ${entry.beginsAt}: ${error.message}`);
              continue;
            }
          } else {
            throw new ExchangeError('Verifica operatori non disponibile.');
          }
        }
        planned.push(entry);
      } else if (entry.providerId) {
        try {
          if (!availability) throw new ExchangeError('Verifica operatori non disponibile.');
          availability.requireProvider(entry.providerId);
        } catch (error) {
          if (!error.status) throw error;
          errors.push(`Appuntamento ${entry.beginsAt}: ${error.message}`);
          continue;
        }
      }
      create.appointments.push(entry);
    }
    for (const entry of file.procedures.filter(Boolean)) {
      const current = procedureById.get(entry.id);
      if (current) {
        const same = current.patientId === patientId && current.code === entry.code && current.tooth === entry.tooth
          && current.date === entry.date && (file.version === 1 || (current.quantity === entry.quantity && current.surfaces === entry.surfaces));
        if (same) existing.procedures++;
        else errors.push(`Prestazione ${entry.code} del ${entry.date}: l’identificativo esiste già con dati diversi o per un altro paziente.`);
        continue;
      }
      const procedure = findProcedure(entry.code);
      if (!procedure) {
        errors.push(`Prestazione ${entry.code} del ${entry.date}: codice assente dal listino.`);
        continue;
      }
      create.procedures.push({ ...entry, label: procedure.label });
    }
    const plannedRecallDates = new Set();
    for (const entry of file.recalls) {
      const current = recallById.get(entry.id);
      if (current?.patientId === patientId && current.status === 'pending' && current.dueDate === entry.dueDate) {
        existing.recalls++;
      } else if (current || pendingRecallForDate.get(patientId, entry.dueDate) || plannedRecallDates.has(entry.dueDate)) {
        errors.push(recallConflict(entry.dueDate));
      } else {
        plannedRecallDates.add(entry.dueDate);
        create.recalls.push(entry);
      }
    }
    // Le regole di richiamo valgono anche per le prestazioni importate: l’anteprima lo segnala.
    recallRuleCodes ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'recall_rules'").get()
      ? db.prepare('SELECT code, title, interval_months AS intervalMonths, version FROM recall_rules WHERE code = ?') : null;
    const codes = [...new Set(create.procedures.map(entry => entry.code))].sort();
    const recallRules = codes.map(code => recallRuleCodes?.get(code)).filter(Boolean);
    if (recallRules.length) warnings.push('Le prestazioni importate possono creare o posticipare richiami automatici.');
    return {
      ok: errors.length === 0,
      summary: {
        createAppointments: create.appointments.length, createProcedures: create.procedures.length,
        existingAppointments: existing.appointments, existingProcedures: existing.procedures,
        ...(includeRecalls && { createRecalls: create.recalls.length, existingRecalls: existing.recalls }),
      },
      errors, warnings, create, requiresPatientMapping, schedulingMapping, recallRules,
    };
  }

  // Importazione: ripete l'anteprima nella stessa transazione e scrive tutto o niente.
  function apply(patientId, data, options) {
    const { patientName, recallTitle = 'Richiamo importato' } = options;
    const file = readFile(data);
    db.exec('BEGIN IMMEDIATE');
    try {
      const patient = patientNameFor.get(patientId);
      if (!patient) throw new ExchangeError('Paziente non trovato.', [], 404);
      const result = preview(patientId, file, options);
      if (!result.ok) throw new ExchangeError('Importazione rifiutata: correggi gli errori dell’anteprima.', result.errors);
      if (file.version === 2) verifyConfirmation(patientId, file, result, data.confirmation);
      const now = new Date().toISOString();
      for (const entry of result.create.appointments) {
        insertAppointment.run(entry.id, patientId, file.version === 1 ? patientName : patient.firstName + ' ' + patient.lastName,
          entry.operatoryId, entry.startMinute, entry.pattern, entry.status === 'broken' ? 'broken' : 'scheduled',
          entry.status === 'completed' ? entry.completedAt ?? now : null, entry.providerId);
        onAppointmentImported(entry.id, entry.status, patientId, entry.startMinute);
      }
      for (const entry of result.create.procedures) {
        insertProcedure.run(entry.id, patientId, entry.code, entry.label, entry.quantity, entry.tooth, entry.date, now, entry.surfaces);
      }
      for (const entry of result.create.recalls) {
        if (pendingRecallForDate.get(patientId, entry.dueDate)) {
          throw new ExchangeError('Una prestazione genera un richiamo con la stessa scadenza. Aggiorna l’anteprima escludendo i richiami.',
            [recallConflict(entry.dueDate)], 409);
        }
        insertRecall.run(entry.id, patientId, recallTitle, entry.dueDate, now);
      }
      db.exec('COMMIT');
      return result.summary;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function agenda(from, to) {
    return agendaRange.all(from, to).map(({ startMinute, ...row }) => ({
      ...row, beginsAt: new Date(startMinute * minutesToMilliseconds).toISOString(),
    }));
  }

  return { get, preview: (patientId, data, options) => {
    const file = readFile(data);
    db.exec('SAVEPOINT preview_patient_exchange');
    let result;
    try {
      result = preview(patientId, file, options);
    } finally {
      db.exec('RELEASE preview_patient_exchange');
    }
    const { create, requiresPatientMapping, schedulingMapping, recallRules: _recallRules, ...publicResult } = result;
    if (file.version === 1) return publicResult;
    const claims = Date.now() + confirmationLifetime + '.' + planDigest(result);
    const confirmationToken = result.ok ? claims + '.' + sign(patientId, file, claims).toString('hex') : undefined;
    const recordsToImport = {
      appointments: create.appointments.map(({ beginsAt, durationMinutes, operatoryId, providerId, status }) => ({
        beginsAt, durationMinutes, operatoryId, providerId, status,
      })),
      procedures: create.procedures.map(({ code, tooth, date, quantity, surfaces }) => ({
        code, tooth, date, quantity, surfaces,
      })),
      recalls: create.recalls.map(({ dueDate }) => ({ dueDate })),
    };
    return { ...publicResult, confirmationToken, requiresPatientMapping, recordsToImport,
      schedulingMapping, canImportRecalls: options.canImportRecalls === true };
  }, apply, agenda };
}
