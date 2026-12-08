import { createHash, randomUUID } from 'node:crypto';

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

export const documentFolders = ['radiografie', 'foto', 'consensi', 'referti', 'amministrativi', 'altro'];

// Modelli dimostrativi di consenso. Il testo firmato viene salvato integralmente con la sua impronta SHA-256.
export const consentTemplates = new Map([
  ['trattamento', {
    title: 'Consenso informato al trattamento odontoiatrico',
    body: 'Io sottoscritto/a {firmatario}, per il paziente {paziente}, dichiaro di aver ricevuto informazioni chiare sul piano di cura proposto, '
      + 'sulle alternative, sui rischi prevedibili e sui costi stimati, e di aver potuto porre domande. Acconsento al trattamento. '
      + 'Posso revocare il consenso in qualsiasi momento prima dell’esecuzione. Data: {data}.',
  }],
  ['privacy', {
    title: 'Informativa sul trattamento dei dati personali',
    body: 'Io sottoscritto/a {firmatario}, per il paziente {paziente}, dichiaro di aver letto l’informativa sul trattamento dei dati personali e sanitari '
      + 'per finalità di cura, amministrative e di conservazione obbligatoria della documentazione clinica. Data: {data}.',
  }],
  ['radiografie', {
    title: 'Consenso all’esecuzione di esami radiografici',
    body: 'Io sottoscritto/a {firmatario}, per il paziente {paziente}, acconsento all’esecuzione degli esami radiografici indicati dal clinico. '
      + 'Dichiaro di aver segnalato un’eventuale gravidanza. Data: {data}.',
  }],
]);

function readFolder(value) {
  if (!documentFolders.includes(value)) throw new TypeError('Scegli una cartella valida per l’allegato.');
  return value;
}

function readDescription(value) {
  if (typeof value !== 'string' || value.trim().length > 500 || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(value)) {
    throw new TypeError('Inserisci una descrizione di massimo 500 caratteri.');
  }
  return value.trim();
}

function readSigner(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 120 || /[\p{Cc}<>]/u.test(value)) {
    throw new TypeError('Inserisci il nome di chi firma, massimo 120 caratteri.');
  }
  return value.trim();
}

function readName(originalName, format) {
  const raw = typeof originalName === 'string' ? originalName : '';
  const name = raw.trim();
  if (name.length > 160 || !raw.isWellFormed() || /[\p{Cc}\p{Bidi_Control}<>:"/\\|?*]/u.test(raw)
    || !format.extension.test(name) || name.lastIndexOf('.') === 0) {
    throw new TypeError('Inserisci un nome file di massimo 160 caratteri con l’estensione corretta.');
  }
  return name;
}

function readDocumentInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new TypeError('Inserisci i dati dell’allegato.');
  }
  const { category, mimeType, contentBase64 } = body;
  const format = formats.get(mimeType);
  if (!format || format.category !== category) {
    throw new TypeError('Carica un documento PDF oppure un’immagine PNG o JPEG.');
  }
  const name = readName(body.name, format);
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
  const folder = body.folder === undefined ? 'altro' : readFolder(body.folder);
  const description = body.description === undefined ? '' : readDescription(body.description);
  return { name, category, mimeType, content, folder, description };
}

