import { randomUUID } from 'node:crypto';
import { moneyLimits } from '../agenda/public/currency.mjs';
import { studioClock } from '../studio/clock.mjs';
import { PatientError } from './registry.mjs';

// Campi aggiuntivi del paziente (PatFieldDefs e PatFields del desktop) e campi obbligatori con condizioni (RequiredFields).
export const patientFieldTypes = ['text', 'list', 'date', 'bool', 'currency'];
// Luoghi in cui compare un campo (FieldDefLink): scheda del paziente, foglio dell'appuntamento, Contabilità, Piano di cura,
// Scheda ortodontica e Cartella clinica.
export const patientFieldLocations = ['patient', 'appointment', 'account', 'treatment', 'ortho', 'clinical'];
// Campi dell'anagrafica che si possono rendere obbligatori e condizioni ammesse.
export const requirableFields = ['middleName', 'preferredName', 'title', 'birthDate', 'sex', 'phone', 'phoneHome', 'phoneWork', 'email',
  'address', 'city', 'postalCode', 'province', 'country', 'preferredLanguage', 'reference', 'referralSource', 'firstVisit',
  'billingTypeId', 'primaryProviderId', 'feeScheduleId'];
export const requiredConditions = ['always', 'minor', 'sex', 'billingType'];
const maxFields = 100;
const maxRules = 60;
const nameOf = value => typeof value === 'string' ? value.trim().normalize('NFC') : '';
const control = /[\p{Cc}\p{Bidi_Control}]/u;
const isDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value + 'T00:00:00Z').toISOString().startsWith(value);

function ageOn(birthDate, today) {
  if (!birthDate) return null;
  const [y, m, d] = birthDate.split('-').map(Number);
  const [ty, tm, td] = today.split('-').map(Number);
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}

