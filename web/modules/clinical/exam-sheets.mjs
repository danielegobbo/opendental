import { randomUUID } from 'node:crypto';
import { studioClock } from '../studio/clock.mjs';
import { ClinicalProcedureError, clinicalText, requireProcedureDate } from './store.mjs';

/** Tipi di campo di una scheda; «heading» è un titolo e non si compila. */
export const examFieldKinds = ['heading', 'text', 'note', 'number', 'date', 'check', 'choice'];
const maxFields = 60;
const maxTemplates = 100;
const textLimits = { text: 200, note: 2000 };

function readField(field) {
  if (!field || typeof field !== 'object' || !examFieldKinds.includes(field.kind)) throw new TypeError('Scegli un tipo valido per ogni campo della scheda.');
  const label = clinicalText(field.label, 'Nome del campo', 120);
  if (!label) throw new TypeError('Dai un nome a ogni campo della scheda.');
  const next = { kind: field.kind, label };
  if (field.kind === 'choice') {
    const options = Array.isArray(field.options) ? field.options.map(option => clinicalText(option, 'Risposta', 60)) : [];
    if (options.length < 2 || options.length > 15 || options.some(option => !option) || new Set(options).size !== options.length) {
      throw new TypeError('Un campo a scelta richiede da 2 a 15 risposte diverse.');
    }
    next.options = options;
  }
  if (field.required !== undefined && typeof field.required !== 'boolean') throw new TypeError('Campo obbligatorio non valido.');
  if (field.required && field.kind !== 'heading') next.required = true;
  return next;
}

function readTemplate(body) {
  const name = clinicalText(body?.name, 'Nome del modello', 80);
  if (!name) throw new TypeError('Inserisci il nome del modello.');
  if (!Array.isArray(body.fields) || body.fields.length > maxFields || !body.fields.some(field => field?.kind !== 'heading')) {
    throw new TypeError(`Una scheda ha da 1 a ${maxFields} campi, di cui almeno uno da compilare.`);
  }
  const { active = true } = body;
  if (typeof active !== 'boolean') throw new TypeError('Stato del modello non valido.');
  return { name, fields: body.fields.map(readField), active };
}

const emptyAnswer = kind => kind === 'check' ? false : '';

// Le risposte seguono l'ordine dei campi; i titoli hanno sempre una risposta vuota.
function readAnswers(fields, answers) {
  if (!Array.isArray(answers) || answers.length !== fields.length) throw new TypeError('Le risposte non corrispondono ai campi della scheda.');
  return fields.map(({ kind, label, options }, index) => {
    const value = answers[index];
    const invalid = () => new TypeError(`${label}: risposta non valida.`);
    if (kind === 'heading') return '';
    if (kind === 'check') {
      if (typeof value !== 'boolean') throw invalid();
      return value;
    }
    if (typeof value !== 'string') throw invalid();
    if (textLimits[kind]) return clinicalText(value, label, textLimits[kind]);
    if (value === '') return '';
    if (kind === 'choice' && !options.includes(value)) throw invalid();
    if (kind === 'number' && !/^-?\d{1,9}(?:\.\d{1,4})?$/.test(value)) throw invalid();
    if (kind === 'date') {
      const time = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(value + 'T00:00:00Z') : NaN;
      if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) throw invalid();
    }
    return value;
  });
}

const missingLabels = ({ fields, answers }) => fields.filter((field, index) => field.required && (answers[index] === '' || answers[index] === false)).map(field => field.label);

/**
 * Schede di visita compilabili (Exam Sheet del desktop): modelli dello studio e schede datate del paziente. La scheda conserva
 * i campi com'erano alla creazione; ogni salvataggio resta nello storico e con la firma la scheda non si modifica più.
 */
