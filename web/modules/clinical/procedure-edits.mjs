import { clinicalText, ClinicalProcedureError, procedurePriorities, requireProcedureDate, requireSurfaces, requireTooth } from './store.mjs';

const maxItems = 100;
const idPattern = /^[A-Za-z0-9:_-]{1,80}$/;
const columns = { tooth: 'tooth', surfaces: 'surfaces', date: 'date', note: 'note', providerId: 'provider_id',
  diagnosis: 'diagnosis', prognosis: 'prognosis', priority: 'priority' };
// Campi modificabili anche dopo l'addebito e nelle prestazioni nate da una visita o importate.
const alwaysEditable = new Set(['note', 'diagnosis', 'prognosis', 'priority']);

/** Modifica di una o più prestazioni della Cartella e passaggio a esistente o eseguita altrove, con storico. */
export function attachProcedureEdits(db, { atomic, providerExists, findProcedure, today, insertStatusEvent, unlink, linkFirstOpen }) {
  db.exec(`CREATE TABLE IF NOT EXISTS clinical_procedure_revisions (
      sequence INTEGER PRIMARY KEY,
      procedure_id TEXT NOT NULL,
      changes TEXT NOT NULL,
      actor TEXT NOT NULL,
      recorded_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_procedure_revisions_procedure ON clinical_procedure_revisions(procedure_id, sequence)`);
  const readRow = db.prepare(`SELECT id, code, tooth, surfaces, date, note, provider_id AS providerId, diagnosis, prognosis, priority,
    status, source, charge_id AS chargeId, voided_at AS voidedAt, plan_id AS planId, unit_cents AS unitCents, version
    FROM clinical_procedures WHERE patient_id = ? AND id = ?`);
  const saveRow = db.prepare(`UPDATE clinical_procedures SET ${Object.entries(columns).map(([name, column]) => `${column} = $${name}`).join(', ')},
    unit_cents = $unitCents, version = version + 1 WHERE id = $id AND version = $version`);
  const saveStatus = db.prepare(`UPDATE clinical_procedures SET status = ?, unit_cents = NULL, version = version + 1 WHERE id = ? AND version = ?`);
  const insertRevision = db.prepare('INSERT INTO clinical_procedure_revisions (procedure_id, changes, actor, recorded_at) VALUES (?, ?, ?, ?)');
  const readRevisions = db.prepare(`SELECT r.procedure_id AS procedureId, r.changes, r.actor, r.recorded_at AS recordedAt
    FROM clinical_procedure_revisions r JOIN clinical_procedures p ON p.id = r.procedure_id WHERE p.patient_id = ? ORDER BY r.sequence`);

  // Le Definizioni sono create dopo la Cartella nello stesso archivio: la lettura è differita.
  let definitionQuery;
  function choice(field, value, current = null) {
    if (value === undefined || value === null || value === '') return null;
    if (value === current) return value;
    if (field === 'priority') {
      if (!procedurePriorities.includes(value)) throw new TypeError('Scegli una priorità valida.');
      return value;
    }
    definitionQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_definitions'").get()
      ? db.prepare('SELECT 1 FROM studio_definitions WHERE category = ? AND id = ? AND active = 1') : null;
    if (typeof value !== 'string' || !definitionQuery?.get(field, value)) {
      throw new TypeError(field === 'diagnosis' ? 'Scegli una diagnosi valida.' : 'Scegli una prognosi valida.');
    }
    return value;
  }

  function revisions(patientId) {
    const map = new Map();
    for (const { procedureId, changes, ...row } of readRevisions.all(patientId)) {
      if (!map.has(procedureId)) map.set(procedureId, []);
      map.get(procedureId).push({ ...row, changes: JSON.parse(changes) });
    }
    return map;
  }

  function currentRow(patientId, { id, version }) {
    const row = readRow.get(patientId, id);
    if (!row) throw new ClinicalProcedureError(404, 'Prestazione non trovata.');
    if (row.voidedAt) throw new ClinicalProcedureError(409, 'La prestazione è già annullata.');
    if (row.version !== version) throw new ClinicalProcedureError(409, 'La prestazione è cambiata. Aggiorna la Cartella e riprova.');
    return row;
  }

  function edit(patientId, row, changes, actor) {
    const next = { ...row };
    for (const [field, value] of Object.entries(changes)) {
      if (field === 'note') next.note = clinicalText(value, 'Nota procedura', 1000);
      else if (field === 'providerId') next.providerId = value || null;
      else if (['diagnosis', 'prognosis', 'priority'].includes(field)) next[field] = choice(field, value, row[field]);
      else next[field] = value;
    }
    const changed = Object.keys(columns).filter(field => next[field] !== row[field]);
    if (!changed.length) return;
    if ((row.source !== 'chart' || row.chargeId) && changed.some(field => !alwaysEditable.has(field))) {
      throw new ClinicalProcedureError(409, 'Di una prestazione addebitata, importata o registrata da una visita si modificano solo nota, diagnosi, prognosi e priorità.');
    }
    const moved = changed.includes('tooth') || changed.includes('surfaces');
    if (moved && row.planId) {
      throw new ClinicalProcedureError(409, 'La prestazione è collegata a un piano di cura: dente e superfici si cambiano nella voce del piano.');
    }
    if (moved) {
      if (next.tooth !== '') requireTooth(next.tooth);
      requireSurfaces(next.surfaces, next.tooth);
    }
    if (changed.includes('date')) requireProcedureDate(next.date, today());
    if (changed.includes('providerId')) {
      if (next.providerId !== null && (typeof next.providerId !== 'string' || !providerExists(next.providerId))) {
        throw new TypeError('Scegli un operatore valido per la prestazione.');
      }
      // Il listino può dipendere dall'operatore; il prezzo concordato in un piano resta quello del piano.
      if (row.status === 'done' && !row.planId) {
        next.unitCents = findProcedure(row.code, { patientId, providerId: next.providerId })?.priceCents ?? row.unitCents;
      }
    }
    saveRow.run({ id: row.id, version: row.version, unitCents: next.unitCents,
      ...Object.fromEntries(Object.keys(columns).map(field => [field, next[field]])) });
    insertRevision.run(row.id, JSON.stringify(Object.fromEntries(changed.map(field => [field, [row[field] ?? '', next[field] ?? '']]))),
      actor, new Date().toISOString());
    if (moved && row.status === 'planned') linkFirstOpen(patientId, { id: row.id, code: row.code, tooth: next.tooth, surfaces: next.surfaces });
  }

  // Esistente o eseguita altrove: la prestazione non si addebita più e la voce del piano, se c'è, torna aperta.
  function setStatus(patientId, row, status, actor) {
    if (row.status === status) return;
    if (row.chargeId) throw new ClinicalProcedureError(409, 'La prestazione è già addebitata: storna prima l’addebito in Contabilità.');
    if (row.source !== 'chart') {
      throw new ClinicalProcedureError(409, 'Lo stato di una prestazione importata o registrata da una visita non si cambia dalla Cartella.');
    }
    if (row.planId) unlink(patientId, row.id);
    saveStatus.run(status, row.id, row.version);
    insertStatusEvent.run(row.id, row.status, status, row.date, actor, new Date().toISOString());
  }

  // Tutte le prestazioni indicate cambiano insieme: un errore su una non ne modifica nessuna.
  function change(patientId, body, actor) {
    const { action, items, changes, status } = body ?? {};
    if (!Array.isArray(items) || !items.length || items.length > maxItems
      || items.some(item => typeof item?.id !== 'string' || !idPattern.test(item.id) || !Number.isSafeInteger(item.version) || item.version < 1)
      || new Set(items.map(item => item.id)).size !== items.length) {
      throw new TypeError(`Seleziona da 1 a ${maxItems} prestazioni.`);
    }
    if (action === 'edit') {
      if (!changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length
        || Object.keys(changes).some(field => !Object.hasOwn(columns, field))) {
        throw new TypeError('Indica almeno un campo valido da modificare.');
      }
    } else if (action !== 'status' || !['existing', 'existing-other'].includes(status)) {
      throw new TypeError('Azione sulle prestazioni non valida.');
    }
    const name = actor?.name ?? 'Demo locale';
    return atomic(() => {
      for (const item of items) {
        const row = currentRow(patientId, item);
        if (action === 'edit') edit(patientId, row, changes, name);
        else setStatus(patientId, row, status, name);
      }
      return 'changed';
    });
  }

  return { change, choice, revisions };
}
