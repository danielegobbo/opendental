const minutesToMilliseconds = 60_000;
const schema = 'opendental-web.patient-exchange';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const timestamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const toothPattern = /^(?:[1-4][1-8]|[5-8][1-5])$/;
const statuses = new Set(['scheduled', 'broken', 'completed']);
const maxRecords = 500;

export class ExchangeError extends Error {
  constructor(message, errors = []) {
    super(message);
    this.errors = errors;
  }
}

function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value)
    && Number.isFinite(Date.parse(value + 'T00:00:00.000Z'))
    && new Date(value + 'T00:00:00.000Z').toISOString().slice(0, 10) === value;
}

// Valida la struttura del file versione 1. Restituisce gli errori per riga, senza fermarsi al primo.
function readFile(data) {
  const errors = [];
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.schema !== schema || data.version !== 1) {
    throw new ExchangeError('Formato di scambio non valido: atteso schema ' + schema + ' versione 1.');
  }
  if (!Array.isArray(data.appointments) || !Array.isArray(data.procedures)) {
    throw new ExchangeError('Formato di scambio non valido: mancano appuntamenti o prestazioni.');
  }
  if (data.appointments.length + data.procedures.length > maxRecords) {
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
    const ms = typeof entry.beginsAt === 'string' && timestamp.test(entry.beginsAt) ? Date.parse(entry.beginsAt) : NaN;
    if (!Number.isFinite(ms) || new Date(ms).toISOString() !== entry.beginsAt || ms % (5 * minutesToMilliseconds) !== 0
      || ms < Date.UTC(2000, 0, 1) || ms >= Date.UTC(2100, 0, 1)) {
      problems.push('inizio UTC non valido o non allineato a 5 minuti');
    }
    if (!Number.isSafeInteger(entry.durationMinutes) || entry.durationMinutes < 5 || entry.durationMinutes > 540
      || entry.durationMinutes % 5 !== 0) {
      problems.push('durata non valida (5–540 minuti, multipli di 5)');
    }
    if (typeof entry.operatoryId !== 'string' || !entry.operatoryId) problems.push('poltrona mancante');
    if (!statuses.has(entry.status)) problems.push('stato non valido');
    if (problems.length) {
      errors.push(where + ': ' + problems.join(', ') + '.');
      return null;
    }
    return {
      id: entry.id, startMinute: ms / minutesToMilliseconds, durationMinutes: entry.durationMinutes,
      operatoryId: entry.operatoryId, status: entry.status, beginsAt: entry.beginsAt,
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
    if (problems.length) {
      errors.push(where + ': ' + problems.join(', ') + '.');
      return null;
    }
    return { id: entry.id, code: entry.code, tooth: entry.tooth, date: entry.date };
  });
  return { subjectId: data.subjectId, appointments, procedures, errors };
}

