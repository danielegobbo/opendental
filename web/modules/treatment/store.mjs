import { createHash, randomUUID } from 'node:crypto';
import { demoProcedure } from '../account/catalog.mjs';
import { moneyLimits } from '../agenda/public/currency.mjs';
import { studioClock } from '../studio/clock.mjs';
import { definitionCategories } from '../studio/definitions.mjs';
import { widenChecks } from '../studio/widen-check.mjs';

const priorities = new Set(['low', 'normal', 'high']);
const acceptanceChannels = new Set(['in_person', 'phone', 'written']);
const fdi = /^(?:[1-4][1-8]|[5-8][1-5])$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const isoDate = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value) {
  // Un mese o un giorno fuori intervallo (2026-13-01) rende la data non valida invece di sollevare un RangeError.
  return typeof value === 'string' && isoDate.test(value) && new Date(value + 'T00:00:00Z').toJSON()?.startsWith(value) === true;
}

// Prezzo netto dall'onorario di listino e dallo sconto in punti base: almeno un centesimo.
export function discounted(feeCents, discountBps) {
  return Math.max(1, feeCents - Math.round(feeCents * discountBps / 10000));
}

function readDiscount(value, index) {
  const bps = value ?? 0;
  if (!Number.isSafeInteger(bps) || bps < 0 || bps > 9999) {
    throw new TypeError(`Voce ${index + 1}: lo sconto va da 0 a 99,99%.`);
  }
  return bps;
}

function readSignature(value, channel) {
  if (value === undefined) return null;
  const signer = typeof value?.signer === 'string' ? value.signer.trim() : '';
  const { strokes } = value ?? {};
  if (channel !== 'in_person' || !signer || signer.length > 120 || /[\u0000-\u001f\u007f]/.test(signer)) {
    throw new TypeError('La firma richiede un nome e l’accettazione di persona.');
  }
  if (!Array.isArray(strokes) || !strokes.length || strokes.length > 32) throw new TypeError('Disegna una firma valida.');
  let count = 0;
  let drawn = false;
  for (const stroke of strokes) {
    if (!Array.isArray(stroke) || stroke.length === 0) throw new TypeError('Disegna una firma valida.');
    count += stroke.length;
    if (count > 1600) throw new TypeError('Disegna una firma valida.');
    for (const point of stroke) {
      if (!Array.isArray(point) || point.length !== 2 || point.some(value => !Number.isInteger(value) || value < 0 || value > 1000)) {
        throw new TypeError('Disegna una firma valida.');
      }
      if (Math.hypot(point[0] - stroke[0][0], point[1] - stroke[0][1]) >= 10) drawn = true;
    }
  }
  if (!drawn) throw new TypeError('Disegna una firma valida.');
  return { signer, strokes };
}

// Nota del piano (come la Note del desktop): testo libero su più righe, vuota se assente.
function readNote(value) {
  if (value === undefined || value === null) return null;
  const note = typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : null;
  if (note === null || note.length > 2000 || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(note)) {
    throw new TypeError('Inserisci una nota valida di massimo 2000 caratteri.');
  }
  return note || null;
}

function readTitle(value) {
  const title = typeof value === 'string' ? value.trim() : '';
  if (!title || title.length > 120 || /[\u0000-\u001f\u007f]/.test(title)) {
    throw new TypeError('Inserisci un titolo valido di massimo 120 caratteri.');
  }
  return title;
}

