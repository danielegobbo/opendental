import { randomUUID } from 'node:crypto';

// Modelli di messaggio dei richiami, gestiti in Gestione. I segnaposto vengono sostituiti all'invio.
export const templatePlaceholders = ['{nome}', '{cognome}', '{richiamo}', '{scadenza}', '{studio}', '{telefono_studio}'];

export class TemplateError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function text(value, label, maximum, { required = false, multiline = false } = {}) {
  const control = multiline ? /[\p{Cc}--[\n]]/v : /\p{Cc}/u;
  if (typeof value !== 'string' || value.trim().length > maximum || control.test(value) || (required && !value.trim())) {
    throw new TypeError(label + (required ? ': campo obbligatorio' : '') + ', massimo ' + maximum + ' caratteri senza caratteri di controllo.');
  }
  return value.trim();
}

export function renderTemplate(body, values) {
  return body.replace(/\{(nome|cognome|richiamo|scadenza|studio|telefono_studio)\}/g, (_, key) => values[key] ?? '');
}

export function attachMessageTemplates(db, write) {
  write(() => db.exec(`CREATE TABLE IF NOT EXISTS message_templates (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    body TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  ) STRICT`));
  const columns = 'id, name, body, active, version';
  const all = db.prepare(`SELECT ${columns} FROM message_templates ORDER BY active DESC, name COLLATE NOCASE, id`);
  const byId = db.prepare(`SELECT ${columns} FROM message_templates WHERE id = ?`);
  const sameName = db.prepare('SELECT id FROM message_templates WHERE active = 1 AND name = ? COLLATE NOCASE AND id <> ?');
  const insert = db.prepare('INSERT INTO message_templates (id, name, body, active, version, created_at) VALUES (?, ?, ?, 1, 1, ?)');
  const update = db.prepare('UPDATE message_templates SET name = ?, body = ?, active = ?, version = version + 1 WHERE id = ? AND version = ?');
  const activeCount = db.prepare('SELECT COUNT(*) AS total FROM message_templates WHERE active = 1');
  const publicRow = ({ active, ...row }) => ({ ...row, active: active === 1 });

  return {
    list: ({ includeInactive = false } = {}) => all.all().map(publicRow).filter(item => includeInactive || item.active),
    get(id) {
      const row = byId.get(id);
      return row ? publicRow(row) : null;
    },
    save(body) {
      const name = text(body?.name, 'Nome del modello', 60, { required: true });
      const content = text(body?.body, 'Testo del modello', 480, { required: true, multiline: true });
      return write(() => {
        if (sameName.get(name, body.id ?? '')) throw new TemplateError(409, 'Esiste già un modello attivo con questo nome.');
        if (!body.id) {
          if (activeCount.get().total >= 30) throw new TemplateError(409, 'Puoi avere al massimo 30 modelli attivi.');
          const id = randomUUID();
          insert.run(id, name, content, new Date().toISOString());
          return publicRow(byId.get(id));
        }
        if (typeof body.active !== 'boolean' || !Number.isSafeInteger(body.version)) throw new TypeError('Dati del modello non validi.');
        if (!byId.get(body.id)) throw new TemplateError(404, 'Modello non trovato.');
        if (!update.run(name, content, Number(body.active), body.id, body.version).changes) {
          throw new TemplateError(409, 'Il modello è cambiato. Ricarica l’elenco e riprova.');
        }
        return publicRow(byId.get(body.id));
      });
    },
  };
}
