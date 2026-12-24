import { randomUUID } from 'node:crypto';
import { readRows } from '../account/procedure-import.mjs';

// Farmaci iniziali dello studio: si inseriscono una sola volta, poi l'elenco si gestisce in Gestione → Farmaci.
export const demoDrugs = [
  { id: 'amoxicillina-1g', name: 'Amoxicillina 1 g compresse', activeIngredient: 'amoxicillina', form: 'compresse', strength: '1 g',
    sig: '1 compressa ogni 12 ore per 6 giorni', quantity: '12 compresse',
    allergyKeywords: ['amoxicillin', 'penicillin', 'betalattam', 'beta-lattam'] },
  { id: 'amoxi-clav', name: 'Amoxicillina + acido clavulanico 875/125 mg', activeIngredient: 'amoxicillina e acido clavulanico', form: 'compresse',
    strength: '875/125 mg', sig: '1 compressa ogni 12 ore per 6 giorni', quantity: '12 compresse',
    allergyKeywords: ['amoxicillin', 'penicillin', 'clavulan', 'betalattam', 'beta-lattam'] },
  { id: 'clindamicina-300', name: 'Clindamicina 300 mg capsule', activeIngredient: 'clindamicina', form: 'capsule', strength: '300 mg',
    sig: '1 capsula ogni 8 ore per 5 giorni', quantity: '15 capsule', allergyKeywords: ['clindamicin', 'lincosamid'] },
  { id: 'ibuprofene-600', name: 'Ibuprofene 600 mg compresse', activeIngredient: 'ibuprofene', form: 'compresse', strength: '600 mg',
    sig: '1 compressa a stomaco pieno al bisogno, massimo 3 al giorno', quantity: '10 compresse',
    allergyKeywords: ['ibuprofen', 'fans', 'antinfiammator', 'aspirin', 'acido acetilsalicilico'] },
  { id: 'paracetamolo-1000', name: 'Paracetamolo 1000 mg compresse', activeIngredient: 'paracetamolo', form: 'compresse', strength: '1000 mg',
    sig: '1 compressa al bisogno, almeno 6 ore di intervallo, massimo 3 al giorno', quantity: '10 compresse', allergyKeywords: ['paracetamol', 'acetaminof'] },
  { id: 'clorexidina-012', name: 'Clorexidina collutorio 0,12%', activeIngredient: 'clorexidina', form: 'collutorio', strength: '0,12%',
    sig: 'Sciacquare con 10 ml per 1 minuto 2 volte al giorno per 10 giorni', quantity: '1 flacone', allergyKeywords: ['clorexidin', 'chlorhexidin'] },
  { id: 'metronidazolo-250', name: 'Metronidazolo 250 mg compresse', activeIngredient: 'metronidazolo', form: 'compresse', strength: '250 mg',
    sig: '1 compressa ogni 8 ore per 7 giorni', quantity: '21 compresse', allergyKeywords: ['metronidazol', 'nitroimidazol'] },
];

export const fold = value => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const spaced = value => fold(value).replace(/\s+/g, ' ').trim();

export function drugText(value, label, max, required = false) {
  if (typeof value !== 'string') throw new TypeError(`${label}: inserisci un testo valido.`);
  const trimmed = value.trim();
  if ((required && !trimmed) || trimmed.length > max || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(trimmed)) {
    throw new TypeError(`${label}: ${required ? 'obbligatorio, ' : ''}massimo ${max} caratteri.`);
  }
  return trimmed;
}

export function allergyKeywordList(keywords = []) {
  if (!Array.isArray(keywords) || keywords.length > 20 || keywords.some(keyword =>
    typeof keyword !== 'string' || keyword.trim().length < 3 || keyword.trim().length > 40 || /[\p{Cc},;]/u.test(keyword))) {
    throw new TypeError('Indica al massimo 20 parole chiave per le allergie, da 3 a 40 caratteri ciascuna.');
  }
  return [...new Set(keywords.map(keyword => fold(keyword.trim())))];
}

/** Testo del farmaco nella prescrizione: nome seguito da dosaggio e forma quando il nome non li contiene già. */
export function prescriptionName({ name, strength, form }) {
  return [strength, form].reduce((text, part) => part && !spaced(text).includes(spaced(part)) ? text + ' ' + part : text, name);
}

