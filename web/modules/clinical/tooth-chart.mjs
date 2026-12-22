import { randomUUID } from 'node:crypto';
import { studioClock } from '../studio/clock.mjs';
import { ClinicalProcedureError, clinicalText, requireTeeth } from './store.mjs';

// Aspetto dei denti come ToothInitial del desktop: spostamenti in millimetri, rotazione e inclinazioni in gradi.
export const movementLimits = { shiftM: 20, shiftO: 20, shiftB: 20, rotate: 180, tipM: 90, tipB: 90 };
const colorPattern = /^#[0-9a-f]{6}$/;
const chart = { width: 1000, height: 300 };
const maxPoints = 500;
const maxMarks = 300;
const quadrants = [1, 2, 3, 4];
const isPrimary = tooth => tooth[0] > '4';
// Posizione permanente corrispondente: 55 → 15.
const permanentOf = tooth => isPrimary(tooth) ? String(Number(tooth[0]) - 4) + tooth[1] : tooth;
// Dentizioni pronte: posizioni permanenti in cui c'è ancora il deciduo o, per i molari, il dente non è erotto.
const presets = { permanent: [], primary: [1, 2, 3, 4, 5, 6, 7, 8], mixed: [3, 4, 5, 7, 8] };

const compact = layout => Object.fromEntries(Object.entries(layout).filter(([, value]) => value));

