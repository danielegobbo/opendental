import { randomUUID } from 'node:crypto';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function readSeries({ title, documentIds }) {
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 120 || !title.isWellFormed()
    || /[\p{Cc}\p{Bidi_Control}]/u.test(title)) {
    throw new TypeError('Inserisci un titolo di massimo 120 caratteri per la serie.');
  }
  if (!Array.isArray(documentIds) || documentIds.length < 2 || documentIds.length > 12
    || documentIds.some(id => typeof id !== 'string' || !uuid.test(id)) || new Set(documentIds).size !== documentIds.length) {
    throw new TypeError('Seleziona da 2 a 12 immagini distinte per la serie.');
  }
  return { title: title.trim(), documentIds };
}

export function attachDocumentSeries(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS patient_image_series (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      title TEXT NOT NULL,
      version INTEGER NOT NULL CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_image_series_patient ON patient_image_series (patient_id);
    CREATE TABLE IF NOT EXISTS patient_image_series_members (
      series_id TEXT NOT NULL REFERENCES patient_image_series(id) ON DELETE CASCADE,
      position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 12),
      document_id TEXT NOT NULL REFERENCES patient_documents(id),
      PRIMARY KEY (series_id, position),
      UNIQUE (series_id, document_id)
    ) STRICT;
  `);
  const rows = db.prepare(`
    SELECT s.id, s.title, s.version, m.position, d.id AS documentId, d.name AS documentName, d.archived_at AS archivedAt
    FROM patient_image_series s INNER JOIN patient_image_series_members m ON m.series_id = s.id
      INNER JOIN patient_documents d ON d.id = m.document_id AND d.patient_id = s.patient_id
    WHERE s.patient_id = ? ORDER BY s.title COLLATE NOCASE, s.id, m.position
  `);
  const byId = db.prepare('SELECT version FROM patient_image_series WHERE patient_id = ? AND id = ?');
  const findImage = db.prepare(`SELECT id, archived_at AS archivedAt FROM patient_documents
    WHERE patient_id = ? AND id = ? AND category = 'image'`);
  const wasMember = db.prepare('SELECT 1 FROM patient_image_series_members WHERE series_id = ? AND document_id = ?');
  const insertSeries = db.prepare('INSERT INTO patient_image_series (id, patient_id, title, version) VALUES (?, ?, ?, 1)');
  const updateSeries = db.prepare(`UPDATE patient_image_series SET title = ?, version = version + 1 WHERE patient_id = ? AND id = ?`);
  const clearMembers = db.prepare('DELETE FROM patient_image_series_members WHERE series_id = ?');
  const addMember = db.prepare('INSERT INTO patient_image_series_members (series_id, position, document_id) VALUES (?, ?, ?)');

  function list(patientId) {
    const series = new Map();
    for (const { id, title, version, position, documentId, documentName, archivedAt } of rows.all(patientId)) {
      if (!series.has(id)) series.set(id, { id, title, version, images: [] });
      series.get(id).images.push({ id: documentId, name: documentName, position, ...(archivedAt && { archivedAt }) });
    }
    return [...series.values()];
  }

  function save(patientId, seriesId, body) {
    const { title, documentIds } = readSeries(body);
    const id = seriesId ?? randomUUID();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (seriesId) {
        const current = byId.get(patientId, id);
        if (!current || current.version !== body.version) {
          db.exec('COMMIT');
          return current ? 'stale' : 'missing';
        }
      }
      for (const documentId of documentIds) {
        const image = findImage.get(patientId, documentId);
        if (!image || (image.archivedAt && !wasMember.get(id, documentId))) {
          throw new TypeError('Scegli immagini attive dello stesso paziente.');
        }
      }
      if (seriesId) {
        updateSeries.run(title, patientId, id);
        clearMembers.run(id);
      } else {
        insertSeries.run(id, patientId, title);
      }
      documentIds.forEach((documentId, index) => addMember.run(id, index + 1, documentId));
      db.exec('COMMIT');
      return 'saved';
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return { list, save };
}
