import { AsyncLocalStorage } from 'node:async_hooks';

// Utente della richiesta in corso: il server lo imposta all'inizio di ogni richiesta, i trigger lo leggono
// mentre la scrittura avviene, così lo storico è scritto nella stessa transazione della modifica.
export const actorContext = new AsyncLocalStorage();

const tracked = [
  ['startMinute', 'start_minute'], ['operatoryId', 'operatory_id'], ['providerId', 'provider_id'], ['pattern', 'pattern'],
  ['status', "CASE WHEN {}.completed_at IS NOT NULL THEN 'completed' ELSE {}.status END"], ['note', 'note'], ['typeId', 'type_id'],
  ['brokenKind', 'broken_kind'], ['brokenOutcome', 'broken_outcome'],
  ['hygienistId', 'hygienist_id'], ['assistantId', 'assistant_id'], ['isHygiene', 'NULLIF({}.is_hygiene, 0)'], ['color', 'color'],
  ['isNewPatient', 'NULLIF({}.is_new_patient, 0)'], ['timeLocked', 'NULLIF({}.time_locked, 0)'], ['requestedArrival', 'requested_arrival'],
];
const column = (expression, row) => expression.includes('{}') ? expression.replaceAll('{}', row) : row + '.' + expression;
const pairs = (from, to) => tracked.map(([field, expression]) =>
  `SELECT '${field}' AS field, ${from ? column(expression, from) : 'NULL'} AS was, ${to ? column(expression, to) : 'NULL'} AS now`).join(' UNION ALL ');
const changes = (from, to) => `(SELECT json_group_object(field, json_array(was, now)) FROM (${pairs(from, to)}) WHERE was IS NOT now)`;
const actorColumns = "history_actor('sub'), history_actor('name'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

// Trigger temporanei: appartengono a questa connessione, così altri programmi che aprono l'archivio
// (o una versione precedente dopo un ripristino) scrivono senza la funzione history_actor.
// Storico dell'appuntamento: orario, poltrona, operatore, durata, stato con tipo ed esito della disdetta, nota, tipo, conferma
// e campi della scheda (igienista, assistente, igiene, colore, nuovo paziente, orario bloccato, arrivo richiesto).
export function attachAppointmentHistory(db) {
  db.function('history_actor', { deterministic: false }, key => {
    const actor = actorContext.getStore()?.user;
    if (key === 'name') return actor?.name ?? 'Demo locale';
    return actor?.sub ?? 'demo';
  });
  db.exec(`
    CREATE TABLE IF NOT EXISTS appointment_history (
      id INTEGER PRIMARY KEY,
      appointment_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('created', 'updated', 'deleted', 'confirmation')),
      changes TEXT NOT NULL CHECK (json_valid(changes)),
      actor TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS appointment_history_visit ON appointment_history (appointment_id, id DESC);
    CREATE TEMP TRIGGER IF NOT EXISTS appointment_history_insert AFTER INSERT ON appointments BEGIN
      INSERT INTO appointment_history (appointment_id, action, changes, actor, actor_name, occurred_at)
      VALUES (NEW.id, 'created', ${changes(null, 'NEW')}, ${actorColumns});
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS appointment_history_update AFTER UPDATE ON appointments
      WHEN ${changes('OLD', 'NEW')} <> '{}' BEGIN
      INSERT INTO appointment_history (appointment_id, action, changes, actor, actor_name, occurred_at)
      VALUES (NEW.id, 'updated', ${changes('OLD', 'NEW')}, ${actorColumns});
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS appointment_history_delete AFTER DELETE ON appointments BEGIN
      INSERT INTO appointment_history (appointment_id, action, changes, actor, actor_name, occurred_at)
      VALUES (OLD.id, 'deleted', ${changes('OLD', null)}, ${actorColumns});
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS appointment_history_confirmation AFTER INSERT ON appointment_confirmation_events BEGIN
      INSERT INTO appointment_history (appointment_id, action, changes, actor, actor_name, occurred_at)
      SELECT NEW.appointment_id, 'confirmation', json_object('confirmation', json_array(
        COALESCE((SELECT previous.status FROM appointment_confirmation_events AS previous
          WHERE previous.appointment_id = NEW.appointment_id AND previous.id < NEW.id ORDER BY previous.id DESC LIMIT 1), 'pending'),
        NEW.status)), NEW.actor, NEW.actor_name, NEW.occurred_at;
    END;
  `);
  const read = db.prepare(`SELECT action, changes, actor, actor_name AS actorName, occurred_at AS occurredAt
    FROM appointment_history WHERE appointment_id = ? ORDER BY id DESC LIMIT ?`);
  const latestId = db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM appointment_history');
  const eventById = db.prepare('SELECT appointment_id AS appointmentId, action FROM appointment_history WHERE id = ?');
  const mergeEvent = db.prepare('UPDATE appointment_history SET changes = json_patch(changes, ?) WHERE id = ?');
  const insertEvent = db.prepare(`INSERT INTO appointment_history (appointment_id, action, changes, actor, actor_name, occurred_at)
    VALUES (?, ?, ?, history_actor('sub'), history_actor('name'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`);
  // I valori dei campi aggiuntivi stanno in una tabella separata: la loro differenza entra nello storico
  // scritto nella stessa transazione della modifica dell'appuntamento, unendosi all'evento appena creato.
  function recordCustomFields(mark, appointmentId, diff, fallbackAction = 'updated') {
    const entries = Object.entries(diff ?? {});
    if (!entries.length) return;
    const changes = JSON.stringify({ customFields: Object.fromEntries(entries) });
    const id = latestId.get().id;
    const event = id > mark ? eventById.get(id) : null;
    if (event?.appointmentId === appointmentId && ['created', 'updated', 'deleted'].includes(event.action)) {
      mergeEvent.run(changes, id);
    } else {
      insertEvent.run(appointmentId, fallbackAction, changes);
    }
  }
  // Evento scritto dal codice chiamante nella stessa transazione (arrivo, accomodamento, uscita).
  function recordChange(appointmentId, changes, action = 'updated') {
    if (!changes || !Object.keys(changes).length) return;
    insertEvent.run(appointmentId, action, JSON.stringify(changes));
  }
  return {
    list: (appointmentId, limit = 200) => read.all(appointmentId, limit).map(row => ({ ...row, changes: JSON.parse(row.changes) })),
    mark: () => latestId.get().id,
    recordCustomFields,
    recordChange,
  };
}
