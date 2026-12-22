import { studioClock } from '../studio/clock.mjs';
import { randomUUID } from 'node:crypto';

const terminalStatuses = new Set(['completed', 'cancelled']);
const channels = new Set(['phone', 'email', 'sms', 'in-person', 'other']);
const outcomes = new Set(['reached', 'no-response', 'message-left', 'other']);
// "simulated": messaggio della campagna non recapitato. Resta nello storico ma non conta come contatto.
const communicationOutcomesSql = [...outcomes, 'simulated'].map(value => `'${value}'`).join(', ');

function requireBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new TypeError('Inserisci i dati del richiamo o della comunicazione.');
  }
}

function requireDate(date) {
  if (typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date)) {
    throw new TypeError('Inserisci una data valida tra il 2000 e il 2099.');
  }
  const timestamp = Date.parse(date + 'T00:00:00.000Z');
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
    throw new TypeError('Inserisci una data valida tra il 2000 e il 2099.');
  }
}

function requireTitle(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title || title.length > 120 || /[\u0000-\u001f\u007f]/.test(title)) {
    throw new TypeError('Inserisci un titolo del richiamo di massimo 120 caratteri.');
  }
  return title;
}

function requireInterval(value) {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 1 || value > 60) throw new TypeError('Indica un intervallo del richiamo da 1 a 60 mesi.');
  return value;
}

// Somma mesi a una data ISO; se il giorno non esiste nel mese di arrivo usa l'ultimo giorno del mese.
export function addMonths(date, months) {
  const [year, month, day] = date.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.toISOString().slice(0, 10);
}

function communicationNote(value = '') {
  if (typeof value !== 'string' || value.trim().length > 1000
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    throw new TypeError('Inserisci una nota della comunicazione di massimo 1000 caratteri.');
  }
  return value.trim();
}

