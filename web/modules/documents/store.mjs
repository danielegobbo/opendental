import { randomUUID } from 'node:crypto';

const bytesPerMiB = 1024 ** 2;
const maxFileBytes = 5 * bytesPerMiB;
const maxEncodedLength = Math.ceil(maxFileBytes / 3) * 4;
const maxPatientBytes = 25 * bytesPerMiB;
const maxPatientDocuments = 50;

const formats = new Map([
  ['application/pdf', { category: 'document', extension: /\.pdf$/i, signature: Buffer.from('%PDF-') }],
  ['image/png', { category: 'image', extension: /\.png$/i, signature: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }],
  ['image/jpeg', { category: 'image', extension: /\.jpe?g$/i, signature: Buffer.from([0xff, 0xd8, 0xff]) }],
]);

function readDocumentInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new TypeError('Inserisci i dati dell’allegato.');
  }
  const { category, mimeType, contentBase64 } = body;
  const format = formats.get(mimeType);
  if (!format || format.category !== category) {
    throw new TypeError('Carica un documento PDF oppure un’immagine PNG o JPEG.');
  }
  const originalName = typeof body.name === 'string' ? body.name : '';
  const name = originalName.trim();
  if (name.length > 160 || !originalName.isWellFormed() || /[\p{Cc}\p{Bidi_Control}<>:"/\\|?*]/u.test(originalName)
    || !format.extension.test(name) || name.lastIndexOf('.') === 0) {
    throw new TypeError('Inserisci un nome file di massimo 160 caratteri con l’estensione corretta.');
  }
  if (typeof contentBase64 !== 'string' || !contentBase64 || contentBase64.length % 4 !== 0) {
    throw new TypeError('La codifica Base64 dell’allegato non è valida.');
  }
  if (contentBase64.length > maxEncodedLength) {
    throw new TypeError('L’allegato supera la dimensione massima di 5 MiB.');
  }
  const content = Buffer.from(contentBase64, 'base64');
  if (content.toString('base64') !== contentBase64) {
    throw new TypeError('La codifica Base64 dell’allegato non è valida.');
  }
  if (content.length > maxFileBytes) {
    throw new TypeError('L’allegato supera la dimensione massima di 5 MiB.');
  }
  if (!content.subarray(0, format.signature.length).equals(format.signature)) {
    throw new TypeError('Il contenuto dell’allegato non corrisponde al formato selezionato.');
  }
  return { name, category, mimeType, content };
}

export function attachDocumentStore(db) {
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS patient_documents (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      name TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('document', 'image')),
      mime_type TEXT NOT NULL CHECK (mime_type IN ('application/pdf', 'image/png', 'image/jpeg')),
      size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880 AND size_bytes = length(content)),
      created_at TEXT NOT NULL,
      content BLOB NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_documents_by_patient ON patient_documents (patient_id, created_at);
  `);

  const columns = 'id, name, category, mime_type AS mimeType, size_bytes AS sizeBytes, created_at AS createdAt';
  const byPatient = db.prepare(`
    SELECT ${columns} FROM patient_documents WHERE patient_id = ?
    ORDER BY created_at DESC, rowid DESC
  `);
  const byDocument = db.prepare(`
    SELECT ${columns}, content FROM patient_documents WHERE patient_id = ? AND id = ?
  `);
  const usage = db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(SUM(size_bytes), 0) AS bytes
    FROM patient_documents WHERE patient_id = ?
  `);
  const insert = db.prepare(`
    INSERT INTO patient_documents (id, patient_id, name, category, mime_type, size_bytes, created_at, content)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  function list(patientId) {
    return byPatient.all(patientId).map(row => ({ ...row }));
  }

  function add(patientId, body) {
    const { name, category, mimeType, content } = readDocumentInput(body);
    const metadata = {
      id: randomUUID(), name, category, mimeType, sizeBytes: content.length, createdAt: new Date().toISOString(),
    };

    db.exec('BEGIN IMMEDIATE');
    try {
      const { count, bytes } = usage.get(patientId);
      if (count >= maxPatientDocuments || bytes + metadata.sizeBytes > maxPatientBytes) {
        throw new TypeError('Hai raggiunto il limite per paziente di 50 allegati o 25 MiB complessivi.');
      }
      insert.run(metadata.id, patientId, name, category, mimeType, metadata.sizeBytes, metadata.createdAt, content);
      db.exec('COMMIT');
      return metadata;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function get(patientId, documentId) {
    const row = byDocument.get(patientId, documentId);
    if (!row) return null;
    const { content, ...metadata } = row;
    return { metadata, content };
  }

  return { list, add, get };
}
