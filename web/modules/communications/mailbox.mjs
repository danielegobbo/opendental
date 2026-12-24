import { randomUUID } from 'node:crypto';
import { dayRange } from '../agenda/public/studio-zone.mjs';
import { checkContent } from '../documents/store.mjs';
import { normalizeAddress } from './address.mjs';
import { decodeBase64, fileName, fileType, fileWriter, mailLimits, unknownType } from './mail-files.mjs';
import { CommunicationError } from './settings.mjs';

// Posta (E-mail del desktop): arrivo e inviati di tutti i pazienti e di chi non è un paziente, ricerca, composizione con
// copia e allegati, indirizzi dello studio, firme e modelli. I messaggi sono gli stessi della scheda del paziente.
const fail = (status, message) => { throw new CommunicationError(status, message); };
const pageSize = 50;
const maxRecipients = 50;
const maxAttempts = 5;
const isId = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);

function text(value, label, maximum, { required = false, multiline = false } = {}) {
  if (value !== undefined && typeof value !== 'string') fail(400, label + ': inserisci un testo valido.');
  const result = (value ?? '').replace(/\r\n?/g, '\n').trim();
  if ((multiline ? /[[\p{Cc}\p{Bidi_Control}]--[\n\t]]/v : /[\p{Cc}\p{Bidi_Control}]/u).test(result)) fail(400, label + ': inserisci un testo valido.');
  if (required && !result) fail(400, label + ': campo obbligatorio.');
  if (result.length > maximum) fail(400, label + ': inserisci al massimo ' + maximum + ' caratteri.');
  return result;
}

