import { studioClock } from '../studio/clock.mjs';
import { randomUUID } from 'node:crypto';
import { demoProcedure } from '../account/catalog.mjs';
import { attachNoteTemplates } from './note-templates.mjs';
import { attachProcedureEdits } from './procedure-edits.mjs';
import { attachProcedureLinks } from './procedure-links.mjs';

const toothPattern = /^(?:[1-4][1-8]|[5-8][1-5])$/;
const toothStatuses = new Set(['present', 'missing', 'observed', 'unrecorded']);
// Stati come in Open Dental: eseguita (C), da eseguire (TP), esistente (EC), eseguita altrove (EO), riferita (R), condizione (Cn).
export const procedureStatusList = ['done', 'planned', 'existing', 'existing-other', 'referred', 'condition'];
const procedureStatuses = new Set(procedureStatusList);
export const procedurePriorities = ['low', 'normal', 'high'];
const maxTeeth = 52;
const maxProceduresAtOnce = 64;

export function clinicalText(value, label, maxLength) {
  if (typeof value !== 'string') throw new TypeError(`${label}: inserisci un testo valido.`);
  const trimmed = value.trim();
  if (trimmed.length > maxLength || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) {
    throw new TypeError(`${label}: inserisci al massimo ${maxLength} caratteri senza caratteri di controllo.`);
  }
  return trimmed;
}

export class ClinicalProcedureError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function requireTooth(tooth) {
  if (typeof tooth !== 'string' || !toothPattern.test(tooth)) {
    throw new TypeError('Seleziona un dente con numerazione FDI valida.');
  }
}

export function requireSurfaces(surfaces, tooth) {
  if (typeof surfaces !== 'string' || !/^[MODBLVP]{0,5}$/.test(surfaces) || new Set(surfaces).size !== surfaces.length
    || (surfaces && !tooth)) {
    throw new TypeError('Superfici non valide: usa le lettere M, O, D, B, L, V, P senza ripetizioni e indica il dente.');
  }
}

// Elenco di denti scelti insieme nell'odontogramma: numeri FDI validi, senza ripetizioni.
export function requireTeeth(teeth) {
  if (!Array.isArray(teeth) || !teeth.length || teeth.length > maxTeeth || new Set(teeth).size !== teeth.length) {
    throw new TypeError('Seleziona uno o più denti, senza ripetizioni.');
  }
  teeth.forEach(requireTooth);
  return teeth;
}

export function requireProcedureDate(date, today) {
  if (typeof date !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new TypeError('Inserisci una data di procedura valida.');
  }
  const timestamp = Date.parse(date + 'T00:00:00.000Z');
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date
    || date > today) {
    throw new TypeError('Inserisci una data di procedura valida e non futura.');
  }
}

// Il vincolo CHECK sullo stato si allarga solo ricostruendo la tabella (procedura in 12 passi della documentazione SQLite):
// stesse colonne e righe, chiavi esterne sospese durante la sostituzione e verificate prima del COMMIT.
// Gli indici si ricreano subito; i trigger dei richiami sono ricreati dal modulo Richiami all'avvio.
function widenProcedureStatuses(db) {
  const definition = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'clinical_procedures'");
  const previous = "CHECK (status IN ('done', 'existing', 'existing-other'))";
  if (!definition.get().sql.includes(previous)) return;
  const foreignKeys = db.prepare('PRAGMA foreign_keys').get().foreign_keys;
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      const { sql } = definition.get();
      if (!sql.includes(previous)) {
        db.exec('COMMIT');
        return;
      }
      const widened = sql.replace(previous, `CHECK (status IN (${procedureStatusList.map(status => `'${status}'`).join(', ')}))`)
        .replace(/^CREATE TABLE "?clinical_procedures"?/, 'CREATE TABLE clinical_procedures_widened');
      const indexes = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'clinical_procedures' AND sql IS NOT NULL").all();
      const columns = db.prepare('PRAGMA table_info(clinical_procedures)').all().map(column => '"' + column.name + '"').join(', ');
      db.exec(widened);
      db.exec(`INSERT INTO clinical_procedures_widened (${columns}) SELECT ${columns} FROM clinical_procedures`);
      db.exec('DROP TABLE clinical_procedures');
      db.exec('ALTER TABLE clinical_procedures_widened RENAME TO clinical_procedures');
      for (const index of indexes) db.exec(index.sql);
      if (db.prepare('PRAGMA foreign_key_check(clinical_procedures)').all().length) throw new Error('Cartella: chiavi esterne non valide dopo la migrazione degli stati.');
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    if (foreignKeys) db.exec('PRAGMA foreign_keys = ON');
  }
}

