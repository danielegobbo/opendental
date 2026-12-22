import { randomUUID } from 'node:crypto';
import { normalizeAddress } from './address.mjs';
import { fileWriter, prepareMail } from './mail-files.mjs';

// Conversazione con il paziente: messaggi ricevuti dal gateway (webhook) e risposte dello staff, che partono dalla coda.
// Le conferme esplicite riguardano il prossimo appuntamento. STOP revoca il consenso al canale.
const confirmWords = new Set(['C', 'CONFERMO', 'CONFIRMO']);
const stopWords = new Set(['STOP', 'CANCELLAMI', 'PARAR']);
const courtesy = new Set(['GRAZIE', 'OBRIGADO', 'OBRIGADA']);

// La parola chiave vale solo se è l'intero messaggio (salvo un «grazie»): «Si può spostare?» non conferma nulla.
// Nelle risposte e-mail il testo citato non conta.
export function keywordOf(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const quote = lines.findIndex(line => /^\s*>/.test(line) || /(?:ha scritto|escreveu|wrote):\s*$/i.test(line));
  const words = (quote < 0 ? lines : lines.slice(0, quote)).join(' ').toUpperCase().split(/\s+/u)
    .map(word => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}?]+$/gu, '')).filter(Boolean);
  if (words.length === 2 && courtesy.has(words[1])) words.pop();
  if (words.length !== 1) return null;
  if (confirmWords.has(words[0])) return 'confirm';
  return stopWords.has(words[0]) ? 'stop' : null;
}

