import { randomUUID } from 'node:crypto';
import { builtinLayouts, isText, textFields } from '../agenda/public/mount-layouts.mjs';
import { readScale } from './annotations.mjs';

export class MountError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const toothPattern = /^(?:[1-4][1-8]|[5-8][1-5])$/;
const isColor = value => typeof value === 'string' && /^#[0-9a-f]{6}$/.test(value);
export const largestSide = 12_000;
const largestArea = 40_000_000;

export function readTitle(value, longest = 80) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > longest || /\p{Cc}/u.test(value)) {
    throw new TypeError('Indica un titolo del montaggio fino a 80 caratteri.');
  }
  return value.trim();
}

function readItem(item, { width, height }) {
  const place = {};
  for (const name of ['x', 'y', 'width', 'height']) {
    const value = item?.[name];
    if (!Number.isInteger(value) || value < (name === 'x' || name === 'y' ? 0 : 5)) throw new TypeError('Posizione e misure delle caselle vanno in pixel interi.');
    place[name] = value;
  }
  if (place.x + place.width > width || place.y + place.height > height) throw new TypeError('Ogni casella deve restare dentro il montaggio.');
  if (isText(item)) {
    const { text, size } = item;
    if (typeof text !== 'string' || !text.trim() || text.length > 500 || /[\p{Bidi_Control}\u0000-\u0009\u000b-\u001f\u007f]/u.test(text)) {
      throw new TypeError('Il testo di una casella va da 1 a 500 caratteri.');
    }
    if (/[{}]/.test(text.replace(/\{([a-z]+)\}/g, (token, name) => textFields.includes(name) ? '' : token))) {
      throw new TypeError('Nel testo di una casella usa solo i segnaposto elencati.');
    }
    if (!Number.isInteger(size) || size < 8 || size > 400) throw new TypeError('La grandezza del testo di una casella va da 8 a 400 pixel.');
    return { ...place, text: text.trimEnd(), size };
  }
  const { label = '', teeth = [], rotate = 0 } = item;
  if (typeof label !== 'string' || label.length > 40 || /\p{Cc}/u.test(label)) throw new TypeError('L’etichetta di una casella può avere al massimo 40 caratteri.');
  if (!Array.isArray(teeth) || teeth.length > 32 || teeth.some(tooth => !toothPattern.test(tooth)) || new Set(teeth).size !== teeth.length) {
    throw new TypeError('Inserisci denti FDI validi e senza duplicati.');
  }
  if (![0, 90, 180, 270].includes(rotate)) throw new TypeError('La rotazione di una casella può essere 0, 90, 180 o 270 gradi.');
  return { ...place, label: label.trim(), teeth, rotate };
}

export function readDesign(body) {
  const { width, height, background, color, textBackground, items } = body ?? {};
  if (![width, height].every(value => Number.isInteger(value) && value >= 100 && value <= largestSide) || width * height > largestArea) {
    throw new TypeError('Un montaggio va da 100 a 12000 pixel per lato, fino a 40 megapixel.');
  }
  if (!isColor(background) || !isColor(color) || (textBackground !== null && !isColor(textBackground))) throw new TypeError('Il colore deve essere nel formato #RRGGBB.');
  if (!Array.isArray(items) || items.length > 60) throw new TypeError('Un montaggio può avere al massimo 60 caselle.');
  return { width, height, background, color, textBackground, items: items.map(item => readItem(item, { width, height })) };
}

// Schemi dello studio. Ogni montaggio conserva una copia del proprio: cambiarli o eliminarli non tocca i montaggi esistenti.
export function attachMountLayouts(db, { isFolder = () => true } = {}) {
  const existed = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_mount_layouts'").get();
  db.exec(`CREATE TABLE IF NOT EXISTS studio_mount_layouts (
    id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, folder TEXT NOT NULL, design TEXT NOT NULL, scale TEXT,
    position INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1
  ) STRICT`);
  const insert = db.prepare('INSERT INTO studio_mount_layouts (id, name, folder, design, scale, position) VALUES (?, ?, ?, ?, ?, ?)');
  if (!existed) for (const [position, [id, { name, design }]] of Object.entries(builtinLayouts).entries()) insert.run(id, name, 'radiografie', JSON.stringify(design), null, position + 1);
  const all = db.prepare('SELECT * FROM studio_mount_layouts ORDER BY position, rowid');
  const byId = db.prepare('SELECT * FROM studio_mount_layouts WHERE id = ?');
  const update = db.prepare('UPDATE studio_mount_layouts SET name = ?, folder = ?, design = ?, scale = ?, version = version + 1 WHERE id = ? AND version = ?');
  const remove = db.prepare('DELETE FROM studio_mount_layouts WHERE id = ? AND version = ?');
  const setPosition = db.prepare('UPDATE studio_mount_layouts SET position = ? WHERE id = ?');
  const layout = ({ design, scale, ...row }) => ({ ...row, design: JSON.parse(design), scale: scale && JSON.parse(scale) });
  const stale = () => new MountError(409, 'Lo schema è cambiato. Aggiorna e riprova.');

  // Salva, sposta (move: -1 o 1) o elimina (remove: true) uno schema.
  function save(body) {
    const { id, version } = body ?? {};
    const current = id === undefined ? null : typeof id === 'string' && byId.get(id);
    if (current === undefined || current === false) throw new MountError(404, 'Schema di montaggio non trovato.');
    if (current && !Number.isSafeInteger(version)) throw new TypeError('Versione dello schema non valida.');
    if (current && version !== current.version) throw stale();
    if (body.remove === true && current) return void remove.run(id, version);
    const rows = all.all();
    if (Object.hasOwn(body, 'move') && current) {
      if (![-1, 1].includes(body.move)) throw new TypeError('Sposta lo schema di una posizione alla volta.');
      const order = rows.map(row => row.id);
      const from = order.indexOf(id);
      const to = from + body.move;
      if (to < 0 || to >= order.length) return;
      order.splice(to, 0, ...order.splice(from, 1));
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const [position, key] of order.entries()) setPosition.run(position + 1, key);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      return;
    }
    const name = readTitle(body.name);
    if (typeof body.folder !== 'string' || (body.folder !== current?.folder && !isFolder(body.folder))) throw new TypeError('Scegli una cartella valida.');
    const design = JSON.stringify(readDesign(body.design));
    const scale = body.scale ? JSON.stringify(readScale(body.scale)) : null;
    if (current) update.run(name, body.folder, design, scale, id, version);
    else {
      if (rows.length >= 50) throw new MountError(409, 'Lo studio ha già 50 schemi di montaggio.');
      insert.run(randomUUID(), name, body.folder, design, scale, (rows.at(-1)?.position ?? 0) + 1);
    }
  }
  return { list: () => all.all().map(layout), find: id => typeof id === 'string' && byId.get(id) ? layout(byId.get(id)) : null, save };
}