export function attachRecallStore(db) {
  const clock = studioClock(db);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS patient_recalls (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      title TEXT NOT NULL,
      due_date TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'completed', 'cancelled')),
      version INTEGER NOT NULL CHECK (version > 0),
      created_at TEXT NOT NULL,
      UNIQUE (patient_id, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_recalls_queue ON patient_recalls (status, due_date, created_at);
    CREATE TABLE IF NOT EXISTS patient_communications (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      recall_id TEXT,
      channel TEXT NOT NULL CHECK (channel IN ('phone', 'email', 'sms', 'in-person', 'other')),
      outcome TEXT NOT NULL CHECK (outcome IN (${communicationOutcomesSql})),
      note TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (patient_id, recall_id) REFERENCES patient_recalls(patient_id, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_communications_patient ON patient_communications (patient_id, created_at);
  `);

  db.exec('BEGIN IMMEDIATE');
  try {
    // L'esito "simulated" (invio della campagna non recapitato) richiede di ricreare la tabella con il nuovo vincolo.
    const communicationsSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'patient_communications'").get().sql;
    if (!communicationsSql.includes("'simulated'")) {
      db.exec(`CREATE TABLE patient_communications_next (
          id TEXT PRIMARY KEY NOT NULL,
          patient_id TEXT NOT NULL REFERENCES patients(id),
          recall_id TEXT,
          channel TEXT NOT NULL CHECK (channel IN ('phone', 'email', 'sms', 'in-person', 'other')),
          outcome TEXT NOT NULL CHECK (outcome IN (${communicationOutcomesSql})),
          note TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY (patient_id, recall_id) REFERENCES patient_recalls(patient_id, id)
        ) STRICT;
        INSERT INTO patient_communications_next (rowid, id, patient_id, recall_id, channel, outcome, note, created_at)
          SELECT rowid, id, patient_id, recall_id, channel, outcome, note, created_at FROM patient_communications;
        DROP TABLE patient_communications;
        ALTER TABLE patient_communications_next RENAME TO patient_communications;
        CREATE INDEX IF NOT EXISTS patient_communications_patient ON patient_communications (patient_id, created_at);`);
      // Le campagne registrate in precedenza come messaggi lasciati erano invii simulati.
      db.prepare("UPDATE patient_communications SET outcome = 'simulated' WHERE outcome = 'message-left' AND note LIKE ?")
        .run('%(%simul%)%');
    }
    const existing = db.prepare('PRAGMA table_info(patient_recalls)').all().map(column => column.name);
    if (!existing.includes('interval_months')) {
      db.exec('ALTER TABLE patient_recalls ADD COLUMN interval_months INTEGER CHECK (interval_months BETWEEN 1 AND 60)');
    }
    if (!existing.includes('closed_at')) db.exec('ALTER TABLE patient_recalls ADD COLUMN closed_at TEXT');
    if (!existing.includes('next_recall_id')) db.exec('ALTER TABLE patient_recalls ADD COLUMN next_recall_id TEXT');
    if (!existing.includes('duration')) {
      db.exec('ALTER TABLE patient_recalls ADD COLUMN duration INTEGER NOT NULL DEFAULT 30 CHECK (duration BETWEEN 5 AND 540 AND duration % 5 = 0)');
    }
    if (!existing.includes('contact_after')) {
      db.exec('ALTER TABLE patient_recalls ADD COLUMN contact_after TEXT; ALTER TABLE patient_recalls ADD COLUMN deferral_reason TEXT');
    }
    // Ultima prestazione che ha fissato la scadenza tramite regola e scadenza precedente: servono ad annullare
    // l’effetto della regola quando quella prestazione viene annullata in Cartella.
    if (!existing.includes('rule_procedure_id')) {
      db.exec('ALTER TABLE patient_recalls ADD COLUMN rule_procedure_id TEXT; ALTER TABLE patient_recalls ADD COLUMN base_due_date TEXT');
    }
    db.exec(`CREATE TABLE IF NOT EXISTS recall_rules (
      code TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      interval_months INTEGER NOT NULL CHECK (interval_months BETWEEN 1 AND 60),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT`);
    // Regola di richiamo: una prestazione registrata sposta in avanti il richiamo aperto con lo stesso titolo,
    // oppure ne crea uno nuovo. Vale per cartella, completamento in Agenda e importazione.
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'clinical_procedures'").get()) {
      const due = `min(
        date(NEW.date, 'start of month', '+' || r.interval_months || ' months', '+' || (CAST(strftime('%d', NEW.date) AS INTEGER) - 1) || ' days'),
        date(NEW.date, 'start of month', '+' || (r.interval_months + 1) || ' months', '-1 day'))`;
      // Conserva le scadenze applicate: le regole possono essere modificate o eliminate in seguito.
      db.exec(`
        CREATE TABLE IF NOT EXISTS recall_procedure_dates (
          recall_id TEXT NOT NULL REFERENCES patient_recalls(id) ON DELETE CASCADE,
          procedure_id TEXT NOT NULL REFERENCES clinical_procedures(id) ON DELETE CASCADE,
          due_date TEXT NOT NULL,
          PRIMARY KEY (recall_id, procedure_id)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS recall_procedure_dates_procedure ON recall_procedure_dates(procedure_id);
        INSERT OR IGNORE INTO recall_procedure_dates (recall_id, procedure_id, due_date)
          SELECT recall.id, p.id, recall.due_date
          FROM patient_recalls recall JOIN clinical_procedures p ON p.id = recall.rule_procedure_id
          WHERE recall.status = 'pending' AND p.voided_at IS NULL;
        CREATE TRIGGER IF NOT EXISTS patient_recalls_clear_procedure_dates
        AFTER UPDATE OF rule_procedure_id, status ON patient_recalls
        WHEN OLD.rule_procedure_id IS NOT NULL AND (NEW.rule_procedure_id IS NULL OR NEW.status <> 'pending')
        BEGIN
          DELETE FROM recall_procedure_dates WHERE recall_id = NEW.id;
        END;
      `);
      const remaining = column => `(SELECT ${column} FROM recall_procedure_dates
        WHERE recall_id = patient_recalls.id ORDER BY due_date DESC, procedure_id LIMIT 1)`;
      // Le prestazioni da eseguire, riferite o le condizioni non spostano i richiami: conta l'esecuzione,
      // anche quando una prestazione da eseguire passa a eseguita. Se cambia la data, si ricalcola la scadenza che ne dipende.
      const moveRecall = `
          UPDATE patient_recalls SET due_date = (SELECT ${due} FROM recall_rules r WHERE r.code = NEW.code), version = version + 1,
            base_due_date = CASE WHEN rule_procedure_id IS NULL THEN due_date ELSE base_due_date END, rule_procedure_id = NEW.id
          WHERE patient_id = NEW.patient_id AND status = 'pending'
            AND title = (SELECT title FROM recall_rules WHERE code = NEW.code)
            AND due_date < (SELECT ${due} FROM recall_rules r WHERE r.code = NEW.code);`;
      const createRecall = `
          INSERT INTO patient_recalls (id, patient_id, title, due_date, status, version, created_at, interval_months, rule_procedure_id)
          SELECT substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-4' || substr(h, 14, 3) || '-' || substr('89ab', 1 + (abs(random()) % 4), 1)
              || substr(h, 18, 3) || '-' || substr(h, 21, 12),
            NEW.patient_id, r.title, ${due}, 'pending', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), r.interval_months, NEW.id
          FROM recall_rules r, (SELECT lower(hex(randomblob(16))) AS h)
          WHERE r.code = NEW.code AND NOT EXISTS (SELECT 1 FROM patient_recalls x
            WHERE x.patient_id = NEW.patient_id AND x.status = 'pending' AND x.title = r.title);`;
      const saveDueDate = `
          INSERT OR REPLACE INTO recall_procedure_dates (recall_id, procedure_id, due_date)
            SELECT id, NEW.id, due_date FROM patient_recalls
            WHERE patient_id = NEW.patient_id AND status = 'pending' AND rule_procedure_id = NEW.id;`;
      const ruleBody = `
        BEGIN${moveRecall}${createRecall}${saveDueDate}
        END;`;
      db.exec(`DROP TRIGGER IF EXISTS clinical_procedures_recall_rules;
        CREATE TRIGGER clinical_procedures_recall_rules AFTER INSERT ON clinical_procedures
        WHEN NEW.status NOT IN ('planned', 'referred', 'condition')
        ${ruleBody}
        DROP TRIGGER IF EXISTS clinical_procedures_recall_rules_completed;
        CREATE TRIGGER clinical_procedures_recall_rules_completed AFTER UPDATE OF status ON clinical_procedures
        WHEN OLD.status IN ('planned', 'referred', 'condition') AND NEW.status NOT IN ('planned', 'referred', 'condition')
        ${ruleBody}
        DROP TRIGGER IF EXISTS clinical_procedures_recall_rules_date;
        CREATE TRIGGER clinical_procedures_recall_rules_date AFTER UPDATE OF date ON clinical_procedures
        WHEN OLD.date <> NEW.date AND OLD.status = NEW.status AND NEW.voided_at IS NULL
          AND NEW.status NOT IN ('planned', 'referred', 'condition')
        BEGIN
          UPDATE recall_procedure_dates SET due_date = (SELECT ${due} FROM recall_rules r WHERE r.code = NEW.code)
          WHERE procedure_id = NEW.id AND EXISTS (SELECT 1 FROM recall_rules WHERE code = NEW.code);
          UPDATE patient_recalls SET version = version + 1, rule_procedure_id = ${remaining('procedure_id')},
            due_date = MAX(COALESCE(base_due_date, ''), ${remaining('due_date')})
          WHERE patient_id = NEW.patient_id AND status = 'pending' AND rule_procedure_id IS NOT NULL
            AND id IN (SELECT recall_id FROM recall_procedure_dates WHERE procedure_id = NEW.id);
          ${moveRecall}${saveDueDate}
        END;
        DROP TRIGGER IF EXISTS clinical_procedures_recall_rules_void;
        CREATE TRIGGER clinical_procedures_recall_rules_void AFTER UPDATE OF voided_at ON clinical_procedures
        WHEN OLD.voided_at IS NULL AND NEW.voided_at IS NOT NULL
        BEGIN
          DELETE FROM recall_procedure_dates WHERE procedure_id = NEW.id;
          UPDATE patient_recalls SET status = 'cancelled', closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
            rule_procedure_id = NULL, version = version + 1
          WHERE patient_id = NEW.patient_id AND status = 'pending' AND rule_procedure_id = NEW.id
            AND base_due_date IS NULL AND ${remaining('due_date')} IS NULL;
          UPDATE patient_recalls SET version = version + 1,
            due_date = COALESCE(${remaining('due_date')}, base_due_date),
            rule_procedure_id = ${remaining('procedure_id')},
            base_due_date = CASE WHEN ${remaining('procedure_id')} IS NOT NULL THEN base_due_date END
          WHERE patient_id = NEW.patient_id AND status = 'pending' AND rule_procedure_id = NEW.id;
        END;`);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  const recallColumns = `recall.id, recall.patient_id AS patientId, recall.title, recall.due_date AS dueDate,
    recall.status, recall.version, recall.created_at AS createdAt, recall.interval_months AS intervalMonths,
    recall.closed_at AS closedAt, recall.next_recall_id AS nextRecallId,
    recall.contact_after AS contactAfter, recall.deferral_reason AS deferralReason, recall.duration`;
  // La data di chiusura resta nel database per i report, fuori dalla risposta per compatibilità.
  const optional = ({ intervalMonths, closedAt: _closedAt, nextRecallId, contactAfter, deferralReason, duration, ...row }) => ({
    ...row,
    ...(duration !== 30 && { duration }),
    ...(intervalMonths !== null && { intervalMonths }),
    ...(nextRecallId !== null && { nextRecallId }),
    ...(contactAfter !== null && { contactAfter, deferralReason }),
  });
  const readRecalls = db.prepare(`
    SELECT ${recallColumns} FROM patient_recalls AS recall WHERE recall.patient_id = ?
    ORDER BY recall.due_date, recall.created_at, recall.id
  `);
  const nextPending = db.prepare(`SELECT due_date AS dueDate FROM patient_recalls
    WHERE patient_id = ? AND status = 'pending' ORDER BY due_date, id LIMIT 1`);
  let readQueue;
  const readCommunications = db.prepare(`
    SELECT id, patient_id AS patientId, recall_id AS recallId, channel, outcome, note, created_at AS createdAt
    FROM patient_communications WHERE patient_id = ? ORDER BY created_at DESC, rowid DESC
  `);
  const findRecall = db.prepare('SELECT 1 FROM patient_recalls WHERE patient_id = ? AND id = ?');
  const readRecall = db.prepare(`SELECT title, interval_months AS intervalMonths, status, version, duration
    FROM patient_recalls WHERE patient_id = ? AND id = ?`);
  const insertRecall = db.prepare(`
    INSERT INTO patient_recalls (id, patient_id, title, due_date, status, version, created_at, interval_months, duration)
    VALUES (?, ?, ?, ?, 'pending', 1, ?, ?, ?)
  `);
  const updateRecall = db.prepare(`
    UPDATE patient_recalls SET status = ?, closed_at = ?, next_recall_id = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND status = 'pending' AND version = ?
  `);
  // Informazioni di lavoro per la lista: ultimo contatto e prossimo appuntamento, se l'agenda è disponibile.
  let queueDetails;
  function details(patientId, recallId) {
    queueDetails ??= {
      contact: db.prepare(`SELECT created_at AS at, outcome, COUNT(*) OVER () AS total FROM patient_communications
        WHERE patient_id = ? AND (recall_id = ? OR recall_id IS NULL) AND outcome != 'simulated'
        ORDER BY created_at DESC, rowid DESC LIMIT 1`),
      campaign: db.prepare(`SELECT MAX(created_at) AS at FROM patient_communications
        WHERE patient_id = ? AND (recall_id = ? OR recall_id IS NULL) AND outcome = 'simulated'`),
      visit: db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'appointments'").get()
        ? db.prepare(`SELECT MIN(start_minute) AS start FROM appointments WHERE patient_id = ? AND status = 'scheduled'
          AND completed_at IS NULL AND start_minute >= ?`)
        : null,
    };
    const contact = queueDetails.contact.get(patientId, recallId);
    const campaignAt = queueDetails.campaign.get(patientId, recallId).at;
    const visit = queueDetails.visit?.get(patientId, Math.floor(Date.now() / 60_000))?.start ?? null;
    return {
      ...(contact && { lastContactAt: contact.at, lastOutcome: contact.outcome, contacts: contact.total }),
      ...(campaignAt && { lastCampaignAt: campaignAt }),
      ...(visit !== null && { nextAppointmentAt: new Date(visit * 60_000).toISOString() }),
    };
  }
  const rescheduleRecall = db.prepare(`
    UPDATE patient_recalls SET due_date = ?, version = version + 1, rule_procedure_id = NULL, base_due_date = NULL
    WHERE patient_id = ? AND id = ? AND status = 'pending' AND version = ?
  `);
  const deferContact = db.prepare(`
    UPDATE patient_recalls SET contact_after = ?, deferral_reason = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND status = 'pending' AND version = ?
  `);
  const insertCommunication = db.prepare(`
    INSERT INTO patient_communications (id, patient_id, recall_id, channel, outcome, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  function get(patientId) {
    db.exec('SAVEPOINT read_patient_recalls');
    try {
      return {
        recalls: readRecalls.all(patientId).map(optional),
        communications: readCommunications.all(patientId).map(row => ({ ...row })),
      };
    } finally {
      db.exec('RELEASE read_patient_recalls');
    }
  }

  function queue(throughDate, { withDetails = false, includeDeferred = false, contact = 'any', appointment = 'any' } = {}) {
    requireDate(throughDate);
    if (contact !== 'any' && contact !== 'uncontacted' && !outcomes.has(contact)) throw new TypeError('Scegli un filtro contatto valido.');
    if (!['any', 'scheduled', 'missing'].includes(appointment)) throw new TypeError('Scegli un filtro appuntamento valido.');
    const today = clock.today();
    if (!readQueue) {
      const withRegistry = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'patient_registration'").get();
      readQueue = db.prepare(`
        SELECT ${recallColumns}, patient.first_name AS firstName, patient.last_name AS lastName
          ${withRegistry ? ', registration.preferred_language AS preferredLanguage, registration.preferred_contact_channel AS preferredContactChannel' : ''}
        FROM patient_recalls AS recall JOIN patients AS patient ON patient.id = recall.patient_id
        ${withRegistry ? 'LEFT JOIN patient_registration AS registration ON registration.patient_id = patient.id' : ''}
        WHERE recall.status = 'pending' AND recall.due_date <= ?
          AND (? = 1 OR recall.contact_after IS NULL OR recall.contact_after <= ?)
          ${withRegistry ? 'AND registration.archived_at IS NULL' : ''}
        ORDER BY recall.due_date, recall.created_at, recall.id
      `);
    }
    const result = [];
    for (const { preferredLanguage, preferredContactChannel, ...row } of readQueue.iterate(throughDate, Number(includeDeferred), today)) {
      const summary = withDetails || contact !== 'any' || appointment !== 'any' ? details(row.patientId, row.id) : {};
      if (contact !== 'any' && (summary.lastOutcome ?? 'uncontacted') !== contact) continue;
      if (appointment !== 'any' && (summary.nextAppointmentAt ? 'scheduled' : 'missing') !== appointment) continue;
      const entry = optional(row);
      result.push(withDetails ? {
        ...entry, ...summary,
        ...(preferredLanguage && { preferredLanguage }),
        ...(preferredContactChannel && { preferredContactChannel }),
      } : entry);
    }
    return result;
  }

  function addRecall(patientId, body) {
    requireBody(body);
    const title = requireTitle(body.title);
    const { dueDate } = body;
    requireDate(dueDate);
    const intervalMonths = requireInterval(body.intervalMonths);
    const duration = body.duration === undefined ? 30 : body.duration;
    if (!Number.isInteger(duration) || duration < 5 || duration > 540 || duration % 5 !== 0) {
      throw new TypeError('Inserisci una durata valida, da 5 a 540 minuti.');
    }
    const entry = {
      id: randomUUID(), patientId, title, dueDate, status: 'pending', version: 1, createdAt: new Date().toISOString(),
      ...(intervalMonths !== null && { intervalMonths }), ...(duration !== 30 && { duration }),
    };
    insertRecall.run(entry.id, patientId, title, dueDate, entry.createdAt, intervalMonths, duration);
    return entry;
  }

  function transitionRecall(patientId, recallId, body) {
    requireBody(body);
    const { status, version, dueDate, contactAfter } = body;
    if (!Number.isSafeInteger(version) || version < 1) {
      throw new TypeError('Ricarica il richiamo. La versione non è valida.');
    }
    if (contactAfter !== undefined && status === undefined && dueDate === undefined) {
      let reason = null;
      if (contactAfter !== null) {
        requireDate(contactAfter);
        if (contactAfter <= clock.today()) throw new TypeError('Scegli una data di contatto futura.');
        reason = typeof body.reason === 'string' ? body.reason.trim() : '';
        if (!reason || reason.length > 300 || /[\u0000-\u001f\u007f]/.test(reason)) {
          throw new TypeError('Indica un motivo per la sospensione, massimo 300 caratteri.');
        }
      }
      if (deferContact.run(contactAfter, reason, patientId, recallId, version).changes === 1) return 'updated';
      return findRecall.get(patientId, recallId) ? 'stale' : 'missing';
    }
    if (dueDate !== undefined && status === undefined && contactAfter === undefined) requireDate(dueDate);
    else if (!terminalStatuses.has(status) || dueDate !== undefined || contactAfter !== undefined) {
      throw new TypeError('Scegli una chiusura del richiamo valida.');
    }
    if (dueDate !== undefined) {
      if (rescheduleRecall.run(dueDate, patientId, recallId, version).changes === 1) return 'updated';
      return findRecall.get(patientId, recallId) ? 'stale' : 'missing';
    }
    const completedOn = body.completedOn ?? clock.today();
    if (status === 'completed') requireDate(completedOn);
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = readRecall.get(patientId, recallId);
      if (!current) {
        db.exec('COMMIT');
        return 'missing';
      }
      if (current.status !== 'pending' || current.version !== version) {
        db.exec('COMMIT');
        return 'stale';
      }
      // Ricorrenza: completare un richiamo con intervallo crea il successivo.
      let nextId = null;
      if (status === 'completed' && current.intervalMonths !== null) {
        nextId = randomUUID();
        insertRecall.run(nextId, patientId, current.title, addMonths(completedOn, current.intervalMonths),
          new Date().toISOString(), current.intervalMonths, current.duration);
      }
      updateRecall.run(status, new Date().toISOString(), nextId, patientId, recallId, version);
      db.exec('COMMIT');
      return 'updated';
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function addCommunication(patientId, body, { simulated = false } = {}) {
    requireBody(body);
    const { channel, outcome, recallId = null } = body;
    if (!channels.has(channel)) throw new TypeError('Scegli un canale di comunicazione valido.');
    if (!(simulated ? outcome === 'simulated' : outcomes.has(outcome))) throw new TypeError('Scegli un esito della comunicazione valido.');
    const note = communicationNote(body.note);
    if (recallId !== null && (typeof recallId !== 'string' || !findRecall.get(patientId, recallId))) {
      throw new TypeError('Il richiamo selezionato non è disponibile per questo paziente.');
    }
    const entry = { id: randomUUID(), patientId, recallId, channel, outcome, note, createdAt: new Date().toISOString() };
    insertCommunication.run(entry.id, patientId, recallId, channel, outcome, note, entry.createdAt);
    return entry;
  }

  // Registra lo stesso contatto per più richiami della lista, tutto o niente.
  function addCommunications(body, { simulated = false } = {}) {
    requireBody(body);
    if (!Array.isArray(body.entries) || body.entries.length < 1 || body.entries.length > 100) {
      throw new TypeError('Seleziona da 1 a 100 richiami.');
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const saved = body.entries.map(entry => {
        if (!entry || typeof entry.patientId !== 'string') throw new TypeError('Richiamo selezionato non valido.');
        return addCommunication(entry.patientId, { channel: entry.channel ?? body.channel, outcome: body.outcome, note: body.note, recallId: entry.recallId }, { simulated });
      });
      db.exec('COMMIT');
      return saved.length;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const readRules = db.prepare('SELECT code, title, interval_months AS intervalMonths, version FROM recall_rules ORDER BY code');
  const putRule = db.prepare(`INSERT INTO recall_rules (code, title, interval_months) VALUES (?, ?, ?)
    ON CONFLICT (code) DO UPDATE SET title = excluded.title, interval_months = excluded.interval_months, version = version + 1`);
  const ruleVersion = db.prepare('SELECT version FROM recall_rules WHERE code = ?');
  const deleteRule = db.prepare('DELETE FROM recall_rules WHERE code = ? AND version = ?');
  const rules = {
    list: () => readRules.all().map(row => ({ ...row })),
    save(body) {
      requireBody(body);
      const code = typeof body.code === 'string' ? body.code.trim() : '';
      if (!/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(code)) throw new TypeError('Seleziona una prestazione valida.');
      const title = requireTitle(body.title);
      const intervalMonths = requireInterval(body.intervalMonths);
      if (intervalMonths === null) throw new TypeError('Indica un intervallo del richiamo da 1 a 60 mesi.');
      const current = ruleVersion.get(code)?.version;
      if (current !== undefined && current !== body.version) return 'stale';
      if (current === undefined && body.version !== undefined) return 'missing';
      putRule.run(code, title, intervalMonths);
      return 'saved';
    },
    remove(code, version) {
      if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('Indica la versione della regola da eliminare.');
      if (deleteRule.run(code, version).changes) return 'removed';
      return ruleVersion.get(code) ? 'stale' : 'missing';
    },
  };

  return { rules, get, queue, addRecall, transitionRecall, addCommunication, addCommunications, nextPending: id => nextPending.get(id)?.dueDate ?? null };
}
