import { studioClock } from '../studio/clock.mjs';
import { translate } from '../agenda/public/i18n.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { attachDocumentTemplates, fillDocumentFields } from './templates.mjs';
import { letterTemplates } from './letters.mjs';
import { dicomPreview } from './dicom.mjs';
import { readAnnotations, readScale } from './annotations.mjs';
import { attachImageViews, readImageView } from './image-views.mjs';
import { tiffPreview } from './tiff.mjs';

const bytesPerMiB = 1024 ** 2;
export const maxFileBytes = 20 * bytesPerMiB;
const maxEncodedLength = Math.ceil(maxFileBytes / 3) * 4;
const patientLimits = { documents: 500, bytes: 500 * bytesPerMiB };
const documentBatchBytes = 40 * bytesPerMiB;
const maxBatchDocuments = 10;
// Corpo JSON più grande ammesso: un'acquisizione completa in Base64 con i suoi dati.
export const maxUploadBytes = Math.ceil(documentBatchBytes / 3) * 4 + bytesPerMiB;
const toothPattern = /^(?:[1-4][1-8]|[5-8][1-5])$/;
export const documentKinds = ['document', 'radiograph', 'photo', 'file'];

const startsWith = (...bytes) => content => content.subarray(0, bytes.length).equals(Buffer.from(bytes));
// Word ed Excel attuali sono archivi ZIP: i nomi delle parti interne restano leggibili. I file con macro non si accettano.
const isPackage = part => content => startsWith(0x50, 0x4b, 0x03, 0x04)(content) && content.includes('[Content_Types].xml') && content.includes(part)
  && !content.includes('vbaProject.bin');
const isOldOffice = startsWith(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
const office = 'application/vnd.openxmlformats-officedocument.';
const formats = new Map([
  ['application/pdf', { category: 'document', extension: /\.pdf$/i, matches: startsWith(...Buffer.from('%PDF-')) }],
  ['image/png', { category: 'image', extension: /\.png$/i, matches: startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) }],
  ['image/jpeg', { category: 'image', extension: /\.jpe?g$/i, matches: startsWith(0xff, 0xd8, 0xff) }],
  ['image/webp', { category: 'image', extension: /\.webp$/i,
    matches: content => content.toString('latin1', 0, 4) === 'RIFF' && content.toString('latin1', 8, 12) === 'WEBP' }],
  ['image/tiff', { category: 'image', extension: /\.tiff?$/i, preview: tiffPreview,
    matches: content => ['II*\0', 'MM\0*'].includes(content.toString('latin1', 0, 4)) }],
  ['application/dicom', { category: 'image', extension: /\.(?:dcm|dicom)$/i, preview: dicomPreview }],
  [office + 'wordprocessingml.document', { category: 'document', file: true, extension: /\.docx$/i, matches: isPackage('word/') }],
  [office + 'spreadsheetml.sheet', { category: 'document', file: true, extension: /\.xlsx$/i, matches: isPackage('xl/') }],
  ['application/msword', { category: 'document', file: true, extension: /\.doc$/i, matches: isOldOffice }],
  ['application/vnd.ms-excel', { category: 'document', file: true, extension: /\.xls$/i, matches: isOldOffice }],
]);
const unknownFormat = 'Carica un PDF, un’immagine PNG, JPEG, WebP, TIFF o DICOM oppure un file Word o Excel.';
const tooLarge = 'L’allegato supera la dimensione massima di 20 MiB.';
// Un TIFF che non si può mostrare resta tra i documenti, solo da scaricare.
const categoryOf = (mimeType, preview) => mimeType === 'image/tiff' && !preview ? 'document' : formats.get(mimeType).category;
// Tipo iniziale, come all'importazione del desktop; poi si cambia da «Modifica».
function defaultKind(mimeType, category, folder) {
  if (formats.get(mimeType).file || (mimeType === 'image/tiff' && category === 'document')) return 'file';
  if (category === 'document' || folder === 'consensi') return 'document';
  return folder === 'radiografie' ? 'radiograph' : 'photo';
}

export const documentFolders = ['radiografie', 'foto', 'consensi', 'referti', 'amministrativi', 'altro'];

