import { randomUUID } from 'node:crypto';

const fields = {
  consent: ['paziente', 'firmatario', 'data'],
  letter: ['paziente', 'destinatario', 'nota', 'data', 'autore', 'studio'],
};
const letterFolders = new Set(['referti', 'amministrativi', 'altro']);

export function fillDocumentFields(body, values) {
  return body.replace(/\{([a-z]+)\}/g, (_token, name) => values[name]);
}

function readTemplate(body, isFolder, current) {
  const { kind, title, text, folder } = body ?? {};
  if (!Object.hasOwn(fields, kind)) throw new TypeError('Scegli un tipo di modello valido.');
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 120 || /[\u0000-\u001f\u007f]/.test(title)) {
    throw new TypeError('Inserisci un titolo valido di massimo 120 caratteri.');
  }
  if (typeof text !== 'string' || !text.trim() || text.trim().length > 5000
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
    throw new TypeError('Inserisci il testo del modello, da 1 a 5.000 caratteri.');
  }
  const remainder = text.replace(/\{([a-z]+)\}/g, (token, name) => fields[kind].includes(name) ? '' : token);
  if (/[{}]/.test(remainder)) throw new TypeError('Usa solo i segnaposto elencati per questo modello.');
  if (kind === 'letter' && (typeof folder !== 'string' || (folder !== current && !(isFolder ? isFolder(folder) : letterFolders.has(folder))))) throw new TypeError('Scegli una cartella valida per la lettera.');
  return { kind, title: title.trim(), text: text.trim().replace(/\r\n?/g, '\n'), folder: kind === 'letter' ? folder : 'consensi' };
}

export function attachDocumentTemplates(db, isFolder) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS document_templates (
      id TEXT PRIMARY KEY NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('consent', 'letter')),
      title TEXT NOT NULL,
      text TEXT NOT NULL,
      folder TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1
    ) STRICT
  `);
  const all = db.prepare('SELECT * FROM document_templates ORDER BY archived, kind, title COLLATE NOCASE, id');
  const active = db.prepare('SELECT * FROM document_templates WHERE kind = ? AND archived = 0 ORDER BY title COLLATE NOCASE, id');
  const byId = db.prepare('SELECT * FROM document_templates WHERE id = ?');
  const create = db.prepare('INSERT INTO document_templates (id, kind, title, text, folder) VALUES (?, ?, ?, ?, ?)');
  const update = db.prepare(`UPDATE document_templates SET title = ?, text = ?, folder = ?, version = version + 1
    WHERE id = ? AND kind = ? AND version = ? AND archived = 0`);
  const archive = db.prepare('UPDATE document_templates SET archived = ?, version = version + 1 WHERE id = ? AND version = ?');
  const normalized = ({ archived, ...row }) => ({ ...row, archived: Boolean(archived) });

  return {
    list: () => all.all().map(normalized),
    listActive: kind => active.all(kind).map(({ id, title }) => ({ id, title })),
    find(id, kind) {
      if (typeof id !== 'string') return undefined;
      const row = byId.get(id);
      return row?.kind === kind && !row.archived ? normalized(row) : undefined;
    },
    create(body) {
      const { kind, title, text, folder } = readTemplate(body, isFolder);
      const id = randomUUID();
      create.run(id, kind, title, text, folder);
      return id;
    },
    update(id, body) {
      if (!Number.isSafeInteger(body?.version) || body.version < 1) throw new TypeError('Versione del modello non valida.');
      const existing = byId.get(id);
      if (!existing) return 'missing';
      if (existing.version !== body.version) return 'stale';
      if (Object.hasOwn(body, 'archived')) {
        if (typeof body.archived !== 'boolean') throw new TypeError('Stato del modello non valido.');
        return archive.run(Number(body.archived), id, body.version).changes ? 'saved' : 'stale';
      }
      const { kind, title, text, folder } = readTemplate({ ...body, kind: existing.kind }, isFolder, existing.folder);
      return update.run(title, text, folder, id, kind, body.version).changes ? 'saved' : 'stale';
    },
  };
}
