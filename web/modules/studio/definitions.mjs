import { randomUUID } from 'node:crypto';

// Definizioni configurabili dello studio: metodi di pagamento e tipi di rettifica.
// Le voci storiche restano con gli stessi codici, così movimenti e report già registrati non cambiano.
export const definitionCategories = {
  'payment-method': {
    label: 'metodo di pagamento',
    seed: [['cash', 'Contanti'], ['card', 'Carta'], ['transfer', 'Bonifico'], ['check', 'Assegno'], ['other', 'Altro']],
  },
  'adjustment-type': {
    label: 'tipo di rettifica',
    seed: [['courtesy', 'Sconto di cortesia'], ['write-off', 'Stralcio del credito'], ['correction', 'Correzione']],
  },
};
const maxPerCategory = 40;

export class DefinitionError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireCategory(category) {
  if (!Object.hasOwn(definitionCategories, category)) throw new TypeError('Categoria di definizioni non valida.');
  return category;
}

function requireName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 40 || /[\p{Cc}\p{Bidi_Control}]/u.test(name)) {
    throw new TypeError('Nome: da 1 a 40 caratteri senza caratteri di controllo.');
  }
  return name;
}

export function attachDefinitions(db, transaction) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS studio_definitions (
      category TEXT NOT NULL,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 999),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      PRIMARY KEY (category, id)
    ) STRICT;
  `);
  transaction(() => {
    const seed = db.prepare('INSERT INTO studio_definitions (category, id, name, position) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING');
    const any = db.prepare('SELECT 1 FROM studio_definitions WHERE category = ? LIMIT 1');
    for (const [category, { seed: rows }] of Object.entries(definitionCategories)) {
      if (!any.get(category)) rows.forEach(([id, name], index) => seed.run(category, id, name, index + 1));
    }
  });
  const read = db.prepare(`SELECT id, name, position, active, version FROM studio_definitions
    WHERE category = ? AND (? = 1 OR active = 1) ORDER BY active DESC, position, name COLLATE NOCASE`);
  const byId = db.prepare('SELECT id, name, position, active, version FROM studio_definitions WHERE category = ? AND id = ?');
  const count = db.prepare('SELECT COUNT(*) AS total, SUM(active) AS active FROM studio_definitions WHERE category = ?');
  const sameName = db.prepare('SELECT 1 FROM studio_definitions WHERE category = ? AND name = ? COLLATE NOCASE AND id <> ? AND active = 1');
  const insert = db.prepare('INSERT INTO studio_definitions (category, id, name, position) VALUES (?, ?, ?, ?)');
  const update = db.prepare(`UPDATE studio_definitions SET name = ?, position = ?, active = ?, version = version + 1
    WHERE category = ? AND id = ? AND version = ?`);
  const publicRow = ({ active, ...row }) => ({ ...row, active: active === 1 });

  return {
    categories: () => Object.keys(definitionCategories),
    list(category, { includeInactive = false } = {}) {
      return read.all(requireCategory(category), Number(includeInactive)).map(publicRow);
    },
    get(category, id) {
      const row = typeof id === 'string' ? byId.get(requireCategory(category), id) : undefined;
      return row ? publicRow(row) : null;
    },
    save(category, body) {
      requireCategory(category);
      if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati della definizione.');
      const name = requireName(body.name);
      const { position } = body;
      if (!Number.isInteger(position) || position < 1 || position > 999) throw new TypeError('Indica un ordine da 1 a 999.');
      const { label } = definitionCategories[category];
      return transaction(() => {
        if (sameName.get(category, name, body.id ?? '')) throw new DefinitionError(409, `Esiste già un ${label} attivo con questo nome.`);
        if (body.id === undefined) {
          if (count.get(category).total >= maxPerCategory) throw new DefinitionError(409, `Puoi configurare al massimo ${maxPerCategory} voci.`);
          const id = 'def-' + randomUUID().slice(0, 8);
          insert.run(category, id, name, position);
          return id;
        }
        const existing = byId.get(category, body.id);
        if (!existing) throw new DefinitionError(404, 'Definizione non trovata.');
        const active = body.active ?? existing.active === 1;
        if (typeof active !== 'boolean') throw new TypeError('Stato della definizione non valido.');
        if (!active && existing.active === 1 && count.get(category).active <= 1) {
          throw new DefinitionError(409, `Serve almeno un ${label} attivo.`);
        }
        if (!Number.isSafeInteger(body.version) || !update.run(name, position, Number(active), category, body.id, body.version).changes) {
          throw new DefinitionError(409, 'La definizione è cambiata. Aggiorna l’elenco e riprova.');
        }
        return body.id;
      });
    },
  };
}
