import { studioClock } from '../studio/clock.mjs';
import { randomUUID } from 'node:crypto';

// Farmaci dimostrativi con le parole chiave di allergia da controllare nell'anamnesi.
export const demoDrugs = [
  { id: 'amoxicillina-1g', name: 'Amoxicillina 1 g compresse', sig: '1 compressa ogni 12 ore per 6 giorni', quantity: '12 compresse',
    allergyKeywords: ['amoxicillin', 'penicillin', 'betalattam', 'beta-lattam'] },
  { id: 'amoxi-clav', name: 'Amoxicillina + acido clavulanico 875/125 mg', sig: '1 compressa ogni 12 ore per 6 giorni', quantity: '12 compresse',
    allergyKeywords: ['amoxicillin', 'penicillin', 'clavulan', 'betalattam', 'beta-lattam'] },
  { id: 'clindamicina-300', name: 'Clindamicina 300 mg capsule', sig: '1 capsula ogni 8 ore per 5 giorni', quantity: '15 capsule',
    allergyKeywords: ['clindamicin', 'lincosamid'] },
  { id: 'ibuprofene-600', name: 'Ibuprofene 600 mg compresse', sig: '1 compressa a stomaco pieno al bisogno, massimo 3 al giorno', quantity: '10 compresse',
    allergyKeywords: ['ibuprofen', 'fans', 'antinfiammator', 'aspirin', 'acido acetilsalicilico'] },
  { id: 'paracetamolo-1000', name: 'Paracetamolo 1000 mg compresse', sig: '1 compressa al bisogno, almeno 6 ore di intervallo, massimo 3 al giorno', quantity: '10 compresse',
    allergyKeywords: ['paracetamol', 'acetaminof'] },
  { id: 'clorexidina-012', name: 'Clorexidina collutorio 0,12%', sig: 'Sciacquare con 10 ml per 1 minuto 2 volte al giorno per 10 giorni', quantity: '1 flacone',
    allergyKeywords: ['clorexidin', 'chlorhexidin'] },
  { id: 'metronidazolo-250', name: 'Metronidazolo 250 mg compresse', sig: '1 compressa ogni 8 ore per 7 giorni', quantity: '21 compresse',
    allergyKeywords: ['metronidazol', 'nitroimidazol'] },
];

export class AllergyWarning extends Error {
  constructor(matches) {
    super('Possibile allergia registrata in anamnesi: ' + matches.join(', ') + '. Conferma per procedere.');
    this.status = 409;
    this.matches = matches;
  }
}

function text(value, label, max, required = false) {
  if (typeof value !== 'string') throw new TypeError(`${label}: inserisci un testo valido.`);
  const trimmed = value.trim();
  if ((required && !trimmed) || trimmed.length > max || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(trimmed)) {
    throw new TypeError(`${label}: ${required ? 'obbligatorio, ' : ''}massimo ${max} caratteri.`);
  }
  return trimmed;
}

const fold = value => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

// Nomi commerciali comuni ricondotti al farmaco dell'elenco con le stesse parole chiave di allergia.
const brandNames = new Map([
  ['augmentin', 'amoxi-clav'], ['clavulin', 'amoxi-clav'], ['zimox', 'amoxicillina-1g'], ['velamox', 'amoxicillina-1g'],
  ['amoxil', 'amoxicillina-1g'], ['dalacin', 'clindamicina-300'], ['brufen', 'ibuprofene-600'], ['moment', 'ibuprofene-600'],
  ['nurofen', 'ibuprofene-600'], ['aspirina', 'ibuprofene-600'], ['tachipirina', 'paracetamolo-1000'], ['efferalgan', 'paracetamolo-1000'],
  ['flagyl', 'metronidazolo-250'], ['corsodyl', 'clorexidina-012'], ['dentosan', 'clorexidina-012'],
]);

// Farmaco fuori elenco: parole del nome più le parole chiave dei farmaci dell'elenco riconosciuti nel nome
// (principio attivo o nome commerciale), così un'allergia di classe è segnalata anche per i nomi liberi.
function freeTextKeywords(drugName) {
  const words = fold(drugName).split(/[^a-z]+/).filter(word => word.length >= 4);
  const keywords = words.filter(word => word.length >= 6).map(word => word.slice(0, 8));
  for (const drug of demoDrugs) {
    const ingredients = drug.allergyKeywords.map(fold);
    const named = words.some(word => brandNames.get(word) === drug.id || ingredients.some(keyword => word.startsWith(keyword)));
    if (named) keywords.push(...drug.allergyKeywords);
  }
  return keywords;
}