export function attachExamSheets(db, { write }) {
  const clock = studioClock(db);
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS clinical_exam_templates (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT COLLATE NOCASE NOT NULL UNIQUE,
      fields TEXT NOT NULL,
      active INTEGER NOT NULL CHECK (active IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS clinical_exam_sheets (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      template_id TEXT NOT NULL REFERENCES clinical_exam_templates(id),
      name TEXT NOT NULL,
      fields TEXT NOT NULL,
      created_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      signed_at TEXT,
      signed_by TEXT,
      voided_at TEXT,
      voided_by TEXT,
      void_reason TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_exam_sheets_patient ON clinical_exam_sheets(patient_id, created_at);
    CREATE TABLE IF NOT EXISTS clinical_exam_sheet_revisions (
      sequence INTEGER PRIMARY KEY,
      sheet_id TEXT NOT NULL REFERENCES clinical_exam_sheets(id),
      date TEXT NOT NULL,
      answers TEXT NOT NULL,
      author TEXT NOT NULL,
      saved_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_exam_sheet_revisions_sheet ON clinical_exam_sheet_revisions(sheet_id, sequence);
  `));
  const allTemplates = db.prepare('SELECT id, name, fields, active, version FROM clinical_exam_templates ORDER BY active DESC, name, id');
  const oneTemplate = db.prepare('SELECT id, name, fields, active, version FROM clinical_exam_templates WHERE id = ?');
  const templateNamed = db.prepare('SELECT id FROM clinical_exam_templates WHERE name = ?');
  const insertTemplate = db.prepare('INSERT INTO clinical_exam_templates (id, name, fields, active) VALUES (?, ?, ?, ?)');
  const updateTemplate = db.prepare('UPDATE clinical_exam_templates SET name = ?, fields = ?, active = ?, version = version + 1 WHERE id = ? AND version = ?');
  const columns = `s.id, s.template_id AS templateId, s.name, s.fields, s.created_at AS createdAt, s.version, s.signed_at AS signedAt, s.signed_by AS signedBy,
    s.voided_at AS voidedAt, s.voided_by AS voidedBy, s.void_reason AS voidReason`;
  const readSheets = db.prepare(`SELECT ${columns} FROM clinical_exam_sheets s WHERE s.patient_id = ? ORDER BY s.created_at DESC, s.rowid DESC`);
  const readSheet = db.prepare(`SELECT ${columns} FROM clinical_exam_sheets s WHERE s.patient_id = ? AND s.id = ?`);
  const readRevisions = db.prepare(`SELECT date, answers, author, saved_at AS savedAt FROM clinical_exam_sheet_revisions WHERE sheet_id = ? ORDER BY sequence DESC`);
  const insertSheet = db.prepare('INSERT INTO clinical_exam_sheets (id, patient_id, template_id, name, fields, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  const insertRevision = db.prepare('INSERT INTO clinical_exam_sheet_revisions (sheet_id, date, answers, author, saved_at) VALUES (?, ?, ?, ?, ?)');
  const advance = db.prepare('UPDATE clinical_exam_sheets SET version = version + 1 WHERE id = ?');
  const sign = db.prepare('UPDATE clinical_exam_sheets SET signed_at = ?, signed_by = ? WHERE id = ?');
  const cancel = db.prepare('UPDATE clinical_exam_sheets SET voided_at = ?, voided_by = ?, void_reason = ? WHERE id = ?');

  const templateRow = ({ fields, active, ...row }) => ({ ...row, fields: JSON.parse(fields), active: active === 1 });
  const templates = () => allTemplates.all().map(templateRow);

  function sheetRow({ fields, ...row }) {
    const [current, ...history] = readRevisions.all(row.id).map(({ answers, ...revision }) => ({ ...revision, answers: JSON.parse(answers) }));
    const sheet = { ...Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)), fields: JSON.parse(fields), ...current,
      ...(history.length && { history }) };
    const missing = missingLabels(sheet);
    return missing.length ? { ...sheet, missing } : sheet;
  }
  const list = patientId => readSheets.all(patientId).map(sheetRow).sort((a, b) => b.date.localeCompare(a.date));

  function saveTemplate(id, body) {
    const { name, fields, active } = readTemplate(body);
    return write(() => {
      const same = templateNamed.get(name);
      if (same && same.id !== id) throw new ClinicalProcedureError(409, 'Esiste già un modello di scheda con questo nome.');
      if (id === null) {
        if (allTemplates.all().length >= maxTemplates) throw new ClinicalProcedureError(409, `Puoi salvare fino a ${maxTemplates} modelli di scheda.`);
        const created = randomUUID();
        insertTemplate.run(created, name, JSON.stringify(fields), Number(active));
        return created;
      }
      if (!oneTemplate.get(id)) throw new ClinicalProcedureError(404, 'Modello di scheda non trovato.');
      if (!Number.isSafeInteger(body.version) || !updateTemplate.run(name, JSON.stringify(fields), Number(active), id, body.version).changes) {
        throw new ClinicalProcedureError(409, 'Il modello di scheda è cambiato. Ricaricalo prima di salvare.');
      }
      return id;
    });
  }

  function add(patientId, body, actor) {
    const date = body?.date ?? clock.today();
    requireProcedureDate(date, clock.today());
    return write(() => {
      const template = typeof body?.templateId === 'string' ? oneTemplate.get(body.templateId) : null;
      if (!template?.active) throw new TypeError('Scegli un modello di scheda attivo.');
      const { fields, name } = templateRow(template);
      const id = randomUUID();
      const at = new Date().toISOString();
      insertSheet.run(id, patientId, template.id, name, template.fields, at);
      insertRevision.run(id, date, JSON.stringify(fields.map(field => emptyAnswer(field.kind))), actor?.name ?? 'Demo locale', at);
      return id;
    });
  }

  function change(patientId, id, body, actor) {
    const name = actor?.name ?? 'Demo locale';
    return write(() => {
      const row = readSheet.get(patientId, id);
      if (!row) throw new ClinicalProcedureError(404, 'Scheda di visita non trovata.');
      const sheet = sheetRow(row);
      if (body?.version !== sheet.version) throw new ClinicalProcedureError(409, 'La scheda di visita è cambiata. Ricaricala prima di salvare.');
      if (sheet.voidedAt) throw new ClinicalProcedureError(409, 'La scheda di visita è annullata.');
      const at = new Date().toISOString();
      if (body.action === 'void') {
        const reason = clinicalText(body.reason ?? '', 'Motivo', 300);
        if (!reason) throw new TypeError('Indica il motivo dell’annullamento della scheda.');
        cancel.run(at, name, reason, id);
      } else {
        if (sheet.signedAt) throw new ClinicalProcedureError(409, 'La scheda di visita è firmata e non si modifica più.');
        if (body.action === 'save') {
          requireProcedureDate(body.date, clock.today());
          const answers = readAnswers(sheet.fields, body.answers);
          if (body.date === sheet.date && JSON.stringify(answers) === JSON.stringify(sheet.answers)) return id;
          insertRevision.run(id, body.date, JSON.stringify(answers), name, at);
        } else if (body.action === 'sign') {
          if (sheet.missing) throw new ClinicalProcedureError(409, `Compila i campi obbligatori prima di firmare: ${sheet.missing.join(', ')}.`);
          sign.run(at, name, id);
        } else throw new TypeError('Azione sulla scheda di visita non valida.');
      }
      advance.run(id);
      return id;
    });
  }

  return { templates, saveTemplate, list, add, change };
}
