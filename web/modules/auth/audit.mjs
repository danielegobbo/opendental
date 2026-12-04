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
  const insert = db.prepare(`
    INSERT INTO access_audit (occurred_at, actor, operation, target_id, status)
    VALUES (?, ?, ?, ?, ?)
  `);
  const latest = db.prepare(`
    SELECT sequence, occurred_at AS occurredAt, actor, operation, target_id AS targetId, status
    FROM access_audit ORDER BY sequence DESC LIMIT 100
  `);
  return {
    add({ actor = null, operation, targetId = null, status }) {
      insert.run(new Date().toISOString(), actor, operation, targetId, status);
    },
    latest() { return latest.all().map(row => ({ ...row })); },
  };
}
