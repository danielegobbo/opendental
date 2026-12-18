import { randomUUID } from 'node:crypto';
import { availableChannels } from './gateways.mjs';

// Coda persistente dei messaggi in uscita (campagne di richiamo, risposte ai pazienti, link di prenotazione).
// Stati: pending → sending (lease di 2 minuti) → sent, oppure di nuovo pending con attesa crescente;
// dopo 5 tentativi failed. Un messaggio può essere annullato (cancelled) o riproposto dallo staff.
const maxAttempts = 5;
export const historyNotes = {
  recall: 'Campagna richiami: messaggio consegnato al gateway',
  reply: 'Messaggio dalla scheda Messaggi',
  booking: 'Prenotazione online: messaggio consegnato al gateway',
};

export function attachOutbox(db, write, { recordDelivery } = {}) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS outbound_messages (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      kind TEXT NOT NULL CHECK (kind IN ('recall', 'reply', 'booking')),
      channel TEXT NOT NULL CHECK (channel IN ('sms', 'email')),
      address TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      recall_id TEXT,
      state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'sent', 'failed', 'cancelled')),
      attempts INTEGER NOT NULL DEFAULT 0,
      retry_minute INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      actor TEXT NOT NULL,
      created_at TEXT NOT NULL,
      sent_at TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS outbound_messages_due ON outbound_messages (state, retry_minute);
    CREATE INDEX IF NOT EXISTS outbound_messages_patient ON outbound_messages (patient_id, created_at);
  `));
  const insert = db.prepare(`INSERT INTO outbound_messages (id, patient_id, kind, channel, address, subject, body, recall_id,
    state, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`);
  const columns = `m.id, m.patient_id AS patientId, m.kind, m.channel, m.address, m.subject, m.body, m.recall_id AS recallId,
    m.state, m.attempts, m.retry_minute AS retryMinute, m.last_error AS lastError, m.actor, m.created_at AS createdAt,
    m.sent_at AS sentAt, m.version`;
  const byId = db.prepare(`SELECT ${columns} FROM outbound_messages m WHERE m.id = ?`);
  const expire = db.prepare(`UPDATE outbound_messages SET state = CASE WHEN attempts >= ${maxAttempts} THEN 'failed' ELSE 'pending' END,
    last_error = CASE WHEN last_error = '' THEN 'lease' ELSE last_error END, version = version + 1
    WHERE state = 'sending' AND retry_minute <= ?`);
  const due = db.prepare(`SELECT ${columns} FROM outbound_messages m
    WHERE m.state = 'pending' AND m.retry_minute <= ? AND ((m.channel = 'sms' AND ?) OR (m.channel = 'email' AND ?))
    ORDER BY m.retry_minute, m.created_at LIMIT 1`);
  // Verifica al momento dell'invio: consenso negato o decesso registrati dopo l'accodamento fermano il messaggio.
  let blockQuery;
  // Rifiuto dei richiami registrato in anagrafica dopo l'accodamento: il messaggio non parte.
  const blockOf = (patientId, channel, kind) => {
    blockQuery ??= db.prepare(`SELECT COALESCE(deceased_on, '') AS deceasedOn, consent_sms AS consentSms, consent_email AS consentEmail,
      COALESCE(message_opt_outs, '') AS optOuts FROM patient_registration WHERE patient_id = ?`);
    const row = blockQuery.get(patientId);
    if (!row) return null;
    if (row.deceasedOn) return 'deceased';
    if ((channel === 'sms' ? row.consentSms : row.consentEmail) === 'no') return 'consent';
    if (kind === 'recall' && row.optOuts.split(',').includes('recall')) return 'opt-out';
    return null;
  };
  const claim = db.prepare(`UPDATE outbound_messages SET state = 'sending', attempts = attempts + 1, retry_minute = ?,
    version = version + 1 WHERE id = ? AND state = 'pending'`);
  const cancelBlocked = db.prepare(`UPDATE outbound_messages SET state = 'cancelled', last_error = ?, version = version + 1
    WHERE id = ? AND state = 'pending'`);
  const markSent = db.prepare(`UPDATE outbound_messages SET state = 'sent', sent_at = ?, last_error = '', version = version + 1
    WHERE id = ? AND state = 'sending'`);
  const markFailed = db.prepare(`UPDATE outbound_messages SET state = ?, retry_minute = ?, last_error = ?, version = version + 1
    WHERE id = ? AND state = 'sending'`);
  const retryRow = db.prepare(`UPDATE outbound_messages SET state = 'pending', attempts = 0, retry_minute = 0, last_error = '',
    version = version + 1 WHERE id = ? AND version = ? AND state IN ('failed', 'cancelled') AND last_error <> 'address'`);
  const cancelRow = db.prepare(`UPDATE outbound_messages SET state = 'cancelled', last_error = 'staff', version = version + 1
    WHERE id = ? AND version = ? AND state IN ('pending', 'failed')`);
  const cancelAddress = db.prepare(`UPDATE outbound_messages SET state = 'cancelled', last_error = 'address', version = version + 1
    WHERE patient_id = ? AND channel = ? AND state IN ('pending', 'failed')`);
  const listRows = db.prepare(`SELECT ${columns}, p.first_name AS firstName, p.last_name AS lastName
    FROM outbound_messages m JOIN patients p ON p.id = m.patient_id
    WHERE ($state IS NULL OR m.state = $state) ORDER BY m.created_at DESC, m.rowid DESC LIMIT 100`);
  const countRows = db.prepare('SELECT state, count(*) AS total FROM outbound_messages GROUP BY state');
  const active = db.prepare(`SELECT 1 FROM outbound_messages WHERE patient_id = ? AND kind = ? AND state IN ('pending', 'sending', 'failed') LIMIT 1`);

  // Accoda un messaggio. Chiamata nella transazione del chiamante.
  function enqueueWithin({ patientId, kind, channel, address, subject = '', body, recallId = null }, actor) {
    const id = randomUUID();
    insert.run(id, patientId, kind, channel, address, subject, body, recallId, actor, new Date().toISOString());
    return id;
  }

  // Campagna: tutti i messaggi o nessuno.
  function enqueueAll(entries, actor) {
    if (entries.length) write(() => entries.forEach(entry => enqueueWithin(entry, actor)));
  }

  // Invio dal timer del server: al massimo 25 messaggi per passaggio, uno alla volta.
  async function dispatch(gateways = {}, now = Math.floor(Date.now() / 60_000)) {
    const channels = availableChannels(gateways);
    if (!channels.length) return 0;
    let sent = 0;
    for (let index = 0; index < 25; index++) {
      const item = write(() => {
        expire.run(now);
        const row = due.get(now, Number(channels.includes('sms')), Number(channels.includes('email')));
        if (!row) return null;
        const blocked = blockOf(row.patientId, row.channel, row.kind);
        if (blocked) {
          cancelBlocked.run(blocked, row.id);
          return { skipped: true };
        }
        claim.run(now + 2, row.id);
        return row;
      });
      if (!item) break;
      if (item.skipped) continue;
      try {
        await gateways[item.channel].send({ to: item.address, subject: item.subject, text: item.body, key: item.id });
      } catch (error) {
        const attempts = item.attempts + 1;
        markFailed.run(attempts >= maxAttempts ? 'failed' : 'pending', now + 5 * attempts, String(error?.code ?? 'error').slice(0, 40), item.id);
        continue;
      }
      sent++;
      const complete = record => write(() => {
        if (markSent.run(new Date().toISOString(), item.id).changes && record) recordDelivery?.({ ...item, note: historyNotes[item.kind] });
      });
      try {
        complete(true);
      } catch (error) {
        // Il messaggio è già partito: resta inviato anche senza la riga nello storico, per non spedirlo due volte.
        console.error('Storico dei messaggi:', error.code ?? error.name);
        complete(false);
      }
    }
    return sent;
  }

  function change(id, version, action) {
    if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('Versione del messaggio non valida.');
    const statement = action === 'retry' ? retryRow : action === 'cancel' ? cancelRow : null;
    if (!statement) throw new TypeError('Scegli se riprovare o annullare il messaggio.');
    if (statement.run(id, version).changes) return byId.get(id);
    return byId.get(id) ? 'stale' : 'missing';
  }

  return {
    enqueueWithin, enqueueAll, dispatch, change,
    // Recapito cambiato in anagrafica: i messaggi in attesa sono diretti a quello precedente e non devono partire.
    addressChangedWithin: (patientId, channel) => cancelAddress.run(patientId, channel).changes,
    get: id => byId.get(id) ?? null,
    // I messaggi di prenotazione possono contenere il link personale del paziente: il testo resta fuori dall'elenco.
    list: (state = null) => listRows.all({ state }).map(({ body, ...row }) => ({ ...row, ...(row.kind !== 'booking' && { body }) })),
    counts: () => Object.fromEntries(countRows.all().map(row => [row.state, row.total])),
    hasActive: (patientId, kind) => Boolean(active.get(patientId, kind)),
  };
}
