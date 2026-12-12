import { randomUUID } from 'node:crypto';
import { createCarrierTable } from './carriers.mjs';

const carrierPattern = /^[A-Z0-9][A-Z0-9._-]{0,31}$/;
const procedurePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;

function text(value, maxLength) {
  const result = typeof value === 'string' ? value.trim().normalize('NFC') : '';
  if (!result || result.length > maxLength || /\p{Cc}/u.test(result)) throw new TypeError('Inserisci un nome o una categoria valida.');
  return result;
}

function entries(input, key, read) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 100) throw new TypeError('Inserisci al massimo 100 regole per elenco.');
  const seen = new Set();
  return input.map(entry => {
    if (!entry || typeof entry !== 'object') throw new TypeError('Regola assicurativa non valida.');
    const row = read(entry);
    if (seen.has(row[key])) throw new TypeError('Una regola assicurativa è ripetuta.');
    seen.add(row[key]);
    return row;
  });
}

export function attachInsurancePlans(db, write, findProcedure) {
  // La stessa anagrafica è esposta anche nelle Tabelle.
  createCarrierTable(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS insurance_plans (
      id TEXT PRIMARY KEY NOT NULL,
      carrier_code TEXT NOT NULL REFERENCES insurance_carriers(code),
      name TEXT NOT NULL COLLATE NOCASE,
      terms TEXT NOT NULL CHECK (json_valid(terms)),
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1,
      UNIQUE (carrier_code, name)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS insurance_carrier_tariffs (
      carrier_code TEXT NOT NULL REFERENCES insurance_carriers(code),
      code TEXT NOT NULL,
      price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
      version INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (carrier_code, code)
    ) STRICT;
  `);
  const activeCarrier = db.prepare('SELECT 1 FROM insurance_carriers WHERE code = ? AND archived = 0');
  const sameName = db.prepare('SELECT 1 FROM insurance_plans WHERE carrier_code = ? AND name = ? AND id <> ?');
  const columns = 'p.id, p.carrier_code AS carrierCode, c.name AS insurer, p.name, p.terms, p.archived, p.version';
  const planRows = db.prepare(`SELECT ${columns}, c.archived AS carrierArchived FROM insurance_plans p
    JOIN insurance_carriers c ON c.code = p.carrier_code ORDER BY c.name, p.name, p.id`);
  const byId = db.prepare(`SELECT ${columns}, c.archived AS carrierArchived FROM insurance_plans p
    JOIN insurance_carriers c ON c.code = p.carrier_code WHERE p.id = ?`);
  const addPlan = db.prepare('INSERT INTO insurance_plans (id, carrier_code, name, terms, archived) VALUES (?, ?, ?, ?, ?)');
  const editPlan = db.prepare('UPDATE insurance_plans SET name = ?, terms = ?, archived = ?, version = version + 1 WHERE id = ? AND version = ?');
  const tariffRows = db.prepare(`SELECT t.carrier_code AS carrierCode, c.name AS insurer, t.code, t.price_cents AS priceCents, t.version
    FROM insurance_carrier_tariffs t JOIN insurance_carriers c ON c.code = t.carrier_code ORDER BY c.name, t.code`);
  const tariffPrices = db.prepare('SELECT code, price_cents AS priceCents FROM insurance_carrier_tariffs WHERE carrier_code = ?');
  const byTariff = db.prepare('SELECT version FROM insurance_carrier_tariffs WHERE carrier_code = ? AND code = ?');
  const addTariff = db.prepare('INSERT INTO insurance_carrier_tariffs (carrier_code, code, price_cents) VALUES (?, ?, ?)');
  const editTariff = db.prepare('UPDATE insurance_carrier_tariffs SET price_cents = ?, version = version + 1 WHERE carrier_code = ? AND code = ? AND version = ?');
  const removeTariff = db.prepare('DELETE FROM insurance_carrier_tariffs WHERE carrier_code = ? AND code = ? AND version = ?');

  // Nome attivo della categoria nelle Definizioni (null se assente o disattivata); undefined senza Definizioni.
  let categoryQuery;
  function categoryName(value) {
    categoryQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_definitions'").get()
      ? db.prepare("SELECT name FROM studio_definitions WHERE category = 'procedure-category' AND name = ? COLLATE NOCASE AND active = 1 ORDER BY name = ? DESC LIMIT 1")
      : false;
    return categoryQuery ? categoryQuery.get(value, value)?.name ?? null : undefined;
  }

  function present(row) {
    if (!row) return null;
    const { terms, archived, carrierArchived, ...plan } = row;
    return { ...plan, ...JSON.parse(terms), archived: Boolean(archived), carrierArchived: Boolean(carrierArchived) };
  }

  function procedure(code) {
    if (typeof code !== 'string' || !procedurePattern.test(code)) throw new TypeError('Scegli un codice prestazione valido.');
    return code;
  }

  function savePlan(body) {
    if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati del piano assicurativo.');
    const { id, version, carrierCode, coverageBps, annualMaxCents = null, deductibleCents = 0,
      limitCents = null, archived = false } = body;
    if (typeof carrierCode !== 'string' || !carrierPattern.test(carrierCode)) throw new TypeError('Seleziona una compagnia assicurativa.');
    const name = text(body.name, 100);
    if (!integer(coverageBps, 0, 10_000) || !integer(deductibleCents, 0, Number.MAX_SAFE_INTEGER)
      || (annualMaxCents !== null && !integer(annualMaxCents, 0, Number.MAX_SAFE_INTEGER))
      || (limitCents !== null && !integer(limitCents, 0, Number.MAX_SAFE_INTEGER)) || typeof archived !== 'boolean') {
      throw new TypeError('Percentuale, franchigia o massimale del piano non validi.');
    }
    const rate = coverageBps => {
      if (!integer(coverageBps, 0, 10_000)) throw new TypeError('Indica una percentuale da 0 a 100.');
      return coverageBps;
    };
    const categoryRules = entries(body.categoryRules, 'category', ({ category, coverageBps }) => ({
      category: text(category, 60), coverageBps: rate(coverageBps),
    }));
    const codeRules = entries(body.codeRules, 'code', ({ code, coverageBps }) => ({
      code: procedure(code), coverageBps: rate(coverageBps),
    }));
    const eligibilityRules = entries(body.eligibilityRules, 'code', ({ code, minAge = null, maxAge = null, annualQuantity = null }) => {
      if ((minAge !== null && !integer(minAge, 0, 130)) || (maxAge !== null && !integer(maxAge, 0, 130))
        || (minAge !== null && maxAge !== null && minAge > maxAge)
        || (annualQuantity !== null && !integer(annualQuantity, 1, 999))
        || (minAge === null && maxAge === null && annualQuantity === null)) {
        throw new TypeError('Indica un intervallo di età o un limite annuo valido.');
      }
      return { code: procedure(code), minAge, maxAge, annualQuantity };
    });
    return write(() => {
      const current = id === undefined ? null : typeof id === 'string' ? byId.get(id) : undefined;
      if (id !== undefined && !current) return 'missing';
      if (current && current.version !== version) return 'stale';
      if (current && current.carrierCode !== carrierCode) throw new TypeError('La compagnia di un piano esistente non si può cambiare.');
      if (!current && !activeCarrier.get(carrierCode)) throw new TypeError('Seleziona una compagnia assicurativa attiva.');
      if (sameName.get(carrierCode, name, id ?? '')) throw new TypeError('Esiste già un piano con questo nome per la compagnia.');
      const previousTerms = current ? JSON.parse(current.terms) : { codeRules: [], eligibilityRules: [], categoryRules: [] };
      // Le categorie vengono dalle Definizioni dello studio; una regola già presente resta valida anche se disattivata.
      const previousCategories = new Set((previousTerms.categoryRules ?? []).map(rule => rule.category));
      for (const rule of categoryRules) {
        const name = categoryName(rule.category);
        if (name === undefined || previousCategories.has(rule.category)) continue;
        if (name === null) throw new TypeError('Scegli una categoria di prestazioni attiva dalle Definizioni.');
        rule.category = name;
      }
      const checkedTerms = JSON.stringify({ coverageBps, annualMaxCents, deductibleCents, limitCents, categoryRules, codeRules, eligibilityRules });
      const previousCodes = new Set([...previousTerms.codeRules, ...previousTerms.eligibilityRules].map(rule => rule.code));
      for (const { code } of [...codeRules, ...eligibilityRules]) {
        if (findProcedure && !previousCodes.has(code) && !findProcedure(code)) {
          throw new TypeError('Scegli una prestazione dal listino attivo.');
        }
      }
      if (current) editPlan.run(name, checkedTerms, Number(archived), id, version);
      else addPlan.run(randomUUID(), carrierCode, name, checkedTerms, Number(archived));
      return 'saved';
    });
  }

  function saveTariff(body) {
    if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati della tariffa.');
    const { carrierCode, priceCents, version, remove = false } = body;
    if (typeof carrierCode !== 'string' || !carrierPattern.test(carrierCode)) throw new TypeError('Seleziona una compagnia assicurativa.');
    const code = procedure(body.code);
    if (typeof remove !== 'boolean' || (!remove && !integer(priceCents, 0, Number.MAX_SAFE_INTEGER))) {
      throw new TypeError('Inserisci una tariffa in centesimi interi.');
    }
    return write(() => {
      const current = byTariff.get(carrierCode, code);
      if (current && current.version !== version) return 'stale';
      if (!current && (version !== undefined || remove)) return 'missing';
      if (remove) removeTariff.run(carrierCode, code, version);
      else {
        if (!activeCarrier.get(carrierCode)) throw new TypeError('Seleziona una compagnia assicurativa attiva.');
        if (current) editTariff.run(priceCents, carrierCode, code, version);
        else {
          if (findProcedure && !findProcedure(code)) throw new TypeError('Scegli una prestazione dal listino attivo.');
          addTariff.run(carrierCode, code, priceCents);
        }
      }
      return 'saved';
    });
  }

  return {
    get: id => present(byId.get(id)),
    list: () => planRows.all().map(present),
    savePlan,
    tariffs: () => tariffRows.all().map(row => ({ ...row })),
    prices: carrierCode => new Map(tariffPrices.all(carrierCode).map(({ code, priceCents }) => [code, priceCents])),
    saveTariff,
  };
}
