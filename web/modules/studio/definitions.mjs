import { randomUUID } from 'node:crypto';

// Definizioni configurabili dello studio (come le Definitions di Open Dental): una tabella per tutte le categorie.
// Le voci storiche restano con gli stessi codici, così movimenti, documenti e report già registrati non cambiano.
// locked: voci usate dal programma che non si disattivano né si eliminano; color: la categoria ha un colore;
// byName: le schede collegate conservano il nome della voce (categorie del listino), rinominato in cascata.
export const definitionCategories = {
  'payment-method': {
    label: 'Metodi di pagamento',
    seed: [['cash', 'Contanti'], ['card', 'Carta'], ['transfer', 'Bonifico'], ['check', 'Assegno'], ['other', 'Altro']],
  },
  'adjustment-type': {
    label: 'Tipi di rettifica',
    seed: [['courtesy', 'Sconto di cortesia'], ['write-off', 'Stralcio del credito'], ['correction', 'Correzione']],
  },
  'procedure-category': {
    label: 'Categorie delle prestazioni', byName: true, maxName: 60, color: true,
    seed: [['diagnostic', 'Diagnostica', '#2f6f9f'], ['prevention', 'Prevenzione', '#267758'], ['restorative', 'Conservativa', '#7a5a1f'],
      ['endodontics', 'Endodonzia', '#8a3f6b'], ['periodontics', 'Parodontologia', '#3f6b8a'], ['prosthodontics', 'Protesi', '#5b4a8a'],
      ['surgery', 'Chirurgia', '#a44938'], ['orthodontics', 'Ortodonzia', '#1f6f6f'], ['implants', 'Implantologia', '#55606b']],
  },
  'document-folder': {
    label: 'Cartelle dei documenti', locked: ['altro', 'consensi'],
    seed: [['radiografie', 'Radiografie'], ['foto', 'Foto cliniche'], ['consensi', 'Consensi'], ['referti', 'Referti'],
      ['amministrativi', 'Amministrativi'], ['altro', 'Altro']],
  },
  'confirmation-status': {
    label: 'Stati di conferma degli appuntamenti', locked: ['pending', 'confirmed'], color: true,
    seed: [['pending', 'Da confermare', '#8a661e'], ['confirmed', 'Confermato', '#176345'], ['no-answer', 'Nessuna risposta', '#a44938']],
  },
  'alert-category': {
    label: 'Categorie degli avvisi del paziente', locked: ['info'], color: true,
    seed: [['medical', 'Medico', '#8a2424'], ['warning', 'Attenzione', '#7a4b06'], ['info', 'Informazione', '#3f4d45']],
  },
  'clinical-note-type': {
    label: 'Tipi di nota clinica', color: true,
    seed: [['progress', 'Diario clinico', '#2f6f9f'], ['anamnesis', 'Anamnesi', '#8a3f6b'], ['consultation', 'Consulenza', '#267758'],
      ['post-op', 'Indicazioni post-operatorie', '#7a5a1f']],
  },
};
const maxPerCategory = 60;
const colorPattern = /^#[0-9a-f]{6}$/;

// Tabelle che usano le voci: una voce in uso si disattiva ma non si elimina.
const usageQueries = {
  'payment-method': [['account_entries', 'SELECT 1 FROM account_entries WHERE method = $id LIMIT 1']],
  'adjustment-type': [['account_entries', 'SELECT 1 FROM account_entries WHERE adjustment_type = $id LIMIT 1']],
  'procedure-category': [
    ['account_procedure_prices', 'SELECT 1 FROM account_procedure_prices WHERE category = $name LIMIT 1'],
    ['insurance_plans', `SELECT 1 FROM insurance_plans, json_each(insurance_plans.terms, '$.categoryRules') AS rule
      WHERE json_extract(rule.value, '$.category') = $name LIMIT 1`],
  ],
  'document-folder': [
    ['patient_documents', 'SELECT 1 FROM patient_documents WHERE folder = $id LIMIT 1'],
    ['document_templates', 'SELECT 1 FROM document_templates WHERE folder = $id LIMIT 1'],
  ],
  'confirmation-status': [['appointment_confirmation_events', 'SELECT 1 FROM appointment_confirmation_events WHERE status = $id LIMIT 1']],
  'alert-category': [['patient_alerts', 'SELECT 1 FROM patient_alerts WHERE severity = $id LIMIT 1']],
  'clinical-note-type': [['clinical_notes', 'SELECT 1 FROM clinical_notes WHERE note_type = $id LIMIT 1']],
};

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