// Modelli dimostrativi di consenso, in italiano come chiave delle traduzioni. Il testo firmato viene salvato integralmente con la sua impronta SHA-256.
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

// Cartelle dalle Definizioni dello studio (voci attive); senza Definizioni valgono le cartelle storiche.
// La cartella già assegnata resta valida anche se nel frattempo è stata disattivata.
function readFolder(value, isFolder = folder => documentFolders.includes(folder), current) {
  if (typeof value !== 'string' || (value !== current && !isFolder(value))) throw new TypeError('Scegli una cartella valida per l’allegato.');
  return value;
}

function readDescription(value) {
  if (typeof value !== 'string' || value.trim().length > 500 || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(value)) {
    throw new TypeError('Inserisci una descrizione di massimo 500 caratteri.');
  }
  return value.trim();
}

function readAcquiredOn(value, today) {
  if (value === '') return value;
  const validFormat = typeof value === 'string' && /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value);
  const timestamp = validFormat ? Date.parse(value + 'T00:00:00Z') : NaN;
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== value
    || value > today) {
    throw new TypeError('Inserisci una data di acquisizione valida e non futura.');
  }
  return value;
}

function readTeeth(value) {
  if (!Array.isArray(value) || value.length > 52 || value.some(tooth => typeof tooth !== 'string' || !toothPattern.test(tooth))
    || new Set(value).size !== value.length) {
    throw new TypeError('Inserisci denti FDI validi e senza duplicati.');
  }
  return [...value].sort();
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

// Formato e dimensione del contenuto: stessa verifica per caricamenti, dispositivi DICOM e cartella dello scanner.
export function checkContent(mimeType, content) {
  const format = formats.get(mimeType);
  if (!format) throw new TypeError(unknownFormat);
  if (content.length > maxFileBytes) throw new TypeError(tooLarge);
  if (format.matches && !format.matches(content)) {
    throw new TypeError('Il contenuto dell’allegato non corrisponde al formato selezionato.');
  }
  let preview = format.preview?.(content) ?? null;
  if (preview && preview.length > maxFileBytes) {
    if (mimeType !== 'image/tiff') throw new TypeError('L’anteprima DICOM supera il limite di 20 MiB.');
    preview = null;
  }
  return { category: categoryOf(mimeType, preview), preview };
}

// Formato dell'anteprima di un file DICOM o TIFF: PNG, oppure JPEG se il fotogramma è già in quel formato.
export const previewType = content => content[0] === 0xff ? { mimeType: 'image/jpeg', extension: '.jpg' } : { mimeType: 'image/png', extension: '.png' };

// Formato dall'estensione del nome, per i file che arrivano senza tipo dichiarato.
export function mimeTypeOf(name) {
  return [...formats].find(([, format]) => format.extension.test(name))?.[0] ?? null;
}

// Dallo scanner arrivano solo immagini e PDF.
export function scannedType(name) {
  const mimeType = mimeTypeOf(name);
  return mimeType && !formats.get(mimeType).file ? mimeType : null;
}

function readTime(value) {
  if (value !== '' && !(typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value))) throw new TypeError('Inserisci un’ora valida.');
  return value;
}

function readKind(value) {
  if (!documentKinds.includes(value)) throw new TypeError('Scegli un tipo valido per l’allegato.');
  return value;
}

function readNote(value) {
  if (typeof value !== 'string' || value.trim().length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) {
    throw new TypeError('La nota può avere al massimo 2.000 caratteri.');
  }
  return value.trim();
}

/** Nome, formato e contenuto di un file inviato in Base64. */
export function readFileInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new TypeError('Inserisci i dati dell’allegato.');
  }
  const { category, mimeType, contentBase64 } = body;
  const format = formats.get(mimeType);
  if (!format || format.category !== category) throw new TypeError(unknownFormat);
  const name = readName(body.name, format);
  if (typeof contentBase64 !== 'string' || !contentBase64 || contentBase64.length % 4 !== 0) {
    throw new TypeError('La codifica Base64 dell’allegato non è valida.');
  }
  if (contentBase64.length > maxEncodedLength) {
    throw new TypeError(tooLarge);
  }
  const content = Buffer.from(contentBase64, 'base64');
  if (content.toString('base64') !== contentBase64) {
    throw new TypeError('La codifica Base64 dell’allegato non è valida.');
  }
  return { name, mimeType, content, ...checkContent(mimeType, content) };
}

