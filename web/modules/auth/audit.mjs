import { createHash } from 'node:crypto';
import { localMinuteOfDay } from '../agenda/public/studio-zone.mjs';
import { studioClock } from '../studio/clock.mjs';
import { auditCategory, isAuditCategory, summarizeCategories } from '../audit/categories.mjs';

const genesis = '0'.repeat(64);
const outcomes = {
  ok: 'status < 400',
  denied: 'status IN (401, 403)',
  error: 'status >= 400 AND status NOT IN (401, 403)',
};

// Ogni evento include l'hash del precedente: una modifica o cancellazione interrompe la catena.
// Il dettaglio (valori prima e dopo) entra nell'hash solo se presente: gli eventi precedenti restano verificabili.
function eventHash(previous, { sequence, occurredAt, actor, operation, targetId, status, detail = null }) {
  const fields = [previous, sequence, occurredAt, actor, operation, targetId, status];
  if (detail !== null) fields.push(detail);
  return createHash('sha256')
    .update(JSON.stringify(fields))
    .digest('hex');
}

// Valori testuali oltre 300 caratteri sono accorciati; al massimo 40 campi per evento.
const clip = value => typeof value === 'string' && value.length > 300 ? value.slice(0, 300) + '…' : value ?? null;
function auditDetail(changes) {
  const entries = Object.entries(changes ?? {}).slice(0, 40);
  return entries.length ? JSON.stringify(Object.fromEntries(entries.map(([key, [before, after]]) => [key, [clip(before), clip(after)]]))) : null;
}

// Il dettaglio è un oggetto { campo: [prima, dopo] }; senza modifiche registrate il campo manca.
function publicEvent({ detail, ...row }) {
  const event = { ...row, category: auditCategory(row.operation) };
  return detail ? { ...event, changes: JSON.parse(detail) } : event;
}

