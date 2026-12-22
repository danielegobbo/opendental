import { randomUUID } from 'node:crypto';

// Messaggi interni tra colleghi e postazioni, come quelli del modulo Manage del desktop: testo o messaggio predefinito,
// con un dettaglio facoltativo, e conferma di lettura. Postazioni, messaggi e dettagli sono categorie delle Definizioni.
export class IntercomError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'IntercomError';
    this.status = status;
  }
}

const dayMs = 86_400_000;

export function attachIntercom(db, write, { definitions }) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS staff_messages (
      id TEXT PRIMARY KEY NOT NULL,
      sender_sub TEXT NOT NULL,
      sender TEXT NOT NULL,
      to_kind TEXT NOT NULL CHECK (to_kind IN ('user', 'station', 'all')),
      to_id TEXT NOT NULL DEFAULT '',
      to_name TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      extra TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      acked_at TEXT,
      acked_by TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS staff_messages_date ON staff_messages (created_at);
    CREATE INDEX IF NOT EXISTS staff_messages_pending ON staff_messages (to_kind, to_id) WHERE acked_at IS NULL;
  `));
  const columns = `id, sender_sub AS senderId, sender, to_kind AS toKind, to_id AS toId, to_name AS toName, text, extra, created_at AS createdAt,
    acked_at AS ackedAt, acked_by AS ackedBy`;
  const byId = db.prepare(`SELECT ${columns} FROM staff_messages WHERE id = ?`);
  const insert = db.prepare('INSERT INTO staff_messages (id, sender_sub, sender, to_kind, to_id, to_name, text, extra, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const acknowledge = db.prepare('UPDATE staff_messages SET acked_at = ?, acked_by = ? WHERE id = ? AND acked_at IS NULL');
  // Un messaggio a una persona lo vedono solo mittente e destinatario; quelli a una postazione o a tutti, chiunque usi i messaggi.
  const rows = db.prepare(`SELECT ${columns} FROM staff_messages
    WHERE created_at >= $since AND (to_kind <> 'user' OR to_id = $me OR sender_sub = $me)
      AND ($person IS NULL OR sender_sub = $person OR (to_kind = 'user' AND to_id = $person))
      AND ($acked = 1 OR acked_at IS NULL)
    ORDER BY created_at DESC, rowid DESC LIMIT 200`);
  // Da mostrare subito: per la persona, per le postazioni scelte nel browser e per tutti tranne chi scrive.
  const waiting = db.prepare(`SELECT ${columns} FROM staff_messages WHERE acked_at IS NULL AND created_at >= $since AND (
      (to_kind = 'user' AND to_id = $me) OR (to_kind = 'station' AND to_id IN (SELECT value FROM json_each($stations)))
      OR (to_kind = 'all' AND sender_sub <> $me)) ORDER BY created_at, rowid LIMIT 50`);
  const confirmed = db.prepare('SELECT MAX(acked_at) AS at FROM staff_messages WHERE sender_sub = ?');
  const since = (days, now) => new Date(now - days * dayMs).toISOString();

  function definition(category, id, label) {
    const entry = definitions.get(category, id);
    if (!entry?.active) throw new IntercomError(400, label);
    return entry.name;
  }

  function recipient(to, people) {
    if (to?.kind === 'all') return { kind: 'all', id: '', name: '' };
    if (to?.kind === 'station') return { kind: 'station', id: to.id, name: definition('staff-recipient', to.id, 'Scegli una postazione disponibile.') };
    const person = to?.kind === 'user' && people.find(item => item.id === to.id);
    if (!person) throw new IntercomError(400, 'Scegli a chi inviare il messaggio.');
    return { kind: 'user', id: person.id, name: person.name };
  }

  return {
    send(body, sender, people) {
      const to = recipient(body.to, people);
      const typed = body.text ?? '';
      if (typeof typed !== 'string' || typed.trim().length > 500 || /[\p{Cc}--[\n\r\t]]/v.test(typed)) {
        throw new IntercomError(400, 'Il messaggio può avere al massimo 500 caratteri.');
      }
      // Il messaggio predefinito e il testo scritto si possono usare insieme.
      const preset = body.messageId ? definition('staff-message', body.messageId, 'Scegli un messaggio disponibile.') : '';
      const text = [preset, typed.trim()].filter(Boolean).join(' · ');
      if (!text) throw new IntercomError(400, 'Scrivi un messaggio o scegline uno predefinito.');
      const extra = body.extraId ? definition('staff-extra', body.extraId, 'Scegli un dettaglio disponibile.') : '';
      const id = randomUUID();
      return write(() => {
        insert.run(id, sender.sub, sender.name, to.kind, to.id, to.name, text, extra, new Date().toISOString());
        return { ...byId.get(id) };
      });
    },
    list({ me, person = null, days = 1, acked = false, now = Date.now() }) {
      if (!Number.isInteger(days) || days < 1 || days > 366) throw new IntercomError(400, 'Indica un numero di giorni da 1 a 366.');
      return rows.all({ $me: me, $person: person, $since: since(days, now), $acked: Number(acked) }).map(row => ({ ...row }));
    },
    // Gli avvisi si fermano dopo una settimana: i messaggi più vecchi restano nell'elenco.
    waiting: (me, stations = [], now = Date.now()) => waiting.all({ $me: me, $stations: JSON.stringify(stations), $since: since(7, now) }).map(row => ({ ...row })),
    // Ultima conferma dei messaggi inviati: la pagina di chi ha scritto si aggiorna quando cambia.
    lastConfirmation: me => confirmed.get(me).at,
    // Conferma di lettura: a una persona conferma solo lei, a una postazione o a tutti la prima persona che la dà.
    ack(id, reader) {
      return write(() => {
        const message = byId.get(id);
        if (!message || (message.toKind === 'user' && ![message.toId, message.senderId].includes(reader.sub))) throw new IntercomError(404, 'Messaggio non trovato.');
        if (message.toKind === 'user' && message.toId !== reader.sub) throw new IntercomError(403, 'Solo il destinatario può confermare il messaggio.');
        acknowledge.run(new Date().toISOString(), reader.name, id);
        return { ...byId.get(id) };
      });
    },
  };
}
