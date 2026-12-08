const pageSize = 25;

export function attachProcedureRevisions(db, write) {
  write(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS account_procedure_revisions (
        code TEXT NOT NULL REFERENCES account_procedure_prices(code),
        version INTEGER NOT NULL,
        label TEXT NOT NULL,
        price_cents INTEGER NOT NULL,
        active INTEGER NOT NULL CHECK (active IN (0, 1)),
        category TEXT NOT NULL DEFAULT '',
        operation TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        source_version INTEGER,
        actor TEXT,
        PRIMARY KEY (code, version)
      ) STRICT;
    `);
    const revisions = db.prepare('PRAGMA table_info(account_procedure_revisions)').all();
    if (!revisions.some(column => column.name === 'category')) {
      db.exec("ALTER TABLE account_procedure_revisions ADD COLUMN category TEXT NOT NULL DEFAULT ''");
    }
    db.prepare(`
      INSERT INTO account_procedure_revisions (code, version, label, price_cents, active, category, operation, occurred_at)
      SELECT code, version, label, price_cents, active, category, 'baseline', ? FROM account_procedure_prices
      WHERE NOT EXISTS (SELECT 1 FROM account_procedure_revisions
        WHERE account_procedure_revisions.code = account_procedure_prices.code
          AND account_procedure_revisions.version = account_procedure_prices.version)
    `).run(new Date().toISOString());
  });
  const add = db.prepare(`
    INSERT INTO account_procedure_revisions (code, version, label, price_cents, active, category, operation, occurred_at, source_version, actor)
    SELECT code, version, label, price_cents, active, category, ?, ?, ?, ? FROM account_procedure_prices WHERE code = ?
  `);
  const columns = 'version, label, price_cents AS priceCents, active, category, operation, occurred_at AS occurredAt, source_version AS sourceVersion, actor';
  const get = db.prepare(`SELECT ${columns} FROM account_procedure_revisions WHERE code = ? AND version = ?`);
  const list = db.prepare(`
    SELECT ${columns} FROM account_procedure_revisions
    WHERE code = ? AND (? IS NULL OR version < ?) ORDER BY version DESC LIMIT ${pageSize + 1}
  `);
  return {
    record(code, operation, { sourceVersion = null, actor = null } = {}) {
      add.run(operation, new Date().toISOString(), sourceVersion, actor, code);
    },
    get: (code, version) => get.get(code, version),
    list(code, before) {
      const entries = list.all(code, before, before);
      const revisions = entries.slice(0, pageSize).map(row => ({ ...row, active: Boolean(row.active) }));
      return { revisions, nextBefore: entries.length > pageSize ? revisions.at(-1).version : null };
    },
  };
}
