import { randomUUID } from 'node:crypto';

const fields = ['patient', 'type', 'note', 'provider', 'badges', 'phone', 'duration'];
const defaults = {
  defaultDuration: 30, scrollStart: null, warnOutsideHours: false,
  showBroken: true, completedColor: null, weekStartsOn: 'monday',
};

function orderedChoices(value, valid) {
  return Array.isArray(value) && value.length > 0 && new Set(value).size === value.length && value.every(valid);
}

export function attachAgendaSettings(db, transaction, StudioError, version, operatories) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS studio_agenda_views (
      id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, position INTEGER NOT NULL,
      active INTEGER NOT NULL, data TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE TABLE IF NOT EXISTS studio_agenda_preferences (
      id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    INSERT OR IGNORE INTO studio_agenda_preferences (id, data) VALUES (1, '{}');
  `);
  const views = db.prepare('SELECT * FROM studio_agenda_views WHERE active = 1 OR ? ORDER BY position, name COLLATE NOCASE, id');
  const insertView = db.prepare('INSERT INTO studio_agenda_views (id, name, position, active, data) VALUES (?, ?, ?, ?, ?)');
  const updateView = db.prepare(`UPDATE studio_agenda_views SET name = ?, position = ?, active = ?, data = ?,
    version = version + 1 WHERE id = ? AND version = ?`);
  const findView = db.prepare('SELECT id, active FROM studio_agenda_views WHERE id = ?');
  const readPreferences = db.prepare('SELECT data, version FROM studio_agenda_preferences WHERE id = 1');
  const updatePreferences = db.prepare('UPDATE studio_agenda_preferences SET data = ?, version = version + 1 WHERE id = 1 AND version = ?');

  const agendaViews = {
    list({ includeInactive = false } = {}) {
      return views.all(Number(includeInactive)).map(({ data, active, ...row }) => ({ ...row, active: Boolean(active), ...JSON.parse(data) }));
    },
    save(body) {
      const { id, position, operatoryIds, providerIds, minutesPerRow, cardFields } = body ?? {};
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      if (!name || name.length > 50 || /[\p{Cc}\p{Bidi_Control}]/u.test(name) || !Number.isInteger(position)
        || position < 1 || position > 999 || (body?.active !== undefined && typeof body.active !== 'boolean')
        || ![5, 10, 15].includes(minutesPerRow) || !orderedChoices(cardFields, field => fields.includes(field))) {
        throw new TypeError('Nome, ordine, densità, stato o campi della vista non validi.');
      }
      return transaction(() => {
        const chairs = new Set(operatories.list({ includeInactive: true }).map(chair => chair.id));
        const people = new Set(db.prepare('SELECT id FROM agenda_providers').all().map(person => person.id));
        if (!orderedChoices(operatoryIds, chair => chairs.has(chair)) || !orderedChoices(providerIds, person => people.has(person))) {
          throw new TypeError('Scegli poltrone e operatori esistenti, senza ripetizioni.');
        }
        const data = JSON.stringify({ operatoryIds, providerIds, minutesPerRow, cardFields });
        if (id === undefined) {
          const created = randomUUID();
          insertView.run(created, name, position, Number(body?.active ?? true), data);
          return created;
        }
        const existing = typeof id === 'string' ? findView.get(id) : null;
        if (!existing) throw new StudioError(404, 'Vista dell’agenda non trovata.');
        const active = body?.active ?? existing.active === 1;
        if (!updateView.run(name, position, Number(active), data, id, version(body.version)).changes) {
          throw new StudioError(409, 'La vista dell’agenda è cambiata. Aggiorna e riprova.');
        }
        return id;
      });
    },
  };
  const agendaPreferences = {
    get() {
      const { data, version } = readPreferences.get();
      return { ...defaults, ...JSON.parse(data), version };
    },
    save(body) {
      const { defaultDuration, scrollStart, warnOutsideHours, showBroken, completedColor, weekStartsOn } = body ?? {};
      if (!Number.isInteger(defaultDuration) || defaultDuration < 5 || defaultDuration > 540 || defaultDuration % 5
        || (scrollStart !== null && (!Number.isInteger(scrollStart) || scrollStart < 0 || scrollStart >= 1440))
        || typeof warnOutsideHours !== 'boolean' || typeof showBroken !== 'boolean'
        || (completedColor !== null && (typeof completedColor !== 'string' || !/^#[0-9a-f]{6}$/i.test(completedColor)))
        || !['monday', 'sunday'].includes(weekStartsOn)) {
        throw new TypeError('Preferenze dell’agenda non valide.');
      }
      return transaction(() => {
        const data = JSON.stringify({ defaultDuration, scrollStart, warnOutsideHours, showBroken, completedColor, weekStartsOn });
        if (!updatePreferences.run(data, version(body.version)).changes) {
          throw new StudioError(409, 'Le preferenze dell’agenda sono cambiate. Aggiorna e riprova.');
        }
        return agendaPreferences.get();
      });
    },
  };
  return { agendaViews, agendaPreferences };
}
