import { createHash, randomUUID } from 'node:crypto';
import { studioClock } from '../studio/clock.mjs';
import { dicomIdentity } from './dicom.mjs';
import { MountError } from './mount-layouts.mjs';
import { checkContent, mimeTypeOf, previewType } from './store.mjs';

// Immagini e documenti ricevuti dai dispositivi (DICOM in rete, cartella dello scanner). Un'immagine DICOM con numero scheda,
// nome e data di nascita coerenti entra subito nei documenti del paziente; tutto il resto attende in «Immagini da abbinare».
const maxPending = 500;
export const captureStates = ['pending', 'assigned', 'discarded'];
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const fold = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toUpperCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export class CaptureError extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

// Nome ammesso per un allegato, ricavato da quello del file o dell'oggetto DICOM.
export function captureName(value) {
  const dot = value.lastIndexOf('.');
  const extension = dot >= 0 ? value.slice(dot) : '';
  const base = (dot >= 0 ? value.slice(0, dot) : value).toWellFormed().replace(/[\p{Cc}\p{Bidi_Control}<>:"/\\|?*]/gu, '_').trim();
  return (base || 'acquisizione').slice(0, 160 - extension.length).toWellFormed() + extension;
}

// Confronto prudente tra i dati del dispositivo e la scheda: cognome e nome uguali e date di nascita non discordanti.
export function samePerson(identity, patient) {
  const last = fold(patient.lastName);
  const first = fold(patient.firstName);
  const named = identity.firstName
    ? fold(identity.lastName) === last && [fold(identity.firstName), fold(identity.firstName + ' ' + identity.middleName)].includes(first)
    : [last + ' ' + first, first + ' ' + last].includes(fold(identity.lastName));
  return named && (!identity.birthDate || !patient.birthDate || identity.birthDate === patient.birthDate);
}

export function attachCaptures(db, write, { documents, registry, mounts, acquisitions, devices }) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS capture_queue (
      id TEXT PRIMARY KEY NOT NULL,
      source TEXT NOT NULL CHECK (source IN ('dicom', 'scanner')),
      origin TEXT NOT NULL,
      origin_key TEXT NOT NULL,
      name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      content BLOB,
      preview BLOB,
      modality TEXT NOT NULL DEFAULT '',
      acquired_on TEXT NOT NULL DEFAULT '',
      device_patient_id TEXT NOT NULL DEFAULT '',
      device_last_name TEXT NOT NULL DEFAULT '',
      device_first_name TEXT NOT NULL DEFAULT '',
      device_birth_date TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL CHECK (state IN ('pending', 'assigned', 'discarded')),
      note TEXT NOT NULL DEFAULT '',
      patient_id TEXT REFERENCES patients(id),
      document_id TEXT REFERENCES patient_documents(id),
      received_at TEXT NOT NULL,
      resolved_at TEXT,
      resolved_by TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      CHECK (state = 'assigned' OR content IS NOT NULL)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS capture_queue_state ON capture_queue (state, received_at);
    CREATE INDEX IF NOT EXISTS capture_queue_content ON capture_queue (sha256, source);
    CREATE INDEX IF NOT EXISTS capture_queue_patient ON capture_queue (patient_id);
  `));
  const clock = studioClock(db);
  const columns = `c.id, c.source, c.origin, c.name, c.mime_type AS mimeType, c.size_bytes AS sizeBytes, c.modality, c.acquired_on AS acquiredOn,
    c.device_patient_id AS devicePatientId, c.device_last_name AS deviceLastName, c.device_first_name AS deviceFirstName,
    c.device_birth_date AS deviceBirthDate, c.state, c.note, c.patient_id AS patientId, c.document_id AS documentId,
    c.received_at AS receivedAt, c.resolved_at AS resolvedAt, c.resolved_by AS resolvedBy, c.version`;
  const listRows = db.prepare(`SELECT ${columns}, p.first_name AS firstName, p.last_name AS lastName
    FROM capture_queue c LEFT JOIN patients p ON p.id = c.patient_id WHERE c.state = ?
    ORDER BY COALESCE(c.resolved_at, c.received_at) DESC, c.rowid DESC LIMIT 100`);
  const byId = db.prepare(`SELECT ${columns} FROM capture_queue c WHERE c.id = ?`);
  const contentOf = db.prepare('SELECT name, mime_type AS mimeType, content, preview FROM capture_queue WHERE id = ? AND content IS NOT NULL');
  const countRows = db.prepare('SELECT state, count(*) AS total FROM capture_queue GROUP BY state');
  const countPending = db.prepare("SELECT count(*) AS total FROM capture_queue WHERE state = 'pending'");
  // Lo stesso oggetto DICOM ritrasmesso non si duplica; se era stato scartato torna in coda. Un file dello scanner
  // già importato (stesso nome, data e contenuto) non si ripete nemmeno dopo uno scarto.
  const duplicateDicom = db.prepare(`SELECT id, state, patient_id AS patientId FROM capture_queue
    WHERE source = 'dicom' AND sha256 = ? AND state <> 'discarded' LIMIT 1`);
  const duplicateScan = db.prepare(`SELECT id, state, patient_id AS patientId FROM capture_queue
    WHERE source = 'scanner' AND sha256 = ? AND origin_key = ? LIMIT 1`);
  const insert = db.prepare(`INSERT INTO capture_queue (id, source, origin, origin_key, name, mime_type, size_bytes, sha256, content, preview,
    modality, acquired_on, device_patient_id, device_last_name, device_first_name, device_birth_date, state, received_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`);
  const setNote = db.prepare('UPDATE capture_queue SET note = ? WHERE id = ?');
  const markAssigned = db.prepare(`UPDATE capture_queue SET state = 'assigned', patient_id = ?, document_id = ?, content = NULL, preview = NULL,
    note = '', resolved_at = ?, resolved_by = ?, version = version + 1 WHERE id = ? AND state = 'pending'`);
  const markDiscarded = db.prepare(`UPDATE capture_queue SET state = 'discarded', note = ?, resolved_at = ?, resolved_by = ?,
    version = version + 1 WHERE id = ?`);
  const markPending = db.prepare(`UPDATE capture_queue SET state = 'pending', note = '', resolved_at = NULL, resolved_by = '',
    version = version + 1 WHERE id = ?`);
  const byReference = db.prepare('SELECT patient_id AS id FROM patient_registration WHERE reference_key = registry_fold(?)');
  const byBirth = db.prepare(`SELECT p.id FROM patients p LEFT JOIN patient_registration r ON r.patient_id = p.id
    WHERE p.birth_date = ? AND r.archived_at IS NULL LIMIT 50`);

  const usable = patient => patient && !patient.archivedAt && !patient.mergedAt ? patient : null;

  // Scheda indicata dal dispositivo: numero scheda oppure identificativo passato dai collegamenti a programmi.
  function referenced(deviceId) {
    if (!deviceId) return null;
    const id = uuidPattern.test(deviceId.toLowerCase()) ? deviceId.toLowerCase() : byReference.get(deviceId)?.id;
    return id ? usable(registry.get(id)) : null;
  }

  // Suggerimento per lo staff quando i dati non bastano per l'abbinamento automatico.
  function suggestion(row) {
    const identity = { lastName: row.deviceLastName, firstName: row.deviceFirstName, middleName: '', birthDate: row.deviceBirthDate };
    let patient = referenced(row.devicePatientId);
    if (!patient && identity.birthDate) {
      const found = byBirth.all(identity.birthDate).map(({ id }) => registry.get(id)).filter(item => usable(item) && samePerson(identity, item));
      if (found.length === 1) [patient] = found;
    }
    return patient && { id: patient.id, firstName: patient.firstName, lastName: patient.lastName, birthDate: patient.birthDate };
  }

  const defaultFolder = mimeType => mimeType === 'application/dicom' && documents.isFolder('radiografie') ? 'radiografie' : 'altro';
  const localTime = () => new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: clock.timeZone() });
  const pastDate = date => date && date <= clock.today() ? date : '';
  const kindOf = source => source === 'dicom' ? 'dicom' : 'folder';
  // La cartella principale dello scanner ha origine «scanner»; le sottocartelle il proprio nome.
  const sourceOf = row => row.source === 'dicom' || row.origin !== 'scanner' ? row.origin : '';
  function deviceLabel(row) {
    const device = devices?.match(kindOf(row.source), sourceOf(row));
    return row.source === 'dicom' || device ? 'Acquisita da ' + (device?.name ?? row.origin) : 'Acquisita dallo scanner';
  }

  // Riceve un file già letto dal dispositivo. Restituisce { id, state, patientId, duplicate, document, actor }.
  // Con un'acquisizione in corso entra nella scheda scelta; altrimenti si abbina solo se i dati del dispositivo bastano.
  // TypeError: formato o dimensione non ammessi. CaptureError 507: coda piena.
  function receive({ source, origin, originKey, name, content, seenAt = Date.now() }) {
    const mimeType = source === 'dicom' ? 'application/dicom' : mimeTypeOf(name);
    const session = acquisitions?.claim({ kind: kindOf(source), source: sourceOf({ source, origin }), seenAt }) ?? null;
    let checked;
    try {
      checked = checkContent(mimeType, content);
    } catch (error) {
      if (session && error instanceof TypeError) acquisitions.problem(session, name ?? origin, error.message);
      throw error;
    }
    const { preview } = checked;
    const identity = mimeType === 'application/dicom' ? dicomIdentity(content) : null;
    const sha256 = createHash('sha256').update(content).digest('hex');
    const acquiredOn = pastDate(identity?.acquiredOn);
    const fileName = captureName(name ?? [identity.modality || 'DICOM', acquiredOn || clock.today(), sha256.slice(0, 8)].join(' ') + '.dcm');
    let outcome = null;
    const result = write(() => {
      const known = source === 'dicom' ? duplicateDicom.get(sha256) : duplicateScan.get(sha256, originKey);
      // Un'immagine rimasta in coda e trasmessa di nuovo durante un'acquisizione può entrare nella scheda.
      if (known && !(session && known.state === 'pending')) {
        if (session) outcome = { problem: 'Questa immagine è già stata ricevuta.' };
        return { ...known, duplicate: true };
      }
      if (!known && countPending.get().total >= maxPending) throw new CaptureError(507, 'La coda delle immagini da abbinare è piena.');
      const id = known?.id ?? randomUUID();
      if (!known) {
        insert.run(id, source, origin, originKey, fileName, mimeType, content.length, sha256, content, preview,
          identity?.modality ?? '', acquiredOn, identity?.patientId ?? '', identity?.lastName ?? '',
          [identity?.firstName, identity?.middleName].filter(Boolean).join(' '), identity?.birthDate ?? '', new Date().toISOString());
      }
      const pending = { id, state: 'pending', patientId: null, ...(known && { duplicate: true }) };
      const patient = identity && referenced(identity.patientId);
      const matched = patient && samePerson(identity, patient) ? patient : null;
      let target = matched;
      if (session) {
        if (acquisitions.contradicts(session, identity, patient?.id)) outcome = { problem: 'I dati dell’immagine indicano un’altra persona: non è entrata in questa acquisizione.' };
        else target = usable(registry.get(session.patientId));
      }
      if (!target) return pending;
      const own = session && !outcome;
      db.exec('SAVEPOINT capture_match');
      try {
        const document = documents.addWithin(target.id, { name: fileName, mimeType, content, preview,
          folder: own ? session.folder : defaultFolder(mimeType), acquiredOn: acquiredOn || (own ? clock.today() : ''),
          acquiredTime: own && (!acquiredOn || acquiredOn === clock.today()) ? localTime() : '', description: deviceLabel({ source, origin }) });
        const slot = own && session.mountId ? mounts.receive(target.id, session.mountId, document, session.slot) : null;
        markAssigned.run(target.id, document.id, new Date().toISOString(), own ? session.actor : 'Abbinamento automatico', id);
        db.exec('RELEASE capture_match');
        if (own) outcome = { received: { documentId: document.id, name: document.name, category: document.category, slot } };
        return { id, state: 'assigned', patientId: target.id, document, ...(own && { actor: session.actor, slot, mountId: session.mountId }) };
      } catch (error) {
        // Limite degli allegati raggiunto o montaggio eliminato: l'immagine ricevuta non si perde e resta in coda.
        db.exec('ROLLBACK TO capture_match');
        db.exec('RELEASE capture_match');
        if (!(error instanceof TypeError || error instanceof MountError)) throw error;
        setNote.run(error.message, id);
        if (own) outcome = { problem: error.message };
        return pending;
      }
    });
    // L'esito si comunica alla pagina solo dopo la scrittura.
    if (outcome?.received) acquisitions.received(session, outcome.received);
    else if (outcome) acquisitions.problem(session, fileName, outcome.problem);
    return result;
  }

  function current(id, version, state) {
    if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('Versione dell’acquisizione non valida.');
    const row = byId.get(id);
    if (!row) throw new CaptureError(404, 'Acquisizione non trovata.');
    if (row.version !== version || row.state !== state) throw new CaptureError(409, 'L’acquisizione è già stata gestita. Aggiorna la coda.');
    return row;
  }

  function assign(id, body, actor) {
    return write(() => {
      const row = current(id, body.version, 'pending');
      const patient = typeof body.patientId === 'string' && uuidPattern.test(body.patientId) ? registry.get(body.patientId) : null;
      if (!patient) throw new CaptureError(404, 'Paziente non trovato.');
      if (!usable(patient)) throw new CaptureError(409, 'Riattiva il paziente prima di abbinare l’immagine.');
      const { content, preview } = contentOf.get(id);
      const document = documents.addWithin(patient.id, {
        name: row.name, mimeType: row.mimeType, content: Buffer.from(content), preview: preview && Buffer.from(preview),
        folder: body.folder ?? defaultFolder(row.mimeType), acquiredOn: body.acquiredOn ?? row.acquiredOn,
        description: body.description || deviceLabel(row), teeth: body.teeth ?? [],
      });
      markAssigned.run(patient.id, document.id, new Date().toISOString(), actor, id);
      return byId.get(id);
    });
  }

  // Scarto motivato: il contenuto resta nell'archivio e l'acquisizione si può rimettere in coda.
  function discard(id, body, actor) {
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (!reason || reason.length > 200 || /\p{Cc}/u.test(reason)) throw new TypeError('Indica il motivo dello scarto, massimo 200 caratteri.');
    return write(() => {
      current(id, body.version, 'pending');
      markDiscarded.run(reason, new Date().toISOString(), actor, id);
      return byId.get(id);
    });
  }

  function restore(id, body) {
    return write(() => {
      current(id, body.version, 'discarded');
      markPending.run(id);
      return byId.get(id);
    });
  }

  return {
    receive, assign, discard, restore,
    get: id => byId.get(id) ?? null,
    // Contenuto originale o anteprima PNG o JPEG; non più disponibile qui dopo l'abbinamento (è nei documenti del paziente).
    content(id, { preview = false } = {}) {
      const row = contentOf.get(id);
      if (!row) return null;
      const shown = preview && row.preview;
      const content = Buffer.from(shown || row.content);
      const { mimeType, extension } = shown ? previewType(content) : row;
      return { content, metadata: { name: shown ? row.name.replace(/\.[^.]+$/, extension) : row.name, mimeType } };
    },
    list: (state = 'pending') => listRows.all(state).map(row => ({ ...row, ...(state === 'pending' && { suggestion: suggestion(row) }) })),
    counts: () => Object.fromEntries(countRows.all().map(row => [row.state, row.total])),
  };
}