export function attachDocumentStore(db, { withAppointments = false } = {}) {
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
      version INTEGER NOT NULL DEFAULT 1,
      content BLOB NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_documents_by_patient ON patient_documents (patient_id, created_at);
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = db.prepare('PRAGMA table_info(patient_documents)').all().map(column => column.name);
    if (!existing.includes('version')) {
      db.exec('ALTER TABLE patient_documents ADD COLUMN version INTEGER NOT NULL DEFAULT 1');
    }
    if (!existing.includes('folder')) db.exec("ALTER TABLE patient_documents ADD COLUMN folder TEXT NOT NULL DEFAULT 'altro'");
    if (!existing.includes('description')) db.exec("ALTER TABLE patient_documents ADD COLUMN description TEXT NOT NULL DEFAULT ''");
    if (!existing.includes('archived_at')) db.exec('ALTER TABLE patient_documents ADD COLUMN archived_at TEXT');
    db.exec(`
      CREATE TABLE IF NOT EXISTS patient_consents (
        id TEXT PRIMARY KEY NOT NULL,
        patient_id TEXT NOT NULL REFERENCES patients(id),
        template TEXT NOT NULL,
        title TEXT NOT NULL,
        text TEXT NOT NULL,
        text_sha256 TEXT NOT NULL,
        signer TEXT NOT NULL,
        signed_at TEXT NOT NULL,
        recorded_by TEXT NOT NULL,
        document_id TEXT NOT NULL REFERENCES patient_documents(id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS patient_consents_patient ON patient_consents (patient_id, signed_at);
    `);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  if (withAppointments) db.exec(`
    CREATE TABLE IF NOT EXISTS patient_document_appointments (
      document_id TEXT PRIMARY KEY NOT NULL REFERENCES patient_documents(id) ON DELETE CASCADE,
      appointment_id TEXT NOT NULL REFERENCES appointments(id) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_document_appointments_by_visit ON patient_document_appointments(appointment_id);
  `);
  const findVisit = withAppointments && db.prepare('SELECT id FROM appointments WHERE id = ? AND patient_id = ?');
  const link = withAppointments && db.prepare(`INSERT INTO patient_document_appointments (document_id, appointment_id)
    VALUES (?, ?) ON CONFLICT(document_id) DO UPDATE SET appointment_id = excluded.appointment_id`);
  const unlink = withAppointments && db.prepare('DELETE FROM patient_document_appointments WHERE document_id = ?');
  const appointmentColumn = withAppointments
    ? ', (SELECT appointment_id FROM patient_document_appointments WHERE document_id = patient_documents.id) AS appointmentId'
    : ', NULL AS appointmentId';

  const columns = 'id, name, category, mime_type AS mimeType, size_bytes AS sizeBytes, created_at AS createdAt';
  const byPatient = db.prepare(`
    SELECT ${columns} FROM patient_documents WHERE patient_id = ? AND archived_at IS NULL
    ORDER BY created_at DESC, rowid DESC
  `);
  const editableByPatient = db.prepare(`SELECT ${columns}, version ${appointmentColumn},
      folder, description, archived_at AS archivedAt
    FROM patient_documents WHERE patient_id = ? AND (archived_at IS NULL OR ?)
    ORDER BY created_at DESC, rowid DESC`);
  const editable = db.prepare(`SELECT name, version, mime_type AS mimeType, folder, description, archived_at AS archivedAt
    FROM patient_documents WHERE patient_id = ? AND id = ?`);
  const update = db.prepare(`UPDATE patient_documents SET name = ?, folder = ?, description = ?, archived_at = ?,
    version = version + 1 WHERE patient_id = ? AND id = ?`);
  const insertConsent = db.prepare(`
    INSERT INTO patient_consents (id, patient_id, template, title, text, text_sha256, signer, signed_at, recorded_by, document_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const readConsents = db.prepare(`
    SELECT id, template, title, text, text_sha256 AS textSha256, signer, signed_at AS signedAt, recorded_by AS recordedBy,
      document_id AS documentId
    FROM patient_consents WHERE patient_id = ? ORDER BY signed_at DESC, rowid DESC
  `);
  const byDocument = db.prepare(`
    SELECT ${columns}, content FROM patient_documents WHERE patient_id = ? AND id = ?
  `);
  const usage = db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(SUM(size_bytes), 0) AS bytes
    FROM patient_documents WHERE patient_id = ?
  `);
  const insert = db.prepare(`
    INSERT INTO patient_documents (id, patient_id, name, category, mime_type, size_bytes, created_at, content, folder, description)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  function list(patientId, { editable = false, includeArchived = false } = {}) {
    if (!editable) return byPatient.all(patientId).map(row => ({ ...row }));
    return editableByPatient.all(patientId, includeArchived ? 1 : 0).map(({ archivedAt, ...row }) =>
      ({ ...row, ...(archivedAt !== null && { archivedAt }) }));
  }

  function add(patientId, body) {
    const { name, category, mimeType, content, folder, description } = readDocumentInput(body);
    return store(patientId, { name, category, mimeType, content, folder, description });
  }

  function store(patientId, { name, category, mimeType, content, folder, description }, beforeCommit) {
    const metadata = {
      id: randomUUID(), name, category, mimeType, sizeBytes: content.length, createdAt: new Date().toISOString(),
    };

    db.exec('BEGIN IMMEDIATE');
    try {
      const { count, bytes } = usage.get(patientId);
      if (count >= maxPatientDocuments || bytes + metadata.sizeBytes > maxPatientBytes) {
        throw new TypeError('Hai raggiunto il limite per paziente di 50 allegati o 25 MiB complessivi.');
      }
      insert.run(metadata.id, patientId, name, category, mimeType, metadata.sizeBytes, metadata.createdAt, content, folder, description);
      beforeCommit?.(metadata);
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

  function edit(patientId, documentId, body) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const current = editable.get(patientId, documentId);
      if (!current || current.version !== body.version) {
        db.exec('COMMIT');
        return current ? 'stale' : 'missing';
      }
      const name = Object.hasOwn(body, 'name') ? readName(body.name, formats.get(current.mimeType)) : current.name;
      const folder = Object.hasOwn(body, 'folder') ? readFolder(body.folder) : current.folder;
      const description = Object.hasOwn(body, 'description') ? readDescription(body.description) : current.description;
      if (Object.hasOwn(body, 'archived') && typeof body.archived !== 'boolean') throw new TypeError('Indica se archiviare l’allegato.');
      const archivedAt = Object.hasOwn(body, 'archived')
        ? (body.archived ? current.archivedAt ?? new Date().toISOString() : null)
        : current.archivedAt;
      if (Object.hasOwn(body, 'appointmentId')) {
        const { appointmentId } = body;
        if (!withAppointments || (appointmentId !== null
          && (typeof appointmentId !== 'string' || !findVisit.get(appointmentId, patientId)))) {
          throw new TypeError('Seleziona un appuntamento dello stesso paziente.');
        }
        if (appointmentId === null) unlink.run(documentId);
        else link.run(documentId, appointmentId);
      }
      update.run(name, folder, description, archivedAt, patientId, documentId);
      db.exec('COMMIT');
      return 'updated';
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function templates() {
    return [...consentTemplates].map(([id, { title }]) => ({ id, title }));
  }

  // Registra un consenso firmato: la firma PNG diventa un allegato nella cartella «consensi».
  function sign(patientId, body, { patientName, actor = 'Demo locale' }) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Inserisci i dati del consenso.');
    const template = consentTemplates.get(body.template);
    if (!template) throw new TypeError('Scegli un modello di consenso valido.');
    const signer = readSigner(body.signer);
    const signedAt = new Date().toISOString();
    const text = template.body.replaceAll('{firmatario}', signer).replaceAll('{paziente}', patientName)
      .replaceAll('{data}', signedAt.slice(0, 10));
    const signature = readDocumentInput({
      name: 'Firma.png', category: 'image', mimeType: 'image/png', contentBase64: body.signatureBase64, folder: 'consensi',
    });
    if (signature.content.length < 100) throw new TypeError('Aggiungi la firma prima di salvare il consenso.');
    const consent = {
      id: randomUUID(), template: body.template, title: template.title, text,
      textSha256: createHash('sha256').update(text, 'utf8').digest('hex'), signer, signedAt, recordedBy: actor,
    };
    const name = (template.title.slice(0, 120) + ' ' + signedAt.slice(0, 10) + '.png').replace(/[’'<>:"/\\|?*]/g, ' ');
    store(patientId, { ...signature, name, description: 'Firma di ' + signer + ' · SHA-256 ' + consent.textSha256.slice(0, 16) }, metadata => {
      consent.documentId = metadata.id;
      insertConsent.run(consent.id, patientId, consent.template, consent.title, text, consent.textSha256, signer, signedAt,
        actor, metadata.id);
    });
    return consent;
  }

  function consents(patientId) {
    return readConsents.all(patientId).map(row => ({ ...row }));
  }

  return { list, add, get, edit, templates, sign, consents };
}
