import { studioClock } from '../studio/clock.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { attachDocumentTemplates, fillDocumentFields } from './templates.mjs';
import { letterTemplates } from './letters.mjs';
import { dicomPreview } from './dicom.mjs';
import { attachImageViews, readImageView } from './image-views.mjs';

const bytesPerMiB = 1024 ** 2;
export const maxFileBytes = 5 * bytesPerMiB;
const maxEncodedLength = Math.ceil(maxFileBytes / 3) * 4;
const maxPatientBytes = 25 * bytesPerMiB;
const maxPatientDocuments = 50;
const documentBatchBytes = 10 * bytesPerMiB;
const maxBatchDocuments = 10;
const toothPattern = /^(?:[1-4][1-8]|[5-8][1-5])$/;

const formats = new Map([
  ['application/pdf', { category: 'document', extension: /\.pdf$/i, signature: Buffer.from('%PDF-') }],
  ['image/png', { category: 'image', extension: /\.png$/i, signature: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) }],
  ['image/jpeg', { category: 'image', extension: /\.jpe?g$/i, signature: Buffer.from([0xff, 0xd8, 0xff]) }],
  ['application/dicom', { category: 'image', extension: /\.(?:dcm|dicom)$/i }],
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

function readAnnotations(value) {
  if (!Array.isArray(value) || value.length > 30) throw new TypeError('Sono consentite al massimo 30 annotazioni per immagine.');
  const coordinate = number => typeof number === 'number' && Number.isFinite(number) && number >= 0 && number <= 1;
  return value.map(annotation => {
    const { kind, x, y, endX, endY, text } = annotation ?? {};
    if (!coordinate(x) || !coordinate(y)) throw new TypeError('Coordinate dell’annotazione non valide.');
    if (kind === 'point') return { kind, x, y };
    if (kind === 'line' && coordinate(endX) && coordinate(endY) && (x !== endX || y !== endY)) {
      return { kind, x, y, endX, endY };
    }
    if (kind === 'text' && typeof text === 'string' && text.trim() && text.trim().length <= 120
      && text.isWellFormed() && !/[\p{Cc}\p{Bidi_Control}]/u.test(text)) {
      return { kind, x, y, text: text.trim() };
    }
    throw new TypeError('Annotazione non valida. Inserisci un punto, una linea o un testo di massimo 120 caratteri.');
  });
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
  if (!format) throw new TypeError('Carica un documento PDF oppure un’immagine PNG, JPEG o DICOM.');
  if (content.length > maxFileBytes) throw new TypeError('L’allegato supera la dimensione massima di 5 MiB.');
  if (format.signature && !content.subarray(0, format.signature.length).equals(format.signature)) {
    throw new TypeError('Il contenuto dell’allegato non corrisponde al formato selezionato.');
  }
  const preview = mimeType === 'application/dicom' ? dicomPreview(content) : null;
  if (preview && preview.length > maxFileBytes) throw new TypeError('L’anteprima DICOM supera il limite di 5 MiB.');
  return { category: format.category, preview };
}

// Formato dell'anteprima di un file DICOM: PNG, oppure JPEG se il fotogramma è già in quel formato.
export const previewType = content => content[0] === 0xff ? { mimeType: 'image/jpeg', extension: '.jpg' } : { mimeType: 'image/png', extension: '.png' };

// Formato dall'estensione del nome, per i file che arrivano senza tipo dichiarato.
export function mimeTypeOf(name) {
  return [...formats].find(([, format]) => format.extension.test(name))?.[0] ?? null;
}

function readDocumentInput(body, today, isFolder) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new TypeError('Inserisci i dati dell’allegato.');
  }
  const { category, mimeType, contentBase64 } = body;
  const format = formats.get(mimeType);
  if (!format || format.category !== category) {
    throw new TypeError('Carica un documento PDF oppure un’immagine PNG, JPEG o DICOM.');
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
  const { preview } = checkContent(mimeType, content);
  const folder = body.folder === undefined ? 'altro' : readFolder(body.folder, isFolder);
  const description = body.description === undefined ? '' : readDescription(body.description);
  const acquiredOn = body.acquiredOn === undefined ? '' : readAcquiredOn(body.acquiredOn, today);
  const teeth = body.teeth === undefined ? [] : readTeeth(body.teeth);
  return { name, category, mimeType, content, preview, folder, description, acquiredOn, teeth };
}