function drugFields(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Inserisci i dati del farmaco.');
  const fields = {
    name: drugText(body.name, 'Nome', 100, true),
    activeIngredient: drugText(body.activeIngredient, 'Principio attivo', 100, true),
    form: drugText(body.form ?? '', 'Forma', 24),
    strength: drugText(body.strength ?? '', 'Dosaggio', 30),
    sig: drugText(body.sig ?? '', 'Posologia', 400),
    quantity: drugText(body.quantity ?? '', 'Quantità', 80),
    note: drugText(body.note ?? '', 'Note', 500),
    allergyKeywords: allergyKeywordList(body.allergyKeywords),
    active: body.active ?? true,
  };
  if (typeof fields.active !== 'boolean') throw new TypeError('Stato del farmaco non valido.');
  return fields;
}

const csvColumns = [
  ['name', 'Nome'], ['activeIngredient', 'Principio attivo'], ['form', 'Forma'], ['strength', 'Dosaggio'], ['sig', 'Posologia'],
  ['quantity', 'Quantità'], ['note', 'Note'], ['allergyKeywords', 'Parole chiave allergie'], ['active', 'Attivo'],
];
const csvMaxBytes = 120_000;
const csvMaxRows = 250;
// Un testo che inizia come una formula si esporta con l'apostrofo, rimosso all'importazione.
const guard = text => /^'*[=+\-@\t\r]/.test(text) ? "'" + text : text;
const unguard = text => text.replace(/^'(?='*[=+\-@\t\r])/, '');

