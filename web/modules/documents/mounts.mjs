import { randomUUID } from 'node:crypto';
import { readAnnotations, readScale } from './annotations.mjs';

// Montaggi radiografici: schemi a caselle in cui collocare le immagini del paziente (status completo, bitewing, griglia).
// Ogni casella ha un'etichetta dell'area; la disposizione è per righe.
export const mountLayouts = {
  'fmx-18': {
    name: 'Status radiografico completo (18)',
    rows: [
      ['18-17', '16-15', '14-13', '12-22', '23-24', '25-26', '27-28'],
      ['Bitewing destro molari', 'Bitewing destro premolari', 'Bitewing sinistro premolari', 'Bitewing sinistro molari'],
      ['48-47', '46-45', '44-43', '42-32', '33-34', '35-36', '37-38'],
    ],
  },
  'bitewing-4': {
    name: 'Bitewing (4)',
    rows: [['Destro molari', 'Destro premolari', 'Sinistro premolari', 'Sinistro molari']],
  },
  'periapical-4': {
    name: 'Endorali di controllo (4)',
    rows: [['Superiore destro', 'Superiore sinistro'], ['Inferiore destro', 'Inferiore sinistro']],
  },
  'grid-6': {
    name: 'Griglia libera (6)',
    rows: [['1', '2', '3'], ['4', '5', '6']],
  },
};
const slotCount = layout => mountLayouts[layout].rows.flat().length;

export class MountError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function attachMounts(db, { defaultScale = () => ({}) } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS patient_document_mounts (
    id TEXT PRIMARY KEY NOT NULL,
    patient_id TEXT NOT NULL REFERENCES patients(id),
    title TEXT NOT NULL,
    layout TEXT NOT NULL,
    slots TEXT NOT NULL,
    created_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1
  ) STRICT;
  CREATE INDEX IF NOT EXISTS patient_document_mounts_patient ON patient_document_mounts (patient_id, created_at)`);
  // Disegni e scala stanno sul montaggio, in coordinate della composizione: restano fermi se si cambia un'immagine.
  const existing = db.prepare('PRAGMA table_info(patient_document_mounts)').all().map(column => column.name);
  if (!existing.includes('annotations')) db.exec("ALTER TABLE patient_document_mounts ADD COLUMN annotations TEXT NOT NULL DEFAULT '[]'");
  if (!existing.includes('scale')) db.exec('ALTER TABLE patient_document_mounts ADD COLUMN scale TEXT');
  const columns = 'id, title, layout, slots, created_at AS createdAt, version';
  const byPatient = db.prepare(`SELECT ${columns} FROM patient_document_mounts WHERE patient_id = ? ORDER BY created_at DESC, rowid DESC`);
  const byId = db.prepare(`SELECT ${columns} FROM patient_document_mounts WHERE patient_id = ? AND id = ?`);
  const insert = db.prepare(`INSERT INTO patient_document_mounts (id, patient_id, title, layout, slots, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const update = db.prepare(`UPDATE patient_document_mounts SET title = ?, slots = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ?`);
  const drawings = db.prepare('SELECT version, annotations, scale FROM patient_document_mounts WHERE patient_id = ? AND id = ?');
  const updateDrawings = db.prepare(`UPDATE patient_document_mounts SET annotations = ?, scale = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ?`);
  const count = db.prepare('SELECT COUNT(*) AS total FROM patient_document_mounts WHERE patient_id = ?');
  const image = db.prepare(`SELECT 1 FROM patient_documents
    WHERE patient_id = ? AND id = ? AND category = 'image' AND archived_at IS NULL`);
  const publicMount = ({ slots, ...row }) => ({
    ...row, layoutName: mountLayouts[row.layout]?.name ?? row.layout, rows: mountLayouts[row.layout]?.rows ?? [], slots: JSON.parse(slots),
  });

  function title(value) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 80 || /\p{Cc}/u.test(value)) {
      throw new TypeError('Indica un titolo del montaggio fino a 80 caratteri.');
    }
    return value.trim();
  }

  function getAnnotations(patientId, id) {
    const row = drawings.get(patientId, id);
    if (!row) throw new MountError(404, 'Montaggio non trovato.');
    return { version: row.version, annotations: JSON.parse(row.annotations), ...(row.scale && { scale: JSON.parse(row.scale) }), ...defaultScale() };
  }

  return {
    getAnnotations,
    annotate(patientId, id, { version, annotations, scale }) {
      const entries = readAnnotations(annotations);
      const current = getAnnotations(patientId, id);
      const saved = scale === undefined ? current.scale : readScale(scale);
      if (!Number.isSafeInteger(version)) throw new TypeError('Versione del montaggio non valida.');
      if (!updateDrawings.run(JSON.stringify(entries), saved ? JSON.stringify(saved) : null, patientId, id, version).changes) {
        throw new MountError(409, 'Il montaggio è cambiato. Ricarica e riprova.');
      }
      return getAnnotations(patientId, id);
    },
    layouts: () => Object.entries(mountLayouts).map(([id, { name, rows }]) => ({ id, name, rows })),
    list: patientId => byPatient.all(patientId).map(publicMount),
    create(patientId, body) {
      const layout = body?.layout;
      if (!Object.hasOwn(mountLayouts, layout)) throw new TypeError('Scegli uno schema di montaggio valido.');
      if (count.get(patientId).total >= 50) throw new MountError(409, 'Il paziente ha già 50 montaggi.');
      const id = randomUUID();
      insert.run(id, patientId, title(body.title), layout, JSON.stringify(Array(slotCount(layout)).fill(null)), new Date().toISOString());
      return publicMount(byId.get(patientId, id));
    },
    // Le caselle accettano solo immagini attive dello stesso paziente; null lascia la casella vuota.
    update(patientId, id, body) {
      const current = byId.get(patientId, id);
      if (!current) throw new MountError(404, 'Montaggio non trovato.');
      if (!Number.isSafeInteger(body?.version)) throw new TypeError('Versione del montaggio non valida.');
      const slots = body.slots;
      if (!Array.isArray(slots) || slots.length !== slotCount(current.layout)) {
        throw new TypeError('Indica un’immagine o nessuna per ogni casella del montaggio.');
      }
      for (const slot of slots) {
        if (slot !== null && (typeof slot !== 'string' || !image.get(patientId, slot))) {
          throw new TypeError('Ogni casella accetta solo un’immagine PNG o JPEG attiva del paziente.');
        }
      }
      if (!update.run(title(body.title ?? current.title), JSON.stringify(slots), patientId, id, body.version).changes) {
        throw new MountError(409, 'Il montaggio è cambiato. Ricarica e riprova.');
      }
      return publicMount(byId.get(patientId, id));
    },
  };
}