function readLine(line, index, findProcedure, template, context, checks = {}) {
  if (!line || typeof line !== 'object' || Array.isArray(line)) {
    throw new TypeError(`Voce ${index + 1}: dati non validi.`);
  }
  const { code, tooth = '', priority, quantity } = line;
  // Superfici come nella cartella clinica: lettere M, O, D, B, L, V, P senza ripetizioni, solo con il dente.
  const surfaces = typeof line.surfaces === 'string' ? line.surfaces.trim().toUpperCase() : line.surfaces ?? '';
  // Prezzo dal listino risolto per il paziente (listino del paziente, altrimenti quello dello studio).
  const procedure = findProcedure(code, context);
  const unitCents = line.unitCents === undefined ? procedure?.priceCents : line.unitCents;
  if (!procedure || !priorities.has(priority)) {
    throw new TypeError(`Voce ${index + 1}: scegli prestazione e priorità valide.`);
  }
  if (typeof tooth !== 'string' || (tooth !== '' && !fdi.test(tooth))) {
    throw new TypeError(`Voce ${index + 1}: scegli un dente con numerazione FDI valida.`);
  }
  if (typeof surfaces !== 'string' || !/^[MODBLVP]{0,5}$/.test(surfaces) || new Set(surfaces).size !== surfaces.length || (surfaces && !tooth)) {
    throw new TypeError(`Voce ${index + 1}: superfici non valide, usa le lettere M, O, D, B, L, V, P senza ripetizioni e indica il dente.`);
  }
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000) {
    throw new TypeError(`Voce ${index + 1}: inserisci una quantità valida.`);
  }
  if (!template && (!Number.isSafeInteger(unitCents) || unitCents < 1 || unitCents > checks.maxCents)) {
    throw new TypeError(`Voce ${index + 1}: inserisci una quantità e un prezzo unitario validi.`);
  }
  const phase = line.phase ?? null;
  if (phase !== null && (!Number.isInteger(phase) || phase < 1 || phase > 9)) {
    throw new TypeError(`Voce ${index + 1}: scegli una fase da 1 a 9.`);
  }
  const details = { code, tooth, ...(surfaces && { surfaces }), priority, quantity, ...(phase !== null && { phase }) };
  if (template) return details;
  // Dettagli clinici della voce (come Prov, Prognosis, Dx e DateTP del desktop), tutti facoltativi.
  const providerId = line.providerId ?? null;
  if (providerId !== null && !checks.provider?.(providerId)) throw new TypeError(`Voce ${index + 1}: scegli un operatore attivo.`);
  const prognosis = line.prognosis ?? null;
  if (prognosis !== null && !checks.definition?.('prognosis', prognosis)) throw new TypeError(`Voce ${index + 1}: scegli una prognosi valida.`);
  const diagnosis = line.diagnosis ?? null;
  if (diagnosis !== null && !checks.definition?.('diagnosis', diagnosis)) throw new TypeError(`Voce ${index + 1}: scegli una diagnosi valida.`);
  const date = line.date ?? null;
  if (date !== null && !validDate(date)) throw new TypeError(`Voce ${index + 1}: inserisci una data valida.`);
  // Il prezzo indicato è l'onorario; lo sconto ne ricava il prezzo unitario netto.
  const discountBps = readDiscount(line.discountBps, index);
  const net = discountBps ? discounted(unitCents, discountBps) : unitCents;
  return { ...details, label: procedure.label, unitCents: net, totalCents: quantity * net,
    ...(discountBps && { feeCents: unitCents, discountBps, discountCents: quantity * (unitCents - net) }),
    ...(providerId !== null && { providerId }), ...(prognosis !== null && { prognosis }),
    ...(diagnosis !== null && { diagnosis }), ...(date !== null && { date }) };
}

