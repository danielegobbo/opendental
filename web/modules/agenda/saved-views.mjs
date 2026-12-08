import { randomUUID } from 'node:crypto';
import { AvailabilityError } from './availability.mjs';

export function attachSavedViews(db, write) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS agenda_saved_views (
      id TEXT PRIMARY KEY NOT NULL,
      actor TEXT NOT NULL,
      name TEXT COLLATE NOCASE NOT NULL,
      view TEXT NOT NULL CHECK (view IN ('grid', 'list', 'week')),
      provider_id TEXT REFERENCES agenda_providers(id),
      operatory_id TEXT,
      status TEXT NOT NULL,
      UNIQUE(actor, name)
    ) STRICT;
  `);
  const views = db.prepare(`SELECT id, name, view, provider_id AS providerId, operatory_id AS operatoryId, status
    FROM agenda_saved_views WHERE actor = ? ORDER BY name, id`);
  const insert = db.prepare(`INSERT INTO agenda_saved_views (id, actor, name, view, provider_id, operatory_id, status)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(actor, name) DO NOTHING`);
  const remove = db.prepare('DELETE FROM agenda_saved_views WHERE actor = ? AND id = ?');
  return {
    list: actor => views.all(actor),
    add(actor, view) {
      return write(() => {
        if (views.all(actor).length >= 12) throw new AvailabilityError(409, 'Puoi salvare fino a 12 viste.');
        const id = randomUUID();
        if (!insert.run(id, actor, view.name, view.view, view.providerId, view.operatoryId, view.status).changes) {
          throw new AvailabilityError(409, 'Esiste già una vista con questo nome.');
        }
        return { id, ...view };
      });
    },
    remove(actor, id) {
      return write(() => {
        if (!remove.run(actor, id).changes) throw new AvailabilityError(404, 'Vista non trovata.');
      });
    },
  };
}