function readDocumentInput(body, { today, isFolder, readProvider }) {
  const file = readFileInput(body);
  const folder = body.folder === undefined ? 'altro' : readFolder(body.folder, isFolder);
  return {
    ...file, folder,
    description: body.description === undefined ? '' : readDescription(body.description),
    acquiredOn: body.acquiredOn === undefined ? '' : readAcquiredOn(body.acquiredOn, today),
    acquiredTime: body.acquiredTime === undefined ? '' : readTime(body.acquiredTime),
    providerId: readProvider(body.providerId ?? null),
    kind: body.kind === undefined ? defaultKind(file.mimeType, file.category, folder) : readKind(body.kind),
    teeth: body.teeth === undefined ? [] : readTeeth(body.teeth),
  };
}

// Il contenuto sta in fondo alla riga: SQLite legge gli altri dati senza scorrere le pagine del file.
// I limiti di dimensione e i formati si controllano nel codice, così cambiarli non richiede di ricostruire la tabella.
const documentTable = name => `CREATE TABLE ${name} (
  id TEXT PRIMARY KEY NOT NULL,
  patient_id TEXT NOT NULL REFERENCES patients(id),
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('document', 'image')),
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes = length(content)),
  original_size INTEGER,
  original_type TEXT,
  created_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  folder TEXT NOT NULL DEFAULT 'altro',
  kind TEXT NOT NULL DEFAULT 'document' CHECK (kind IN ('document', 'radiograph', 'photo', 'file')),
  description TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  archived_at TEXT,
  acquired_on TEXT NOT NULL DEFAULT '',
  acquired_time TEXT NOT NULL DEFAULT '',
  provider_id TEXT,
  teeth TEXT NOT NULL DEFAULT '[]',
  annotations TEXT NOT NULL DEFAULT '[]',
  scale TEXT,
  content BLOB NOT NULL
) STRICT`;
// Originale dei file mostrati con un'anteprima (DICOM e TIFF).
const originalTable = name => `CREATE TABLE ${name} (
  document_id TEXT PRIMARY KEY NOT NULL REFERENCES patient_documents(id) ON DELETE CASCADE,
  content BLOB NOT NULL CHECK (length(content) > 0)
) STRICT`;

const tableColumns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name);

