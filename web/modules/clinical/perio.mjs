import { studioClock } from '../studio/clock.mjs';
import { randomUUID } from 'node:crypto';
import { requireTooth } from './store.mjs';

// Cartella parodontale: sei siti per dente (vestibolari D-M-Me, poi linguali/palatali D-M-Me).
const sites = 6;

function requireDate(date, today) {
  if (typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date)
    || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) {
    throw new TypeError('Inserisci una data valida per l’esame parodontale.');
  }
  if (date > today) throw new TypeError('La data dell’esame non può essere futura.');
}

function millimetres(values, label, tooth, max) {
  if (!Array.isArray(values) || values.length !== sites
    || values.some(value => value !== null && (!Number.isInteger(value) || value < 0 || value > max))) {
    throw new TypeError(`${label} del dente ${tooth}: indica 6 valori interi da 0 a ${max} mm o lascia vuoto.`);
  }
  return values;
}

function grade(value, label, tooth) {
  if (value !== null && (!Number.isInteger(value) || value < 0 || value > 3)) {
    throw new TypeError(`${label} del dente ${tooth}: indica un grado da 0 a 3.`);
  }
  return value;
}

function readTeeth(teeth) {
  if (!Array.isArray(teeth) || teeth.length < 1 || teeth.length > 52) {
    throw new TypeError('Registra le misure di almeno un dente, massimo 52.');
  }
  const seen = new Set();
  return teeth.map(entry => {
    if (!entry || typeof entry !== 'object') throw new TypeError('Misure parodontali non valide.');
    requireTooth(entry.tooth);
    if (seen.has(entry.tooth)) throw new TypeError(`Il dente ${entry.tooth} è ripetuto nell’esame.`);
    seen.add(entry.tooth);
    const bleeding = entry.bleeding ?? Array(sites).fill(false);
    if (!Array.isArray(bleeding) || bleeding.length !== sites || bleeding.some(value => typeof value !== 'boolean')) {
      throw new TypeError(`Sanguinamento del dente ${entry.tooth}: indica 6 valori sì/no.`);
    }
    return {
      tooth: entry.tooth,
      depths: millimetres(entry.depths ?? Array(sites).fill(null), 'Profondità di sondaggio', entry.tooth, 15),
      recession: millimetres(entry.recession ?? Array(sites).fill(null), 'Recessione', entry.tooth, 15),
      bleeding,
      mobility: grade(entry.mobility ?? null, 'Mobilità', entry.tooth),
      furcation: grade(entry.furcation ?? null, 'Forcazione', entry.tooth),
    };
  }).sort((a, b) => a.tooth.localeCompare(b.tooth));
}

export function summarize(teeth) {
  const depths = teeth.flatMap(tooth => tooth.depths).filter(value => value !== null);
  const probed = teeth.flatMap(tooth => tooth.depths.map((depth, index) => ({ depth, bleeding: tooth.bleeding[index] })))
    .filter(site => site.depth !== null);
  const attachment = teeth.flatMap(tooth => tooth.depths.map((depth, index) =>
    depth === null ? null : depth + (tooth.recession[index] ?? 0))).filter(value => value !== null);
  const total = depths.reduce((sum, value) => sum + value, 0);
  return {
    teeth: teeth.length,
    sites: depths.length,
    meanDepthTenths: depths.length ? Math.round(total * 10 / depths.length) : null,
    sites4to5: depths.filter(value => value >= 4 && value <= 5).length,
    sites6plus: depths.filter(value => value >= 6).length,
    bleedingSites: probed.filter(site => site.bleeding).length,
    bleedingPercent: probed.length ? Math.round(probed.filter(site => site.bleeding).length * 100 / probed.length) : null,
    maxAttachmentLoss: attachment.length ? Math.max(...attachment) : null,
  };
}

export function attachPerioStore(db) {
  const clock = studioClock(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS perio_exams (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      date TEXT NOT NULL,
      teeth TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      recorded_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS perio_exams_patient ON perio_exams (patient_id, date);
  `);
  const insert = db.prepare(`
    INSERT INTO perio_exams (id, patient_id, date, teeth, note, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const update = db.prepare(`
    UPDATE perio_exams SET date = ?, teeth = ?, note = ?, version = version + 1 WHERE patient_id = ? AND id = ? AND version = ?
  `);
  const exists = db.prepare('SELECT 1 FROM perio_exams WHERE patient_id = ? AND id = ?');
  const readAll = db.prepare(`
    SELECT id, date, teeth, note, recorded_by AS recordedBy, created_at AS createdAt, version
    FROM perio_exams WHERE patient_id = ? ORDER BY date DESC, created_at DESC, rowid DESC
  `);

  function input(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Inserisci i dati dell’esame parodontale.');
    requireDate(body.date, clock.today());
    const note = body.note ?? '';
    if (typeof note !== 'string' || note.trim().length > 1000 || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(note)) {
      throw new TypeError('Nota dell’esame: massimo 1000 caratteri.');
    }
    return { date: body.date, teeth: readTeeth(body.teeth), note: note.trim() };
  }

  function list(patientId) {
    const exams = readAll.all(patientId).map(({ teeth, ...row }) => {
      const parsed = JSON.parse(teeth);
      return { ...row, teeth: parsed, summary: summarize(parsed) };
    });
    // Confronto con l'esame precedente: variazione della profondità media e dei siti ≥ 4 mm.
    return exams.map((exam, index) => {
      const previous = exams[index + 1];
      if (!previous || exam.summary.meanDepthTenths === null || previous.summary.meanDepthTenths === null) return exam;
      return {
        ...exam,
        change: {
          previousId: previous.id,
          meanDepthTenths: exam.summary.meanDepthTenths - previous.summary.meanDepthTenths,
          deepSites: (exam.summary.sites4to5 + exam.summary.sites6plus) - (previous.summary.sites4to5 + previous.summary.sites6plus),
          bleedingPercent: (exam.summary.bleedingPercent ?? 0) - (previous.summary.bleedingPercent ?? 0),
        },
      };
    });
  }

  function add(patientId, body, actor = 'Demo locale') {
    const { date, teeth, note } = input(body);
    const id = randomUUID();
    insert.run(id, patientId, date, JSON.stringify(teeth), note, actor, new Date().toISOString());
    return id;
  }

  function edit(patientId, examId, body) {
    const { date, teeth, note } = input(body);
    if (!Number.isSafeInteger(body.version) || body.version < 1) throw new TypeError('Versione dell’esame non valida.');
    if (update.run(date, JSON.stringify(teeth), note, patientId, examId, body.version).changes) return 'updated';
    return exists.get(patientId, examId) ? 'stale' : 'missing';
  }

  return { list, add, edit };
}
