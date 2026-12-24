import { randomUUID } from 'node:crypto';
import { MountError } from './mount-layouts.mjs';
import { readFileInput } from './store.mjs';

// Moduli standard dello studio (Gestione): file pronti da copiare nella scheda di un paziente, come la cartella «Forms» del desktop.
const maxForms = 100;

export function attachDocumentForms(db, write, { documents }) {
  db.exec(`CREATE TABLE IF NOT EXISTS studio_document_forms (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    folder TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    category TEXT NOT NULL,
    content BLOB NOT NULL,
    preview BLOB
  ) STRICT`);
  const columns = 'id, name, mime_type AS mimeType, size_bytes AS sizeBytes, folder, active, version';
  const rows = db.prepare(`SELECT ${columns} FROM studio_document_forms ORDER BY name COLLATE NOCASE, id`);
  const row = db.prepare(`SELECT ${columns}, content, preview FROM studio_document_forms WHERE id = ?`);
  const insert = db.prepare(`INSERT INTO studio_document_forms (id, name, mime_type, folder, created_at, size_bytes, category, content, preview)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update = db.prepare('UPDATE studio_document_forms SET folder = ?, active = ?, version = version + 1 WHERE id = ?');
  const remove = db.prepare('DELETE FROM studio_document_forms WHERE id = ?');
  const shown = item => ({ ...item, active: item.active === 1 });

  function folderOf(value, current) {
    if (typeof value !== 'string' || (value !== current && !documents.isFolder(value))) throw new TypeError('Scegli una cartella valida.');
    return value;
  }
  function current(id, version) {
    const item = row.get(id);
    if (!item) throw new MountError(404, 'Modulo non trovato.');
    if (!Number.isSafeInteger(version)) throw new TypeError('Versione del modulo non valida.');
    if (item.version !== version) throw new MountError(409, 'Il modulo è cambiato. Aggiorna l’elenco e riprova.');
    return item;
  }

  return {
    list: ({ activeOnly = false } = {}) => rows.all().map(shown).filter(item => !activeOnly || item.active),
    create(body) {
      const { name, mimeType, content, category, preview } = readFileInput(body);
      const folder = folderOf(body.folder ?? 'altro');
      const id = randomUUID();
      write(() => {
        if (rows.all().length >= maxForms) throw new MountError(409, 'Puoi conservare al massimo 100 moduli.');
        insert.run(id, name, mimeType, folder, new Date().toISOString(), content.length, category, content, preview);
      });
      return id;
    },
    update(id, body) {
      write(() => {
        const item = current(id, body?.version);
        if (body.active !== undefined && typeof body.active !== 'boolean') throw new TypeError('Indica se il modulo è attivo.');
        update.run(folderOf(body.folder ?? item.folder, item.folder), Number(body.active ?? item.active === 1), id);
      });
    },
    remove(id, version) {
      write(() => {
        current(id, version);
        remove.run(id);
      });
    },
    // La copia nella scheda non cambia se il modulo viene poi sostituito.
    insert(patientId, id) {
      return write(() => {
        const item = typeof id === 'string' ? row.get(id) : null;
        if (!item || !item.active) throw new MountError(404, 'Modulo non trovato.');
        return documents.addWithin(patientId, { name: item.name, mimeType: item.mimeType, content: Buffer.from(item.content),
          preview: item.preview && Buffer.from(item.preview), folder: documents.isFolder(item.folder) ? item.folder : 'altro' });
      });
    },
  };
}
