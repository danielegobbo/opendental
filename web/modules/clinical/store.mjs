import { studioClock } from '../studio/clock.mjs';
import { randomUUID } from 'node:crypto';
import { demoProcedure } from '../account/catalog.mjs';
import { attachNoteTemplates } from './note-templates.mjs';

const toothPattern = /^(?:[1-4][1-8]|[5-8][1-5])$/;
const toothStatuses = new Set(['present', 'missing', 'observed', 'unrecorded']);
const procedureStatuses = new Set(['done', 'existing', 'existing-other']);

function clinicalText(value, label, maxLength) {
  if (typeof value !== 'string') throw new TypeError(`${label}: inserisci un testo valido.`);
  const trimmed = value.trim();
  if (trimmed.length > maxLength || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) {
    throw new TypeError(`${label}: inserisci al massimo ${maxLength} caratteri senza caratteri di controllo.`);
  }
  return trimmed;
}

export function requireTooth(tooth) {
  if (typeof tooth !== 'string' || !toothPattern.test(tooth)) {
    throw new TypeError('Seleziona un dente con numerazione FDI valida.');
  }
}

function requireProcedureDate(date, today) {
  if (typeof date !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new TypeError('Inserisci una data di procedura valida.');
  }
  const timestamp = Date.parse(date + 'T00:00:00.000Z');
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date
    || date > today) {
    throw new TypeError('Inserisci una data di procedura valida e non futura.');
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
      p.completed_line_id AS completedLineId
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
  const readToothProcedures = db.prepare(`SELECT id, code, label, surfaces, date, note FROM clinical_procedures
    WHERE patient_id = ? AND tooth = ? AND voided_at IS NULL ORDER BY date DESC, created_at DESC LIMIT 100`);
  const currentTooth = db.prepare('SELECT status FROM clinical_teeth WHERE patient_id = ? AND tooth = ?');
  const insertProcedure = db.prepare(`
    INSERT INTO clinical_procedures (id, patient_id, code, label, quantity, tooth, date, note, created_at, surfaces, source, unit_cents, status, provider_id, completed_line_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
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
      const profileHistory = readRevisions.all(patientId).map(row => ({ ...row }));
      return {
        profile: { ...profile },
        ...(profileHistory.length && { profileHistory }),
        notes: readNotes.all(patientId).map(({ author, validatedBy, validatedAt, typeId, ...row }) =>
          ({ ...row, ...(typeId && { typeId }), ...(author && { author }), ...(validatedAt && { validatedBy, validatedAt }) })),
        teeth: readTeeth.all(patientId).map(row => ({ ...row })),
        procedures: readProcedures.all(patientId).map(({ label, quantity, surfaces, source, chargeId, voidedAt, voidReason, voidedBy, status, providerId, completedLineId, ...row }) =>
          ({ ...row, ...(label !== null && { label }), ...(quantity !== 1 && { quantity }), ...(surfaces && { surfaces }),
            ...(status !== 'done' && { status }), ...(providerId && { providerId, ...(providerRow(providerId) && { providerName: providerRow(providerId).name }) }),
            ...(source === 'chart' && status === 'done' && !chargeId && !voidedAt && { pendingCharge: true }), ...(chargeId && { charged: true }),
            ...(source === 'visit' && !voidedAt && visitLineState(completedLineId) === 'open' && { voidable: true }),
            ...(voidedAt && { voidedAt, voidReason, voidedBy }) })),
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

  function addNote(patientId, { text, typeId }, actor) {
    const entry = {
      id: randomUUID(),
      text: clinicalText(text, 'Nota clinica', 2000),
      createdAt: new Date().toISOString(),
    };
    if (!entry.text) throw new TypeError('Inserisci il testo della nota clinica.');
    const type = noteType(typeId);
    if (type) entry.typeId = type;
    entry.author = actor?.name ?? 'Demo locale';
    insertNote.run(entry.id, patientId, entry.text, entry.createdAt, actor?.sub ?? 'demo', entry.author, type);
    return entry;
  }

  function setTooth(patientId, { tooth, status }) {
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

  function recordProcedure(patientId, { code, label, quantity = 1, tooth = '', surfaces = '', date, note = '', providerId = null },
    { source = 'visit', unitCents = null, status = 'done', completedLineId = null } = {}) {
    if (tooth !== '') requireTooth(tooth);
    if (!procedureStatuses.has(status)) throw new TypeError('Stato della prestazione non valido.');
    if (providerId !== null && (typeof providerId !== 'string' || !providerExists(providerId))) {
      throw new TypeError('Scegli un operatore valido per la prestazione.');
    }
    if (typeof surfaces !== 'string' || !/^[MODBLVP]{0,5}$/.test(surfaces) || new Set(surfaces).size !== surfaces.length
      || (surfaces && !tooth)) {
      throw new TypeError('Superfici non valide: usa le lettere M, O, D, B, L, V, P senza ripetizioni e indica il dente.');
    }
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
    // Le prestazioni esistenti o eseguite altrove non si addebitano: nessun prezzo registrato.
    const cents = status === 'done' ? unitCents : null;
    insertProcedure.run(entry.id, patientId, code, label ?? null, quantity, tooth, date, entry.note, entry.createdAt, surfaces, source, cents, status, providerId, completedLineId);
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
      procedures: readToothProcedures.all(patientId, tooth).map(({ label, surfaces, ...row }) => ({
        ...row, ...(label !== null && { label }), ...(surfaces && { surfaces }) })),
    };
  }

  return {
    get, updateProfile, addNote, setTooth, recordProcedure, toothHistory,
    noteTemplates: attachNoteTemplates(db),
    validateNote(patientId, id, actor) {
      if (validateNote.run(actor?.sub ?? 'demo', actor?.name ?? 'Demo locale', new Date().toISOString(), id, patientId).changes) {
        return 'validated';
      }
      return noteExists.get(id, patientId) ? 'existing' : 'missing';
    },
    addProcedure(patientId, body) {
      // Prezzo dal listino risolto: paziente, poi operatore, poi listino dello studio.
      const procedure = findProcedure(body.code, { patientId, providerId: typeof body.providerId === 'string' ? body.providerId : null });
      if (!procedure) throw new TypeError('Seleziona una procedura dimostrativa valida.');
      return recordProcedure(patientId, { code: body.code, tooth: body.tooth, surfaces: body.surfaces, date: body.date,
        note: body.note, label: procedure.label, providerId: body.providerId || null },
      { source: 'chart', unitCents: procedure.priceCents, status: body.status ?? 'done' });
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