export function drugsCsv(drugs, translate = text => text) {
  const quote = text => /[";\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
  const lines = [csvColumns.map(([, label]) => quote(translate(label))).join(';')];
  for (const drug of drugs) {
    lines.push(csvColumns.map(([key]) => quote(key === 'active' ? translate(drug.active ? 'Sì' : 'No')
      : guard(key === 'allergyKeywords' ? drug.allergyKeywords.join(', ') : drug[key]))).join(';'));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

function readDrugCsv(csv, headerNames) {
  if (typeof csv !== 'string' || Buffer.byteLength(csv) > csvMaxBytes || csv.includes('\uFFFD')) {
    throw new TypeError('Carica un CSV UTF-8 di farmaci di massimo 120 kB.');
  }
  const rowsMessage = 'Il CSV deve contenere da 1 a 250 farmaci.';
  const [header, ...rows] = readRows(csv.replace(/^\uFEFF/, ''), { limit: csvMaxRows, rowsMessage });
  const known = new Map(csvColumns.flatMap(([key, label]) => headerNames(label).map(name => [spaced(name), key])));
  const columns = header?.fields.map(name => known.get(spaced(name))) ?? [];
  if (columns.some(column => !column) || new Set(columns).size !== columns.length
    || !['name', 'activeIngredient'].every(column => columns.includes(column))) {
    throw new TypeError('Il CSV dei farmaci deve contenere almeno le colonne Nome e Principio attivo, con le intestazioni del file esportato.');
  }
  if (!rows.length) throw new TypeError(rowsMessage);
  const seen = new Set();
  return rows.map(({ row, fields }) => {
    if (fields.length !== columns.length) return { row, error: 'Numero di colonne diverso dall’intestazione.' };
    const values = Object.fromEntries(columns.map((column, index) => [column, unguard(fields[index])]));
    const { name } = values;
    try {
      if (values.allergyKeywords !== undefined) {
        values.allergyKeywords = values.allergyKeywords.split(',').map(keyword => keyword.trim()).filter(Boolean);
      }
      if (values.active !== undefined) {
        const active = spaced(values.active);
        if (!['', 'si', 'sim', 'no', 'nao'].includes(active)) throw new TypeError('Valore della colonna Attivo non valido.');
        values.active = !['no', 'nao'].includes(active);
      }
      const fields = drugFields(values);
      if (seen.has(spaced(fields.name))) throw new TypeError('Farmaco ripetuto nel CSV.');
      seen.add(spaced(fields.name));
      // Le colonne assenti dal file non cancellano i valori del farmaco esistente.
      return { row, name: fields.name, fields, given: columns };
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      return { row, name, error: error.message };
    }
  });
}

export function attachDrugStore(db) {
  function atomic(operation) {
    const nested = db.isTransaction;
    db.exec(nested ? 'SAVEPOINT prescription_drugs_change' : 'BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec(nested ? 'RELEASE prescription_drugs_change' : 'COMMIT');
      return result;
    } catch (error) {
      db.exec(nested ? 'ROLLBACK TO prescription_drugs_change; RELEASE prescription_drugs_change' : 'ROLLBACK');
      throw error;
    }
  }
  const put = () => db.prepare(`INSERT INTO prescription_drugs
    (id, name, name_key, active_ingredient, form, strength, sig, quantity, note, allergy_keywords, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const values = ({ name, activeIngredient, form, strength, sig, quantity, note, allergyKeywords, active }) =>
    [name, spaced(name), activeIngredient, form, strength, sig, quantity, note, JSON.stringify(allergyKeywords), Number(active)];
  atomic(() => {
    const created = !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'prescription_drugs'").get();
    db.exec(`CREATE TABLE IF NOT EXISTS prescription_drugs (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL UNIQUE,
      active_ingredient TEXT NOT NULL,
      form TEXT NOT NULL,
      strength TEXT NOT NULL,
      sig TEXT NOT NULL,
      quantity TEXT NOT NULL,
      note TEXT NOT NULL,
      allergy_keywords TEXT NOT NULL CHECK (json_valid(allergy_keywords)),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT`);
    if (created) {
      const seed = put();
      for (const drug of demoDrugs) seed.run(drug.id, ...values({ ...drug, note: '', active: true }));
    }
  });
  const insert = put();
  const rows = db.prepare(`SELECT id, name, active_ingredient AS activeIngredient, form, strength, sig, quantity, note,
    allergy_keywords AS allergyKeywords, active, version FROM prescription_drugs ORDER BY active DESC, name COLLATE NOCASE, id`);
  const byKey = db.prepare('SELECT id, version FROM prescription_drugs WHERE name_key = ?');
  const change = db.prepare(`UPDATE prescription_drugs SET name = ?, name_key = ?, active_ingredient = ?, form = ?, strength = ?, sig = ?,
    quantity = ?, note = ?, allergy_keywords = ?, active = ?, version = version + 1 WHERE id = ? AND version = ?`);

  const list = () => rows.all().map(({ active, allergyKeywords, ...row }) => ({
    ...row, allergyKeywords: JSON.parse(allergyKeywords), active: active === 1 }));
  function requireFreeName(name, id) {
    const other = byKey.get(spaced(name));
    if (other && other.id !== id) throw new TypeError('Esiste già un farmaco con questo nome.');
  }

  return {
    list,
    create(body) {
      const fields = drugFields(body);
      return atomic(() => {
        requireFreeName(fields.name);
        const id = randomUUID();
        insert.run(id, ...values(fields));
        return id;
      });
    },
    update(id, body) {
      if (!Number.isSafeInteger(body?.version) || body.version < 1) throw new TypeError('Versione del farmaco non valida.');
      return atomic(() => {
        const current = list().find(drug => drug.id === id);
        if (!current) return 'missing';
        if (current.version !== body.version) return 'stale';
        const fields = drugFields({ ...current, ...body });
        requireFreeName(fields.name, id);
        change.run(...values(fields), id, body.version);
        return 'saved';
      });
    },
    // Importazione per nome del farmaco: l'anteprima non scrive, l'applicazione verifica le versioni lette nell'anteprima.
    importCsv(body, { apply = false, headerNames = label => [label] } = {}) {
      const imported = readDrugCsv(body?.csv, headerNames);
      return atomic(() => {
        const existing = new Map(list().map(drug => [spaced(drug.name), drug]));
        const totals = { create: 0, update: 0, unchanged: 0, invalid: 0 };
        const expected = Object.create(null);
        const items = imported.map(({ row, name, error, fields, given }) => {
          if (error) {
            totals.invalid++;
            return { row, ...(name && { name }), action: 'invalid', error };
          }
          const current = existing.get(spaced(name));
          const next = current ? { ...current, ...Object.fromEntries(given.map(key => [key, fields[key]])) } : fields;
          const same = current && csvColumns.every(([key]) => JSON.stringify(current[key]) === JSON.stringify(next[key]));
          const action = !current ? 'create' : same ? 'unchanged' : 'update';
          totals[action]++;
          expected[spaced(name)] = current?.version ?? null;
          return { row, name, action, current, next };
        });
        if (apply) {
          if (totals.invalid) throw new TypeError('Correggi le righe non valide prima di applicare il CSV.');
          const versions = body.expected;
          if (!versions || typeof versions !== 'object' || Array.isArray(versions)
            || Object.keys(versions).length !== Object.keys(expected).length
            || Object.entries(expected).some(([key, version]) => !Object.hasOwn(versions, key) || versions[key] !== version)) return 'stale';
          for (const { action, current, next } of items) {
            if (action === 'create') insert.run(randomUUID(), ...values(next));
            else if (action === 'update') change.run(...values(next), current.id, current.version);
          }
        }
        return { items: items.map(({ current, next, ...item }) => ({ ...item, ...(next && { drug: prescriptionName(next) }) })), totals, expected };
      });
    },
  };
}