export function attachClinicalStore(db, findProcedure = demoProcedure) {
  const clock = studioClock(db);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS clinical_profiles (
      patient_id TEXT PRIMARY KEY NOT NULL REFERENCES patients(id),
      medical_history TEXT NOT NULL,
      allergies TEXT NOT NULL,
      version INTEGER NOT NULL CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS clinical_notes (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_notes_patient ON clinical_notes (patient_id, created_at);
    CREATE TABLE IF NOT EXISTS clinical_note_validations (
      note_id TEXT PRIMARY KEY NOT NULL REFERENCES clinical_notes(id),
      actor TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      validated_at TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS clinical_tooth_events (
      sequence INTEGER PRIMARY KEY,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      tooth TEXT NOT NULL,
      status TEXT NOT NULL,
      recorded_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_tooth_events_tooth ON clinical_tooth_events (patient_id, tooth, sequence);
    CREATE TABLE IF NOT EXISTS clinical_teeth (
      patient_id TEXT NOT NULL REFERENCES patients(id),
      tooth TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('present', 'missing', 'observed')),
      PRIMARY KEY (patient_id, tooth)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS clinical_procedures (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      code TEXT NOT NULL,
      label TEXT,
      quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 1000),
      tooth TEXT NOT NULL,
      date TEXT NOT NULL,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_procedures_patient ON clinical_procedures (patient_id, date, created_at);
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    const columns = db.prepare('PRAGMA table_info(clinical_procedures)').all();
    if (!columns.some(column => column.name === 'label')) db.exec('ALTER TABLE clinical_procedures ADD COLUMN label TEXT');
    if (!columns.some(column => column.name === 'surfaces')) {
      db.exec("ALTER TABLE clinical_procedures ADD COLUMN surfaces TEXT NOT NULL DEFAULT ''");
    }
    if (!columns.some(column => column.name === 'quantity')) {
      db.exec('ALTER TABLE clinical_procedures ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 1000)');
    }
    // Origine della prestazione: 'chart' inserita in Cartella (addebitabile), 'visit' da visita completata
    // (addebitata dal flusso dell'agenda), 'legacy' per le righe precedenti o importate.
    if (!columns.some(column => column.name === 'source')) {
      db.exec("ALTER TABLE clinical_procedures ADD COLUMN source TEXT NOT NULL DEFAULT 'legacy' CHECK (source IN ('chart', 'visit', 'legacy'))");
      db.exec('ALTER TABLE clinical_procedures ADD COLUMN unit_cents INTEGER CHECK (unit_cents >= 0)');
      db.exec('ALTER TABLE clinical_procedures ADD COLUMN charge_id TEXT');
      db.exec('ALTER TABLE clinical_procedures ADD COLUMN voided_at TEXT');
      db.exec('ALTER TABLE clinical_procedures ADD COLUMN void_reason TEXT');
      db.exec('ALTER TABLE clinical_procedures ADD COLUMN voided_by TEXT');
    }
    // Stato della prestazione: eseguita nello studio, esistente (eseguita in passato) o eseguita altrove.
    if (!columns.some(column => column.name === 'status')) {
      db.exec("ALTER TABLE clinical_procedures ADD COLUMN status TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('done', 'existing', 'existing-other'))");
    }
    if (!columns.some(column => column.name === 'provider_id')) db.exec('ALTER TABLE clinical_procedures ADD COLUMN provider_id TEXT');
    // Riga del piano completata in Agenda da cui nasce la prestazione 'visit': serve per annullarle insieme.
    if (!columns.some(column => column.name === 'completed_line_id')) db.exec('ALTER TABLE clinical_procedures ADD COLUMN completed_line_id TEXT');
    // Riga del piano di trattamento rappresentata dalla prestazione da eseguire (al massimo una prestazione attiva per riga).
    if (!columns.some(column => column.name === 'plan_id')) {
      db.exec('ALTER TABLE clinical_procedures ADD COLUMN plan_id TEXT');
      db.exec('ALTER TABLE clinical_procedures ADD COLUMN plan_position INTEGER');
    }
    // Diagnosi e prognosi dalle Definizioni, priorità come nei piani; la versione protegge le modifiche concorrenti.
    if (!columns.some(column => column.name === 'version')) {
      db.exec('ALTER TABLE clinical_procedures ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)');
      db.exec('ALTER TABLE clinical_procedures ADD COLUMN diagnosis TEXT');
      db.exec('ALTER TABLE clinical_procedures ADD COLUMN prognosis TEXT');
      db.exec("ALTER TABLE clinical_procedures ADD COLUMN priority TEXT CHECK (priority IN ('low', 'normal', 'high'))");
    }
    db.exec(`CREATE TABLE IF NOT EXISTS clinical_procedure_status_events (
      sequence INTEGER PRIMARY KEY,
      procedure_id TEXT NOT NULL,
      from_status TEXT NOT NULL,
      to_status TEXT NOT NULL,
      date TEXT NOT NULL,
      actor TEXT NOT NULL,
      recorded_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_procedure_status_events_procedure ON clinical_procedure_status_events(procedure_id, sequence)`);
    db.exec(`CREATE TABLE IF NOT EXISTS clinical_profile_revisions (
      patient_id TEXT NOT NULL REFERENCES patients(id),
      version INTEGER NOT NULL,
      medical_history TEXT NOT NULL,
      allergies TEXT NOT NULL,
      saved_at TEXT NOT NULL,
      author TEXT NOT NULL,
      PRIMARY KEY (patient_id, version)
    ) STRICT`);
    const noteColumns = db.prepare('PRAGMA table_info(clinical_notes)').all();
    if (!noteColumns.some(column => column.name === 'author')) {
      db.exec("ALTER TABLE clinical_notes ADD COLUMN author TEXT NOT NULL DEFAULT ''");
      db.exec("ALTER TABLE clinical_notes ADD COLUMN author_name TEXT NOT NULL DEFAULT ''");
    }
    // Tipo della nota dalle Definizioni (clinical-note-type); vuoto per le note precedenti.
    if (!noteColumns.some(column => column.name === 'note_type')) {
      db.exec("ALTER TABLE clinical_notes ADD COLUMN note_type TEXT NOT NULL DEFAULT ''");
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  widenProcedureStatuses(db);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS clinical_procedures_plan_line ON clinical_procedures(plan_id, plan_position)
    WHERE plan_id IS NOT NULL AND voided_at IS NULL`);

  // Gli operatori sono quelli dell'agenda, creata dopo la cartella nello stesso archivio: la lettura è differita.
  let providerQuery;
  const providerRow = id => {
    if (providerQuery === undefined) {
      providerQuery = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agenda_providers'").get()
        ? db.prepare('SELECT name FROM agenda_providers WHERE id = ?') : null;
    }
    return providerQuery?.get(id);
  };
  const providerExists = id => Boolean(providerRow(id));
  const insertRevision = db.prepare(`INSERT OR REPLACE INTO clinical_profile_revisions
    (patient_id, version, medical_history, allergies, saved_at, author) VALUES (?, ?, ?, ?, ?, ?)`);
  const readRevisions = db.prepare(`SELECT version, medical_history AS medicalHistory, allergies, saved_at AS savedAt, author
    FROM clinical_profile_revisions WHERE patient_id = ? ORDER BY version DESC LIMIT 20`);
  const readProfile = db.prepare(`
    SELECT medical_history AS medicalHistory, allergies, version
    FROM clinical_profiles WHERE patient_id = ?
  `);
  const readNotes = db.prepare(`
    SELECT n.id, n.text, n.note_type AS typeId, n.created_at AS createdAt, n.author_name AS author, v.actor_name AS validatedBy, v.validated_at AS validatedAt
    FROM clinical_notes n LEFT JOIN clinical_note_validations v ON n.id = v.note_id
    WHERE n.patient_id = ? ORDER BY n.created_at DESC, n.rowid DESC
  `);
  const noteExists = db.prepare('SELECT id FROM clinical_notes WHERE id = ? AND patient_id = ?');
  const validateNote = db.prepare(`
    INSERT INTO clinical_note_validations (note_id, actor, actor_name, validated_at)
    SELECT id, ?, ?, ? FROM clinical_notes WHERE id = ? AND patient_id = ?
    ON CONFLICT(note_id) DO NOTHING
  `);
  const readTeeth = db.prepare('SELECT tooth, status FROM clinical_teeth WHERE patient_id = ? ORDER BY tooth');
  const readProcedures = db.prepare(`
    SELECT p.id, p.code, p.label, p.quantity, p.tooth, p.surfaces, p.date, p.note, p.created_at AS createdAt, p.source, p.charge_id AS chargeId,
      p.voided_at AS voidedAt, p.void_reason AS voidReason, p.voided_by AS voidedBy, p.status, p.provider_id AS providerId,
      p.completed_line_id AS completedLineId, p.plan_id AS planId, p.plan_position AS planPosition,
      p.version, p.diagnosis, p.prognosis, p.priority
    FROM clinical_procedures p WHERE p.patient_id = ? ORDER BY p.date DESC, p.created_at DESC, p.rowid DESC
  `);
  const createProfile = db.prepare(`
    INSERT INTO clinical_profiles (patient_id, medical_history, allergies, version)
    VALUES (?, ?, ?, 1)
    ON CONFLICT(patient_id) DO NOTHING
  `);
  const editProfile = db.prepare(`
    UPDATE clinical_profiles SET medical_history = ?, allergies = ?, version = version + 1
    WHERE patient_id = ? AND version = ?
  `);
  const insertNote = db.prepare('INSERT INTO clinical_notes (id, patient_id, text, created_at, author, author_name, note_type) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const upsertTooth = db.prepare(`
    INSERT INTO clinical_teeth (patient_id, tooth, status) VALUES (?, ?, ?)
    ON CONFLICT(patient_id, tooth) DO UPDATE SET status = excluded.status
  `);
  const clearTooth = db.prepare('DELETE FROM clinical_teeth WHERE patient_id = ? AND tooth = ?');
  const insertToothEvent = db.prepare('INSERT INTO clinical_tooth_events (patient_id, tooth, status, recorded_at) VALUES (?, ?, ?, ?)');
  const readToothEvents = db.prepare(`SELECT status, recorded_at AS recordedAt FROM clinical_tooth_events
    WHERE patient_id = ? AND tooth = ? ORDER BY sequence DESC LIMIT 100`);
  const readToothProcedures = db.prepare(`SELECT id, code, label, surfaces, date, note, status FROM clinical_procedures
    WHERE patient_id = ? AND tooth = ? AND voided_at IS NULL ORDER BY date DESC, created_at DESC LIMIT 100`);
  const currentTooth = db.prepare('SELECT status FROM clinical_teeth WHERE patient_id = ? AND tooth = ?');
  const insertProcedure = db.prepare(`
    INSERT INTO clinical_procedures (id, patient_id, code, label, quantity, tooth, date, note, created_at, surfaces, source, unit_cents, status, provider_id, completed_line_id,
      diagnosis, prognosis, priority)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const readStatusEvents = db.prepare(`SELECT e.procedure_id AS procedureId, e.from_status AS fromStatus, e.to_status AS toStatus,
    e.date, e.actor, e.recorded_at AS recordedAt FROM clinical_procedure_status_events e
    JOIN clinical_procedures p ON p.id = e.procedure_id WHERE p.patient_id = ? ORDER BY e.sequence`);
  const insertStatusEvent = db.prepare(`INSERT INTO clinical_procedure_status_events (procedure_id, from_status, to_status, date, actor, recorded_at)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const plannedRow = db.prepare(`SELECT id, code, label, tooth, surfaces, date, provider_id AS providerId, status, voided_at AS voidedAt,
    plan_id AS planId, plan_position AS planPosition FROM clinical_procedures WHERE patient_id = ? AND id = ?`);
  const completeChart = db.prepare(`UPDATE clinical_procedures SET status = 'done', date = ?, provider_id = ?, unit_cents = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND status = 'planned' AND voided_at IS NULL`);
  const completeFromVisit = db.prepare(`UPDATE clinical_procedures SET status = 'done', source = 'visit', date = ?, provider_id = ?,
    unit_cents = NULL, completed_line_id = ?, label = ?, quantity = ?, version = version + 1
    WHERE patient_id = ? AND plan_id = ? AND plan_position = ? AND status = 'planned' AND voided_at IS NULL RETURNING id`);
  const setPlanLink = db.prepare(`UPDATE clinical_procedures SET plan_id = ?, plan_position = ?, quantity = COALESCE(?, quantity)
    WHERE patient_id = ? AND id = ?`);
  const linkedToPlan = db.prepare(`SELECT id, code, tooth, surfaces, quantity, status, plan_position AS planPosition FROM clinical_procedures
    WHERE patient_id = ? AND plan_id = ? AND voided_at IS NULL`);
  const unlinkedPlanned = db.prepare(`SELECT id FROM clinical_procedures WHERE patient_id = ? AND status = 'planned' AND voided_at IS NULL
    AND plan_id IS NULL AND code = ? AND tooth = ? AND surfaces = ? ORDER BY date, created_at, rowid LIMIT 1`);
  // Piani di trattamento: tabelle del modulo Piani, create dopo la Cartella; le istruzioni si preparano al primo uso.
  const planStatements = {};
  const planReady = () => {
    if (planStatements.lines) return true;
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'treatment_plan_lines'").get()) return false;
    const completed = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'completed_appointment_procedures'").get()
      ? 'AND NOT EXISTS (SELECT 1 FROM completed_appointment_procedures d WHERE d.plan_id = l.plan_id AND d.position = l.position)' : '';
    const declined = db.prepare('PRAGMA table_info(treatment_plans)').all().some(column => column.name === 'declined_at') ? 'AND p.declined_at IS NULL' : '';
    const open = `FROM treatment_plan_lines l JOIN treatment_plans p ON p.id = l.plan_id WHERE p.patient_id = ? ${declined} ${completed}
      AND NOT EXISTS (SELECT 1 FROM clinical_procedures c WHERE c.plan_id = l.plan_id AND c.plan_position = l.position AND c.voided_at IS NULL)`;
    planStatements.lines = db.prepare(`SELECT l.plan_id AS planId, l.position, p.title AS planTitle, p.status AS planStatus, l.code,
      COALESCE(l.label, l.code) AS label, l.tooth, l.surfaces, l.quantity ${open} ORDER BY p.status = 'accepted' DESC, p.created_at, l.position`);
    planStatements.line = db.prepare(`SELECT l.position, l.code, l.tooth, l.surfaces, l.quantity ${open} AND l.plan_id = ? AND l.position = ?`);
    planStatements.planLines = db.prepare(`SELECT l.position, l.code, l.tooth, l.surfaces, l.quantity ${open} AND l.plan_id = ? ORDER BY l.position`);
    planStatements.plans = db.prepare('SELECT id, title FROM treatment_plans WHERE patient_id = ?');
    planStatements.allLines = db.prepare('SELECT position, code, tooth, surfaces, quantity FROM treatment_plan_lines WHERE plan_id = ?');
    // La prestazione collegata riprende diagnosi, prognosi e priorità della voce, se non ne ha di proprie.
    planStatements.details = db.prepare(`UPDATE clinical_procedures SET diagnosis = COALESCE(clinical_procedures.diagnosis, l.diagnosis),
      prognosis = COALESCE(clinical_procedures.prognosis, l.prognosis), priority = COALESCE(clinical_procedures.priority, NULLIF(l.priority, 'normal'))
      FROM treatment_plan_lines l WHERE clinical_procedures.id = ? AND l.plan_id = ? AND l.position = ?`);
    planStatements.price = db.prepare(`SELECT l.unit_cents AS priceCents FROM treatment_plan_lines l JOIN treatment_plans p ON p.id = l.plan_id
      WHERE p.patient_id = ? AND l.plan_id = ? AND l.position = ?`);
    return true;
  };
  const openPlanLines = patientId => planReady() ? planStatements.lines.all(patientId).map(({ surfaces, ...row }) => ({
    ...row, ...(surfaces && { surfaces }) })) : [];
  function linkLine(patientId, procedureId, planId, position, quantity) {
    setPlanLink.run(planId, position, quantity, patientId, procedureId);
    planStatements.details.run(procedureId, planId, position);
  }
  // Senza voce indicata: la prima voce aperta equivalente di un piano accettato o proposto.
  function linkFirstOpen(patientId, work) {
    const line = openPlanLines(patientId).find(item => sameWork(work, { ...item, surfaces: item.surfaces ?? '' }));
    if (line) linkLine(patientId, work.id, line.planId, line.position, line.quantity);
    return line;
  }
  const planRows = patientId => planReady() ? planStatements.plans.all(patientId) : [];
  const sameWork = (procedure, line) => procedure.code === line.code && procedure.tooth === line.tooth && procedure.surfaces === line.surfaces;
  const procedureState = db.prepare(`SELECT source, charge_id AS chargeId, voided_at AS voidedAt, completed_line_id AS completedLineId
    FROM clinical_procedures WHERE patient_id = ? AND id = ?`);
  const voidProcedureRow = db.prepare(`UPDATE clinical_procedures SET voided_at = ?, void_reason = ?, voided_by = ?
    WHERE patient_id = ? AND id = ? AND voided_at IS NULL AND charge_id IS NULL AND source IN ('chart', 'visit')`);
  // La tabella delle righe completate appartiene al flusso dell'Agenda e può essere creata dopo la Cartella.
  const completedStatements = {};
  const completedLine = name => {
    if (!completedStatements.ready) {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'completed_appointment_procedures'").get()) return null;
      completedStatements.read = db.prepare('SELECT charge_id AS chargeId FROM completed_appointment_procedures WHERE id = ?');
      completedStatements.remove = db.prepare('DELETE FROM completed_appointment_procedures WHERE id = ? AND charge_id IS NULL');
      completedStatements.ready = true;
    }
    return completedStatements[name];
  };
  // Una prestazione 'visit' si annulla solo se è collegata alla riga del piano e questa non è ancora addebitata.
  const visitLineState = completedLineId => {
    if (!completedLineId) return 'not-editable';
    const line = completedLine('read')?.get(completedLineId);
    if (!line) return 'not-editable';
    return line.chargeId ? 'charged' : 'open';
  };

  function get(patientId) {
    // Keep the four queries on one read snapshot, including across SQLite connections.
    db.exec('SAVEPOINT read_clinical_chart');
    try {
      const profile = readProfile.get(patientId) ?? { medicalHistory: '', allergies: '', version: 0 };
      const statusEvents = new Map();
      for (const { procedureId, ...event } of readStatusEvents.all(patientId)) {
        if (!statusEvents.has(procedureId)) statusEvents.set(procedureId, []);
        statusEvents.get(procedureId).push({ ...event });
      }
      const planLines = openPlanLines(patientId);
      const revisions = edits.revisions(patientId);
      const planTitles = new Map(planRows(patientId).map(row => [row.id, row.title]));
      const profileHistory = readRevisions.all(patientId).map(row => ({ ...row }));
      const chart = {
        notes: readNotes.all(patientId).map(({ author, validatedBy, validatedAt, typeId, ...row }) =>
          ({ ...row, ...(typeId && { typeId }), ...(author && { author }), ...(validatedAt && { validatedBy, validatedAt }) })),
        procedures: readProcedures.all(patientId).map(({ label, quantity, surfaces, source, chargeId, voidedAt, voidReason, voidedBy, status, providerId, completedLineId, planId, planPosition,
          version, diagnosis, prognosis, priority, ...row }) =>
          ({ ...row, ...(label !== null && { label }), ...(quantity !== 1 && { quantity }), ...(surfaces && { surfaces }),
            ...(planId !== null && { planId, planPosition, ...(planTitles.get(planId) && { planTitle: planTitles.get(planId) }) }),
            ...(status === 'planned' && !voidedAt && { completable: true }),
            ...(version !== 1 && { version }), ...(diagnosis && { diagnosis }), ...(prognosis && { prognosis }), ...(priority && { priority }),
            ...(revisions.has(row.id) && { revisions: revisions.get(row.id) }),
            ...(source === 'chart' && status !== 'done' && !voidedAt && { voidable: true }),
            ...(statusEvents.has(row.id) && { statusHistory: statusEvents.get(row.id) }),
            ...(status !== 'done' && { status }), ...(providerId && { providerId, ...(providerRow(providerId) && { providerName: providerRow(providerId).name }) }),
            ...(source === 'chart' && status === 'done' && !chargeId && !voidedAt && { pendingCharge: true }), ...(chargeId && { charged: true }),
            ...(source === 'visit' && !voidedAt && visitLineState(completedLineId) === 'open' && { voidable: true }),
            ...(voidedAt && { voidedAt, voidReason, voidedBy }) })),
      };
      const { notes, procedures } = links.decorate(patientId, chart);
      return {
        profile: { ...profile },
        ...(profileHistory.length && { profileHistory }),
        notes,
        teeth: readTeeth.all(patientId).map(row => ({ ...row })),
        procedures,
        // Righe aperte dei piani non ancora rappresentate da una prestazione da eseguire in Cartella.
        ...(planLines.length && { planLines }),
      };
    } finally {
      db.exec('RELEASE read_clinical_chart');
    }
  }

  // Scheda e storico cambiano insieme: un errore sul secondo passo annulla anche il primo.
  // SAVEPOINT funziona anche dentro una transazione già aperta dal chiamante.
  function atomic(operation) {
    db.exec('SAVEPOINT clinical_change');
    try {
      const result = operation();
      db.exec('RELEASE clinical_change');
      return result;
    } catch (error) {
      db.exec('ROLLBACK TO clinical_change; RELEASE clinical_change');
      throw error;
    }
  }

  // Ogni salvataggio conserva la versione nello storico dell'anamnesi, con autore e data.
  function updateProfile(patientId, { medicalHistory, allergies, version }, actor) {
    const historyText = clinicalText(medicalHistory, 'Anamnesi', 1500);
    const allergyText = clinicalText(allergies, 'Allergie', 1000);
    if (!Number.isSafeInteger(version) || version < 0 || version >= Number.MAX_SAFE_INTEGER) {
      throw new TypeError('Aggiorna la scheda. La versione dell’anamnesi non è valida.');
    }
    return atomic(() => {
      const result = version === 0
        ? createProfile.run(patientId, historyText, allergyText)
        : editProfile.run(historyText, allergyText, patientId, version);
      if (result.changes !== 1) return false;
      const saved = readProfile.get(patientId);
      insertRevision.run(patientId, saved.version, saved.medicalHistory, saved.allergies, new Date().toISOString(), actor?.name ?? 'Demo locale');
      return true;
    });
  }

  // L'autore della nota resta registrato accanto al testo (identificativo e nome visualizzato).
  let noteTypeQuery;
  function noteType(value) {
    if (value === undefined || value === null || value === '') return '';
    noteTypeQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_definitions'").get()
      ? db.prepare("SELECT 1 FROM studio_definitions WHERE category = 'clinical-note-type' AND id = ? AND active = 1") : false;
    if (typeof value !== 'string' || !noteTypeQuery || !noteTypeQuery.get(value)) throw new TypeError('Scegli un tipo di nota clinica attivo.');
    return value;
  }

  // Con `procedures` la nota è di gruppo; `collectNotes` toglie dalle prestazioni le note riunite nel testo (restano nello storico).
  function addNote(patientId, { text, typeId, procedures, collectNotes = false }, actor) {
    const entry = {
      id: randomUUID(),
      text: clinicalText(text, 'Nota clinica', 2000),
      createdAt: new Date().toISOString(),
    };
    if (!entry.text) throw new TypeError('Inserisci il testo della nota clinica.');
    const type = noteType(typeId);
    if (type) entry.typeId = type;
    entry.author = actor?.name ?? 'Demo locale';
    if (typeof collectNotes !== 'boolean' || (collectNotes && !procedures)) throw new TypeError('Scegli le prestazioni di cui riunire le note.');
    return atomic(() => {
      insertNote.run(entry.id, patientId, entry.text, entry.createdAt, actor?.sub ?? 'demo', entry.author, type);
      if (procedures !== undefined) {
        links.linkNote(patientId, entry.id, Array.isArray(procedures) ? procedures.map(item => item?.id) : null);
        if (collectNotes) edits.change(patientId, { action: 'edit', items: procedures, changes: { note: '' } }, actor);
      }
      return entry;
    });
  }

  // Un dente oppure più denti scelti insieme (ad esempio tutti assenti per l'edentulia).
  function setTooth(patientId, { tooth, teeth, status }) {
    if (teeth !== undefined) {
      requireTeeth(teeth);
      return atomic(() => teeth.map(item => setTooth(patientId, { tooth: item, status })));
    }
    requireTooth(tooth);
    if (!toothStatuses.has(status)) throw new TypeError('Scegli uno stato del dente valido.');
    return atomic(() => {
      const previous = currentTooth.get(patientId, tooth)?.status ?? 'unrecorded';
      if (status === 'unrecorded') {
        clearTooth.run(patientId, tooth);
      } else {
        upsertTooth.run(patientId, tooth, status);
      }
      if (previous !== status) insertToothEvent.run(patientId, tooth, status, new Date().toISOString());
      return { tooth, status };
    });
  }

  function recordProcedure(patientId, { code, label, quantity = 1, tooth = '', surfaces = '', date, note = '', providerId = null,
    diagnosis, prognosis, priority },
    { source = 'visit', unitCents = null, status = 'done', completedLineId = null } = {}) {
    if (tooth !== '') requireTooth(tooth);
    if (!procedureStatuses.has(status)) throw new TypeError('Stato della prestazione non valido.');
    if (providerId !== null && (typeof providerId !== 'string' || !providerExists(providerId))) {
      throw new TypeError('Scegli un operatore valido per la prestazione.');
    }
    requireSurfaces(surfaces, tooth);
    const details = { diagnosis: edits.choice('diagnosis', diagnosis), prognosis: edits.choice('prognosis', prognosis),
      priority: edits.choice('priority', priority) };
    requireProcedureDate(date, clock.today());
    const entry = {
      id: randomUUID(), code, tooth, date,
      note: clinicalText(note, 'Nota procedura', 1000),
      createdAt: new Date().toISOString(),
    };
    if (label) entry.label = label;
    if (quantity !== 1) entry.quantity = quantity;
    if (surfaces) entry.surfaces = surfaces;
    if (status !== 'done') entry.status = status;
    if (providerId) entry.providerId = providerId;
    for (const [name, value] of Object.entries(details)) if (value) entry[name] = value;
    // Le prestazioni esistenti o eseguite altrove non si addebitano: nessun prezzo registrato.
    const cents = status === 'done' ? unitCents : null;
    insertProcedure.run(entry.id, patientId, code, label ?? null, quantity, tooth, date, entry.note, entry.createdAt, surfaces, source, cents, status, providerId, completedLineId,
      details.diagnosis, details.prognosis, details.priority);
    if (source === 'chart' && status === 'done') entry.pendingCharge = true;
    return entry;
  }

  // Storia di un dente: cambi di stato registrati e prestazioni eseguite su quel dente.
  function toothHistory(patientId, tooth) {
    requireTooth(tooth);
    return {
      tooth,
      status: currentTooth.get(patientId, tooth)?.status ?? 'unrecorded',
      events: readToothEvents.all(patientId, tooth).map(row => ({ ...row })),
      procedures: readToothProcedures.all(patientId, tooth).map(({ label, surfaces, status, ...row }) => ({
        ...row, ...(label !== null && { label }), ...(surfaces && { surfaces }), ...(status !== 'done' && { status }) })),
    };
  }

  // Collega una prestazione da eseguire a una riga aperta del piano con la stessa prestazione, dente e superfici.
  function linkPlanned(patientId, procedure, planId, position) {
    if (!planReady()) throw new TypeError('I piani di trattamento non sono disponibili.');
    const line = planStatements.line.get(patientId, planId, position);
    if (!line) throw new ClinicalProcedureError(409, 'La voce del piano non è aperta: è già eseguita, collegata o il piano è stato rifiutato.');
    if (!sameWork(procedure, line)) throw new ClinicalProcedureError(409, 'La voce del piano indica un’altra prestazione, un altro dente o altre superfici.');
    linkLine(patientId, procedure.id, planId, position, line.quantity);
    return line;
  }

  // Dopo il salvataggio delle voci di un piano: scollega le prestazioni che non corrispondono più alla voce
  // e collega le prestazioni da eseguire libere alle voci aperte equivalenti (nessun doppione tra piano e Cartella).
  function relinkPlan(patientId, planId) {
    if (!planReady()) return;
    const lines = new Map(planStatements.allLines.all(planId).map(line => [line.position, line]));
    for (const procedure of linkedToPlan.all(patientId, planId)) {
      const line = lines.get(procedure.planPosition);
      if (!line || !sameWork(procedure, line)) setPlanLink.run(null, null, null, patientId, procedure.id);
      else if (procedure.status === 'planned' && procedure.quantity !== line.quantity) {
        setPlanLink.run(planId, line.position, line.quantity, patientId, procedure.id);
      }
    }
    for (const line of planStatements.planLines.all(patientId, planId)) {
      const free = unlinkedPlanned.get(patientId, line.code, line.tooth, line.surfaces);
      if (free) linkLine(patientId, free.id, planId, line.position, line.quantity);
    }
  }

  // Da eseguire → eseguita in Cartella: stessa riga, prezzo dal listino alla data di esecuzione, addebito in attesa unico.
  function completeProcedure(patientId, id, body, actor) {
    const current = plannedRow.get(patientId, id);
    if (!current) return 'missing';
    if (current.voidedAt) return 'voided-already';
    if (current.status !== 'planned') return 'not-planned';
    const date = body?.date ?? clock.today();
    requireProcedureDate(date, clock.today());
    if (date < current.date) throw new TypeError('La data di esecuzione non può precedere la pianificazione.');
    const providerId = body?.providerId === undefined ? current.providerId : body.providerId || null;
    if (providerId !== null && (typeof providerId !== 'string' || !providerExists(providerId))) {
      throw new TypeError('Scegli un operatore valido per la prestazione.');
    }
    return atomic(() => {
      const line = current.planId && planReady() && planStatements.price.get(patientId, current.planId, current.planPosition);
      const procedure = line || findProcedure(current.code, { patientId, providerId });
      if (!procedure) throw new ClinicalProcedureError(409, 'La prestazione non è più attiva nel listino: riattivala prima di registrarla come eseguita.');
      if (!completeChart.run(date, providerId, procedure.priceCents, patientId, id).changes) return 'not-planned';
      insertStatusEvent.run(id, 'planned', 'done', date, actor?.name ?? 'Demo locale', new Date().toISOString());
      return 'completed';
    });
  }

  // Completamento in Agenda di una voce del piano già presente in Cartella come da eseguire: la stessa prestazione
  // diventa eseguita (addebito dalla visita), senza inserirne una seconda. Il chiamante tiene la transazione.
  function completePlannedLine(patientId, planId, position, { code, label, quantity, date, providerId = null, completedLineId }, actor) {
    const row = completeFromVisit.get(date, providerId, completedLineId, label, quantity, patientId, planId, position);
    if (!row) return false;
    insertStatusEvent.run(row.id, 'planned', 'done', date, actor?.name ?? 'Demo locale', new Date().toISOString());
    return true;
  }

  const edits = attachProcedureEdits(db, { atomic, providerExists, findProcedure, today: () => clock.today(), insertStatusEvent,
    unlink: (patientId, id) => setPlanLink.run(null, null, null, patientId, id), linkFirstOpen });
  const links = attachProcedureLinks(db, { atomic });

  return {
    get, updateProfile, addNote, setTooth, recordProcedure, toothHistory, completeProcedure, completePlannedLine, relinkPlan,
    changeProcedures: edits.change, changeLinks: links.change,
    noteTemplates: attachNoteTemplates(db),
    validateNote(patientId, id, actor) {
      if (validateNote.run(actor?.sub ?? 'demo', actor?.name ?? 'Demo locale', new Date().toISOString(), id, patientId).changes) {
        return 'validated';
      }
      return noteExists.get(id, patientId) ? 'existing' : 'missing';
    },
    // Più denti o più codici (prestazioni rapide) in un solo inserimento: si registrano tutte o nessuna.
    addProcedure(patientId, body) {
      if (body.teeth !== undefined || body.codes !== undefined) {
        const { teeth, codes, planId, planPosition, ...rest } = body;
        if (planId !== undefined && planId !== null) throw new TypeError('Una voce del piano si riporta in Cartella da sola.');
        const teethList = teeth === undefined ? [rest.tooth ?? ''] : requireTeeth(teeth);
        const codeList = codes === undefined ? [rest.code] : codes;
        if (!Array.isArray(codeList) || !codeList.length || new Set(codeList).size !== codeList.length
          || codeList.length * teethList.length > maxProceduresAtOnce) {
          throw new TypeError(`Registra da 1 a ${maxProceduresAtOnce} prestazioni alla volta.`);
        }
        return atomic(() => teethList.flatMap(tooth => codeList.map(code => this.addProcedure(patientId, { ...rest, code, tooth }))));
      }
      // Prezzo dal listino risolto: paziente, poi operatore, poi listino dello studio.
      const procedure = findProcedure(body.code, { patientId, providerId: typeof body.providerId === 'string' ? body.providerId : null });
      if (!procedure) throw new TypeError('Seleziona una procedura dimostrativa valida.');
      const status = body.status ?? 'done';
      const hasLine = body.planId !== undefined && body.planId !== null;
      if (hasLine && (status !== 'planned' || typeof body.planId !== 'string' || !Number.isInteger(body.planPosition) || body.planPosition < 0)) {
        throw new TypeError('Indica una voce del piano valida per la prestazione da eseguire.');
      }
      return atomic(() => {
        const entry = recordProcedure(patientId, { code: body.code, tooth: body.tooth, surfaces: body.surfaces, date: body.date,
          note: body.note, label: procedure.label, providerId: body.providerId || null,
          diagnosis: body.diagnosis, prognosis: body.prognosis, priority: body.priority },
        { source: 'chart', unitCents: procedure.priceCents, status });
        if (status !== 'planned') return entry;
        const work = { id: entry.id, code: entry.code, tooth: entry.tooth, surfaces: entry.surfaces ?? '' };
        const line = hasLine ? linkPlanned(patientId, work, body.planId, body.planPosition) : linkFirstOpen(patientId, work);
        if (line?.quantity > 1) entry.quantity = line.quantity;
        return entry;
      });
    },
    // Annulla con motivazione una prestazione non ancora addebitata: inserita in Cartella oppure registrata
    // dal completamento della visita. In questo caso la riga del piano torna da eseguire e l'addebito in attesa sparisce.
    voidProcedure(patientId, id, body, actor) {
      const reason = clinicalText(body?.reason ?? '', 'Motivo', 300);
      if (!reason) throw new TypeError('Indica il motivo dell’annullamento della prestazione.');
      const current = procedureState.get(patientId, id);
      if (!current) return 'missing';
      if (current.voidedAt) return 'voided-already';
      if (current.chargeId) return 'charged';
      if (current.source === 'visit') {
        const line = visitLineState(current.completedLineId);
        if (line !== 'open') return line;
      } else if (current.source !== 'chart') {
        return 'not-editable';
      }
      db.exec('SAVEPOINT void_procedure');
      try {
        if (current.source === 'visit') completedLine('remove').run(current.completedLineId);
        voidProcedureRow.run(new Date().toISOString(), reason, actor?.name ?? 'Demo locale', patientId, id);
        db.exec('RELEASE void_procedure');
      } catch (error) {
        db.exec('ROLLBACK TO void_procedure');
        db.exec('RELEASE void_procedure');
        throw error;
      }
      return 'voided';
    },
  };
}