// Gli archivi precedenti hanno i vecchi limiti nei vincoli: le due tabelle si ricostruiscono una volta, con le stesse righe.
function migrateDocuments(db) {
  const migrated = () => {
    const columns = tableColumns(db, 'patient_documents');
    return !columns.length || columns.includes('kind');
  };
  if (migrated()) return;
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!migrated()) {
        const existing = tableColumns(db, 'patient_documents');
        const originals = tableColumns(db, 'patient_document_dicom').length > 0;
        const kept = ['id', 'patient_id', 'name', 'category', 'mime_type', 'size_bytes', 'created_at', 'version', 'folder', 'description', 'archived_at',
          'acquired_on', 'teeth', 'annotations', 'scale', 'content'].filter(name => existing.includes(name));
        const size = originals ? '(SELECT length(content) FROM patient_document_dicom WHERE document_id = patient_documents.id)' : 'NULL';
        const kind = existing.includes('folder') ? `CASE WHEN category = 'document' OR folder = 'consensi' THEN 'document'
          WHEN folder = 'radiografie' THEN 'radiograph' ELSE 'photo' END` : "CASE category WHEN 'image' THEN 'photo' ELSE 'document' END";
        db.exec(documentTable('patient_documents_next'));
        db.exec(`INSERT INTO patient_documents_next (rowid, ${kept.join(', ')}, original_size, original_type, kind)
          SELECT rowid, ${kept.join(', ')}, ${size}, CASE WHEN ${size} IS NOT NULL THEN 'application/dicom' END, ${kind} FROM patient_documents`);
        if (originals) {
          db.exec(originalTable('patient_document_dicom_next'));
          db.exec('INSERT INTO patient_document_dicom_next SELECT document_id, content FROM patient_document_dicom');
          db.exec('DROP TABLE patient_document_dicom');
        }
        db.exec('DROP TABLE patient_documents');
        db.exec('ALTER TABLE patient_documents_next RENAME TO patient_documents');
        if (originals) db.exec('ALTER TABLE patient_document_dicom_next RENAME TO patient_document_dicom');
        if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Documenti: chiavi esterne non valide dopo la migrazione.');
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

export function attachDocumentStore(db, { withAppointments = false, providers = () => [], limits = patientLimits } = {}) {
  const clock = studioClock(db);
  let folderQuery;
  const isFolder = folder => {
    folderQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_definitions'").get()
      ? db.prepare("SELECT 1 FROM studio_definitions WHERE category = 'document-folder' AND id = ? AND active = 1") : false;
    return folderQuery ? Boolean(folderQuery.get(folder)) : documentFolders.includes(folder);
  };
  const readProvider = (value, current = null) => {
    if (value !== null && value !== current && !providers().some(item => item.id === value)) throw new TypeError('Scegli un operatore valido.');
    return value;
  };
  const inputContext = () => ({ today: clock.today(), isFolder, readProvider });
  db.exec('PRAGMA foreign_keys = ON');
  migrateDocuments(db);
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!tableColumns(db, 'patient_documents').length) db.exec(documentTable('patient_documents'));
    if (!tableColumns(db, 'patient_document_dicom').length) db.exec(originalTable('patient_document_dicom'));
    db.exec(`
      CREATE INDEX IF NOT EXISTS patient_documents_by_patient ON patient_documents (patient_id, created_at);
      CREATE TABLE IF NOT EXISTS patient_document_signatures (
        document_id TEXT PRIMARY KEY NOT NULL REFERENCES patient_documents(id) ON DELETE CASCADE,
        signer TEXT NOT NULL,
        signed_at TEXT NOT NULL,
        recorded_by TEXT NOT NULL,
        note TEXT NOT NULL,
        digest TEXT NOT NULL,
        image BLOB NOT NULL
      ) STRICT;
    `);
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
    // Consenso generato da un piano di cura: il testo firmato riporta le prestazioni del piano.
    if (!db.prepare('PRAGMA table_info(patient_consents)').all().some(column => column.name === 'plan_id')) {
      db.exec('ALTER TABLE patient_consents ADD COLUMN plan_id TEXT');
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const views = attachImageViews(db);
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

  const columns = `id, name, category, COALESCE(original_type, mime_type) AS mimeType,
    COALESCE(original_size, size_bytes) AS sizeBytes, created_at AS createdAt`;
  const byPatient = db.prepare(`
    SELECT ${columns} FROM patient_documents WHERE patient_id = ? AND archived_at IS NULL
    ORDER BY created_at DESC, rowid DESC
  `);
  const editableByPatient = db.prepare(`SELECT ${columns}, version ${appointmentColumn},
      folder, kind, description, note, archived_at AS archivedAt, acquired_on AS acquiredOn, acquired_time AS acquiredTime, provider_id AS providerId, teeth,
      (SELECT CASE WHEN note = patient_documents.note THEN 'valid' ELSE 'changed' END FROM patient_document_signatures WHERE document_id = patient_documents.id) AS signature,
      (SELECT data FROM patient_document_views WHERE document_id = patient_documents.id) AS view
    FROM patient_documents WHERE patient_id = ? AND (archived_at IS NULL OR ?)
    ORDER BY created_at DESC, rowid DESC`);
  const editable = db.prepare(`SELECT name, version, COALESCE(original_type, mime_type) AS mimeType, folder, kind, description, note, archived_at AS archivedAt,
      acquired_on AS acquiredOn, acquired_time AS acquiredTime, provider_id AS providerId, teeth, size_bytes + COALESCE(original_size, 0) AS sizeBytes
    FROM patient_documents WHERE patient_id = ? AND id = ?`);
  const update = db.prepare(`UPDATE patient_documents SET name = ?, folder = ?, description = ?, archived_at = ?,
    acquired_on = ?, acquired_time = ?, provider_id = ?, kind = ?, teeth = ?, version = version + 1 WHERE patient_id = ? AND id = ?`);
  const insertConsent = db.prepare(`
    INSERT INTO patient_consents (id, patient_id, template, title, text, text_sha256, signer, signed_at, recorded_by, document_id, plan_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const readConsents = db.prepare(`
    SELECT id, template, title, text, text_sha256 AS textSha256, signer, signed_at AS signedAt, recorded_by AS recordedBy,
      document_id AS documentId, plan_id AS planId
    FROM patient_consents WHERE patient_id = ? ORDER BY signed_at DESC, rowid DESC
  `);
  const byDocument = db.prepare(`
    SELECT ${columns}, content,
      (SELECT content FROM patient_document_dicom WHERE document_id = patient_documents.id) AS original
    FROM patient_documents WHERE patient_id = ? AND id = ?
  `);
  const annotationsFor = db.prepare(`SELECT version, category, annotations, scale FROM patient_documents WHERE patient_id = ? AND id = ?`);
  const touchImage = db.prepare(`UPDATE patient_documents SET version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ? AND category = 'image' RETURNING version`);
  const updateAnnotations = db.prepare(`UPDATE patient_documents SET annotations = ?, scale = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ? AND category = 'image' RETURNING version`);
  // Quota sui documenti attivi: archiviare libera spazio, perché i documenti non si eliminano.
  const usage = db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(SUM(size_bytes + COALESCE(original_size, 0)), 0) AS bytes
    FROM patient_documents WHERE patient_id = ? AND archived_at IS NULL
  `);
  const insert = db.prepare(`
    INSERT INTO patient_documents (id, patient_id, name, category, mime_type, size_bytes, created_at, content, folder, description,
      acquired_on, acquired_time, provider_id, kind, teeth, original_type, original_size)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const signatureRow = db.prepare('SELECT signer, signed_at AS signedAt, recorded_by AS recordedBy, note, digest, image FROM patient_document_signatures WHERE document_id = ?');
  const saveSignature = db.prepare(`INSERT INTO patient_document_signatures (document_id, signer, signed_at, recorded_by, note, digest, image)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(document_id) DO UPDATE SET signer = excluded.signer, signed_at = excluded.signed_at,
      recorded_by = excluded.recorded_by, note = excluded.note, digest = excluded.digest, image = excluded.image`);
  const removeSignature = db.prepare('DELETE FROM patient_document_signatures WHERE document_id = ?');
  const updateNote = db.prepare('UPDATE patient_documents SET note = ?, version = version + 1 WHERE patient_id = ? AND id = ? AND version = ? RETURNING version');
  const isConsent = db.prepare('SELECT 1 FROM patient_consents WHERE document_id = ? LIMIT 1');
  const insertDicom = db.prepare('INSERT INTO patient_document_dicom (document_id, content) VALUES (?, ?)');

  function list(patientId, { editable = false, includeArchived = false } = {}) {
    if (!editable) return byPatient.all(patientId).map(row => ({ ...row }));
    return editableByPatient.all(patientId, includeArchived ? 1 : 0).map(({ archivedAt, acquiredOn, acquiredTime, providerId, note, signature, teeth, view, ...row }) =>
      ({ ...row, ...(archivedAt !== null && { archivedAt }), ...(acquiredOn && { acquiredOn }), ...(acquiredTime && { acquiredTime }),
        ...(providerId && { providerId }), ...(note && { note }), ...(signature && { signature }),
        ...(teeth !== '[]' && { teeth: JSON.parse(teeth) }), ...(view !== null && { view: JSON.parse(view) }) }));
  }

  function add(patientId, body) {
    return store(patientId, [readDocumentInput(body, inputContext())])[0];
  }

  function addBatch(patientId, files) {
    if (!Array.isArray(files) || files.length < 1 || files.length > maxBatchDocuments) {
      throw new TypeError('Seleziona da 1 a 10 allegati per acquisizione.');
    }
    const context = inputContext();
    const entries = [];
    let bytes = 0;
    for (const file of files) {
      const entry = readDocumentInput(file, context);
      bytes += entry.content.length;
      if (bytes > documentBatchBytes) throw new TypeError('L’acquisizione supera il limite complessivo di 40 MiB.');
      entries.push(entry);
    }
    return store(patientId, entries);
  }

  // Allegato già verificato (coda delle immagini da abbinare), con la transazione di scrittura aperta dal chiamante.
  function addWithin(patientId, { name, mimeType, content, preview = null, folder = 'altro', description = '', acquiredOn = '', acquiredTime = '', teeth = [] }) {
    const category = categoryOf(mimeType, preview);
    return storeWithin(patientId, [{
      name: readName(name, formats.get(mimeType)), category, mimeType, content, preview, folder: readFolder(folder, isFolder),
      description: readDescription(description), acquiredOn: readAcquiredOn(acquiredOn, clock.today()), acquiredTime: readTime(acquiredTime), providerId: null,
      kind: defaultKind(mimeType, category, folder), teeth: readTeeth(teeth),
    }])[0];
  }

  function store(patientId, entries, beforeCommit) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const added = storeWithin(patientId, entries);
      beforeCommit?.(added[0]);
      db.exec('COMMIT');
      return added;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function checkQuota(patientId, added, addedBytes) {
    const { count, bytes } = usage.get(patientId);
    if (count + added > limits.documents || bytes + addedBytes > limits.bytes) {
      throw new TypeError('Hai raggiunto il limite per paziente di 500 allegati o 500 MiB complessivi.');
    }
  }

  function storeWithin(patientId, entries) {
    const totalBytes = entries.reduce((sum, entry) => sum + entry.content.length + (entry.preview?.length ?? 0), 0);
    const createdAt = new Date().toISOString();
    checkQuota(patientId, entries.length, totalBytes);
    return entries.map(({ name, category, mimeType, content, preview, folder, description, acquiredOn, acquiredTime, providerId, kind, teeth }) => {
      const metadata = { id: randomUUID(), name, category, mimeType, sizeBytes: content.length, createdAt };
      const stored = preview ?? content;
      insert.run(metadata.id, patientId, name, category, preview ? previewType(preview).mimeType : mimeType, stored.length, createdAt, stored, folder, description,
        acquiredOn, acquiredTime, providerId, kind, JSON.stringify(teeth), preview ? mimeType : null, preview ? content.length : null);
      if (preview) insertDicom.run(metadata.id, content);
      // I file DICOM portano già la finestra del dispositivo: i valori dello studio valgono per le altre radiografie.
      if (category === 'image' && kind === 'radiograph' && mimeType !== 'application/dicom') views.applyDefaults(metadata.id);
      return metadata;
    });
  }

  function get(patientId, documentId, { preview = false } = {}) {
    const row = byDocument.get(patientId, documentId);
    if (!row) return null;
    const { content, original, ...metadata } = row;
    if (original && preview) {
      const { mimeType, extension } = previewType(content);
      return { metadata: { ...metadata, mimeType, sizeBytes: content.length,
        name: metadata.name.replace(/\.[^.]+$/, extension) }, content };
    }
    return { metadata, content: original ?? content };
  }

  function getAnnotations(patientId, documentId) {
    const row = annotationsFor.get(patientId, documentId);
    if (!row) return { status: 'missing' };
    if (row.category !== 'image') return { status: 'unsupported' };
    return { status: 'ok', version: row.version, annotations: JSON.parse(row.annotations), ...(row.scale && { scale: JSON.parse(row.scale) }) };
  }

  // La scala delle misure si salva insieme ai disegni; se manca nella richiesta resta quella presente.
  function annotate(patientId, documentId, { version, annotations, scale }) {
    const entries = readAnnotations(annotations);
    const measure = scale === undefined ? undefined : readScale(scale);
    const current = getAnnotations(patientId, documentId);
    if (current.status !== 'ok') return current;
    const saved = measure === undefined ? current.scale : measure;
    const updated = updateAnnotations.get(JSON.stringify(entries), saved ? JSON.stringify(saved) : null, patientId, documentId, version);
    return updated ? { status: 'ok', version: updated.version, annotations: entries, ...(saved && { scale: saved }) } : { status: 'stale' };
  }

  // Regolazioni salvate, con le annotazioni della stessa versione.
  function getView(patientId, documentId) {
    const current = getAnnotations(patientId, documentId);
    return current.status === 'ok' ? { ...current, ...views.defaultScale(), view: views.get(documentId) } : current;
  }

  function adjust(patientId, documentId, { version, view }) {
    const value = readImageView(view);
    const work = () => {
      const updated = touchImage.get(patientId, documentId, version);
      if (updated) views.set(documentId, value);
      return updated;
    };
    const apply = () => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const updated = work();
        db.exec('COMMIT');
        return updated;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    };
    const updated = db.isTransaction ? work() : apply();
    if (updated) return { status: 'ok', version: updated.version, view: value };
    const current = getAnnotations(patientId, documentId);
    return current.status === 'ok' ? { status: 'stale' } : current;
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
      const folder = Object.hasOwn(body, 'folder') ? readFolder(body.folder, isFolder, current.folder) : current.folder;
      const description = Object.hasOwn(body, 'description') ? readDescription(body.description) : current.description;
      const acquiredOn = Object.hasOwn(body, 'acquiredOn') ? readAcquiredOn(body.acquiredOn, clock.today()) : current.acquiredOn;
      const teeth = Object.hasOwn(body, 'teeth') ? JSON.stringify(readTeeth(body.teeth)) : current.teeth;
      if (Object.hasOwn(body, 'archived') && typeof body.archived !== 'boolean') throw new TypeError('Indica se archiviare l’allegato.');
      const archivedAt = Object.hasOwn(body, 'archived')
        ? (body.archived ? current.archivedAt ?? new Date().toISOString() : null)
        : current.archivedAt;
      // Il ripristino rientra nella quota dei documenti attivi.
      if (current.archivedAt && !archivedAt) checkQuota(patientId, 1, current.sizeBytes);
      const acquiredTime = Object.hasOwn(body, 'acquiredTime') ? readTime(body.acquiredTime) : current.acquiredTime;
      const providerId = Object.hasOwn(body, 'providerId') ? readProvider(body.providerId, current.providerId) : current.providerId;
      const kind = Object.hasOwn(body, 'kind') ? readKind(body.kind) : current.kind;
      if (Object.hasOwn(body, 'appointmentId')) {
        const { appointmentId } = body;
        if (!withAppointments || (appointmentId !== null
          && (typeof appointmentId !== 'string' || !findVisit.get(appointmentId, patientId)))) {
          throw new TypeError('Seleziona un appuntamento dello stesso paziente.');
        }
        if (appointmentId === null) unlink.run(documentId);
        else link.run(documentId, appointmentId);
      }
      update.run(name, folder, description, archivedAt, acquiredOn, acquiredTime, providerId, kind, teeth, patientId, documentId);
      db.exec('COMMIT');
      return 'updated';
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  // Impronta di nota, firma e contenuto: se uno cambia la firma non è più valida.
  function signatureDigest({ patientId, id }, { signer, signedAt, note, image }) {
    const row = byDocument.get(patientId, id);
    const hash = value => createHash('sha256').update(value).digest('hex');
    return hash(JSON.stringify([id, hash(row.original ?? row.content), signer, signedAt, note, hash(image)]));
  }

  // Nota e firma del documento. La firma è valida finché nota e file restano quelli firmati.
  function getSignature(patientId, id) {
    const current = editable.get(patientId, id);
    if (!current) return null;
    const row = signatureRow.get(id);
    return { version: current.version, note: current.note, signature: row ? {
      signer: row.signer, signedAt: row.signedAt, recordedBy: row.recordedBy,
      valid: row.note === current.note && row.digest === signatureDigest({ patientId, id }, row),
    } : null };
  }

  // signature: { signer, imageBase64 } firma la nota indicata, null toglie la firma, assente la lascia com'è.
  function setSignature(patientId, id, { version, note, signature }, actor) {
    const text = readNote(note);
    let entry;
    if (signature) {
      const { content } = readFileInput({ name: 'Firma.png', category: 'image', mimeType: 'image/png', contentBase64: signature.imageBase64 });
      if (content.length < 100) throw new TypeError('Aggiungi la firma prima di salvare.');
      entry = { signer: readSigner(signature.signer), signedAt: new Date().toISOString(), note: text, image: content };
    } else if (signature !== null && signature !== undefined) throw new TypeError('Firma non valida.');
    db.exec('BEGIN IMMEDIATE');
    try {
      const updated = updateNote.get(text, patientId, id, version);
      if (updated && entry) saveSignature.run(id, entry.signer, entry.signedAt, actor, text, signatureDigest({ patientId, id }, entry), entry.image);
      if (updated && signature === null) removeSignature.run(id);
      db.exec('COMMIT');
      if (updated) return 'updated';
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return editable.get(patientId, id) ? 'stale' : 'missing';
  }

  const settings = attachDocumentTemplates(db, isFolder);
  const templates = () => [...[...consentTemplates].map(([id, { title }]) => ({ id, title })), ...settings.listActive('consent')];
  const configuredLetters = () => [...Object.entries(letterTemplates).map(([id, { title }]) => ({ id, title })), ...settings.listActive('letter')];

  // plan ({ id, text }) aggiunge al testo le prestazioni del piano di cura da cui nasce il consenso.
  function prepareConsent(body, { patientName, date, plan, language = 'it-IT' }) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Inserisci i dati del consenso.');
    const custom = settings.find(body.template, 'consent');
    const template = custom ?? consentTemplates.get(body.template);
    if (!template) throw new TypeError('Scegli un modello di consenso valido.');
    const signer = readSigner(body.signer);
    const text = fillDocumentFields(custom?.text ?? translate(language, template.body), { firmatario: signer, paziente: patientName, data: date })
      + (plan ? '\n\n' + plan.text : '');
    const textSha256 = createHash('sha256').update(text, 'utf8').digest('hex');
    return { title: custom ? custom.title : translate(language, template.title), text, textSha256, signer, ...(custom && { version: custom.version }) };
  }

  // Registra un consenso firmato: la firma PNG diventa un allegato nella cartella «consensi».
  function sign(patientId, body, { patientName, actor = 'Demo locale', plan, language = 'it-IT' }) {
    const signedAt = new Date().toISOString();
    const prepared = prepareConsent(body, { patientName, date: signedAt.slice(0, 10), plan, language });
    const { title, text, textSha256, signer, version } = prepared;
    // Con un piano il testo dipende dalle sue voci: si firma solo il testo mostrato nell'anteprima.
    if ((version !== undefined || body.textSha256 !== undefined || plan)
      && (version !== body.version || textSha256 !== body.textSha256)) {
      throw new TypeError('Il modello è cambiato. Aggiorna l’anteprima e riprova.');
    }
    const signature = readDocumentInput({
      name: 'Firma.png', category: 'image', mimeType: 'image/png', contentBase64: body.signatureBase64, folder: 'consensi',
    }, inputContext());
    if (signature.content.length < 100) throw new TypeError('Aggiungi la firma prima di salvare il consenso.');
    const consent = {
      id: randomUUID(), template: body.template, title, text, textSha256, signer, signedAt, recordedBy: actor,
      ...(plan && { planId: plan.id }),
    };
    const name = (title.slice(0, 120) + ' ' + signedAt.slice(0, 10) + '.png').replace(/[’'<>:"/\\|?*]/g, ' ');
    store(patientId, [{ ...signature, name, description: translate(language, 'Firma di {0}', signer) + ' · SHA-256 ' + consent.textSha256.slice(0, 16) }], metadata => {
      consent.documentId = metadata.id;
      insertConsent.run(consent.id, patientId, consent.template, consent.title, text, consent.textSha256, signer, signedAt,
        actor, metadata.id, plan?.id ?? null);
    });
    return consent;
  }

  function consents(patientId) {
    return readConsents.all(patientId).map(({ planId, ...row }) => ({ ...row, ...(planId !== null && { planId }) }));
  }

  const previewConsent = (body, patientName, plan, language) => prepareConsent(body, { patientName, date: new Date().toISOString().slice(0, 10), plan, language });
  return {
    getSignature, setSignature, checkQuota, readProvider,
    signatureImage: (patientId, id) => editable.get(patientId, id) && signatureRow.get(id)?.image,
    isConsent: id => Boolean(isConsent.get(id)),
    list, add, addBatch, addWithin, isFolder, get, edit, getAnnotations, annotate, getView, adjust, imageDefaults: views.defaults, defaultScale: views.defaultScale, templates, configuredLetters, settings, previewConsent, sign, consents,
  };
}
