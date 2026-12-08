import { randomUUID } from 'node:crypto';

// Avvisi del paziente mostrati all'apertura della scheda (es. "Pagamento anticipato", "Ansia odontoiatrica").
export const alertSeverities = ['info', 'warning', 'medical'];

export function attachPatientAlerts(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS patient_alerts (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      text TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'medical')),
      author TEXT NOT NULL,
      created_at TEXT NOT NULL,
      archived_at TEXT,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS patient_alerts_patient ON patient_alerts (patient_id, archived_at);
  `);
  const read = db.prepare(`SELECT id, text, severity, author, created_at AS createdAt, version FROM patient_alerts
    WHERE patient_id = ? AND archived_at IS NULL
    ORDER BY CASE severity WHEN 'medical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, created_at DESC`);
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
      if (!alertSeverities.includes(severity)) throw new TypeError('Scegli un tipo di avviso valido.');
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