// onLinesSaved(patientId, planId) collega, nella stessa transazione, le prestazioni da eseguire della Cartella alle voci salvate.
export function attachTreatmentStore(db, findProcedure = demoProcedure, { onLinesSaved = () => {} } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS treatment_plan_templates (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      lines TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1
    ) STRICT;

    CREATE TABLE IF NOT EXISTS treatment_plans (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      title TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('proposed', 'accepted')),
      version INTEGER NOT NULL CHECK (version IN (1, 2)),
      created_at TEXT NOT NULL,
      accepted_at TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS treatment_plans_patient ON treatment_plans (patient_id, created_at);
    CREATE TABLE IF NOT EXISTS treatment_plan_lines (
      plan_id TEXT NOT NULL REFERENCES treatment_plans(id),
      position INTEGER NOT NULL CHECK (position >= 0),
      code TEXT NOT NULL,
      label TEXT,
      tooth TEXT NOT NULL,
      priority TEXT NOT NULL CHECK (priority IN ('low', 'normal', 'high')),
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
      unit_cents INTEGER NOT NULL CHECK (unit_cents BETWEEN 1 AND 100000000000),
      PRIMARY KEY (plan_id, position)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS treatment_plan_revisions (
      plan_id TEXT NOT NULL REFERENCES treatment_plans(id),
      revision INTEGER NOT NULL,
      saved_at TEXT NOT NULL,
      saved_by TEXT NOT NULL,
      snapshot TEXT NOT NULL,
      PRIMARY KEY (plan_id, revision)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS treatment_plan_snapshots (
      id TEXT PRIMARY KEY NOT NULL,
      plan_id TEXT NOT NULL REFERENCES treatment_plans(id),
      revision INTEGER NOT NULL,
      saved_at TEXT NOT NULL,
      saved_by TEXT NOT NULL,
      snapshot TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS treatment_plan_snapshots_plan ON treatment_plan_snapshots (plan_id, saved_at);
    CREATE TABLE IF NOT EXISTS treatment_plan_signatures (
      plan_id TEXT PRIMARY KEY NOT NULL REFERENCES treatment_plans(id),
      signer TEXT NOT NULL,
      strokes TEXT NOT NULL,
      quote_hash TEXT NOT NULL,
      quoted_revision INTEGER NOT NULL
    ) STRICT;
  `);
  write(() => {
    const lineColumns = db.prepare('PRAGMA table_info(treatment_plan_lines)').all().map(column => column.name);
    if (!lineColumns.includes('label')) db.exec('ALTER TABLE treatment_plan_lines ADD COLUMN label TEXT');
    if (!lineColumns.includes('surfaces')) db.exec("ALTER TABLE treatment_plan_lines ADD COLUMN surfaces TEXT NOT NULL DEFAULT ''");
    if (!lineColumns.includes('phase')) db.exec('ALTER TABLE treatment_plan_lines ADD COLUMN phase INTEGER CHECK (phase BETWEEN 1 AND 9)');
    for (const [name, definition] of [
      ['provider_id', 'TEXT'], ['prognosis', 'TEXT'], ['diagnosis', 'TEXT'], ['planned_date', 'TEXT'],
      ['fee_cents', 'INTEGER CHECK (fee_cents BETWEEN 1 AND 100000000000)'],
      ['discount_bps', 'INTEGER NOT NULL DEFAULT 0 CHECK (discount_bps BETWEEN 0 AND 9999)'],
    ]) if (!lineColumns.includes(name)) db.exec(`ALTER TABLE treatment_plan_lines ADD COLUMN ${name} ${definition}`);
    const planColumns = db.prepare('PRAGMA table_info(treatment_plans)').all().map(column => column.name);
    // Il rifiuto lascia lo stato SQL "proposed" (vincolo storico) e si riconosce da declined_at.
    if (!planColumns.includes('declined_at')) db.exec('ALTER TABLE treatment_plans ADD COLUMN declined_at TEXT');
    if (!planColumns.includes('decline_reason')) db.exec('ALTER TABLE treatment_plans ADD COLUMN decline_reason TEXT');
    if (!planColumns.includes('declined_by')) db.exec('ALTER TABLE treatment_plans ADD COLUMN declined_by TEXT');
    if (!planColumns.includes('revision')) {
      db.exec('ALTER TABLE treatment_plans ADD COLUMN revision INTEGER NOT NULL DEFAULT 1; UPDATE treatment_plans SET revision = version');
    }
    if (!planColumns.includes('accepted_by')) db.exec('ALTER TABLE treatment_plans ADD COLUMN accepted_by TEXT');
    if (!planColumns.includes('acceptance_channel')) db.exec('ALTER TABLE treatment_plans ADD COLUMN acceptance_channel TEXT');
    if (!planColumns.includes('alternative_for')) db.exec('ALTER TABLE treatment_plans ADD COLUMN alternative_for TEXT REFERENCES treatment_plans(id)');
    db.exec('CREATE INDEX IF NOT EXISTS treatment_plans_alternative ON treatment_plans (alternative_for)');
    // Intestazione del piano: nota, presentatore (operatore) e data di presentazione.
    for (const name of ['note', 'presenter_id', 'presented_on']) {
      if (!planColumns.includes(name)) db.exec(`ALTER TABLE treatment_plans ADD COLUMN ${name} TEXT`);
    }
  });

  // Limite allargato per le valute con importi più alti (kwanza); il limite effettivo dipende dalla valuta dello studio.
  widenChecks(db, 'treatment_plan_lines', [['BETWEEN 1 AND 100000000)', 'BETWEEN 1 AND 100000000000)']]);

  const readRows = db.prepare(`
    SELECT
      plan.id, plan.patient_id AS patientId, plan.title, plan.status, plan.revision AS version,
      plan.accepted_by AS acceptedBy, plan.acceptance_channel AS acceptanceChannel,
      plan.alternative_for AS alternativeFor, plan.note, plan.presenter_id AS presenterId, plan.presented_on AS presentedOn,
      (SELECT count(*) FROM treatment_plan_snapshots ss WHERE ss.plan_id = plan.id) AS snapshotCount,
      EXISTS (SELECT 1 FROM treatment_plan_signatures s WHERE s.plan_id = plan.id) AS hasSignature,
      plan.created_at AS createdAt, plan.accepted_at AS acceptedAt, plan.declined_at AS declinedAt, plan.decline_reason AS declineReason, plan.declined_by AS declinedBy,
      line.position, line.code, line.label, line.tooth, line.priority, line.quantity, line.unit_cents AS unitCents, line.phase, line.surfaces,
      line.provider_id AS providerId, line.prognosis, line.diagnosis, line.planned_date AS date, line.fee_cents AS feeCents, line.discount_bps AS discountBps
    FROM treatment_plans AS plan
    JOIN treatment_plan_lines AS line ON line.plan_id = plan.id
    WHERE plan.patient_id = ?
    ORDER BY plan.created_at DESC, plan.rowid DESC, line.position
  `);
  const insertPlan = db.prepare(`
    INSERT INTO treatment_plans (id, patient_id, title, status, version, created_at, alternative_for)
    VALUES (?, ?, ?, 'proposed', 1, ?, ?)
  `);
  const insertLine = db.prepare(`
    INSERT INTO treatment_plan_lines (plan_id, position, code, label, tooth, priority, quantity, unit_cents, phase, surfaces,
      provider_id, prognosis, diagnosis, planned_date, fee_cents, discount_bps)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const exists = db.prepare('SELECT 1 FROM treatment_plans WHERE patient_id = ? AND id = ?');
  const planGroup = db.prepare(`
    SELECT COALESCE(alternative_for, id) AS source
    FROM treatment_plans WHERE patient_id = ? AND id = ?
  `);
  const acceptedInGroup = db.prepare(`
    SELECT id FROM treatment_plans WHERE patient_id = ? AND (id = ? OR alternative_for = ?) AND status = 'accepted'
  `);
  const insertSignature = db.prepare('INSERT INTO treatment_plan_signatures VALUES (?, ?, ?, ?, ?)');
  const readSignatureRecord = db.prepare(`
    SELECT s.signer, s.strokes, s.quote_hash AS quoteHash, s.quoted_revision AS quotedRevision,
      p.accepted_by AS acceptedBy, p.accepted_at AS acceptedAt
    FROM treatment_plan_signatures AS s JOIN treatment_plans AS p ON p.id = s.plan_id
    WHERE p.patient_id = ? AND p.id = ?
  `);
  const acceptProposed = db.prepare(`
    UPDATE treatment_plans SET status = 'accepted', version = 2, revision = revision + 1,
      accepted_at = ?, accepted_by = ?, acceptance_channel = ?
    WHERE patient_id = ? AND id = ? AND revision = ? AND status = 'proposed' AND declined_at IS NULL
  `);
  const declineProposed = db.prepare(`
    UPDATE treatment_plans SET version = 2, revision = revision + 1, declined_at = ?, decline_reason = ?, declined_by = ?
    WHERE patient_id = ? AND id = ? AND revision = ? AND status = 'proposed' AND declined_at IS NULL
  `);
  const reviseProposed = db.prepare(`
    UPDATE treatment_plans SET title = ?, revision = revision + 1
    WHERE patient_id = ? AND id = ? AND revision = ? AND status = 'proposed' AND declined_at IS NULL
  `);
  const deleteLines = db.prepare('DELETE FROM treatment_plan_lines WHERE plan_id = ?');
  const archiveRevision = db.prepare('INSERT INTO treatment_plan_revisions VALUES (?, ?, ?, ?, ?)');
  const previousRevisions = db.prepare(`
    SELECT r.revision, r.saved_at AS savedAt, r.saved_by AS savedBy, r.snapshot
    FROM treatment_plan_revisions AS r JOIN treatment_plans AS p ON p.id = r.plan_id
    WHERE p.patient_id = ? AND p.id = ?
    ORDER BY r.revision DESC
  `);
  // Avanzamento dalle prestazioni completate in Agenda, se il flusso appuntamenti è collegato.
  let completedLines;
  function completedFor(patientId) {
    // Anche le voci eseguite in Cartella dalla prestazione da eseguire collegata.
    const chart = db.prepare('PRAGMA table_info(clinical_procedures)').all().some(column => column.name === 'plan_id')
      ? ` UNION SELECT c.plan_id, c.plan_position FROM clinical_procedures c WHERE c.patient_id = $patient AND c.plan_id IS NOT NULL
          AND c.source = 'chart' AND c.status = 'done' AND c.voided_at IS NULL` : '';
    completedLines ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'completed_appointment_procedures'").get()
      ? db.prepare(`SELECT DISTINCT c.plan_id AS planId, c.position FROM completed_appointment_procedures c
          JOIN treatment_plans p ON p.id = c.plan_id WHERE p.patient_id = $patient${chart}`)
      : chart ? db.prepare(chart.replace(' UNION ', '').replace('c.plan_id, c.plan_position', 'c.plan_id AS planId, c.plan_position AS position')) : null;
    return new Set((completedLines?.all({ patient: patientId }) ?? []).map(row => row.planId + ':' + row.position));
  }

  function write(operation) {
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

  function list(patientId) {
    const plans = new Map();
    const done = completedFor(patientId);
    for (const { position, code, label, tooth, surfaces, priority, quantity, unitCents, phase, providerId, prognosis, diagnosis, date, feeCents, discountBps, declinedAt, declineReason, declinedBy, acceptedBy, acceptanceChannel, alternativeFor, hasSignature, note, presenterId, presentedOn, snapshotCount, ...row } of readRows.all(patientId)) {
      if (!plans.has(row.id)) {
        plans.set(row.id, {
          ...row, ...(declinedAt !== null && { status: 'declined', declinedAt, declineReason, ...(declinedBy !== null && { declinedBy }) }),
          ...(acceptedBy !== null && { acceptedBy }), ...(acceptanceChannel !== null && { acceptanceChannel }),
          ...(alternativeFor !== null && { alternativeFor }), ...(hasSignature && { hasSignature: true }),
          ...(note !== null && { note }), ...(presenterId !== null && { presenterId }), ...(presentedOn !== null && { presentedOn }),
          ...(snapshotCount > 0 && { snapshotCount }), lines: [], totalCents: 0,
        });
      }
      const plan = plans.get(row.id);
      const totalCents = quantity * unitCents;
      const completed = done.has(row.id + ':' + position);
      plan.lines.push({ code, ...(label !== null && { label }), tooth, ...(surfaces && { surfaces }), priority, quantity, unitCents, totalCents,
        ...(phase !== null && { phase }), ...(completed && { completed }),
        ...(discountBps > 0 && { feeCents, discountBps, discountCents: quantity * (feeCents - unitCents) }),
        ...(providerId !== null && { providerId }), ...(prognosis !== null && { prognosis }),
        ...(diagnosis !== null && { diagnosis }), ...(date !== null && { date }) });
      plan.totalCents += totalCents;
      if (discountBps > 0) plan.discountCents = (plan.discountCents ?? 0) + quantity * (feeCents - unitCents);
      if (completed) plan.completedCents = (plan.completedCents ?? 0) + totalCents;
    }
    return [...plans.values()];
  }

  // Revisione archiviata: titolo, intestazione, voci e totale del piano prima della modifica.
  function archived({ title, note, presenterId, presentedOn, lines, totalCents }) {
    return JSON.stringify({ title, ...(note && { note }), ...(presenterId && { presenterId }), ...(presentedOn && { presentedOn }),
      lines, totalCents });
  }

  function readProposal(body, { template = false, patientId } = {}) {
    const title = readTitle(body?.title);
    if (!Array.isArray(body.lines) || body.lines.length < 1 || body.lines.length > 30) {
      throw new TypeError('Aggiungi da 1 a 30 prestazioni al piano.');
    }
    const lines = Array.from(body.lines, (line, index) => readLine(line, index, findProcedure, template, template ? undefined : { patientId }, checks));
    if (template) return { title, lines };
    const totalCents = lines.reduce((total, line) => total + line.totalCents, 0);
    return { title, lines, totalCents };
  }

  function saveLines(planId, lines) {
    lines.forEach(({ code, label, tooth, surfaces = '', priority, quantity, unitCents, phase = null, providerId = null, prognosis = null,
      diagnosis = null, date = null, feeCents = null, discountBps = 0 }, index) => {
      insertLine.run(planId, index, code, label ?? null, tooth, priority, quantity, unitCents, phase, surfaces,
        providerId, prognosis, diagnosis, date, feeCents, discountBps);
    });
  }

  // Operatori e definizioni attivi; senza le tabelle dello studio valgono le voci predefinite.
  let providerQuery;
  let definitionQuery;
  const checks = {
    get maxCents() { return moneyLimits(studioClock(db).currency()).price; },
    provider(id) {
      if (typeof id !== 'string' || id.length > 64) return false;
      providerQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agenda_providers'").get()
        ? db.prepare('SELECT active FROM agenda_providers WHERE id = ?') : false;
      const row = providerQuery ? providerQuery.get(id) : undefined;
      return Boolean(row) && row.active !== 0;
    },
    definition(category, id) {
      if (typeof id !== 'string' || id.length > 64) return false;
      definitionQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_definitions'").get()
        ? db.prepare('SELECT 1 FROM studio_definitions WHERE category = ? AND id = ? AND active = 1') : false;
      if (definitionQuery) return Boolean(definitionQuery.get(category, id));
      return definitionCategories[category].seed.some(([seedId]) => seedId === id);
    },
  };

  // Rilegge una voce salvata come proposta: l'onorario torna prezzo indicato, lo sconto resta; descrizione e prezzo
  // concordati non dipendono dal listino attuale.
  function reread(line, index, changes = {}, priced = { label: line.label, priceCents: line.feeCents ?? line.unitCents }) {
    const { feeCents, discountCents, totalCents, label, completed, ...rest } = line;
    const input = { ...rest, unitCents: feeCents ?? line.unitCents, ...changes };
    return { ...readLine(input, index, () => priced, false, undefined, checks), label: label ?? null };
  }

  const updateLine = db.prepare(`
    UPDATE treatment_plan_lines SET tooth = ?, surfaces = ?, priority = ?, quantity = ?, unit_cents = ?, phase = ?,
      provider_id = ?, prognosis = ?, diagnosis = ?, planned_date = ?, fee_cents = ?, discount_bps = ?
    WHERE plan_id = ? AND position = ?
  `);
  const reviseAny = db.prepare(`
    UPDATE treatment_plans SET revision = revision + 1
    WHERE patient_id = ? AND id = ? AND revision = ? AND declined_at IS NULL
  `);

  // Cambia le voci non eseguite di un piano proposto o accettato, archiviando la revisione precedente.
  function changeLines(patientId, body, actor, change) {
    const { planId, version } = readReference(body);
    return write(() => {
      const previous = list(patientId).find(plan => plan.id === planId);
      if (!previous) return 'missing';
      if (previous.status === 'declined' || previous.version !== version) return 'stale';
      const lines = change(previous);
      if (reviseAny.run(patientId, planId, version).changes !== 1) return 'stale';
      archiveRevision.run(planId, version, new Date().toISOString(), actor, archived(previous));
      // Aggiornamento in place: le prestazioni eseguite restano collegate alla stessa posizione.
      lines.forEach(({ tooth, surfaces = '', priority, quantity, unitCents, phase = null, providerId = null, prognosis = null,
        diagnosis = null, date = null, feeCents = null, discountBps = 0 }, position) => {
        updateLine.run(tooth, surfaces, priority, quantity, unitCents, phase, providerId, prognosis, diagnosis, date, feeCents, discountBps,
          planId, position);
      });
      onLinesSaved(patientId, planId);
      return 'revised';
    });
  }

  function readPositions(value, previous) {
    if (!Array.isArray(value) || !value.length || value.length > 30 || new Set(value).size !== value.length
      || value.some(position => !Number.isInteger(position) || position < 0 || position >= previous.lines.length)) {
      throw new TypeError('Scegli le voci del piano.');
    }
    if (value.some(position => previous.lines[position].completed)) throw new TypeError('Le voci eseguite non si modificano.');
    return new Set(value);
  }

  // Sconto percentuale (in punti base) sulle voci scelte; 0 lo rimuove.
  function discount(patientId, body, actor = 'Demo locale') {
    const bps = body?.discountBps;
    if (!Number.isSafeInteger(bps) || bps < 0 || bps > 9999) throw new TypeError('Lo sconto va da 0 a 99,99%.');
    return changeLines(patientId, body, actor, previous => {
      const positions = readPositions(body.positions, previous);
      return previous.lines.map((line, index) => positions.has(index) ? reread(line, index, { discountBps: bps }) : line);
    });
  }

  // Aggiorna onorari: ricalcola dal listino in vigore le voci non eseguite, conservando gli sconti.
  function updateFees(patientId, body, actor = 'Demo locale') {
    return changeLines(patientId, body, actor, previous => previous.lines.map((line, index) => {
      const priced = !line.completed && findProcedure(line.code, { patientId });
      return priced ? reread(line, index, { unitCents: priced.priceCents }, priced) : line;
    }));
  }

  // Modifica di una singola voce non eseguita, anche nel piano accettato; la prestazione non cambia.
  const editable = ['tooth', 'surfaces', 'priority', 'quantity', 'unitCents', 'phase', 'providerId', 'prognosis', 'diagnosis', 'date', 'discountBps'];
  function editLine(patientId, body, actor = 'Demo locale') {
    const fields = body?.line;
    if (!fields || typeof fields !== 'object' || Array.isArray(fields) || Object.keys(fields).some(key => !editable.includes(key))) {
      throw new TypeError('Dati della voce non validi.');
    }
    return changeLines(patientId, body, actor, previous => {
      const [position] = readPositions([body.position], previous);
      return previous.lines.map((line, index) => index === position ? reread(line, index, fields) : line);
    });
  }

  const updateHeader = db.prepare(`
    UPDATE treatment_plans SET note = ?, presenter_id = ?, presented_on = ?, revision = revision + 1
    WHERE patient_id = ? AND id = ? AND revision = ? AND declined_at IS NULL
  `);
  // Intestazione (doppio clic sul piano nel desktop): nota, presentatore e data di presentazione, anche nel piano accettato.
  function header(patientId, body, actor = 'Demo locale') {
    const { planId, version } = readReference(body);
    const note = readNote(body.note);
    const presenterId = body.presenterId ?? null;
    if (presenterId !== null && !checks.provider(presenterId)) throw new TypeError('Scegli un presentatore tra gli operatori attivi.');
    const presentedOn = body.presentedOn ?? null;
    if (presentedOn !== null && !validDate(presentedOn)) throw new TypeError('Inserisci una data di presentazione valida.');
    return write(() => {
      const previous = list(patientId).find(plan => plan.id === planId);
      if (!previous) return 'missing';
      if (previous.status === 'declined' || previous.version !== version) return 'stale';
      if (updateHeader.run(note, presenterId, presentedOn, patientId, planId, version).changes !== 1) return 'stale';
      archiveRevision.run(planId, version, new Date().toISOString(), actor, archived(previous));
      return 'revised';
    });
  }

  const insertSnapshot = db.prepare('INSERT INTO treatment_plan_snapshots VALUES (?, ?, ?, ?, ?, ?)');
  const readSnapshots = db.prepare(`
    SELECT s.id, s.revision, s.saved_at AS savedAt, s.saved_by AS savedBy, s.snapshot
    FROM treatment_plan_snapshots AS s JOIN treatment_plans AS p ON p.id = s.plan_id
    WHERE p.patient_id = ? AND p.id = ?
    ORDER BY s.saved_at DESC, s.rowid DESC
  `);
  // Salva piano (Save TP): copia datata e immutabile del piano come presentato, senza cambiarne la revisione.
  function saveSnapshot(patientId, body, actor = 'Demo locale') {
    const { planId, version } = readReference(body);
    return write(() => {
      const plan = list(patientId).find(item => item.id === planId);
      if (!plan) return 'missing';
      if (plan.version !== version) return 'stale';
      const { status, title, note, presenterId, presentedOn, lines, totalCents, discountCents } = plan;
      insertSnapshot.run(randomUUID(), planId, version, new Date().toISOString(), actor, JSON.stringify({
        status, title, ...(note && { note }), ...(presenterId && { presenterId }), ...(presentedOn && { presentedOn }),
        lines, totalCents, ...(discountCents && { discountCents }),
      }));
      return 'saved';
    });
  }

  function snapshots(patientId, planId) {
    if (!exists.get(patientId, planId)) return null;
    return readSnapshots.all(patientId, planId).map(({ snapshot, ...metadata }) => ({ ...metadata, ...JSON.parse(snapshot) }));
  }

  function readReference(body) {
    const { planId, version } = body ?? {};
    if (typeof planId !== 'string' || !uuid.test(planId) || !Number.isSafeInteger(version) || version < 1) {
      throw new TypeError('Identificativo o versione del piano non validi.');
    }
    return { planId, version };
  }

  function create(patientId, body) {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    return write(() => {
      const { title, lines, totalCents } = readProposal(body, { patientId });
      let alternativeFor = null;
      if (body.alternativeFor !== undefined) {
        const group = typeof body.alternativeFor === 'string' && planGroup.get(patientId, body.alternativeFor);
        if (!group) throw new TypeError('Scegli un piano di riferimento dello stesso paziente.');
        alternativeFor = group.source;
      }
      insertPlan.run(id, patientId, title, createdAt, alternativeFor);
      saveLines(id, lines);
      onLinesSaved(patientId, id);
      return { id, patientId, title, status: 'proposed', version: 1, createdAt, acceptedAt: null,
        ...(alternativeFor !== null && { alternativeFor }), lines, totalCents };
    });
  }

  function revise(patientId, body, actor = 'Demo locale') {
    const { planId, version } = readReference(body);
    return write(() => {
      const previous = list(patientId).find(plan => plan.id === planId);
      if (!previous) return 'missing';
      if (previous.status !== 'proposed' || previous.version !== version) return 'stale';
      const { title, lines } = readProposal(body, { patientId });
      reviseProposed.run(title, patientId, planId, version);
      archiveRevision.run(planId, version, new Date().toISOString(), actor, archived(previous));
      deleteLines.run(planId);
      saveLines(planId, lines);
      onLinesSaved(patientId, planId);
      return 'revised';
    });
  }

  function history(patientId, planId) {
    if (!exists.get(patientId, planId)) return null;
    return previousRevisions.all(patientId, planId).map(({ snapshot, ...metadata }) => ({
      ...metadata, ...JSON.parse(snapshot),
    }));
  }

  function signature(patientId, planId) {
    const record = readSignatureRecord.get(patientId, planId);
    return record ? { ...record, strokes: JSON.parse(record.strokes) } : null;
  }

  function accept(patientId, body, actor = 'Demo locale') {
    const { planId, version } = readReference(body);
    const channel = body.channel ?? null;
    if (channel !== null && !acceptanceChannels.has(channel)) {
      throw new TypeError('Scegli una modalità di accettazione valida.');
    }
    const signed = readSignature(body.signature, channel);
    return write(() => {
      const source = planGroup.get(patientId, planId)?.source;
      if (!source) return 'missing';
      const accepted = acceptedInGroup.get(patientId, source, source);
      if (accepted && accepted.id !== planId) return 'alternative-accepted';
      const current = signed && list(patientId).find(plan => plan.id === planId);
      const result = acceptProposed.run(new Date().toISOString(), actor, channel, patientId, planId, version);
      if (result.changes === 1) {
        if (signed) {
          const { id, title, lines, totalCents } = current;
          const digest = createHash('sha256').update(JSON.stringify({ id, patientId, version, title, lines, totalCents })).digest('hex');
          insertSignature.run(id, signed.signer, JSON.stringify(signed.strokes), digest, version);
        }
        return 'accepted';
      }
      return exists.get(patientId, planId) ? 'stale' : 'missing';
    });
  }

  function decline(patientId, body, actor = 'Demo locale') {
    const { planId, version } = readReference(body);
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : '';
    if (!reason || reason.length > 300 || /[\u0000-\u001f\u007f]/.test(reason)) {
      throw new TypeError('Indica il motivo del rifiuto, massimo 300 caratteri.');
    }
    return write(() => {
      const result = declineProposed.run(new Date().toISOString(), reason, actor, patientId, planId, version);
      if (result.changes === 1) return 'declined';
      return exists.get(patientId, planId) ? 'stale' : 'missing';
    });
  }

  const readTemplates = db.prepare('SELECT * FROM treatment_plan_templates ORDER BY archived, title COLLATE NOCASE, id');
  const templateExists = db.prepare('SELECT 1 FROM treatment_plan_templates WHERE id = ?');
  const insertTemplate = db.prepare('INSERT INTO treatment_plan_templates (id, title, lines) VALUES (?, ?, ?)');
  const updateTemplate = db.prepare(`UPDATE treatment_plan_templates SET title = ?, lines = ?, version = version + 1
    WHERE id = ? AND version = ? AND archived = 0`);
  const toggleTemplate = db.prepare(`UPDATE treatment_plan_templates SET archived = ?, version = version + 1
    WHERE id = ? AND version = ?`);

  const templates = {
    list() {
      return readTemplates.all().map(({ archived, lines, ...row }) => ({ ...row, archived: Boolean(archived), lines: JSON.parse(lines) }));
    },
    create(body) {
      const { title, lines } = readProposal(body, { template: true });
      const id = randomUUID();
      insertTemplate.run(id, title, JSON.stringify(lines));
      return id;
    },
    update(id, body) {
      if (!Number.isSafeInteger(body?.version) || body.version < 1) throw new TypeError('Versione del modello non valida.');
      let result;
      if (Object.hasOwn(body, 'archived')) {
        if (typeof body.archived !== 'boolean') throw new TypeError('Stato del modello non valido.');
        result = toggleTemplate.run(Number(body.archived), id, body.version);
      } else {
        const { title, lines } = readProposal(body, { template: true });
        result = updateTemplate.run(title, JSON.stringify(lines), id, body.version);
      }
      if (result.changes > 0) return 'saved';
      return templateExists.get(id) ? 'stale' : 'missing';
    },
  };

  return { list, create, revise, discount, updateFees, editLine, header, saveSnapshot, snapshots, history, signature, accept, decline, templates };
}
