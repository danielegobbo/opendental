// Anagrafica delle compagnie assicurative: contatti, identificativo per l'invio elettronico e percentuale predefinita.
const codePattern = /^[A-Z0-9][A-Z0-9._-]{0,31}$/;

function text(value, label, maximum, { required = false, pattern } = {}) {
  const result = typeof value === 'string' ? value.trim() : '';
  if ((required && !result) || result.length > maximum || /\p{Cc}/u.test(result) || (result && pattern && !pattern.test(result))) {
    throw new TypeError(`${label}: valore non valido (massimo ${maximum} caratteri).`);
  }
  return result;
}

export function createCarrierTable(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS insurance_carriers (
      code TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      payer_id TEXT NOT NULL DEFAULT '',
      default_coverage_bps INTEGER CHECK (default_coverage_bps BETWEEN 0 AND 10000),
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
  `);
}

export function attachCarriers(db) {
  createCarrierTable(db);
  const read = db.prepare(`SELECT code, name, phone, email, address, payer_id AS payerId, default_coverage_bps AS defaultCoverageBps,
    archived, version FROM insurance_carriers WHERE (? = 1 OR archived = 0) ORDER BY archived, name COLLATE NOCASE`);
  const current = db.prepare('SELECT version FROM insurance_carriers WHERE code = ?');
  const sameName = db.prepare('SELECT code FROM insurance_carriers WHERE name = ? COLLATE NOCASE AND code <> ? AND archived = 0');
  const put = db.prepare(`INSERT INTO insurance_carriers (code, name, phone, email, address, payer_id, default_coverage_bps)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (code) DO UPDATE SET name = excluded.name, phone = excluded.phone, email = excluded.email,
    address = excluded.address, payer_id = excluded.payer_id, default_coverage_bps = excluded.default_coverage_bps, archived = 0,
    version = version + 1`);
  const setArchived = db.prepare('UPDATE insurance_carriers SET archived = ?, version = version + 1 WHERE code = ? AND version = ?');

  return {
    list: ({ archived = false } = {}) => read.all(Number(archived)).map(({ archived: flag, defaultCoverageBps, ...row }) => ({
      ...row, ...(defaultCoverageBps !== null && { defaultCoverageBps }), ...(flag === 1 && { archived: true }),
    })),
    save(body) {
      if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati della compagnia.');
      const code = text(body.code, 'Codice', 32, { required: true, pattern: codePattern });
      const name = text(body.name, 'Nome', 120, { required: true });
      const phone = text(body.phone, 'Telefono', 40, { pattern: /^[\d\s+().-]+$/ });
      const email = text(body.email, 'E-mail', 160, { pattern: /^[^\s@]+@[^\s@]+\.[^\s@]+$/ });
      const address = text(body.address, 'Indirizzo', 200);
      const payerId = text(body.payerId, 'Identificativo pagatore', 40, { pattern: /^[A-Za-z0-9._-]+$/ });
      const bps = body.defaultCoverageBps ?? null;
      if (bps !== null && (!Number.isInteger(bps) || bps < 0 || bps > 10000)) throw new TypeError('Indica una percentuale predefinita da 0 a 100.');
      const version = current.get(code)?.version;
      if (version !== undefined && version !== body.version) return 'stale';
      if (version === undefined && body.version !== undefined) return 'missing';
      if (sameName.get(name, code)) throw new TypeError('Esiste già una compagnia attiva con questo nome.');
      put.run(code, name, phone, email, address, payerId, bps);
      return 'saved';
    },
    setArchived(code, archived, version) {
      if (typeof archived !== 'boolean' || !Number.isSafeInteger(version)) throw new TypeError('Richiesta non valida.');
      if (setArchived.run(Number(archived), code, version).changes) return 'saved';
      return current.get(code) ? 'stale' : 'missing';
    },
  };
}