/** Denti nascosti, dentizione per dente, movimenti e disegni dell'odontogramma, con lo storico per la vista a una data. */
export function attachToothChart(db, { write }) {
  const clock = studioClock(db);
  // Una riga per ogni modifica: vale l'ultima del dente. Senza chiavi uniche sul paziente, l'unione delle schede sposta le righe.
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS clinical_tooth_layouts (
      sequence INTEGER PRIMARY KEY,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      tooth TEXT NOT NULL,
      layout TEXT NOT NULL,
      author TEXT NOT NULL,
      recorded_at TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_tooth_layouts_patient ON clinical_tooth_layouts (patient_id, tooth, sequence);
    CREATE TABLE IF NOT EXISTS clinical_chart_marks (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      kind TEXT NOT NULL CHECK (kind IN ('line', 'text')),
      color TEXT NOT NULL,
      content TEXT NOT NULL,
      author TEXT NOT NULL,
      created_at TEXT NOT NULL,
      removed_at TEXT,
      removed_by TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS clinical_chart_marks_patient ON clinical_chart_marks (patient_id, created_at);
  `));
  const readLayouts = db.prepare('SELECT tooth, layout, recorded_at AS recordedAt FROM clinical_tooth_layouts WHERE patient_id = ? ORDER BY sequence');
  const insertLayout = db.prepare('INSERT INTO clinical_tooth_layouts (patient_id, tooth, layout, author, recorded_at) VALUES (?, ?, ?, ?, ?)');
  const readMarks = db.prepare(`SELECT id, kind, color, content, author, created_at AS createdAt, removed_at AS removedAt
    FROM clinical_chart_marks WHERE patient_id = ? ORDER BY created_at, rowid`);
  const insertMark = db.prepare('INSERT INTO clinical_chart_marks (id, patient_id, kind, color, content, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const removeMark = db.prepare('UPDATE clinical_chart_marks SET removed_at = ?, removed_by = ? WHERE patient_id = ? AND id = ? AND removed_at IS NULL');
  const recolorMark = db.prepare('UPDATE clinical_chart_marks SET color = ? WHERE patient_id = ? AND id = ? AND removed_at IS NULL');
  const readStatuses = db.prepare(`SELECT tooth, status, recorded_at AS recordedAt FROM clinical_tooth_events WHERE patient_id = ? ORDER BY sequence`);
  const currentStatuses = db.prepare('SELECT tooth, status FROM clinical_teeth WHERE patient_id = ? ORDER BY tooth');
  const dayOf = timestamp => clock.dateOfTime(Date.parse(timestamp));
  const until = date => row => !date || dayOf(row.recordedAt ?? row.createdAt) <= date;

  function layouts(patientId, date) {
    const map = new Map();
    for (const row of readLayouts.all(patientId).filter(until(date))) map.set(row.tooth, JSON.parse(row.layout));
    return map;
  }

  // Aspetto corrente oppure com'era registrato alla fine del giorno indicato.
  function get(patientId, date = null) {
    const layout = [...layouts(patientId, date)].filter(([, item]) => Object.keys(item).length)
      .map(([tooth, item]) => ({ tooth, ...item })).sort((a, b) => a.tooth.localeCompare(b.tooth));
    const marks = readMarks.all(patientId).filter(until(date)).filter(row => !row.removedAt || (date && dayOf(row.removedAt) > date))
      .map(({ content, removedAt: _removedAt, ...row }) => ({ ...row, ...JSON.parse(content) }));
    return { ...(layout.length && { layout }), ...(marks.length && { marks }) };
  }

  function statusesAt(patientId, date) {
    const history = readStatuses.all(patientId);
    const tracked = new Set(history.map(row => row.tooth));
    const map = new Map(currentStatuses.all(patientId).filter(row => !tracked.has(row.tooth)).map(row => [row.tooth, row.status]));
    for (const row of history.filter(until(date))) map.set(row.tooth, row.status);
    return [...map].filter(([, status]) => status !== 'unrecorded').map(([tooth, status]) => ({ tooth, status }))
      .sort((a, b) => a.tooth.localeCompare(b.tooth));
  }

  function readChanges(changes) {
    const keys = changes && typeof changes === 'object' && !Array.isArray(changes) ? Object.keys(changes) : [];
    if (!keys.length) throw new TypeError('Indica come modificare i denti scelti.');
    const next = {};
    for (const key of keys) {
      const value = changes[key];
      if (key === 'hidden' || key === 'primary') {
        if (typeof value !== 'boolean') throw new TypeError('Indica come modificare i denti scelti.');
        next[key] = value;
      } else {
        if (!Object.hasOwn(movementLimits, key) || typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > movementLimits[key]) {
          throw new TypeError('Movimento non valido: al massimo 20 mm, 180° di rotazione e 90° di inclinazione.');
        }
        next[key] = Math.round(value * 10) / 10;
      }
    }
    return next;
  }

  function saveLayout(patientId, current, tooth, changes, actor) {
    const before = current.get(tooth) ?? {};
    const after = compact({ ...before, ...changes });
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    if ([...keys].every(key => before[key] === after[key])) return;
    insertLayout.run(patientId, tooth, JSON.stringify(after), actor?.name ?? 'Demo locale', new Date().toISOString());
    current.set(tooth, after);
  }

  // Denti scelti con le modifiche, oppure una dentizione pronta per tutta la bocca.
  function setLayout(patientId, body, actor) {
    if (body?.preset !== undefined) {
      if (!Object.hasOwn(presets, body.preset)) throw new TypeError('Dentizione non valida.');
      return write(() => {
        const current = layouts(patientId);
        for (const quadrant of quadrants) {
          for (let position = 1; position <= 8; position += 1) {
            saveLayout(patientId, current, String(quadrant) + position, { primary: presets[body.preset].includes(position) }, actor);
          }
        }
      });
    }
    const teeth = requireTeeth(body?.teeth);
    const { primary, ...changes } = readChanges(body.changes);
    return write(() => {
      const current = layouts(patientId);
      for (const tooth of teeth) {
        if (Object.keys(changes).length) saveLayout(patientId, current, tooth, changes, actor);
        // La dentizione si conserva sulla posizione permanente, anche se è scelto il deciduo.
        if (primary !== undefined) saveLayout(patientId, current, permanentOf(tooth), { primary }, actor);
      }
    });
  }

  function readColor(value) {
    if (typeof value !== 'string' || !colorPattern.test(value)) throw new TypeError('Colore non valido.');
    return value;
  }
  function readPoint(point) {
    if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)
      || point[0] < 0 || point[0] > chart.width || point[1] < 0 || point[1] > chart.height) {
      throw new TypeError('Il disegno esce dall’odontogramma.');
    }
    return point.map(value => Math.round(value * 10) / 10);
  }

  function addMark(patientId, body, actor) {
    const color = readColor(body?.color);
    let content;
    if (body.kind === 'line') {
      if (!Array.isArray(body.points) || body.points.length < 2 || body.points.length > maxPoints) {
        throw new TypeError(`Un tratto ha da 2 a ${maxPoints} punti.`);
      }
      content = { points: body.points.map(readPoint) };
    } else if (body.kind === 'text') {
      const text = clinicalText(body.text ?? '', 'Testo', 60);
      if (!text || /[\r\n]/.test(text)) throw new TypeError('Scrivi il testo da inserire su una sola riga.');
      const [x, y] = readPoint([body.x, body.y]);
      content = { x, y, text };
    } else throw new TypeError('Segno sull’odontogramma non valido.');
    return write(() => {
      if (readMarks.all(patientId).filter(row => !row.removedAt).length >= maxMarks) {
        throw new ClinicalProcedureError(409, `L’odontogramma ha già ${maxMarks} segni: cancellane qualcuno.`);
      }
      const id = randomUUID();
      insertMark.run(id, patientId, body.kind, color, JSON.stringify(content), actor?.name ?? 'Demo locale', new Date().toISOString());
      return id;
    });
  }

  function requireChange(result) {
    if (!result.changes) throw new ClinicalProcedureError(404, 'Segno non trovato: aggiorna la Cartella.');
  }

  return {
    get, statusesAt, setLayout, addMark, dayOf,
    // Righe con identificativo per il registro degli accessi.
    rows(patientId) {
      const { layout = [], marks = [] } = get(patientId);
      return [...layout.map(({ tooth, ...item }) => ({ id: 'dente-' + tooth, ...item })),
        ...marks.map(({ id, kind, color, text = '' }) => ({ id, kind, color, text }))];
    },
    recolorMark: (patientId, id, body) => requireChange(recolorMark.run(readColor(body?.color), patientId, id)),
    removeMark: (patientId, id, actor) => requireChange(removeMark.run(new Date().toISOString(), actor?.name ?? 'Demo locale', patientId, id)),
  };
}
