import { randomUUID } from 'node:crypto';
import { TaskError } from './error.mjs';

const maxLists = 200;
const maxDepth = 5;

// Elenchi di attività con sottoelenchi (come le Task List del desktop) e iscrizioni: chi segue un elenco segue anche i sottoelenchi.
export function attachTaskLists(db, write) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS task_lists (
      id TEXT PRIMARY KEY NOT NULL,
      parent_id TEXT REFERENCES task_lists(id),
      name TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS task_subscriptions (
      list_id TEXT NOT NULL REFERENCES task_lists(id) ON DELETE CASCADE,
      user_sub TEXT NOT NULL,
      PRIMARY KEY (list_id, user_sub)
    ) STRICT;
  `));
  const rows = db.prepare(`SELECT l.id, l.parent_id AS parentId, l.name, l.archived, l.version,
    (SELECT COUNT(*) FROM tasks AS t WHERE t.list_id = l.id AND t.status = 'open') AS open,
    EXISTS (SELECT 1 FROM task_subscriptions AS s WHERE s.list_id = l.id AND s.user_sub = ?) AS subscribed
    FROM task_lists AS l ORDER BY l.name COLLATE NOCASE, l.rowid`);
  const byId = db.prepare('SELECT id, parent_id AS parentId, name, archived, version FROM task_lists WHERE id = ?');
  const insert = db.prepare('INSERT INTO task_lists (id, parent_id, name) VALUES (?, ?, ?)');
  const update = db.prepare('UPDATE task_lists SET parent_id = ?, name = ?, archived = ?, version = version + 1 WHERE id = ? AND version = ?');
  const total = db.prepare('SELECT COUNT(*) AS total FROM task_lists');
  const sameName = db.prepare('SELECT 1 FROM task_lists WHERE parent_id IS ? AND name = ? COLLATE NOCASE AND id <> ?');
  const children = db.prepare('SELECT id, archived FROM task_lists WHERE parent_id = ?');
  const used = db.prepare('SELECT 1 FROM tasks WHERE list_id = ? LIMIT 1');
  const remove = db.prepare('DELETE FROM task_lists WHERE id = ? AND version = ?');
  const subscribe = db.prepare('INSERT INTO task_subscriptions (list_id, user_sub) VALUES (?, ?) ON CONFLICT DO NOTHING');
  const unsubscribe = db.prepare('DELETE FROM task_subscriptions WHERE list_id = ? AND user_sub = ?');
  const publicList = row => row && { ...row, archived: row.archived === 1, ...(row.subscribed !== undefined && { subscribed: row.subscribed === 1 }) };

  const get = id => typeof id === 'string' ? publicList(byId.get(id)) : undefined;
  function existing(id) {
    const list = get(id);
    if (!list) throw new TaskError(404, 'Elenco non trovato.');
    return list;
  }
  const changed = () => new TaskError(409, 'L’elenco è cambiato. Aggiorna la finestra e riprova.');
  const height = id => 1 + Math.max(0, ...children.all(id).map(child => height(child.id)));

  function readParent(value, self) {
    if (value === null || value === '') return null;
    const parent = existing(value);
    if (parent.archived) throw new TaskError(400, 'L’elenco è archiviato: riaprilo prima di usarlo.');
    let depth = 0;
    for (let step = parent; step; step = step.parentId && get(step.parentId)) {
      if (step.id === self) throw new TaskError(400, 'Un elenco non può stare dentro sé stesso.');
      depth += 1;
    }
    if (depth + (self ? height(self) : 1) > maxDepth) throw new TaskError(400, 'Gli elenchi possono avere al massimo 5 livelli.');
    return parent.id;
  }
  function readName(value, parentId, self = '') {
    const name = typeof value === 'string' ? value.trim() : '';
    if (!name || name.length > 60 || /[\p{Cc}\p{Bidi_Control}]/u.test(name)) throw new TaskError(400, 'Indica il nome dell’elenco, massimo 60 caratteri.');
    if (sameName.get(parentId, name, self)) throw new TaskError(409, 'Esiste già un elenco con questo nome.');
    return name;
  }

  return {
    get,
    all: (me = '') => rows.all(me).map(publicList),
    create(body) {
      return write(() => {
        if (total.get().total >= maxLists) throw new TaskError(409, 'Puoi creare al massimo 200 elenchi.');
        const parentId = readParent(body.parentId ?? null);
        const id = randomUUID();
        insert.run(id, parentId, readName(body.name, parentId));
        return get(id);
      });
    },
    // Nome, posizione e archiviazione. Un elenco archiviato non riceve attività; i suoi sottoelenchi vanno archiviati prima.
    update(id, body) {
      return write(() => {
        const current = existing(id);
        const parentId = body.parentId === undefined ? current.parentId : readParent(body.parentId, id);
        const name = readName(body.name ?? current.name, parentId, id);
        const archived = body.archived ?? current.archived;
        if (typeof archived !== 'boolean') throw new TaskError(400, 'Indica se l’elenco è archiviato.');
        if (archived && !current.archived && children.all(id).some(child => !child.archived)) {
          throw new TaskError(409, 'Archivia prima i sottoelenchi.');
        }
        if (!archived && current.archived && parentId && get(parentId).archived) throw new TaskError(409, 'Riapri prima l’elenco che lo contiene.');
        if (!update.run(parentId, name, Number(archived), id, body.version ?? null).changes) throw changed();
        return get(id);
      });
    },
    remove(id, version) {
      return write(() => {
        const current = existing(id);
        if (children.all(id).length || used.get(id)) throw new TaskError(409, 'L’elenco contiene attività o sottoelenchi: spostali oppure archivialo.');
        if (!remove.run(id, version ?? null).changes) throw changed();
        return current;
      });
    },
    subscribe(id, sub, on) {
      if (typeof on !== 'boolean') throw new TaskError(400, 'Indica se seguire l’elenco.');
      return write(() => {
        existing(id);
        (on ? subscribe : unsubscribe).run(id, sub);
      });
    },
  };
}