export function attachExchangeStore(db) {
  const appointmentsFor = db.prepare(`
    SELECT id, start_minute AS startMinute, length(pattern) * 5 AS durationMinutes,
      operatory_id AS operatoryId, CASE WHEN completed_at IS NOT NULL THEN 'completed' ELSE status END AS status
    FROM appointments WHERE patient_id = ? ORDER BY start_minute, id
  `);
  const proceduresFor = db.prepare(`
    SELECT id, code, tooth, date
    FROM clinical_procedures WHERE patient_id = ? ORDER BY date, id
  `);
  const appointmentById = db.prepare(`
    SELECT patient_id AS patientId, start_minute AS startMinute, length(pattern) * 5 AS durationMinutes,
      operatory_id AS operatoryId, CASE WHEN completed_at IS NOT NULL THEN 'completed' ELSE status END AS status
    FROM appointments WHERE id = ?
  `);
  const procedureById = db.prepare('SELECT patient_id AS patientId, code, tooth, date FROM clinical_procedures WHERE id = ?');
  const overlap = db.prepare(`
    SELECT id FROM appointments
    WHERE operatory_id = ? AND status = 'scheduled' AND completed_at IS NULL
      AND start_minute < ? AND start_minute + length(pattern) * 5 > ? LIMIT 1
  `);
  const insertAppointment = db.prepare(`
    INSERT INTO appointments (id, patient_id, patient_name, operatory_id, start_minute, pattern, status, version, completed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
  `);
  const insertProcedure = db.prepare(`
    INSERT INTO clinical_procedures (id, patient_id, code, label, quantity, tooth, date, note, created_at)
    VALUES (?, ?, ?, ?, 1, ?, ?, '', ?)
  `);
  const plansFor = db.prepare(`
    SELECT plan.id, plan.status, plan.created_at AS createdAt, line.code, line.tooth, line.quantity
    FROM treatment_plans AS plan JOIN treatment_plan_lines AS line ON line.plan_id = plan.id
    WHERE plan.patient_id = ? ORDER BY plan.created_at, plan.id, line.position
  `);
  const recallsFor = db.prepare(`
    SELECT id, due_date AS dueDate FROM patient_recalls WHERE patient_id = ? AND status = 'pending' ORDER BY due_date, id
  `);
  const agendaRange = db.prepare(`
    SELECT id, start_minute AS startMinute, length(pattern) * 5 AS durationMinutes, operatory_id AS operatoryId,
      CASE WHEN completed_at IS NOT NULL THEN 'completed' ELSE status END AS status, patient_id AS patientId
    FROM appointments WHERE start_minute >= ? AND start_minute < ? ORDER BY start_minute, operatory_id, id
  `);

  function get(patientId, { include = [] } = {}) {
    // Legge tutte le raccolte dallo stesso snapshot SQLite.
    db.exec('SAVEPOINT export_patient_exchange');
    try {
      const result = {
        schema,
        version: 1,
        exportedAt: new Date().toISOString(),
        subjectId: patientId,
        appointments: appointmentsFor.all(patientId).map(({ startMinute, ...appointment }) => ({
          ...appointment,
          beginsAt: new Date(startMinute * minutesToMilliseconds).toISOString(),
        })),
        procedures: proceduresFor.all(patientId).map(row => ({ ...row })),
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
  function preview(patientId, data, { operatoryIds, findProcedure }) {
    const file = readFile(data);
    const errors = [...file.errors];
    const conflicts = [];
    const create = { appointments: [], procedures: [] };
    const existing = { appointments: 0, procedures: 0 };
    if (file.subjectId !== patientId) {
      conflicts.push('Il file è stato esportato per un altro paziente: i record verranno associati al paziente selezionato.');
    }
    const planned = [];
    for (const entry of file.appointments.filter(Boolean)) {
      if (!operatoryIds.includes(entry.operatoryId)) {
        errors.push(`Appuntamento ${entry.beginsAt}: poltrona ${entry.operatoryId} inesistente.`);
        continue;
      }
      const current = appointmentById.get(entry.id);
      if (current) {
        const same = current.patientId === patientId && current.startMinute === entry.startMinute
          && current.durationMinutes === entry.durationMinutes && current.operatoryId === entry.operatoryId
          && current.status === entry.status;
        if (same) existing.appointments++;
        else errors.push(`Appuntamento ${entry.beginsAt}: l’identificativo esiste già con dati diversi o per un altro paziente.`);
        continue;
      }
      const end = entry.startMinute + entry.durationMinutes;
      if (entry.status === 'scheduled') {
        const clash = overlap.get(entry.operatoryId, end, entry.startMinute)
          || planned.find(other => other.operatoryId === entry.operatoryId
            && other.startMinute < end && other.startMinute + other.durationMinutes > entry.startMinute);
        if (clash) {
          errors.push(`Appuntamento ${entry.beginsAt}: si sovrappone a un altro appuntamento sulla poltrona ${entry.operatoryId}.`);
          continue;
        }
        planned.push(entry);
      }
      create.appointments.push(entry);
    }
    for (const entry of file.procedures.filter(Boolean)) {
      const current = procedureById.get(entry.id);
      if (current) {
        const same = current.patientId === patientId && current.code === entry.code && current.tooth === entry.tooth
          && current.date === entry.date;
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
    return {
      ok: errors.length === 0,
      summary: {
        createAppointments: create.appointments.length, createProcedures: create.procedures.length,
        existingAppointments: existing.appointments, existingProcedures: existing.procedures,
      },
      errors, warnings: conflicts, create,
    };
  }

  // Importazione: ripete l'anteprima nella stessa transazione e scrive tutto o niente.
  function apply(patientId, data, { operatoryIds, findProcedure, patientName }) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = preview(patientId, data, { operatoryIds, findProcedure });
      if (!result.ok) throw new ExchangeError('Importazione rifiutata: correggi gli errori dell’anteprima.', result.errors);
      const now = new Date().toISOString();
      for (const entry of result.create.appointments) {
        insertAppointment.run(entry.id, patientId, patientName, entry.operatoryId, entry.startMinute,
          'X'.repeat(entry.durationMinutes / 5), entry.status === 'broken' ? 'broken' : 'scheduled',
          entry.status === 'completed' ? now : null);
      }
      for (const entry of result.create.procedures) {
        insertProcedure.run(entry.id, patientId, entry.code, entry.label, entry.tooth, entry.date, now);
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
    const { create, ...result } = preview(patientId, data, options);
    return result;
  }, apply, agenda };
}