export function attachAuditStore(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS access_audit (
      sequence INTEGER PRIMARY KEY,
      occurred_at TEXT NOT NULL,
      actor TEXT,
      operation TEXT NOT NULL,
      target_id TEXT,
      status INTEGER NOT NULL
    ) STRICT
  `);
  // Con l'agenda nello stesso archivio, il filtro per paziente comprende anche gli eventi sui suoi appuntamenti.
  const withAppointments = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'appointments'").get());
  const targetFilter = withAppointments
    ? '($targetId IS NULL OR target_id = $targetId OR target_id IN (SELECT id FROM appointments WHERE patient_id = $targetId))'
    : '($targetId IS NULL OR target_id = $targetId)';
  const columns = `sequence, occurred_at AS occurredAt, actor, operation, target_id AS targetId, status, detail`;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('PRAGMA table_info(access_audit)').all().some(column => column.name === 'hash')) {
      db.exec('ALTER TABLE access_audit ADD COLUMN hash TEXT');
    }
    if (!db.prepare('PRAGMA table_info(access_audit)').all().some(column => column.name === 'detail')) {
      db.exec('ALTER TABLE access_audit ADD COLUMN detail TEXT');
    }
    // Gli eventi precedenti alla catena vengono collegati una volta, nell'ordine di registrazione.
    const missing = db.prepare(`SELECT ${columns} FROM access_audit WHERE hash IS NULL ORDER BY sequence`).all();
    if (missing.length) {
      const setHash = db.prepare('UPDATE access_audit SET hash = ? WHERE sequence = ?');
      const before = db.prepare('SELECT hash FROM access_audit WHERE sequence < ? AND hash IS NOT NULL ORDER BY sequence DESC LIMIT 1');
      let previous = before.get(missing[0].sequence)?.hash ?? genesis;
      for (const row of missing) {
        previous = eventHash(previous, row);
        setHash.run(previous, row.sequence);
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  const insert = db.prepare(`
    INSERT INTO access_audit (occurred_at, actor, operation, target_id, status, detail)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const setHash = db.prepare('UPDATE access_audit SET hash = ? WHERE sequence = ?');
  const lastHash = db.prepare('SELECT hash FROM access_audit WHERE sequence < ? ORDER BY sequence DESC LIMIT 1');
  const latest = db.prepare(`SELECT ${columns} FROM access_audit ORDER BY sequence DESC LIMIT 100`);
  const filters = outcome => `
    WHERE ($before IS NULL OR sequence < $before)
      AND ($actor IS NULL OR actor = $actor)
      AND ($operation IS NULL OR operation = $operation)
      AND ($operations IS NULL OR operation IN (SELECT value FROM json_each($operations)))
      AND ${targetFilter}
      AND ($from IS NULL OR occurred_at >= $from)
      AND ($to IS NULL OR occurred_at < $to)
      ${outcome ? 'AND ' + outcomes[outcome] : ''}`;
  const knownOperations = db.prepare('SELECT DISTINCT operation FROM access_audit');
  const pages = new Map();
  const pageFor = (outcome, limit) => {
    const key = (outcome ?? '') + ':' + limit;
    if (!pages.has(key)) pages.set(key, db.prepare(`SELECT ${columns} FROM access_audit ${filters(outcome)}
      ORDER BY sequence DESC LIMIT $size`));
    return pages.get(key);
  };
  const chain = db.prepare(`SELECT ${columns}, hash FROM access_audit ORDER BY sequence`);
  const byOperation = db.prepare(`SELECT operation, COUNT(*) AS total,
      SUM(CASE WHEN status IN (401, 403) THEN 1 ELSE 0 END) AS denied,
      SUM(CASE WHEN status >= 400 AND status NOT IN (401, 403) THEN 1 ELSE 0 END) AS errors
    FROM access_audit WHERE ($from IS NULL OR occurred_at >= $from) AND ($to IS NULL OR occurred_at < $to)
      AND ${targetFilter}
    GROUP BY operation ORDER BY total DESC, operation`);
  const deniedByActor = db.prepare(`SELECT COALESCE(actor, '') AS actor, COUNT(*) AS denied, MAX(occurred_at) AS lastAt
    FROM access_audit WHERE status IN (401, 403) AND ($from IS NULL OR occurred_at >= $from) AND ($to IS NULL OR occurred_at < $to)
      AND ${targetFilter}
    GROUP BY actor ORDER BY denied DESC, actor LIMIT 20`);

  // Ora locale dello studio di un evento: il fuso è letto una volta per ogni calcolo delle segnalazioni.
  const clock = studioClock(db);
  let alertZone = 'UTC';
  db.function('audit_local_hour', iso => Math.floor(localMinuteOfDay(Math.floor(Date.parse(iso) / 60_000), alertZone) / 60));
  // Segnalazioni: molte schede diverse in un'ora, attività fuori dalle 6-22 locali e accessi negati ripetuti.
  const range = `($from IS NULL OR occurred_at >= $from) AND ($to IS NULL OR occurred_at < $to)`;
  const manyTargets = db.prepare(`SELECT actor, substr(occurred_at, 1, 13) AS hour, COUNT(DISTINCT target_id) AS total
    FROM access_audit WHERE actor IS NOT NULL AND target_id IS NOT NULL AND status < 400 AND ${range}
    GROUP BY actor, hour HAVING total >= $threshold ORDER BY total DESC, hour DESC LIMIT 20`);
  const offHours = db.prepare(`SELECT actor, COUNT(*) AS total, MAX(occurred_at) AS lastAt
    FROM access_audit WHERE actor IS NOT NULL AND audit_local_hour(occurred_at) NOT BETWEEN 6 AND 21 AND ${range}
    GROUP BY actor ORDER BY total DESC LIMIT 20`);
  const deniedBurst = db.prepare(`SELECT COALESCE(actor, '') AS actor, COUNT(*) AS total, MAX(occurred_at) AS lastAt
    FROM access_audit WHERE status IN (401, 403) AND ${range} GROUP BY actor HAVING total >= $threshold ORDER BY total DESC LIMIT 20`);
  function alerts({ from = null, to = null, targetThreshold = 20, deniedThreshold = 5 } = {}) {
    alertZone = clock.timeZone();
    return [
      ...manyTargets.all({ from, to, threshold: targetThreshold }).map(row => ({ kind: 'many-targets', actor: row.actor, total: row.total, at: row.hour + ':00:00.000Z' })),
      ...offHours.all({ from, to }).map(row => ({ kind: 'off-hours', actor: row.actor, total: row.total, at: row.lastAt })),
      ...deniedBurst.all({ from, to, threshold: deniedThreshold }).map(row => ({ kind: 'denied', actor: row.actor || null, total: row.total, at: row.lastAt })),
    ];
  }

  function readFilters({ before = null, actor = null, operation = null, targetId = null, from = null, to = null, outcome = null, category = null }) {
    if ((outcome !== null && !Object.hasOwn(outcomes, outcome)) || (category !== null && !isAuditCategory(category))) {
      throw new TypeError('Filtri del registro non validi.');
    }
    // La categoria seleziona le operazioni registrate che le appartengono.
    const operations = category === null ? null
      : JSON.stringify(knownOperations.all().map(row => row.operation).filter(name => auditCategory(name) === category));
    return { params: { before, actor, operation, operations, targetId, from, to }, outcome };
  }

  // Storico di un documento: modifiche riuscite con il suo riferimento, anche nella scheda da cui è stato spostato.
  const recordEvents = db.prepare(`SELECT ${columns} FROM access_audit WHERE target_id = $targetId AND status < 400 AND operation LIKE 'documents:%'
    AND detail IS NOT NULL AND (instr(detail, $record) > 0 OR instr(detail, '"' || substr($record, 1, 8) || '.') > 0) ORDER BY sequence`);
  function forRecord(targetId, record) {
    const events = new Map();
    // L'acquisizione ha come riferimento il documento appena creato, le altre modifiche il paziente.
    const pending = [targetId, record];
    for (const patient of pending) {
      for (const row of recordEvents.all({ $targetId: patient, $record: record })) {
        const { changes, ...event } = publicEvent(row);
        const prefix = record.slice(0, 8) + '.';
        const own = changes.record?.includes(record) || changes.immagini ? Object.entries(changes).filter(([field]) => field !== 'record' && field !== 'immagini')
          : Object.entries(changes).filter(([field]) => field.startsWith(prefix)).map(([field, values]) => [field.slice(prefix.length), values]);
        const kind = !changes.record || changes.record.includes(record) || changes.immagini ? Object.fromEntries(own).createdAt?.[0] === null ? 'created' : 'changed' : null;
        const from = changes.paziente?.[0];
        if (from && !pending.includes(from)) pending.push(from);
        // Lo spostamento è registrato in entrambe le schede: basta una volta.
        const key = changes.paziente ? 'move:' + changes.paziente.join() + event.occurredAt.slice(0, 19) : event.sequence;
        if (own.length && kind) events.set(key, { sequence: event.sequence, occurredAt: event.occurredAt, actor: event.actor, kind, changes: Object.fromEntries(own) });
      }
    }
    return [...events.values()].sort((a, b) => b.sequence - a.sequence).slice(0, 200);
  }

  return {
    forRecord,
    add({ actor = null, operation, targetId = null, status, changes = null }) {
      const detail = auditDetail(changes);
      db.exec('SAVEPOINT audit_add');
      try {
        const occurredAt = new Date().toISOString();
        const { lastInsertRowid } = insert.run(occurredAt, actor, operation, targetId, status, detail);
        const sequence = Number(lastInsertRowid);
        const previous = lastHash.get(sequence)?.hash ?? genesis;
        setHash.run(eventHash(previous, { sequence, occurredAt, actor, operation, targetId, status, detail }), sequence);
        db.exec('RELEASE audit_add');
      } catch (error) {
        db.exec('ROLLBACK TO audit_add');
        db.exec('RELEASE audit_add');
        throw error;
      }
    },
    latest() { return latest.all().map(publicEvent); },
    page(options) {
      const { params, outcome } = readFilters(options);
      const size = 50;
      const events = pageFor(outcome, 'page').all({ ...params, size: size + 1 }).map(publicEvent);
      const next = events.length > size ? events[size - 1].sequence : null;
      return { events: events.slice(0, size), next };
    },
    // Esportazione limitata: oltre il limite il chiamante restringe i filtri.
    export(options, limit = 10_000) {
      const { params, outcome } = readFilters({ ...options, before: null });
      const events = pageFor(outcome, 'export').all({ ...params, size: limit + 1 }).map(publicEvent);
      return { events: events.slice(0, limit), truncated: events.length > limit };
    },
    summary({ targetId = null, from = null, to = null } = {}) {
      const operations = byOperation.all({ targetId, from, to }).map(row => ({ ...row, category: auditCategory(row.operation) }));
      return {
        operations, categories: summarizeCategories(operations),
        deniedActors: deniedByActor.all({ targetId, from, to }).map(row => ({ ...row, actor: row.actor || null })),
        ...(targetId === null && { alerts: alerts({ from, to }) }),
      };
    },
    alerts,
    verify() {
      let previous = genesis;
      let checked = 0;
      for (const row of chain.iterate()) {
        const { hash, ...event } = row;
        previous = eventHash(previous, event);
        if (hash !== previous) return { ok: false, checked, brokenAt: row.sequence };
        checked++;
      }
      return { ok: true, checked, brokenAt: null };
    },
  };
}