/** Elenco di indirizzi separati da virgola, punto e virgola o a capo, anche nella forma «Nome <indirizzo>». */
export function parseAddresses(value, label) {
  if (value !== undefined && typeof value !== 'string') fail(400, label + ': inserisci un testo valido.');
  const result = [];
  for (const part of (value ?? '').split(/[,;\n]/)) {
    const entry = part.trim();
    if (!entry) continue;
    const address = normalizeAddress('email', /<([^<>]+)>$/.exec(entry)?.[1] ?? entry);
    if (!address || address.length > 254 || /[\p{Cc}<>"()[\]\\]/u.test(address)) fail(400, `${label}: indirizzo non valido: ${entry.slice(0, 80)}`);
    if (!result.some(item => item.toLowerCase() === address.toLowerCase())) result.push(address);
  }
  return result;
}

export function attachMailbox(db, write, { studio, documents }) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS mail_addresses (
      id TEXT PRIMARY KEY NOT NULL,
      address TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS mail_texts (
      id TEXT PRIMARY KEY NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('signature', 'template')),
      name TEXT NOT NULL COLLATE NOCASE,
      address TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
      subject TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      UNIQUE (kind, name)
    ) STRICT;
  `));
  const saveFiles = fileWriter(db);
  // lower() di SQLite cambia solo le lettere senza accento.
  db.function('mail_fold', { deterministic: true }, value => String(value ?? '').toLowerCase());
  const delivery = `COALESCE(q.state, o.state) AS deliveryState, COALESCE(q.last_error, o.last_error) AS deliveryError`;
  const source = `patient_messages m LEFT JOIN patients p ON p.id = m.patient_id LEFT JOIN mail_queue q ON q.message_id = m.id
    LEFT JOIN outbound_messages o ON o.id = m.outbound_id`;
  const columns = `m.id, m.direction, m.channel, m.address, m.sender, m.recipients, m.cc, m.bcc, m.subject, m.action, m.actor, m.created_at AS createdAt, m.read_at AS readAt,
    m.hidden_at AS hiddenAt, m.patient_id AS patientId, p.first_name AS firstName, p.last_name AS lastName, COALESCE(o.kind, CASE WHEN q.message_id IS NULL THEN '' ELSE 'mail' END) AS kind,
    ${delivery}, (SELECT count(*) FROM message_files f WHERE f.message_id = m.id) AS fileCount`;
  // Ricerca come il desktop: testo in oggetto e corpo, indirizzo in ogni campo, date nel fuso dello studio.
  const where = `m.direction = $box AND ($channel = '' OR m.channel = $channel) AND ($patient = '' OR m.patient_id = $patient)
    AND ($unmatched = 0 OR m.patient_id IS NULL) AND ($unread = 0 OR m.read_at IS NULL) AND (m.hidden_at IS NOT NULL) <= $hidden
    AND ($state = '' OR COALESCE(q.state, o.state) = $state) AND ($from = '' OR m.created_at >= $from) AND ($to = '' OR m.created_at < $to)
    AND ($files = 0 OR EXISTS (SELECT 1 FROM message_files f WHERE f.message_id = m.id))
    AND ($mailbox = '' OR instr(mail_fold(CASE m.direction WHEN 'in' THEN m.recipients || ',' || m.cc ELSE m.sender END), $mailbox) > 0)
    AND ($address = '' OR instr(mail_fold(m.address || ' ' || m.sender || ' ' || m.recipients || ' ' || m.cc || ' ' || m.bcc), $address) > 0)
    AND ($query = '' OR instr(mail_fold(m.subject || ' ' || m.body), $query) > 0)`;
  const listRows = db.prepare(`SELECT ${columns}, substr(m.body, 1, 160) AS excerpt FROM ${source} WHERE ${where}
    ORDER BY m.created_at DESC, m.rowid DESC LIMIT ${pageSize + 1} OFFSET $offset`);
  const counts = db.prepare(`SELECT count(*) FILTER (WHERE m.direction = 'in' AND m.read_at IS NULL) AS unread,
    count(*) FILTER (WHERE m.direction = 'out' AND COALESCE(q.state, o.state) = 'failed') AS failed FROM ${source}
    WHERE m.hidden_at IS NULL AND (m.read_at IS NULL OR m.direction = 'out')`);
  const byId = db.prepare(`SELECT ${columns}, m.body, q.version AS queueVersion FROM ${source} WHERE m.id = ?`);
  const filesOf = db.prepare('SELECT id, name, mime_type AS mimeType, size_bytes AS sizeBytes, saved_document_id AS documentId FROM message_files WHERE message_id = ? ORDER BY rowid');
  const contentsOf = db.prepare('SELECT name, mime_type AS mimeType, content FROM message_files WHERE message_id = ? ORDER BY rowid');
  const fileRow = db.prepare('SELECT id, name, mime_type AS mimeType, content, saved_document_id AS documentId FROM message_files WHERE id = ? AND message_id = ?');
  const markSaved = db.prepare('UPDATE message_files SET saved_document_id = ? WHERE id = ?');
  const setRead = db.prepare("UPDATE patient_messages SET read_at = ? WHERE id = ? AND direction = 'in' AND (read_at IS NULL) = ?");
  const setHidden = db.prepare('UPDATE patient_messages SET hidden_at = ? WHERE id = ?');
  const setPatient = db.prepare('UPDATE patient_messages SET patient_id = ? WHERE id = ?');
  const removeRow = db.prepare('DELETE FROM patient_messages WHERE id = ? AND patient_id IS NULL AND outbound_id IS NULL');
  const activePatient = db.prepare('SELECT p.id, p.first_name AS firstName, p.last_name AS lastName FROM patients p LEFT JOIN patient_registration r ON r.patient_id = p.id WHERE p.id = ? AND r.merged_at IS NULL');
  const insertMessage = db.prepare(`INSERT INTO patient_messages (id, patient_id, direction, channel, address, subject, body, actor, created_at, sender, recipients, cc, bcc)
    VALUES (?, ?, 'out', 'email', ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const enqueue = db.prepare("INSERT INTO mail_queue (message_id, sender_name, state) VALUES (?, ?, 'pending')");

  // Consenso negato o decesso: l'indirizzo è bloccato se è del paziente abbinato, oppure se appartiene solo a pazienti così.
  // Un indirizzo condiviso in famiglia resta utilizzabile per chi non ha negato il consenso.
  const owners = db.prepare(`SELECT patient_id AS id, consent_email = 'no' OR COALESCE(deceased_on, '') <> '' AS blocked FROM patient_registration
    WHERE merged_at IS NULL AND lower(trim(email)) = ?`);
  function blockedAddress(patientId, addresses) {
    return addresses.find(address => {
      const found = owners.all(address.toLowerCase());
      const linked = found.find(row => row.id === patientId);
      return linked ? linked.blocked === 1 : found.length > 0 && found.every(row => row.blocked === 1);
    });
  }

  // ---- Indirizzi dello studio, firme e modelli ---------------------------------------------------------------------

  const addressRows = db.prepare('SELECT id, address, name, version FROM mail_addresses ORDER BY address');
  const addressById = db.prepare('SELECT id, address, name, version FROM mail_addresses WHERE id = ?');
  const textRows = db.prepare('SELECT id, kind, name, address, subject, body, version FROM mail_texts ORDER BY kind, name');
  const textById = db.prepare('SELECT id, kind, name, address, subject, body, version FROM mail_texts WHERE id = ?');
  // Il primo indirizzo è sempre l'e-mail dei Dati dello studio.
  function senders() {
    const { email, name } = studio.profile.get();
    const others = addressRows.all().filter(row => row.address.toLowerCase() !== (email ?? '').toLowerCase());
    return [...email ? [{ address: email, name: name ?? '' }] : [], ...others.map(({ address, name: label }) => ({ address, name: label }))];
  }
  const unique = operation => {
    try {
      return operation();
    } catch (error) {
      if (/UNIQUE constraint/.test(error.message)) fail(409, 'Questo nome o indirizzo esiste già.');
      throw error;
    }
  };
  const plain = body => body && typeof body === 'object' && !Array.isArray(body) ? body : fail(400, 'Dati non validi.');
  const parts = {
    addresses: {
      get: id => addressById.get(id),
      read(body) {
        const [address, extra] = parseAddresses(plain(body).address, 'Indirizzo');
        if (!address || extra) fail(400, 'Indirizzo: inserisci un solo indirizzo e-mail.');
        return [address, text(body.name, 'Nome del mittente', 120)];
      },
      insert: db.prepare('INSERT INTO mail_addresses (address, name, id) VALUES (?, ?, ?)'),
      update: db.prepare('UPDATE mail_addresses SET address = ?, name = ?, version = version + 1 WHERE id = ?'),
      remove: db.prepare('DELETE FROM mail_addresses WHERE id = ?'),
    },
    texts: {
      get: id => textById.get(id),
      read(body) {
        if (!['signature', 'template'].includes(plain(body).kind)) fail(400, 'Scegli firma o modello.');
        const [address = '', extra] = parseAddresses(body.address, 'Indirizzo');
        if (extra) fail(400, 'Indirizzo: inserisci un solo indirizzo e-mail.');
        const signature = body.kind === 'signature';
        return [body.kind, text(body.name, 'Nome', 80, { required: true }), signature ? address : '', signature ? '' : text(body.subject, 'Oggetto', 200),
          text(body.body, 'Testo', 5000, { required: true, multiline: true })];
      },
      insert: db.prepare('INSERT INTO mail_texts (kind, name, address, subject, body, id) VALUES (?, ?, ?, ?, ?, ?)'),
      update: db.prepare('UPDATE mail_texts SET kind = ?, name = ?, address = ?, subject = ?, body = ?, version = version + 1 WHERE id = ?'),
      remove: db.prepare('DELETE FROM mail_texts WHERE id = ?'),
    },
  };
  const moveSignatures = db.prepare('UPDATE mail_texts SET address = ? WHERE address = ?');
  const settingOf = (part, id, version) => {
    const current = parts[part].get(id) ?? fail(404, 'Voce non trovata.');
    if (current.version !== version) fail(409, 'La voce è cambiata. Aggiorna e riprova.');
    return { ...current };
  };
  const settings = {
    get: () => ({ addresses: addressRows.all().map(row => ({ ...row })), texts: textRows.all().map(row => ({ ...row })), studioAddress: studio.profile.get().email ?? '' }),
    create: (part, body) => unique(() => write(() => {
      const id = randomUUID();
      parts[part].insert.run(...parts[part].read(body), id);
      return { ...parts[part].get(id) };
    })),
    update: (part, id, body) => unique(() => write(() => {
      const before = settingOf(part, id, body?.version);
      parts[part].update.run(...parts[part].read(body), id);
      const after = { ...parts[part].get(id) };
      // Le firme seguono l'indirizzo che cambia.
      if (part === 'addresses' && after.address !== before.address) moveSignatures.run(after.address, before.address);
      return { before, after };
    })),
    remove: (part, id, version) => write(() => {
      const before = settingOf(part, id, version);
      parts[part].remove.run(id);
      if (part === 'addresses') moveSignatures.run('', before.address);
      return before;
    }),
  };

  // ---- Lettura e ricerca -------------------------------------------------------------------------------------------

  const instant = (date, edge) => {
    if (!date) return '';
    const time = /^20\d\d-\d\d-\d\d$/.test(date) ? Date.parse(date + 'T00:00:00Z') : NaN;
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== date) fail(400, 'Inserisci una data valida.');
    return new Date(dayRange(date, studio.settings.get().timeZone)[edge] * 60_000).toISOString();
  };
  function list({ box = 'in', channel = '', patientId = '', unmatched = false, unread = false, hidden = false, withFiles = false, state = '', from = '', to = '', mailbox = '', address = '', query = '', page = 0 } = {}) {
    if (!['in', 'out'].includes(box) || !['', 'sms', 'email'].includes(channel) || (patientId && !isId(patientId)) || !Number.isSafeInteger(page) || page < 0 || page > 10_000
      || !['', 'pending', 'sending', 'sent', 'failed', 'cancelled'].includes(state)) fail(400, 'Filtri della posta non validi.');
    if (from && to && to < from) fail(400, 'La data finale precede quella iniziale.');
    const rows = listRows.all({ box, channel, patient: patientId, unmatched: Number(unmatched), unread: Number(unread), hidden: Number(hidden), files: Number(withFiles), state,
      from: instant(from, 'start'), to: instant(to, 'end'), mailbox: text(mailbox, 'Casella', 254).toLowerCase(), address: text(address, 'Indirizzo', 254).toLowerCase(),
      query: text(query, 'Cerca nel testo', 200).toLowerCase(), offset: page * pageSize });
    return { messages: rows.slice(0, pageSize).map(row => ({ ...row })), more: rows.length > pageSize, page, ...counts.get() };
  }
  function get(id) {
    const row = byId.get(id) ?? fail(404, 'Messaggio non trovato.');
    return { ...row, files: filesOf.all(id).map(file => ({ ...file })) };
  }

  /** Azione su uno o più messaggi: tutti o nessuno. */
  function changeMany({ ids, action, patientId = null }) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 200 || ids.some(id => !isId(id))) fail(400, 'Scegli da 1 a 200 messaggi.');
    if (!['read', 'unread', 'hide', 'show', 'assign', 'delete'].includes(action)) fail(400, 'Operazione sui messaggi non valida.');
    const now = new Date().toISOString();
    return write(() => {
      const patient = action === 'assign' && patientId !== null ? isId(patientId) && activePatient.get(patientId) || fail(404, 'Paziente non trovato.') : null;
      const chosen = [...new Set(ids)];
      for (const id of chosen) {
        const row = byId.get(id) ?? fail(404, 'Messaggio non trovato.');
        if (action === 'read') setRead.run(now, id, 1);
        else if (action === 'unread') setRead.run(null, id, 0);
        else if (action === 'hide' || action === 'show') setHidden.run(action === 'hide' ? row.hiddenAt ?? now : null, id);
        else if (action === 'assign') setPatient.run(patient?.id ?? null, id);
        else {
          if (row.patientId) fail(409, 'Un messaggio abbinato a un paziente si può solo nascondere.');
          if (['pending', 'sending'].includes(row.deliveryState)) fail(409, 'Annulla l’invio prima di eliminare il messaggio.');
          if (!removeRow.run(id).changes) fail(409, 'Un messaggio abbinato a un paziente si può solo nascondere.');
        }
      }
      return { changed: chosen.length };
    });
  }

  // ---- Composizione e invio ----------------------------------------------------------------------------------------

  function attachments(body) {
    const files = [];
    const list_ = (value, label) => value === undefined ? [] : Array.isArray(value) && value.length <= mailLimits.files ? value : fail(400, `${label}: al massimo ${mailLimits.files} allegati.`);
    for (const item of list_(body.files, 'Allegati')) {
      const name = fileName(item?.name);
      const content = decodeBase64(item?.contentBase64);
      if (!name || !content) fail(400, 'Un allegato non è leggibile.');
      const mimeType = fileType(name, content);
      if (mimeType === unknownType && !/\.(?:txt|csv|ics|vcf)$/i.test(name)) fail(400, `Allegato non ammesso: ${name}`);
      files.push({ name, mimeType, content });
    }
    for (const id of list_(body.documentIds, 'Documenti')) {
      const document = body.patientId && isId(id) ? documents.get(body.patientId, id) : null;
      if (!document) fail(404, 'Allegato non trovato.');
      files.push({ name: document.metadata.name, mimeType: document.metadata.mimeType, content: Buffer.from(document.content) });
    }
    // Inoltro: gli allegati dell'originale passano senza tornare dal browser.
    for (const id of list_(body.forwardFileIds, 'Allegati')) {
      const file = isId(id) && isId(body.forwardOf) ? fileRow.get(id, body.forwardOf) : null;
      if (!file) fail(404, 'Allegato non trovato.');
      files.push({ name: file.name, mimeType: file.mimeType, content: Buffer.from(file.content) });
    }
    if (files.length > mailLimits.files || files.reduce((total, file) => total + file.content.length, 0) > mailLimits.bytes) {
      fail(400, 'Gli allegati superano il limite: al massimo 10 file e 10 MiB in tutto.');
    }
    return files;
  }
  function compose(body, actor) {
    plain(body);
    const patientId = body.patientId ?? null;
    if (patientId !== null && !(isId(patientId) && activePatient.get(patientId))) fail(404, 'Paziente non trovato.');
    const own = senders();
    if (!own.length) fail(409, 'Indica l’e-mail dello studio in Gestione › Dati dello studio.');
    const sender = body.from === undefined ? own[0] : own.find(item => item.address === body.from) ?? fail(400, 'Scegli un indirizzo dello studio come mittente.');
    const to = parseAddresses(body.to, 'A');
    const seen = new Set(to.map(item => item.toLowerCase()));
    const rest = (value, label) => parseAddresses(value, label).filter(item => !seen.has(item.toLowerCase()) && seen.add(item.toLowerCase()));
    const cc = rest(body.cc, 'Cc');
    const bcc = rest(body.bcc, 'Ccn');
    if (!to.length) fail(400, 'A: inserisci almeno un indirizzo.');
    if (seen.size > maxRecipients) fail(400, `Inserisci al massimo ${maxRecipients} destinatari.`);
    const blocked = blockedAddress(patientId, [...to, ...cc, ...bcc]);
    if (blocked) fail(409, `${blocked}: il paziente ha negato il consenso alle e-mail o risulta deceduto.`);
    const subject = text(body.subject, 'Oggetto', 200, { required: true });
    const content = text(body.text, 'Messaggio', 20_000, { required: true, multiline: true });
    const files = attachments(body);
    return write(() => {
      const id = randomUUID();
      insertMessage.run(id, patientId, to.join(', '), subject, content, actor, new Date().toISOString(), sender.address, to.join(', '), cc.join(', '), bcc.join(', '));
      enqueue.run(id, sender.name);
      saveFiles(id, files);
      return get(id);
    });
  }

  const expire = db.prepare(`UPDATE mail_queue SET state = CASE WHEN attempts >= ${maxAttempts} THEN 'failed' ELSE 'pending' END,
    last_error = CASE WHEN last_error = '' THEN 'lease' ELSE last_error END, version = version + 1 WHERE state = 'sending' AND retry_minute <= ?`);
  const due = db.prepare(`SELECT m.id, m.patient_id AS patientId, m.sender, q.sender_name AS senderName, m.recipients, m.cc, m.bcc, m.subject, m.body, q.attempts
    FROM mail_queue q JOIN patient_messages m ON m.id = q.message_id WHERE q.state = 'pending' AND q.retry_minute <= ? ORDER BY q.retry_minute, m.created_at LIMIT 1`);
  const claim = db.prepare("UPDATE mail_queue SET state = 'sending', attempts = attempts + 1, retry_minute = ?, version = version + 1 WHERE message_id = ?");
  const settle = db.prepare("UPDATE mail_queue SET state = ?, retry_minute = ?, last_error = ?, sent_at = ?, version = version + 1 WHERE message_id = ? AND state = 'sending'");
  const block = db.prepare("UPDATE mail_queue SET state = 'cancelled', last_error = 'consent', version = version + 1 WHERE message_id = ?");
  const retry = db.prepare("UPDATE mail_queue SET state = 'pending', attempts = 0, retry_minute = 0, last_error = '', version = version + 1 WHERE message_id = ? AND version = ? AND state IN ('failed', 'cancelled')");
  const cancel = db.prepare("UPDATE mail_queue SET state = 'cancelled', last_error = 'staff', version = version + 1 WHERE message_id = ? AND version = ? AND state IN ('pending', 'failed')");
  const split = value => value ? value.split(', ') : [];

  /** Invio dal timer del server, con le stesse regole di ripresa della coda dei messaggi. */
  async function dispatch(gateway, now = Math.floor(Date.now() / 60_000)) {
    if (!gateway) return 0;
    let sent = 0;
    for (let index = 0; index < 25; index++) {
      const item = write(() => {
        expire.run(now);
        const row = due.get(now);
        if (!row) return null;
        // Il consenso può essere stato negato dopo la scrittura del messaggio.
        if (blockedAddress(row.patientId, [...split(row.recipients), ...split(row.cc), ...split(row.bcc)])) {
          block.run(row.id);
          return { skipped: true };
        }
        claim.run(now + 3, row.id);
        return row;
      });
      if (!item) break;
      if (item.skipped) continue;
      const to = split(item.recipients);
      const files = contentsOf.all(item.id);
      try {
        await gateway.send({ from: item.sender, to: to.length === 1 ? to[0] : to, subject: item.subject, text: item.body, key: item.id,
          ...(item.senderName && { fromName: item.senderName }), ...(item.cc && { cc: split(item.cc) }), ...(item.bcc && { bcc: split(item.bcc) }),
          ...(files.length && { attachments: files.map(({ name, mimeType, content }) => ({ name, mimeType, contentBase64: Buffer.from(content).toString('base64') })) }) });
      } catch (error) {
        const attempts = item.attempts + 1;
        settle.run(attempts >= maxAttempts ? 'failed' : 'pending', now + 5 * attempts, String(error?.code ?? 'error').slice(0, 40), null, item.id);
        continue;
      }
      sent++;
      settle.run('sent', 0, '', new Date().toISOString(), item.id);
    }
    return sent;
  }
  function changeDelivery(id, { version, action }) {
    if (!['retry', 'cancel'].includes(action) || !Number.isSafeInteger(version)) fail(400, 'Scegli se riprovare o annullare il messaggio.');
    return write(() => {
      const before = get(id);
      if (!before.queueVersion) fail(409, 'Questo messaggio si gestisce dalla Coda dei messaggi in Richiami e comunicazioni.');
      if (!(action === 'retry' ? retry : cancel).run(id, version).changes) fail(409, 'Lo stato del messaggio è cambiato. Aggiorna e riprova.');
      return { before, after: get(id) };
    });
  }

  function file(id, fileId) {
    return fileRow.get(fileId, id) ?? fail(404, 'Allegato non trovato.');
  }
  /** Copia un allegato ricevuto nei documenti del paziente abbinato. */
  function saveToDocuments(id, fileId) {
    return write(() => {
      const { patientId } = get(id);
      if (!patientId) fail(409, 'Abbina prima il messaggio a un paziente.');
      const { name, mimeType, content, documentId } = file(id, fileId);
      if (documentId) fail(409, 'Questo allegato è già nei documenti del paziente.');
      if (mimeType === unknownType) fail(400, 'Il formato di questo allegato non è ammesso nei documenti.');
      const bytes = Buffer.from(content);
      const document = documents.addWithin(patientId, { name, mimeType, content: bytes, preview: checkContent(mimeType, bytes).preview });
      markSaved.run(document.id, fileId);
      return document;
    });
  }

  return { list, get, changeMany, compose, dispatch, changeDelivery, file, saveToDocuments, senders, settings,
    options: () => ({ senders: senders(), texts: textRows.all().map(({ version: _version, ...row }) => row), limits: mailLimits }) };
}
