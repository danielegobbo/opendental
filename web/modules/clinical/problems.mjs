import { studioClock } from '../studio/clock.mjs';
import { randomUUID } from 'node:crypto';

// Elenco dei problemi clinici: diagnosi attive o risolte, con dente facoltativo e storico tramite versione.
export const problemSuggestions = ['Carie', 'Gengivite', 'Parodontite', 'Pulpite', 'Ascesso', 'Frattura', 'Bruxismo',
  'Ipersensibilità dentinale', 'Malocclusione', 'Edentulia parziale'];

const fdi = /^(?:[1-4][1-8]|[5-8][1-5])$/;

function text(value, label, maximum, required) {
  const result = typeof value === 'string' ? value.trim() : '';
  if ((required && !result) || result.length > maximum || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(result)) {
    throw new TypeError(`${label}: inserisci un testo di massimo ${maximum} caratteri.`);
  }
  return result;
}

function requireDate(date, today) {
  if (typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date)
    || new Date(Date.parse(date + 'T00:00:00Z')).toISOString().slice(0, 10) !== date
    || date > today) {
    throw new TypeError('Inserisci una data valida e non futura.');
  }
}

export function attachProblemStore(db) {
  const clock = studioClock(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS clinical_problems (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      description TEXT NOT NULL,
      tooth TEXT NOT NULL DEFAULT '',
      onset TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('active', 'resolved')),
      resolved_on TEXT,
      author TEXT NOT NULL,
      created_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_problems_patient ON clinical_problems (patient_id, status, onset);
  `);
  const read = db.prepare(`SELECT id, description, tooth, onset, note, status, resolved_on AS resolvedOn, author, created_at AS createdAt, version
    FROM clinical_problems WHERE patient_id = ? ORDER BY status, onset DESC, created_at DESC`);
  const insert = db.prepare(`INSERT INTO clinical_problems (id, patient_id, description, tooth, onset, note, status, author, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)`);
  const change = db.prepare(`UPDATE clinical_problems SET status = ?, resolved_on = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ? AND status = ?`);
  const exists = db.prepare('SELECT 1 FROM clinical_problems WHERE patient_id = ? AND id = ?');

  return {
    suggestions: () => [...problemSuggestions],
    list: patientId => read.all(patientId).map(({ resolvedOn, ...row }) => ({ ...row, ...(resolvedOn !== null && { resolvedOn }) })),
    add(patientId, body, actor) {
      if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati del problema.');
      const description = text(body.description, 'Problema', 120, true);
      const note = text(body.note ?? '', 'Nota', 500, false);
      const tooth = body.tooth ?? '';
      if (typeof tooth !== 'string' || (tooth && !fdi.test(tooth))) throw new TypeError('Scegli un dente con numerazione FDI valida.');
      requireDate(body.onset, clock.today());
      const id = randomUUID();
      insert.run(id, patientId, description, tooth, body.onset, note, actor, new Date().toISOString());
      return id;
    },
    // Risolve un problema attivo o riattiva un problema risolto.
    setStatus(patientId, id, body) {
      if (!body || !['resolve', 'reactivate'].includes(body.action)) throw new TypeError('Operazione sul problema non valida.');
      if (!Number.isSafeInteger(body.version) || body.version < 1) throw new TypeError('Versione del problema non valida.');
      let resolvedOn = null;
      if (body.action === 'resolve') {
        resolvedOn = body.date ?? clock.today();
        requireDate(resolvedOn, clock.today());
      }
      const [from, to] = body.action === 'resolve' ? ['active', 'resolved'] : ['resolved', 'active'];
      if (change.run(to, resolvedOn, patientId, id, body.version, from).changes) return 'updated';
      return exists.get(patientId, id) ? 'stale' : 'missing';
    },
  };
}
