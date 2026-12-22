import { randomUUID } from 'node:crypto';
import { logFlags, logPeriods, logStatuses, logTypes } from '../agenda/public/clinical-log-filter.mjs';
import { ClinicalProcedureError } from './store.mjs';

const maxViews = 30;
const isSubset = (value, allowed) => Array.isArray(value) && new Set(value).size === value.length && value.every(item => allowed.includes(item));

function readName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 50 || /\p{Cc}/u.test(name)) throw new TypeError('Nome della vista: da 1 a 50 caratteri.');
  return name;
}

function readSettings(value) {
  const keys = ['types', 'statuses', 'period', ...logFlags];
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length
    || !keys.every(key => Object.hasOwn(value, key)) || !isSubset(value.types, logTypes) || !value.types.length
    || !isSubset(value.statuses, logStatuses) || !logPeriods.includes(value.period) || logFlags.some(flag => typeof value[flag] !== 'boolean')) {
    throw new TypeError('Filtri della vista non validi.');
  }
  return JSON.stringify(Object.fromEntries(keys.map(key => [key, value[key]])));
}

/** Viste salvate del registro della Cartella (Chart Views del desktop): condivise nello studio e ordinate. */
export function attachChartViews(db, write) {
  write(() => db.exec(`CREATE TABLE IF NOT EXISTS clinical_chart_views (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT COLLATE NOCASE NOT NULL UNIQUE,
    settings TEXT NOT NULL,
    position INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
  ) STRICT`));
  const read = db.prepare('SELECT id, name, settings, position, version FROM clinical_chart_views ORDER BY position, name, id');
  const byId = db.prepare('SELECT id, version FROM clinical_chart_views WHERE id = ?');
  const byName = db.prepare('SELECT id FROM clinical_chart_views WHERE name = ?');
  const insert = db.prepare(`INSERT INTO clinical_chart_views (id, name, settings, position)
    VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM clinical_chart_views))`);
  const update = db.prepare('UPDATE clinical_chart_views SET name = ?, settings = ?, version = version + 1 WHERE id = ?');
  const place = db.prepare('UPDATE clinical_chart_views SET position = ? WHERE id = ?');
  const remove = db.prepare('DELETE FROM clinical_chart_views WHERE id = ?');
  const list = () => read.all().map(({ settings, position: _position, ...row }) => ({ ...row, settings: JSON.parse(settings) }));

  function freeName(name, id = null) {
    const other = byName.get(name);
    if (other && other.id !== id) throw new ClinicalProcedureError(409, 'Esiste già una vista con questo nome.');
  }

  return {
    list,
    add(body) {
      const name = readName(body?.name);
      const settings = readSettings(body?.settings);
      return write(() => {
        if (read.all().length >= maxViews) throw new ClinicalProcedureError(409, `Puoi salvare fino a ${maxViews} viste.`);
        freeName(name);
        const id = randomUUID();
        insert.run(id, name, settings);
        return id;
      });
    },
    // Nome e filtri, oppure spostamento di un posto verso l'inizio: la prima vista si applica all'apertura della Cartella.
    change(id, body) {
      const moving = body?.action === 'move-up';
      const name = moving ? null : readName(body?.name);
      const settings = moving ? null : readSettings(body?.settings);
      return write(() => {
        const current = byId.get(id);
        if (!current) throw new ClinicalProcedureError(404, 'Vista non trovata.');
        if (moving) {
          const ids = read.all().map(row => row.id);
          const index = ids.indexOf(id);
          if (index > 0) [ids[index - 1], ids[index]] = [ids[index], ids[index - 1]];
          ids.forEach((item, position) => place.run(position + 1, item));
          return id;
        }
        if (current.version !== body.version) throw new ClinicalProcedureError(409, 'La vista è cambiata. Aggiorna e riprova.');
        freeName(name, id);
        update.run(name, settings, id);
        return id;
      });
    },
    remove(id) {
      if (!remove.run(id).changes) throw new ClinicalProcedureError(404, 'Vista non trovata.');
      return id;
    },
  };
}