export function allergyMatches(drugName, allergies, configuredKeywords = []) {
  const allergyText = fold(allergies ?? '');
  if (!allergyText.trim()) return [];
  const known = demoDrugs.find(drug => drug.name === drugName);
  const keywords = known ? known.allergyKeywords : freeTextKeywords(drugName);
  return [...new Set([...keywords, ...configuredKeywords].filter(keyword => allergyText.includes(fold(keyword))))];
}

function prescriptionFields(body) {
  const drug = text(body.drug, 'Farmaco', 160, true);
  const sig = text(body.sig, 'Posologia', 400, true);
  const quantity = text(body.quantity, 'Quantità', 80, true);
  const note = text(body.note ?? '', 'Note', 500);
  const refills = body.refills ?? 0;
  if (!Number.isInteger(refills) || refills < 0 || refills > 11) throw new TypeError('Indica da 0 a 11 ripetizioni.');
  return { drug, sig, quantity, note, refills };
}

function templateFields(body) {
  const title = text(body?.title, 'Titolo', 120, true);
  const keywords = body.allergyKeywords ?? [];
  if (!Array.isArray(keywords) || keywords.length > 20 || keywords.some(keyword =>
    typeof keyword !== 'string' || keyword.trim().length < 3 || keyword.trim().length > 40 || /[\p{Cc},;]/u.test(keyword))) {
    throw new TypeError('Indica al massimo 20 parole chiave per le allergie, da 3 a 40 caratteri ciascuna.');
  }
  const allergyKeywords = [...new Set(keywords.map(keyword => fold(keyword.trim())))];
  return { title, ...prescriptionFields(body), allergyKeywords };
}