const nameLimit = category => definitionCategories[category].maxName ?? 40;

function requireName(value, limit) {
  const name = typeof value === 'string' ? value.trim().normalize('NFC') : '';
  if (!name || name.length > limit || /[\p{Cc}\p{Bidi_Control}]/u.test(name)) {
    throw new TypeError(`Nome: da 1 a ${limit} caratteri senza caratteri di controllo.`);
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
    if (!db.prepare('PRAGMA table_info(studio_definitions)').all().some(column => column.name === 'color')) {
      db.exec("ALTER TABLE studio_definitions ADD COLUMN color TEXT NOT NULL DEFAULT ''");
    }
    const seed = db.prepare('INSERT INTO studio_definitions (category, id, name, position, color) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING');
    const any = db.prepare('SELECT 1 FROM studio_definitions WHERE category = ? LIMIT 1');
    for (const [category, { seed: rows }] of Object.entries(definitionCategories)) {
      if (!any.get(category)) rows.forEach(([id, name, color = ''], index) => seed.run(category, id, name, index + 1, color));
    }
  });
  const columns = 'id, name, position, color, active, version';
  const read = db.prepare(`SELECT ${columns} FROM studio_definitions
    WHERE category = ? AND (? = 1 OR active = 1) ORDER BY active DESC, position, name COLLATE NOCASE`);
  const byId = db.prepare(`SELECT ${columns} FROM studio_definitions WHERE category = ? AND id = ?`);
  const byName = db.prepare('SELECT 1 FROM studio_definitions WHERE category = ? AND name = ?');
  const count = db.prepare('SELECT COUNT(*) AS total, COALESCE(SUM(active), 0) AS active FROM studio_definitions WHERE category = ?');
  const sameActiveName = db.prepare('SELECT 1 FROM studio_definitions WHERE category = ? AND name = ? COLLATE NOCASE AND id <> ? AND active = 1');
  const sameAnyName = db.prepare('SELECT 1 FROM studio_definitions WHERE category = ? AND name = ? COLLATE NOCASE AND id <> ?');
  const lastPosition = db.prepare('SELECT COALESCE(MAX(position), 0) AS position FROM studio_definitions WHERE category = ?');
  const insert = db.prepare('INSERT INTO studio_definitions (category, id, name, position, color) VALUES (?, ?, ?, ?, ?)');
  const update = db.prepare(`UPDATE studio_definitions SET name = ?, position = ?, color = ?, active = ?, version = version + 1
    WHERE category = ? AND id = ? AND version = ?`);
  const deleteRow = db.prepare('DELETE FROM studio_definitions WHERE category = ? AND id = ? AND version = ?');
  const tableExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
  const publicRow = ({ active, color, ...row }) => ({ ...row, ...(color && { color }), active: active === 1 });
  const renameHandlers = new Map();
  const usageStatements = new Map();

  function used(category, row) {
    return (usageQueries[category] ?? []).some(([table, sql]) => {
      if (!tableExists.get(table)) return false;
      if (!usageStatements.has(sql)) usageStatements.set(sql, db.prepare(sql));
      const parameters = sql.includes('$name') ? { name: row.name } : { id: row.id };
      return Boolean(usageStatements.get(sql).get(parameters));
    });
  }

  function readColor(category, value, fallback = '') {
    if (!definitionCategories[category].color) return '';
    if (value === undefined) return fallback;
    const color = typeof value === 'string' ? value.toLowerCase() : '';
    if (color && !colorPattern.test(color)) throw new TypeError('Scegli un colore valido nel formato #RRGGBB.');
    return color;
  }

  const definitions = {
    categories: () => Object.keys(definitionCategories),
    // Descrizione delle categorie per l'interfaccia delle Tabelle.
    meta: () => Object.entries(definitionCategories).map(([id, { label, locked = [], color = false }]) => ({ id, label, locked, color })),
    list(category, { includeInactive = false } = {}) {
      return read.all(requireCategory(category), Number(includeInactive)).map(publicRow);
    },
    all() {
      return Object.fromEntries(Object.keys(definitionCategories)
        .map(category => [category, definitions.list(category, { includeInactive: true })]));
    },
    get(category, id) {
      const row = typeof id === 'string' ? byId.get(requireCategory(category), id) : undefined;
      return row ? publicRow(row) : null;
    },
    isActive(category, id) {
      const row = typeof id === 'string' ? byId.get(requireCategory(category), id) : undefined;
      return row?.active === 1;
    },
    // Chiamato dentro la transazione di salvataggio quando una voce collegata per nome cambia nome.
    onRename(category, handler) {
      requireCategory(category);
      renameHandlers.set(category, [...renameHandlers.get(category) ?? [], handler]);
    },
    // Migrazione: i nomi già usati nelle schede diventano voci attive se mancano.
    adopt(category, names) {
      requireCategory(category);
      transaction(() => {
        for (const raw of names) {
          const name = typeof raw === 'string' ? raw.trim().normalize('NFC') : '';
          if (!name || name.length > nameLimit(category) || /[\p{Cc}\p{Bidi_Control}]/u.test(name) || byName.get(category, name)) continue;
          insert.run(category, 'def-' + randomUUID().slice(0, 8), name, Math.min(999, lastPosition.get(category).position + 1), '');
        }
      });
    },
    inUse(category, id) {
      const row = typeof id === 'string' ? byId.get(requireCategory(category), id) : undefined;
      return row ? used(category, row) : false;
    },
    save(category, body) {
      requireCategory(category);
      if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati della definizione.');
      const name = requireName(body.name, nameLimit(category));
      const { position } = body;
      if (!Number.isInteger(position) || position < 1 || position > 999) throw new TypeError('Indica un ordine da 1 a 999.');
      const { byName: linkedByName, locked = [] } = definitionCategories[category];
      return transaction(() => {
        const existing = body.id === undefined ? null : byId.get(category, body.id);
        if (body.id !== undefined && !existing) throw new DefinitionError(404, 'Definizione non trovata.');
        const color = readColor(category, body.color, existing?.color ?? '');
        // Varianti storiche con maiuscole diverse restano modificabili finché il nome non cambia.
        if (!(linkedByName && existing?.name === name) && (linkedByName ? sameAnyName : sameActiveName).get(category, name, body.id ?? '')) {
          throw new DefinitionError(409, 'Esiste già una voce con questo nome nella stessa categoria.');
        }
        if (!existing) {
          if (count.get(category).total >= maxPerCategory) throw new DefinitionError(409, `Puoi configurare al massimo ${maxPerCategory} voci.`);
          const id = 'def-' + randomUUID().slice(0, 8);
          insert.run(category, id, name, position, color);
          return id;
        }
        const active = body.active ?? existing.active === 1;
        if (typeof active !== 'boolean') throw new TypeError('Stato della definizione non valido.');
        if (!active && existing.active === 1) {
          if (locked.includes(existing.id)) throw new DefinitionError(409, 'Questa voce è usata dal programma e non si può disattivare.');
          if (count.get(category).active <= 1) throw new DefinitionError(409, 'Serve almeno una voce attiva nella categoria.');
        }
        if (!Number.isSafeInteger(body.version) || !update.run(name, position, color, Number(active), category, body.id, body.version).changes) {
          throw new DefinitionError(409, 'La definizione è cambiata. Aggiorna l’elenco e riprova.');
        }
        if (linkedByName && existing.name !== name) {
          for (const handler of renameHandlers.get(category) ?? []) handler(existing.name, name);
        }
        return body.id;
      });
    },
    // Eliminazione solo per voci mai usate e non riservate; le altre si disattivano.
    remove(category, id, version) {
      requireCategory(category);
      if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('Versione della definizione non valida.');
      return transaction(() => {
        const existing = typeof id === 'string' ? byId.get(category, id) : undefined;
        if (!existing) throw new DefinitionError(404, 'Definizione non trovata.');
        if ((definitionCategories[category].locked ?? []).includes(id)) {
          throw new DefinitionError(409, 'Questa voce è usata dal programma e non si può eliminare.');
        }
        if (used(category, existing)) throw new DefinitionError(409, 'La voce è già usata: disattivala invece di eliminarla.');
        if (existing.active === 1 && count.get(category).active <= 1) throw new DefinitionError(409, 'Serve almeno una voce attiva nella categoria.');
        if (!deleteRow.run(category, id, version).changes) throw new DefinitionError(409, 'La definizione è cambiata. Aggiorna l’elenco e riprova.');
        return publicRow(existing);
      });
    },
  };
  return definitions;
}
