import { randomUUID } from 'node:crypto';

const promptPattern = /\[\[([\p{L}\p{N}][\p{L}\p{N} ’'_-]{0,39})\]\]/gu;

function templateText(value, maxLength) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength || !value.isWellFormed()
    || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Bidi_Control}]/u.test(value)) {
    throw new TypeError('Inserisci un nome e un testo validi per il modello.');
  }
  return value.trim();
}

function promptsIn(body) {
  return [...new Set([...body.matchAll(promptPattern)].map(match => match[1]))];
}

function readTemplate(body) {
  const { active = true } = body;
  const name = templateText(body.name, 80);
  const text = templateText(body.text, 1800);
  const prompts = promptsIn(text);
  // Un modello può essere testo fisso: i campi [[Campo]] sono facoltativi, fino a 10.
  if (prompts.length > 10 || /\[\[|\]\]/u.test(text.replace(promptPattern, ''))) {
    throw new TypeError('Inserisci al massimo 10 campi nel formato [[Campo]].');
  }
  if (typeof active !== 'boolean') throw new TypeError('Stato del modello non valido.');
  return { name, text, active };
}

export function attachNoteTemplates(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinical_note_templates (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      text TEXT NOT NULL,
      active INTEGER NOT NULL CHECK (active IN (0, 1)),
      version INTEGER NOT NULL CHECK (version > 0)
    ) STRICT;
  `);
  const all = db.prepare(`SELECT id, name, text, active, version FROM clinical_note_templates
    ORDER BY active DESC, name COLLATE NOCASE, id`);
  const insert = db.prepare(`INSERT INTO clinical_note_templates (id, name, text, active, version)
    VALUES (?, ?, ?, ?, 1)`);
  const update = db.prepare(`UPDATE clinical_note_templates SET name = ?, text = ?, active = ?, version = version + 1
    WHERE id = ? AND version = ?`);
  const exists = db.prepare('SELECT 1 FROM clinical_note_templates WHERE id = ?');

  return {
    list() {
      return all.all().map(row => ({ ...row, active: Boolean(row.active), prompts: promptsIn(row.text) }));
    },
    create(body) {
      const { name, text, active } = readTemplate(body);
      insert.run(randomUUID(), name, text, Number(active));
    },
    update(id, body) {
      const { name, text, active } = readTemplate(body);
      if (!Number.isSafeInteger(body.version) || body.version < 1) throw new TypeError('Versione del modello non valida.');
      if (update.run(name, text, Number(active), id, body.version).changes) return 'updated';
      return exists.get(id) ? 'stale' : 'missing';
    },
  };
}