export function attachDocumentStore(db, { withAppointments = false } = {}) {
  const clock = studioClock(db);
  let folderQuery;
  const isFolder = folder => {
    folderQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_definitions'").get()
      ? db.prepare("SELECT 1 FROM studio_definitions WHERE category = 'document-folder' AND id = ? AND active = 1") : false;
    return folderQuery ? Boolean(folderQuery.get(folder)) : documentFolders.includes(folder);
  };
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
    if (!existing.includes('acquired_on')) db.exec("ALTER TABLE patient_documents ADD COLUMN acquired_on TEXT NOT NULL DEFAULT ''");
    if (!existing.includes('teeth')) db.exec("ALTER TABLE patient_documents ADD COLUMN teeth TEXT NOT NULL DEFAULT '[]'");
    if (!existing.includes('annotations')) db.exec("ALTER TABLE patient_documents ADD COLUMN annotations TEXT NOT NULL DEFAULT '[]'");
    db.exec(`CREATE TABLE IF NOT EXISTS patient_document_dicom (
      document_id TEXT PRIMARY KEY NOT NULL REFERENCES patient_documents(id) ON DELETE CASCADE,
      content BLOB NOT NULL CHECK (length(content) BETWEEN 1 AND 5242880)
    ) STRICT`);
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

  const dicomSize = '(SELECT length(content) FROM patient_document_dicom WHERE document_id = patient_documents.id)';
  const displayMime = `CASE WHEN ${dicomSize} IS NOT NULL THEN 'application/dicom' ELSE mime_type END`;
  const columns = `id, name, category, ${displayMime} AS mimeType,
    COALESCE(${dicomSize}, size_bytes) AS sizeBytes, created_at AS createdAt`;
  const byPatient = db.prepare(`
    SELECT ${columns} FROM patient_documents WHERE patient_id = ? AND archived_at IS NULL
    ORDER BY created_at DESC, rowid DESC
  `);
  const editableByPatient = db.prepare(`SELECT ${columns}, version ${appointmentColumn},
      folder, description, archived_at AS archivedAt, acquired_on AS acquiredOn, teeth,
      (SELECT data FROM patient_document_views WHERE document_id = patient_documents.id) AS view
    FROM patient_documents WHERE patient_id = ? AND (archived_at IS NULL OR ?)
    ORDER BY created_at DESC, rowid DESC`);
  const editable = db.prepare(`SELECT name, version, ${displayMime} AS mimeType, folder, description, archived_at AS archivedAt,
      acquired_on AS acquiredOn, teeth, size_bytes + COALESCE(${dicomSize}, 0) AS sizeBytes
    FROM patient_documents WHERE patient_id = ? AND id = ?`);
  const update = db.prepare(`UPDATE patient_documents SET name = ?, folder = ?, description = ?, archived_at = ?,
    acquired_on = ?, teeth = ?, version = version + 1 WHERE patient_id = ? AND id = ?`);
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
  const annotationsFor = db.prepare(`SELECT version, category, annotations FROM patient_documents WHERE patient_id = ? AND id = ?`);
  const touchImage = db.prepare(`UPDATE patient_documents SET version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ? AND category = 'image' RETURNING version`);
  const updateAnnotations = db.prepare(`UPDATE patient_documents SET annotations = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ? AND category = 'image' RETURNING version`);
  // Quota sui documenti attivi: archiviare libera spazio, perché i documenti non si eliminano.
  const usage = db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(SUM(size_bytes + COALESCE(${dicomSize}, 0)), 0) AS bytes
    FROM patient_documents WHERE patient_id = ? AND archived_at IS NULL
  `);
  const insert = db.prepare(`
    INSERT INTO patient_documents (id, patient_id, name, category, mime_type, size_bytes, created_at, content, folder, description,
      acquired_on, teeth)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertDicom = db.prepare('INSERT INTO patient_document_dicom (document_id, content) VALUES (?, ?)');

  function list(patientId, { editable = false, includeArchived = false } = {}) {
    if (!editable) return byPatient.all(patientId).map(row => ({ ...row }));
    return editableByPatient.all(patientId, includeArchived ? 1 : 0).map(({ archivedAt, acquiredOn, teeth, view, ...row }) =>
      ({ ...row, ...(archivedAt !== null && { archivedAt }), ...(acquiredOn && { acquiredOn }),
        ...(teeth !== '[]' && { teeth: JSON.parse(teeth) }), ...(view !== null && { view: JSON.parse(view) }) }));
  }

  function add(patientId, body) {
    return store(patientId, [readDocumentInput(body, clock.today(), isFolder)])[0];
  }

  function addBatch(patientId, files) {
    if (!Array.isArray(files) || files.length < 1 || files.length > maxBatchDocuments) {
      throw new TypeError('Seleziona da 1 a 10 allegati per acquisizione.');
    }
    const entries = [];
    let bytes = 0;
    for (const file of files) {
      const entry = readDocumentInput(file, clock.today(), isFolder);
      bytes += entry.content.length;
      if (bytes > documentBatchBytes) throw new TypeError('L’acquisizione supera il limite complessivo di 10 MiB.');
      entries.push(entry);
    }
    return store(patientId, entries);
  }

  // Allegato già verificato (coda delle immagini da abbinare), con la transazione di scrittura aperta dal chiamante.
  function addWithin(patientId, { name, mimeType, content, preview = null, folder = 'altro', description = '', acquiredOn = '', teeth = [] }) {
    const format = formats.get(mimeType);
    return storeWithin(patientId, [{
      name: readName(name, format), category: format.category, mimeType, content, preview, folder: readFolder(folder, isFolder),
      description: readDescription(description), acquiredOn: readAcquiredOn(acquiredOn, clock.today()), teeth: readTeeth(teeth),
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

  function storeWithin(patientId, entries) {
    const totalBytes = entries.reduce((sum, entry) => sum + entry.content.length + (entry.preview?.length ?? 0), 0);
    const createdAt = new Date().toISOString();
    const { count, bytes } = usage.get(patientId);
    if (count + entries.length > maxPatientDocuments || bytes + totalBytes > maxPatientBytes) {
      throw new TypeError('Hai raggiunto il limite per paziente di 50 allegati o 25 MiB complessivi.');
    }
    return entries.map(({ name, category, mimeType, content, preview, folder, description, acquiredOn, teeth }) => {
      const metadata = { id: randomUUID(), name, category, mimeType, sizeBytes: content.length, createdAt };
      const stored = preview ?? content;
      insert.run(metadata.id, patientId, name, category, preview ? previewType(preview).mimeType : mimeType, stored.length, createdAt, stored, folder, description,
        acquiredOn, JSON.stringify(teeth));
      if (preview) insertDicom.run(metadata.id, content);
      // I file DICOM portano già la finestra del dispositivo: i valori dello studio valgono per le altre radiografie.
      else if (category === 'image' && folder === 'radiografie') views.applyDefaults(metadata.id);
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
        name: metadata.name.replace(/\.(?:dcm|dicom)$/i, extension) }, content };
    }
    return { metadata, content: original ?? content };
  }

  function getAnnotations(patientId, documentId) {
    const row = annotationsFor.get(patientId, documentId);
    if (!row) return { status: 'missing' };
    if (row.category !== 'image') return { status: 'unsupported' };
    return { status: 'ok', version: row.version, annotations: JSON.parse(row.annotations) };
  }

  function annotate(patientId, documentId, { version, annotations }) {
    const entries = readAnnotations(annotations);
    const updated = updateAnnotations.get(JSON.stringify(entries), patientId, documentId, version);
    if (updated) return { status: 'ok', version: updated.version, annotations: entries };
    const current = getAnnotations(patientId, documentId);
    return current.status === 'ok' ? { status: 'stale' } : current;
  }

  // Regolazioni salvate, con le annotazioni della stessa versione.
  function getView(patientId, documentId) {
    const current = getAnnotations(patientId, documentId);
    return current.status === 'ok' ? { ...current, view: views.get(documentId) } : current;
  }

  function adjust(patientId, documentId, { version, view }) {
    const value = readImageView(view);
    db.exec('BEGIN IMMEDIATE');
    try {
      const updated = touchImage.get(patientId, documentId, version);
      if (updated) views.set(documentId, value);
      db.exec('COMMIT');
      if (updated) return { status: 'ok', version: updated.version, view: value };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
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
      if (current.archivedAt && !archivedAt) {
        const { count, bytes } = usage.get(patientId);
        if (count + 1 > maxPatientDocuments || bytes + current.sizeBytes > maxPatientBytes) {
          throw new TypeError('Hai raggiunto il limite per paziente di 50 allegati o 25 MiB complessivi.');
        }
      }
      if (Object.hasOwn(body, 'appointmentId')) {
        const { appointmentId } = body;
        if (!withAppointments || (appointmentId !== null
          && (typeof appointmentId !== 'string' || !findVisit.get(appointmentId, patientId)))) {
          throw new TypeError('Seleziona un appuntamento dello stesso paziente.');
        }
        if (appointmentId === null) unlink.run(documentId);
        else link.run(documentId, appointmentId);
      }
      update.run(name, folder, description, archivedAt, acquiredOn, teeth, patientId, documentId);
      db.exec('COMMIT');
      return 'updated';
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  const settings = attachDocumentTemplates(db, isFolder);
  const templates = () => [...[...consentTemplates].map(([id, { title }]) => ({ id, title })), ...settings.listActive('consent')];
  const configuredLetters = () => [...Object.entries(letterTemplates).map(([id, { title }]) => ({ id, title })), ...settings.listActive('letter')];

  // plan ({ id, text }) aggiunge al testo le prestazioni del piano di cura da cui nasce il consenso.
  function prepareConsent(body, { patientName, date, plan }) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Inserisci i dati del consenso.');
    const custom = settings.find(body.template, 'consent');
    const template = custom ?? consentTemplates.get(body.template);
    if (!template) throw new TypeError('Scegli un modello di consenso valido.');
    const signer = readSigner(body.signer);
    const text = fillDocumentFields(custom?.text ?? template.body, { firmatario: signer, paziente: patientName, data: date })
      + (plan ? '\n\n' + plan.text : '');
    const textSha256 = createHash('sha256').update(text, 'utf8').digest('hex');
    return { title: template.title, text, textSha256, signer, ...(custom && { version: custom.version }) };
  }

  // Registra un consenso firmato: la firma PNG diventa un allegato nella cartella «consensi».
  function sign(patientId, body, { patientName, actor = 'Demo locale', plan }) {
    const signedAt = new Date().toISOString();
    const prepared = prepareConsent(body, { patientName, date: signedAt.slice(0, 10), plan });
    const { title, text, textSha256, signer, version } = prepared;
    // Con un piano il testo dipende dalle sue voci: si firma solo il testo mostrato nell'anteprima.
    if ((version !== undefined || body.textSha256 !== undefined || plan)
      && (version !== body.version || textSha256 !== body.textSha256)) {
      throw new TypeError('Il modello è cambiato. Aggiorna l’anteprima e riprova.');
    }
    const signature = readDocumentInput({
      name: 'Firma.png', category: 'image', mimeType: 'image/png', contentBase64: body.signatureBase64, folder: 'consensi',
    });
    if (signature.content.length < 100) throw new TypeError('Aggiungi la firma prima di salvare il consenso.');
    const consent = {
      id: randomUUID(), template: body.template, title, text, textSha256, signer, signedAt, recordedBy: actor,
      ...(plan && { planId: plan.id }),
    };
    const name = (title.slice(0, 120) + ' ' + signedAt.slice(0, 10) + '.png').replace(/[’'<>:"/\\|?*]/g, ' ');
    store(patientId, [{ ...signature, name, description: 'Firma di ' + signer + ' · SHA-256 ' + consent.textSha256.slice(0, 16) }], metadata => {
      consent.documentId = metadata.id;
      insertConsent.run(consent.id, patientId, consent.template, consent.title, text, consent.textSha256, signer, signedAt,
        actor, metadata.id, plan?.id ?? null);
    });
    return consent;
  }

  function consents(patientId) {
    return readConsents.all(patientId).map(({ planId, ...row }) => ({ ...row, ...(planId !== null && { planId }) }));
  }

  const previewConsent = (body, patientName, plan) => prepareConsent(body, { patientName, date: new Date().toISOString().slice(0, 10), plan });
  return { list, add, addBatch, addWithin, isFolder, get, edit, getAnnotations, annotate, getView, adjust, imageDefaults: views.defaults, templates, configuredLetters, settings, previewConsent, sign, consents };
}