export function attachPatientMessages(db, write, { outbox, confirmNext, revokeConsent }) {
  write(() => {
    db.exec(`
    CREATE TABLE IF NOT EXISTS patient_messages (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT REFERENCES patients(id),
      direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
      channel TEXT NOT NULL CHECK (channel IN ('sms', 'email')),
      address TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      provider_id TEXT UNIQUE,
      outbound_id TEXT REFERENCES outbound_messages(id),
      action TEXT NOT NULL DEFAULT '' CHECK (action IN ('', 'confirmed', 'already-confirmed', 'no-appointment', 'stop')),
      actor TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      read_at TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_messages_thread ON patient_messages (patient_id, created_at);
    CREATE INDEX IF NOT EXISTS patient_messages_unread ON patient_messages (direction, read_at);
    `);
    prepareMail(db);
  });
  const saveFiles = fileWriter(db);
  const setCopies = db.prepare('UPDATE patient_messages SET recipients = ?, cc = ? WHERE id = ?');
  const insert = db.prepare(`INSERT INTO patient_messages (id, patient_id, direction, channel, address, subject, body, provider_id,
    outbound_id, action, actor, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const byProvider = db.prepare('SELECT id, patient_id AS patientId, action FROM patient_messages WHERE provider_id = ?');
  const assign = db.prepare('UPDATE patient_messages SET patient_id = ? WHERE id = ? AND patient_id IS NULL');
  const dismiss = db.prepare('UPDATE patient_messages SET read_at = ? WHERE id = ? AND patient_id IS NULL AND read_at IS NULL');
  // Abbinamento per recapito, tra le schede non unite ad altre: vale solo se il paziente è uno solo.
  db.function('message_phone', { deterministic: true }, value => normalizeAddress('sms', value));
  const byPhone = db.prepare(`SELECT p.id FROM patients p
    LEFT JOIN patient_registration r ON r.patient_id = p.id
    WHERE r.merged_at IS NULL AND message_phone(p.phone) = ?`);
  const byEmail = db.prepare(`SELECT p.id FROM patients p JOIN patient_registration r ON r.patient_id = p.id
    WHERE r.merged_at IS NULL AND lower(trim(r.email)) = ?`);
  const thread = db.prepare(`SELECT * FROM (SELECT m.rowid AS seq, m.id, m.direction, m.channel, m.address, m.subject, m.body, m.action, m.actor,
      m.created_at AS createdAt, m.read_at AS readAt, COALESCE(q.state, o.state) AS deliveryState, COALESCE(q.last_error, o.last_error) AS deliveryError,
      (SELECT json_group_array(json_object('id', f.id, 'name', f.name, 'sizeBytes', f.size_bytes)) FROM message_files f WHERE f.message_id = m.id) AS files
    FROM patient_messages m LEFT JOIN outbound_messages o ON o.id = m.outbound_id LEFT JOIN mail_queue q ON q.message_id = m.id
    WHERE m.patient_id = ? ORDER BY m.created_at DESC, m.rowid DESC LIMIT 200) ORDER BY createdAt, seq`);
  const unreadOf = db.prepare(`SELECT count(*) AS total FROM patient_messages WHERE patient_id = ? AND direction = 'in' AND read_at IS NULL AND hidden_at IS NULL`);
  const markRead = db.prepare(`UPDATE patient_messages SET read_at = ? WHERE patient_id = ? AND direction = 'in' AND read_at IS NULL`);
  const unmatchedRows = db.prepare(`SELECT id, channel, address, subject, body, created_at AS createdAt FROM patient_messages
    WHERE patient_id IS NULL AND direction = 'in' AND read_at IS NULL AND hidden_at IS NULL ORDER BY created_at DESC LIMIT 50`);
  const unreadRows = db.prepare(`SELECT m.patient_id AS patientId, p.first_name AS firstName, p.last_name AS lastName,
      count(*) AS total, max(m.created_at) AS lastAt
    FROM patient_messages m JOIN patients p ON p.id = m.patient_id
    WHERE m.direction = 'in' AND m.read_at IS NULL AND m.hidden_at IS NULL GROUP BY m.patient_id ORDER BY lastAt DESC LIMIT 100`);

  function matches(channel, from) {
    const address = normalizeAddress(channel, from);
    if (!address) return [];
    const rows = channel === 'sms' ? byPhone.all(address) : byEmail.all(address.toLowerCase());
    return rows.map(row => row.id);
  }

  // Messaggio dal gateway, già autenticato. Con più schede sullo stesso recapito (per esempio una famiglia) resta da
  // abbinare a mano; STOP vale comunque per tutte, perché riguarda il recapito.
  function receive({ providerId, channel, from, subject = '', text, recipients = '', cc = '', files = [] }, now = Math.floor(Date.now() / 60_000)) {
    return write(() => {
      const existing = byProvider.get(providerId);
      if (existing) return { id: existing.id, patientId: existing.patientId, action: existing.action, duplicate: true };
      const found = matches(channel, from);
      const patientId = found.length === 1 ? found[0] : null;
      const keyword = keywordOf(text);
      let action = '';
      if (keyword === 'confirm' && patientId) action = confirmNext(patientId, now);
      if (keyword === 'stop' && found.length) {
        for (const id of found) revokeConsent(id, channel);
        action = 'stop';
      }
      const id = randomUUID();
      insert.run(id, patientId, 'in', channel, from, subject, text, providerId, null, action, '', new Date().toISOString(), null);
      if (recipients || cc) setCopies.run(recipients, cc, id);
      saveFiles(id, files);
      return { id, patientId, action };
    });
  }

  // Messaggio dello studio: accodato e visibile subito nella conversazione con lo stato di consegna.
  // shown sostituisce il testo nella conversazione (per esempio per un link personale).
  function sendWithin(patientId, { kind, channel, address, subject = '', text, shown = text }, actor) {
    const outboundId = outbox.enqueueWithin({ patientId, kind, channel, address, subject, body: text }, actor);
    insert.run(randomUUID(), patientId, 'out', channel, address, subject, shown, null, outboundId, '', actor,
      new Date().toISOString(), null);
    return outboundId;
  }

  function send(patientId, payload, actor) {
    return write(() => sendWithin(patientId, payload, actor));
  }

  return {
    receive, send, sendWithin,
    thread: patientId => ({
      messages: thread.all(patientId).map(({ seq: _seq, files, ...row }) => ({ ...row, files: JSON.parse(files) })),
      unread: unreadOf.get(patientId).total,
    }),
    markRead: patientId => markRead.run(new Date().toISOString(), patientId).changes,
    unmatched: () => unmatchedRows.all().map(row => ({ ...row })),
    unread: () => unreadRows.all().map(row => ({ ...row })),
    // Messaggi senza paziente: abbinamento a mano oppure archiviazione.
    assign: (id, patientId) => assign.run(patientId, id).changes > 0,
    dismiss: id => dismiss.run(new Date().toISOString(), id).changes > 0,
  };
}