export function attachPrescriptionStore(db, { readAllergies }) {
  const clock = studioClock(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinical_prescriptions (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      date TEXT NOT NULL,
      drug TEXT NOT NULL,
      sig TEXT NOT NULL,
      quantity TEXT NOT NULL,
      refills INTEGER NOT NULL CHECK (refills BETWEEN 0 AND 11),
      note TEXT NOT NULL,
      prescriber TEXT NOT NULL,
      allergy_override TEXT,
      created_at TEXT NOT NULL,
      voided_at TEXT,
      void_reason TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_prescriptions_patient ON clinical_prescriptions (patient_id, date);
    CREATE TABLE IF NOT EXISTS prescription_templates (
      id TEXT PRIMARY KEY NOT NULL,
      title TEXT NOT NULL,
      drug TEXT NOT NULL,
      drug_key TEXT NOT NULL,
      sig TEXT NOT NULL,
      quantity TEXT NOT NULL,
      refills INTEGER NOT NULL CHECK (refills BETWEEN 0 AND 11),
      note TEXT NOT NULL,
      allergy_keywords TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE INDEX IF NOT EXISTS prescription_templates_drug ON prescription_templates (drug_key);
  `);
  const templateRows = db.prepare(`SELECT id, title, drug AS name, sig, quantity, refills, note,
    allergy_keywords AS allergyKeywords, archived, version FROM prescription_templates ORDER BY archived, title COLLATE NOCASE, id`);
  const extraKeywords = db.prepare('SELECT allergy_keywords AS keywords FROM prescription_templates WHERE drug_key = ?');
  const templateExists = db.prepare('SELECT 1 FROM prescription_templates WHERE id = ?');
  const insertTemplate = db.prepare(`INSERT INTO prescription_templates
    (id, title, drug, drug_key, sig, quantity, refills, note, allergy_keywords) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateTemplate = db.prepare(`UPDATE prescription_templates SET title = ?, drug = ?, drug_key = ?, sig = ?,
    quantity = ?, refills = ?, note = ?, allergy_keywords = ?, version = version + 1 WHERE id = ? AND version = ? AND archived = 0`);
  const archiveTemplate = db.prepare('UPDATE prescription_templates SET archived = ?, version = version + 1 WHERE id = ? AND version = ?');
  const insert = db.prepare(`
    INSERT INTO clinical_prescriptions (id, patient_id, date, drug, sig, quantity, refills, note, prescriber, allergy_override, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const voidOne = db.prepare(`
    UPDATE clinical_prescriptions SET voided_at = ?, void_reason = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ? AND voided_at IS NULL
  `);
  const readOne = db.prepare('SELECT version, voided_at AS voidedAt FROM clinical_prescriptions WHERE patient_id = ? AND id = ?');
  const readAll = db.prepare(`
    SELECT id, date, drug, sig, quantity, refills, note, prescriber, allergy_override AS allergyOverride,
      created_at AS createdAt, voided_at AS voidedAt, void_reason AS voidReason, version
    FROM clinical_prescriptions WHERE patient_id = ? ORDER BY date DESC, created_at DESC, rowid DESC
  `);

  function list(patientId) {
    return readAll.all(patientId).map(({ allergyOverride, voidedAt, voidReason, ...row }) => ({
      ...row,
      ...(allergyOverride !== null && { allergyOverride }),
      ...(voidedAt !== null && { voidedAt, voidReason }),
    }));
  }

  function add(patientId, body, prescriber = 'Demo locale') {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Inserisci i dati della prescrizione.');
    const date = body.date;
    if (typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date) || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date
      || date > clock.today()) {
      throw new TypeError('Inserisci una data di prescrizione valida e non futura.');
    }
    const { drug, sig, quantity, note, refills } = prescriptionFields(body);
    const keywords = extraKeywords.all(fold(drug)).flatMap(row => JSON.parse(row.keywords));
    const matches = allergyMatches(drug, readAllergies(patientId), keywords);
    if (matches.length && body.acknowledgeAllergy !== true) throw new AllergyWarning(matches);
    const id = randomUUID();
    insert.run(id, patientId, date, drug, sig, quantity, refills, note, prescriber,
      matches.length ? matches.join(', ') : null, new Date().toISOString());
    return id;
  }

  function cancel(patientId, id, body) {
    if (!body || typeof body !== 'object') throw new TypeError('Inserisci il motivo dell’annullamento.');
    const reason = text(body.reason, 'Motivo dell’annullamento', 300, true);
    if (!Number.isSafeInteger(body.version) || body.version < 1) throw new TypeError('Versione della prescrizione non valida.');
    if (voidOne.run(new Date().toISOString(), reason, patientId, id, body.version).changes) return 'voided';
    const current = readOne.get(patientId, id);
    return current ? 'stale' : 'missing';
  }

  const templates = {
    list: () => templateRows.all().map(({ archived, allergyKeywords, ...row }) => ({
      ...row, archived: Boolean(archived), allergyKeywords: JSON.parse(allergyKeywords),
    })),
    create(body) {
      const { title, drug, sig, quantity, refills, note, allergyKeywords } = templateFields(body);
      const id = randomUUID();
      insertTemplate.run(id, title, drug, fold(drug), sig, quantity, refills, note, JSON.stringify(allergyKeywords));
      return id;
    },
    update(id, body) {
      if (!Number.isSafeInteger(body?.version) || body.version < 1) throw new TypeError('Versione del modello non valida.');
      let result;
      if (Object.hasOwn(body, 'archived')) {
        if (typeof body.archived !== 'boolean') throw new TypeError('Stato del modello non valido.');
        result = archiveTemplate.run(Number(body.archived), id, body.version);
      } else {
        const { title, drug, sig, quantity, refills, note, allergyKeywords } = templateFields(body);
        result = updateTemplate.run(title, drug, fold(drug), sig, quantity, refills, note, JSON.stringify(allergyKeywords), id, body.version);
      }
      if (result.changes > 0) return 'saved';
      return templateExists.get(id) ? 'stale' : 'missing';
    },
  };
  function drugs() {
    const configured = templates.list().filter(row => !row.archived)
      .map(({ version, archived, allergyKeywords, ...draft }) => draft);
    return [...demoDrugs.map(({ allergyKeywords, ...drug }) => drug), ...configured];
  }
  return { list, add, cancel, drugs, templates };
}
