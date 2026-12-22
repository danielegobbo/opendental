import { randomUUID } from 'node:crypto';
import { checkContent, mimeTypeOf } from '../documents/store.mjs';

// Allegati dei messaggi, in entrata e in uscita: gli stessi limiti valgono per la composizione e per il webhook.
export const mailLimits = { files: 10, bytes: 10 * 1024 * 1024 };
// Dieci MiB in Base64 con testo e nomi.
export const maxMailBody = Math.ceil(mailLimits.bytes / 3) * 4 + 128 * 1024;
export const unknownType = 'application/octet-stream';

const hasColumn = (db, table, name) => db.prepare(`PRAGMA table_info(${table})`).all().some(column => column.name === name);

/** Colonne e tabelle della posta: si aggiungono ai messaggi dei pazienti senza ricostruirli. Nella transazione del chiamante. */
export function prepareMail(db) {
  for (const column of ["sender TEXT NOT NULL DEFAULT ''", "recipients TEXT NOT NULL DEFAULT ''", "cc TEXT NOT NULL DEFAULT ''", "bcc TEXT NOT NULL DEFAULT ''", 'hidden_at TEXT']) {
    if (!hasColumn(db, 'patient_messages', column.split(' ')[0])) db.exec('ALTER TABLE patient_messages ADD COLUMN ' + column);
  }
  db.exec(`
    CREATE INDEX IF NOT EXISTS patient_messages_created ON patient_messages (created_at);
    CREATE TABLE IF NOT EXISTS message_files (
      id TEXT PRIMARY KEY NOT NULL,
      message_id TEXT NOT NULL REFERENCES patient_messages(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      saved_document_id TEXT,
      content BLOB NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS message_files_message ON message_files (message_id);
    -- Invio dei messaggi scritti dalla Posta, che possono non avere un paziente. Gli altri usano outbound_messages.
    CREATE TABLE IF NOT EXISTS mail_queue (
      message_id TEXT PRIMARY KEY NOT NULL REFERENCES patient_messages(id) ON DELETE CASCADE,
      sender_name TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'sent', 'failed', 'cancelled')),
      attempts INTEGER NOT NULL DEFAULT 0,
      retry_minute INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      sent_at TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS mail_queue_due ON mail_queue (state, retry_minute);
  `);
}

export function fileWriter(db) {
  const insert = db.prepare('INSERT INTO message_files (id, message_id, name, mime_type, size_bytes, content) VALUES (?, ?, ?, ?, ?, ?)');
  return (messageId, files) => {
    for (const { name, mimeType, content } of files) insert.run(randomUUID(), messageId, name, mimeType, content.length, content);
  };
}

/** Nome senza percorsi né caratteri di controllo; l'estensione resta anche se il nome viene accorciato. */
export function fileName(value) {
  const name = String(value ?? '').replace(/[\p{Cc}\p{Bidi_Control}]/gu, '').split(/[\\/]/).at(-1).trim().toWellFormed();
  if (name.length <= 180) return name;
  const extension = /\.[^.]{1,10}$/.exec(name)?.[0] ?? '';
  return name.slice(0, 180 - extension.length) + extension;
}

/** Tipo dichiarato solo se è tra quelli ammessi nei documenti e il contenuto corrisponde; altrimenti file generico. */
export function fileType(name, content) {
  const mimeType = mimeTypeOf(name);
  if (!mimeType) return unknownType;
  try {
    checkContent(mimeType, content);
    return mimeType;
  } catch {
    return unknownType;
  }
}

export function decodeBase64(value) {
  if (typeof value !== 'string' || !value) return null;
  const content = Buffer.from(value, 'base64');
  return content.length && content.toString('base64') === value ? content : null;
}

/**
 * Allegati di un'e-mail in arrivo: un allegato non leggibile o fuori dai limiti non blocca il messaggio, che lo riporta
 * per nome tra quelli non conservati.
 */
export function receivedFiles(value) {
  const files = [];
  const skipped = [];
  let bytes = 0;
  for (const item of Array.isArray(value) ? value : []) {
    const name = fileName(item?.name) || 'allegato';
    const content = files.length < mailLimits.files ? decodeBase64(item?.contentBase64) : null;
    if (!content || bytes + content.length > mailLimits.bytes) {
      if (skipped.length < 20) skipped.push(name);
      continue;
    }
    bytes += content.length;
    files.push({ name, mimeType: fileType(name, content), content });
  }
  return { files, skipped };
}
