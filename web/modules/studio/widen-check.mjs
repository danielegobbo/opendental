// Un vincolo CHECK si allarga solo ricostruendo la tabella (procedura in 12 passi della documentazione SQLite): stesse colonne,
// righe e rowid, chiavi esterne sospese durante la sostituzione e controllate prima del COMMIT. Indici e trigger si ricreano.
// `changes`: coppie [vincolo attuale, vincolo nuovo]. Senza il vincolo attuale non succede nulla.
export function widenChecks(db, table, changes) {
  const definition = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?");
  const pending = () => changes.some(([previous]) => definition.get(table)?.sql.includes(previous));
  if (!pending()) return;
  const pragma = name => Object.values(db.prepare('PRAGMA ' + name).get())[0];
  const foreignKeys = pragma('foreign_keys');
  const legacy = pragma('legacy_alter_table');
  db.exec('PRAGMA foreign_keys = OFF');
  // Con la modalità storica RENAME cambia solo il nome: riferimenti, viste e trigger delle altre tabelle restano come sono.
  db.exec('PRAGMA legacy_alter_table = ON');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (pending()) {
        const broken = () => db.prepare('PRAGMA foreign_key_check').all().length;
        const before = broken();
        const temporary = table + '_widened';
        const sql = changes.reduce((text, [previous, next]) => text.replaceAll(previous, next), definition.get(table).sql)
          .replace(new RegExp('^CREATE TABLE\\s+"?' + table + '"?'), 'CREATE TABLE ' + temporary);
        const attached = db.prepare("SELECT sql FROM sqlite_master WHERE type IN ('index', 'trigger') AND tbl_name = ? AND sql IS NOT NULL").all(table);
        const columns = ['rowid', ...db.prepare(`PRAGMA table_info(${table})`).all().map(column => '"' + column.name + '"')].join(', ');
        db.exec(sql);
        db.exec(`INSERT INTO ${temporary} (${columns}) SELECT ${columns} FROM ${table}`);
        db.exec('DROP TABLE ' + table);
        db.exec(`ALTER TABLE ${temporary} RENAME TO ${table}`);
        for (const item of attached) db.exec(item.sql);
        if (broken() > before) throw new Error(table + ': chiavi esterne non valide dopo la modifica dei limiti.');
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.exec('PRAGMA legacy_alter_table = ' + (legacy ? 'ON' : 'OFF'));
    if (foreignKeys) db.exec('PRAGMA foreign_keys = ON');
  }
}
