import { randomUUID } from 'node:crypto';
import { ClinicalProcedureError } from './store.mjs';

const maxItems = 20;
const maxLabFees = 2;
const idPattern = /^[A-Za-z0-9:_-]{1,80}$/;

function readIds(value, minimum, message) {
  if (!Array.isArray(value) || value.length < minimum || value.length > maxItems || new Set(value).size !== value.length
    || value.some(id => typeof id !== 'string' || !idPattern.test(id))) throw new TypeError(message);
  return value;
}

/**
 * Collegamenti tra prestazioni della Cartella: nota di gruppo (Group Note), prestazione in più visite (Multiple Visits)
 * e spesa di laboratorio (Attach Lab Fee). Le prestazioni annullate non contano: un gruppo con una sola prestazione valida non esiste più.
 */
export function attachProcedureLinks(db, { atomic }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinical_note_procedures (
      note_id TEXT NOT NULL REFERENCES clinical_notes(id),
      procedure_id TEXT NOT NULL REFERENCES clinical_procedures(id),
      PRIMARY KEY (note_id, procedure_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_note_procedures_procedure ON clinical_note_procedures(procedure_id);
    CREATE TABLE IF NOT EXISTS clinical_visit_group_items (
      procedure_id TEXT PRIMARY KEY NOT NULL REFERENCES clinical_procedures(id),
      group_id TEXT NOT NULL,
      actor TEXT NOT NULL,
      created_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_visit_group_items_group ON clinical_visit_group_items(group_id);
    CREATE TABLE IF NOT EXISTS clinical_lab_fees (
      procedure_id TEXT PRIMARY KEY NOT NULL REFERENCES clinical_procedures(id),
      parent_id TEXT NOT NULL REFERENCES clinical_procedures(id),
      actor TEXT NOT NULL,
      created_at TEXT NOT NULL,
      CHECK (procedure_id <> parent_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_lab_fees_parent ON clinical_lab_fees(parent_id);
  `);
  const readRow = db.prepare(`SELECT id, date, status, provider_id AS providerId, charge_id AS chargeId, completed_line_id AS completedLineId,
    voided_at AS voidedAt FROM clinical_procedures WHERE patient_id = ? AND id = ?`);
  const readNoteLinks = db.prepare(`SELECT l.note_id AS noteId, l.procedure_id AS procedureId FROM clinical_note_procedures l
    JOIN clinical_procedures p ON p.id = l.procedure_id WHERE p.patient_id = ? ORDER BY l.rowid`);
  const addNoteLink = db.prepare('INSERT INTO clinical_note_procedures (note_id, procedure_id) VALUES (?, ?)');
  const readGroups = db.prepare(`SELECT i.group_id AS groupId, i.procedure_id AS procedureId, p.status FROM clinical_visit_group_items i
    JOIN clinical_procedures p ON p.id = i.procedure_id WHERE p.patient_id = ? AND p.voided_at IS NULL ORDER BY p.date, p.created_at, p.rowid`);
  const removeItem = db.prepare('DELETE FROM clinical_visit_group_items WHERE procedure_id = ?');
  const addItem = db.prepare('INSERT INTO clinical_visit_group_items (procedure_id, group_id, actor, created_at) VALUES (?, ?, ?, ?)');
  const readFees = db.prepare(`SELECT f.procedure_id AS procedureId, f.parent_id AS parentId FROM clinical_lab_fees f
    JOIN clinical_procedures p ON p.id = f.procedure_id JOIN clinical_procedures m ON m.id = f.parent_id
    WHERE p.patient_id = ? AND p.voided_at IS NULL AND m.voided_at IS NULL ORDER BY f.rowid`);
  const addFee = db.prepare('INSERT OR REPLACE INTO clinical_lab_fees (procedure_id, parent_id, actor, created_at) VALUES (?, ?, ?, ?)');
  const removeFee = db.prepare('DELETE FROM clinical_lab_fees WHERE procedure_id = ?');

  // Le pratiche assicurative e le righe completate in Agenda nascono dopo la Cartella nello stesso archivio.
  let claimQuery;
  function onClaim({ chargeId, completedLineId }) {
    if (claimQuery === undefined) {
      const has = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
      claimQuery = !has('insurance_claim_lines') ? null : db.prepare(`SELECT 1 FROM insurance_claim_lines line JOIN insurance_claims claim ON claim.id = line.claim_id
        WHERE claim.status IN ('draft', 'sent', 'paid') AND (line.entry_id = $charge ${has('completed_appointment_procedures')
          ? 'OR line.entry_id = (SELECT charge_id FROM completed_appointment_procedures WHERE id = $completed)' : 'OR $completed = 0'})`);
    }
    return Boolean(claimQuery?.get({ charge: chargeId, completed: completedLineId }));
  }

  function active(patientId, id) {
    const row = readRow.get(patientId, id);
    if (!row) throw new ClinicalProcedureError(404, 'Prestazione non trovata.');
    if (row.voidedAt) throw new ClinicalProcedureError(409, 'La prestazione è già annullata.');
    return row;
  }

  // Gruppi con almeno due prestazioni valide. In corso, come nel desktop: almeno una eseguita e almeno una da eseguire.
  function visitGroups(patientId) {
    const groups = new Map();
    for (const { groupId, ...item } of readGroups.all(patientId)) {
      if (!groups.has(groupId)) groups.set(groupId, []);
      groups.get(groupId).push(item);
    }
    return [...groups].filter(([, items]) => items.length > 1).map(([id, items]) => ({ id, items,
      inProcess: items.some(item => item.status === 'planned') && items.some(item => item.status === 'done') }));
  }

  /** Aggiunge alla scheda i collegamenti, solo dove esistono. */
  function decorate(patientId, { notes, procedures }) {
    const byId = new Map(procedures.map(entry => [entry.id, entry]));
    const brief = id => {
      const { code, label, tooth, status = 'done' } = byId.get(id);
      return { id, code, ...(label && { label }), ...(tooth && { tooth }), ...(status !== 'done' && { status }) };
    };
    const noteLinks = new Map();
    for (const { noteId, procedureId } of readNoteLinks.all(patientId)) {
      if (!noteLinks.has(noteId)) noteLinks.set(noteId, []);
      noteLinks.get(noteId).push(procedureId);
    }
    const groups = new Map(visitGroups(patientId).flatMap(({ id, inProcess, items }) => items.map(item => [item.procedureId,
      { id, inProcess, others: items.filter(other => other !== item).map(other => brief(other.procedureId)) }])));
    const parents = new Map(readFees.all(patientId).map(row => [row.procedureId, row.parentId]));
    const fees = new Map();
    for (const [id, parentId] of parents) fees.set(parentId, [...fees.get(parentId) ?? [], brief(id)]);
    return {
      notes: notes.map(note => noteLinks.has(note.id)
        ? { ...note, serviceDate: byId.get(noteLinks.get(note.id)[0]).date, procedures: noteLinks.get(note.id).map(brief) } : note),
      procedures: procedures.map(entry => ({ ...entry, ...(groups.has(entry.id) && { visitGroup: groups.get(entry.id) }),
        ...(parents.has(entry.id) && { labFeeOf: brief(parents.get(entry.id)) }), ...(fees.has(entry.id) && { labFees: fees.get(entry.id) }) })),
    };
  }

  /** Nota di gruppo: prestazioni eseguite nello stesso giorno dallo stesso operatore. */
  function linkNote(patientId, noteId, ids) {
    const rows = readIds(ids, 1, `Seleziona da 1 a ${maxItems} prestazioni per la nota di gruppo.`).map(id => active(patientId, id));
    if (rows.some(row => row.status !== 'done')) throw new TypeError('La nota di gruppo riguarda solo prestazioni eseguite nello studio.');
    if (new Set(rows.map(row => row.date)).size > 1) throw new TypeError('Le prestazioni di una nota di gruppo devono avere la stessa data.');
    if (new Set(rows.map(row => row.providerId)).size > 1) throw new TypeError('Le prestazioni di una nota di gruppo devono avere lo stesso operatore.');
    for (const row of rows) addNoteLink.run(noteId, row.id);
  }

  function groupVisits(patientId, ids, actor) {
    readIds(ids, 2, `Seleziona da 2 a ${maxItems} prestazioni da svolgere in più visite.`);
    const grouped = new Set(visitGroups(patientId).flatMap(group => group.items.map(item => item.procedureId)));
    const id = randomUUID();
    const at = new Date().toISOString();
    for (const procedureId of ids) {
      active(patientId, procedureId);
      if (grouped.has(procedureId)) throw new ClinicalProcedureError(409, 'Una prestazione è già in un gruppo di più visite: toglila da quel gruppo prima di crearne un altro.');
      removeItem.run(procedureId);
      addItem.run(procedureId, id, actor, at);
    }
  }

  // Tolta una prestazione, se ne resta una sola il gruppo si scioglie.
  function ungroupVisits(patientId, ids) {
    readIds(ids, 1, 'Seleziona le prestazioni da togliere dal gruppo.');
    for (const id of ids) {
      const group = visitGroups(patientId).find(item => item.items.some(row => row.procedureId === id));
      if (!group) {
        // La penultima prestazione tolta ha già sciolto il gruppo indicato nella stessa richiesta.
        if (ids.indexOf(id) > 0) continue;
        throw new ClinicalProcedureError(409, 'La prestazione non è più in un gruppo di più visite. Aggiorna la Cartella.');
      }
      for (const item of group.items.length === 2 ? group.items : [{ procedureId: id }]) removeItem.run(item.procedureId);
    }
  }

  function attachLab(patientId, { parentId, ids }, actor) {
    readIds([parentId], 1, 'Indica la prestazione a cui collegare la spesa di laboratorio.');
    readIds(ids, 1, 'Seleziona una o due spese di laboratorio.');
    if (ids.includes(parentId)) throw new TypeError('La prestazione principale non può essere anche la spesa di laboratorio.');
    const parent = active(patientId, parentId);
    const rows = ids.map(id => active(patientId, id));
    const fees = readFees.all(patientId);
    if (fees.some(row => row.procedureId === parentId)) throw new ClinicalProcedureError(409, 'La prestazione principale è a sua volta una spesa di laboratorio collegata.');
    if (rows.some(row => fees.some(fee => fee.parentId === row.id))) throw new ClinicalProcedureError(409, 'Una prestazione con spese di laboratorio collegate non può diventare una spesa.');
    if (new Set([...fees.filter(row => row.parentId === parentId).map(row => row.procedureId), ...ids]).size > maxLabFees) {
      throw new ClinicalProcedureError(409, 'Una prestazione può avere al massimo due spese di laboratorio.');
    }
    if ([parent, ...rows].some(onClaim)) throw new ClinicalProcedureError(409, 'Una delle prestazioni è già in una pratica assicurativa.');
    const at = new Date().toISOString();
    for (const id of ids) addFee.run(id, parentId, actor, at);
  }

  function detachLab(patientId, ids) {
    readIds(ids, 1, 'Seleziona la spesa di laboratorio da scollegare.');
    for (const id of ids) {
      const row = active(patientId, id);
      if (onClaim(row)) throw new ClinicalProcedureError(409, 'La spesa di laboratorio è già in una pratica assicurativa.');
      if (!removeFee.run(id).changes) throw new ClinicalProcedureError(409, 'La spesa di laboratorio non è più collegata. Aggiorna la Cartella.');
    }
  }

  function change(patientId, body, actor) {
    const name = actor?.name ?? 'Demo locale';
    const operation = { 'group-visits': () => groupVisits(patientId, body.ids, name), 'ungroup-visits': () => ungroupVisits(patientId, body.ids),
      'attach-lab': () => attachLab(patientId, body, name), 'detach-lab': () => detachLab(patientId, body.ids) };
    if (typeof body?.action !== 'string' || !Object.hasOwn(operation, body.action)) throw new TypeError('Azione sulle prestazioni non valida.');
    return atomic(operation[body.action]);
  }

  return { decorate, linkNote, change };
}
