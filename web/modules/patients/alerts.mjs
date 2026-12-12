import { randomUUID } from 'node:crypto';

// Avvisi del paziente mostrati all'apertura della scheda (es. "Pagamento anticipato", "Ansia odontoiatrica").
export const alertSeverities = ['info', 'warning', 'medical'];

const alertsTable = name => `
    CREATE TABLE IF NOT EXISTS ${name} (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      text TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (length(severity) BETWEEN 1 AND 40),
      author TEXT NOT NULL,
      created_at TEXT NOT NULL,
      archived_at TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;`;

// La categoria dell'avviso (colonna severity) è una voce delle Definizioni (alert-category): medical, warning e info
// sono le voci storiche con icona dedicata, le altre usano il colore configurato.
export function attachPatientAlerts(db) {
  const existing = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'patient_alerts'").get();
  if (existing?.sql.includes("CHECK (severity IN")) {
    db.exec(`BEGIN IMMEDIATE;
      ${alertsTable('patient_alerts_new')}
      INSERT INTO patient_alerts_new SELECT id, patient_id, text, severity, author, created_at, archived_at, version FROM patient_alerts;
      DROP TABLE patient_alerts;
      ALTER TABLE patient_alerts_new RENAME TO patient_alerts;
      COMMIT;`);
  }
  db.exec(`${alertsTable('patient_alerts')}
    CREATE INDEX IF NOT EXISTS patient_alerts_patient ON patient_alerts (patient_id, archived_at);
  `);
  const hasDefinitions = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_definitions'").get());
  const order = hasDefinitions
    ? `COALESCE((SELECT d.position FROM studio_definitions d WHERE d.category = 'alert-category' AND d.id = severity), 999)`
    : "CASE severity WHEN 'medical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END";
  const read = db.prepare(`SELECT id, text, severity, author, created_at AS createdAt, version FROM patient_alerts
    WHERE patient_id = ? AND archived_at IS NULL
    ORDER BY ${order}, created_at DESC`);
  const category = hasDefinitions && db.prepare("SELECT 1 FROM studio_definitions WHERE category = 'alert-category' AND id = ? AND active = 1");
  const isCategory = value => typeof value === 'string' && (category ? Boolean(category.get(value)) : alertSeverities.includes(value));
  const count = db.prepare('SELECT COUNT(*) AS total FROM patient_alerts WHERE patient_id = ? AND archived_at IS NULL');
  const insert = db.prepare(`INSERT INTO patient_alerts (id, patient_id, text, severity, author, created_at) VALUES (?, ?, ?, ?, ?, ?)`);
  const archive = db.prepare(`UPDATE patient_alerts SET archived_at = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ? AND archived_at IS NULL`);
  const exists = db.prepare('SELECT 1 FROM patient_alerts WHERE patient_id = ? AND id = ?');

  return {
    list: patientId => read.all(patientId).map(row => ({ ...row })),
    add(patientId, body, author) {
      if (!body || typeof body !== 'object') throw new TypeError('Inserisci il testo dell’avviso.');
      const text = typeof body.text === 'string' ? body.text.trim() : '';
      if (!text || text.length > 200 || /\p{Cc}/u.test(text)) throw new TypeError('Inserisci un avviso di massimo 200 caratteri.');
      const severity = body.severity ?? 'info';
      if (!isCategory(severity)) throw new TypeError('Scegli un tipo di avviso valido.');
      if (count.get(patientId).total >= 10) throw new TypeError('Un paziente può avere al massimo 10 avvisi attivi.');
      const id = randomUUID();
      insert.run(id, patientId, text, severity, author, new Date().toISOString());
      return id;
    },
    archive(patientId, id, version) {
      if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('Versione dell’avviso non valida.');
      if (archive.run(new Date().toISOString(), patientId, id, version).changes) return 'archived';
      return exists.get(patientId, id) ? 'stale' : 'missing';
    },
  };
}