export function attachPatientFields(db, { write, registry, today }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS patient_field_defs (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('text', 'list', 'date', 'bool', 'currency')),
      choices TEXT NOT NULL DEFAULT '[]',
      position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 999),
      hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
      locations TEXT NOT NULL DEFAULT '["patient"]',
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS patient_field_values (
      patient_id TEXT NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
      field_id TEXT NOT NULL REFERENCES patient_field_defs(id) ON DELETE CASCADE,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (patient_id, field_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS patient_required_fields (
      id TEXT PRIMARY KEY NOT NULL,
      field TEXT NOT NULL,
      condition TEXT NOT NULL CHECK (condition IN ('always', 'minor', 'sex', 'billingType')),
      condition_value TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE (field, condition, condition_value)
    ) STRICT;
  `);
  const defColumns = 'id, name, type, choices, position, hidden, locations, version';
  const allDefs = db.prepare(`SELECT ${defColumns} FROM patient_field_defs ORDER BY position, name COLLATE NOCASE`);
  const defById = db.prepare(`SELECT ${defColumns} FROM patient_field_defs WHERE id = ?`);
  const sameName = db.prepare('SELECT 1 FROM patient_field_defs WHERE name = ? COLLATE NOCASE AND id <> ?');
  const countDefs = db.prepare('SELECT COUNT(*) AS total FROM patient_field_defs');
  const insertDef = db.prepare(`INSERT INTO patient_field_defs (id, name, type, choices, position, hidden, locations) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const updateDef = db.prepare(`UPDATE patient_field_defs SET name = ?, type = ?, choices = ?, position = ?, hidden = ?, locations = ?,
    version = version + 1 WHERE id = ? AND version = ?`);
  const deleteDef = db.prepare('DELETE FROM patient_field_defs WHERE id = ? AND version = ?');
  const usedDef = db.prepare('SELECT COUNT(*) AS total FROM patient_field_values WHERE field_id = ?');
  const valuesOf = db.prepare('SELECT field_id AS fieldId, value FROM patient_field_values WHERE patient_id = ?');
  const putValue = db.prepare(`INSERT INTO patient_field_values (patient_id, field_id, value, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (patient_id, field_id) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  const clearValue = db.prepare('DELETE FROM patient_field_values WHERE patient_id = ? AND field_id = ?');
  const allRules = db.prepare(`SELECT id, field, condition, condition_value AS conditionValue FROM patient_required_fields
    ORDER BY field, condition, condition_value`);
  const countRules = db.prepare('SELECT COUNT(*) AS total FROM patient_required_fields');
  const insertRule = db.prepare('INSERT INTO patient_required_fields (id, field, condition, condition_value, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING');
  const deleteRule = db.prepare('DELETE FROM patient_required_fields WHERE id = ?');

  const publicDef = row => ({ id: row.id, name: row.name, type: row.type, choices: JSON.parse(row.choices), position: row.position,
    hidden: row.hidden === 1, locations: JSON.parse(row.locations), version: row.version, used: usedDef.get(row.id).total });

  function readDef(body, existing) {
    if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati del campo aggiuntivo.');
    const name = nameOf(body.name);
    if (!name || name.length > 60 || control.test(name)) throw new TypeError('Nome del campo: da 1 a 60 caratteri senza caratteri di controllo.');
    const type = body.type ?? existing?.type;
    if (!patientFieldTypes.includes(type)) throw new TypeError('Scegli un tipo di campo valido.');
    // Il tipo di un campo già compilato non cambia: i valori registrati resterebbero incoerenti.
    if (existing && existing.type !== type && usedDef.get(existing.id).total) {
      throw new PatientError(409, 'Il campo ha già valori registrati: il tipo non si può cambiare.');
    }
    let choices = [];
    if (type === 'list') {
      const raw = Array.isArray(body.choices) ? body.choices.map(nameOf).filter(Boolean) : [];
      if (!raw.length || raw.length > 50 || new Set(raw.map(item => item.toLocaleLowerCase('it-IT'))).size !== raw.length
        || raw.some(item => item.length > 60 || control.test(item))) {
        throw new TypeError('Indica da 1 a 50 scelte diverse, di al massimo 60 caratteri.');
      }
      choices = raw;
    }
    const position = body.position ?? existing?.position ?? 1;
    if (!Number.isInteger(position) || position < 1 || position > 999) throw new TypeError('Indica un ordine da 1 a 999.');
    const hidden = body.hidden ?? false;
    if (typeof hidden !== 'boolean') throw new TypeError('Indica se il campo è nascosto.');
    const locations = body.locations ?? ['patient'];
    if (!Array.isArray(locations) || locations.some(item => !patientFieldLocations.includes(item)) || new Set(locations).size !== locations.length) {
      throw new TypeError('Scegli dove mostrare il campo.');
    }
    return { name, type, choices, position, hidden, locations: patientFieldLocations.filter(item => locations.includes(item)) };
  }

  // Valore normalizzato secondo il tipo; '' cancella il valore.
  function readValue(def, raw) {
    if (raw === null || raw === undefined || raw === '' || (def.type === 'bool' && raw === false)) return '';
    if (def.type === 'text') {
      if (typeof raw !== 'string' || raw.length > 500 || /[\p{Bidi_Control}]/u.test(raw)) throw new TypeError(`«${def.name}»: testo fino a 500 caratteri.`);
      return raw.trim();
    }
    if (def.type === 'list') {
      if (!JSON.parse(def.choices).includes(raw)) throw new TypeError(`«${def.name}»: scegli una delle voci dell’elenco.`);
      return raw;
    }
    if (def.type === 'date') {
      if (typeof raw !== 'string' || !isDate(raw)) throw new TypeError(`«${def.name}»: data non valida.`);
      return raw;
    }
    if (def.type === 'bool') {
      if (raw !== true) throw new TypeError(`«${def.name}»: indica sì o no.`);
      return '1';
    }
    if (!Number.isSafeInteger(raw) || Math.abs(raw) > moneyLimits(studioClock(db).currency()).amount) throw new TypeError(`«${def.name}»: importo in centesimi non valido.`);
    return String(raw);
  }
  const decode = (type, value) => type === 'bool' ? value === '1' : type === 'currency' ? Number(value) : value;

  function forPatient(patientId, { location } = {}) {
    if (!registry.get(patientId)) throw new PatientError(404, 'Paziente non trovato.');
    const stored = new Map(valuesOf.all(patientId).map(row => [row.fieldId, row.value]));
    return allDefs.all().filter(row => {
      if (location && !JSON.parse(row.locations).includes(location)) return false;
      // Un campo nascosto resta visibile dove ha già un valore, così il dato non si perde.
      return row.hidden === 0 || stored.has(row.id);
    }).map(row => ({ id: row.id, name: row.name, type: row.type, choices: JSON.parse(row.choices), hidden: row.hidden === 1,
      locations: JSON.parse(row.locations), value: stored.has(row.id) ? decode(row.type, stored.get(row.id)) : null }));
  }

  // Condizione di una regola valutata sulla scheda così come sarà salvata.
  function applies(rule, patient) {
    if (rule.condition === 'always') return true;
    if (rule.condition === 'minor') {
      const age = ageOn(patient.birthDate ?? '', today());
      return age !== null && age < 18;
    }
    if (rule.condition === 'sex') return (patient.sex ?? '') === rule.conditionValue;
    return (patient.billingTypeId ?? '') === rule.conditionValue;
  }

  return {
    definitions: {
      list: () => allDefs.all().map(publicDef),
      save(body) {
        return write(() => {
          const existing = body?.id === undefined ? null : defById.get(body.id);
          if (body?.id !== undefined && !existing) throw new PatientError(404, 'Campo aggiuntivo non trovato.');
          const def = readDef(body, existing);
          if (sameName.get(def.name, existing?.id ?? '')) throw new PatientError(409, 'Esiste già un campo aggiuntivo con questo nome.');
          // Una scelta tolta dall'elenco non si perde sui valori già registrati: resta finché non si cambia la scheda.
          if (!existing) {
            if (countDefs.get().total >= maxFields) throw new PatientError(409, 'Puoi configurare al massimo 100 campi aggiuntivi.');
            const id = randomUUID();
            insertDef.run(id, def.name, def.type, JSON.stringify(def.choices), def.position, Number(def.hidden), JSON.stringify(def.locations));
            return publicDef(defById.get(id));
          }
          if (!Number.isSafeInteger(body.version) || !updateDef.run(def.name, def.type, JSON.stringify(def.choices), def.position,
            Number(def.hidden), JSON.stringify(def.locations), existing.id, body.version).changes) {
            throw new PatientError(409, 'Il campo aggiuntivo è cambiato. Aggiorna l’elenco e riprova.');
          }
          return publicDef(defById.get(existing.id));
        });
      },
      // Eliminazione solo per campi mai compilati; gli altri si nascondono.
      remove(id, version) {
        return write(() => {
          const existing = defById.get(id);
          if (!existing) throw new PatientError(404, 'Campo aggiuntivo non trovato.');
          if (usedDef.get(id).total) throw new PatientError(409, 'Il campo ha già valori registrati: nascondilo invece di eliminarlo.');
          if (!deleteDef.run(id, version).changes) throw new PatientError(409, 'Il campo aggiuntivo è cambiato. Aggiorna l’elenco e riprova.');
          return publicDef(existing);
        });
      },
    },
    forPatient,
    // Salva i valori indicati. `expected` riporta i valori letti: se nel frattempo uno è cambiato, la modifica si respinge.
    save(patientId, { values, expected = {} } = {}, actor) {
      return write(() => {
        if (!registry.get(patientId)) throw new PatientError(404, 'Paziente non trovato.');
        if (!values || typeof values !== 'object' || Array.isArray(values)) throw new TypeError('Indica i valori dei campi aggiuntivi.');
        const stored = new Map(valuesOf.all(patientId).map(row => [row.fieldId, row.value]));
        const changed = [];
        for (const [fieldId, raw] of Object.entries(values)) {
          const def = defById.get(fieldId);
          if (!def) throw new PatientError(400, 'Uno dei campi aggiuntivi non esiste più. Aggiorna la scheda.');
          if (Object.hasOwn(expected, fieldId)) {
            const previous = stored.has(fieldId) ? decode(def.type, stored.get(fieldId)) : null;
            if (previous !== expected[fieldId]) throw new PatientError(409, 'I campi aggiuntivi sono cambiati. Aggiorna la scheda e riprova.');
          }
          const value = readValue(def, raw);
          if ((stored.get(fieldId) ?? '') === value) continue;
          if (value === '') clearValue.run(patientId, fieldId);
          else putValue.run(patientId, fieldId, value, new Date().toISOString());
          changed.push(def.name);
        }
        if (changed.length) registry.event(patientId, 'fields-updated', changed, actor);
        return { fields: forPatient(patientId), changed };
      });
    },
    required: {
      list: () => allRules.all(),
      add(body) {
        return write(() => {
          const { field, condition = 'always' } = body ?? {};
          if (!requirableFields.includes(field)) throw new TypeError('Scegli un campo dell’anagrafica valido.');
          if (!requiredConditions.includes(condition)) throw new TypeError('Scegli una condizione valida.');
          const conditionValue = ['sex', 'billingType'].includes(condition) ? nameOf(body.conditionValue) : '';
          if (condition === 'sex' && !['female', 'male', 'other', 'unknown'].includes(conditionValue)) throw new TypeError('Scegli il sesso a cui si applica la regola.');
          if (condition === 'billingType' && (!conditionValue || conditionValue.length > 64)) throw new TypeError('Scegli il tipo di fatturazione a cui si applica la regola.');
          if (countRules.get().total >= maxRules) throw new PatientError(409, 'Puoi configurare al massimo 60 regole.');
          if (!insertRule.run(randomUUID(), field, condition, conditionValue, new Date().toISOString()).changes) {
            throw new PatientError(409, 'La regola esiste già.');
          }
          return allRules.all();
        });
      },
      remove(id) {
        return write(() => {
          if (!deleteRule.run(id).changes) throw new PatientError(404, 'Regola non trovata.');
          return allRules.all();
        });
      },
      // Campi obbligatori ancora vuoti per la scheda indicata (dati già uniti con quelli salvati).
      missing(patient) {
        const missing = new Set();
        for (const rule of allRules.all()) {
          const value = patient[rule.field];
          if (applies(rule, patient) && (value === undefined || value === null || String(value).trim() === '')) missing.add(rule.field);
        }
        return requirableFields.filter(field => missing.has(field));
      },
    },
  };
}
