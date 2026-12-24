import { readScale } from './annotations.mjs';
import { MountError } from './mount-layouts.mjs';

// Regolazioni salvate di un'immagine: come mostrarla, senza toccare il file originale.
// L'immagine si ribalta, poi si ruota in senso orario; il ritaglio è in frazioni del rettangolo che contiene l'immagine ruotata.
const levels = { brightness: 100, contrast: 100, invert: false };
export const neutralView = { rotation: 0, flipped: false, crop: null, ...levels };
const smallestCrop = 0.005;

const isLevel = value => Number.isInteger(value) && value >= 50 && value <= 200;

function readLevels({ brightness, contrast, invert }) {
  if (!isLevel(brightness) || !isLevel(contrast) || typeof invert !== 'boolean') {
    throw new TypeError('Luminosità e contrasto vanno da 50 a 200.');
  }
  return { brightness, contrast, invert };
}

export function readImageView(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Regolazioni dell’immagine non valide.');
  const { rotation, flipped, crop } = body;
  if (!Number.isInteger(rotation) || rotation < 0 || rotation > 359 || typeof flipped !== 'boolean') {
    throw new TypeError('La rotazione va da 0 a 359 gradi.');
  }
  let area = null;
  if (crop !== null) {
    const { x, y, width, height } = crop ?? {};
    if (![x, y, width, height].every(value => typeof value === 'number' && value >= 0 && value <= 1)
      || width < smallestCrop || height < smallestCrop || x + width > 1.0001 || y + height > 1.0001) {
      throw new TypeError('Il ritaglio deve restare dentro l’immagine.');
    }
    area = { x, y, width, height };
  }
  return { rotation, flipped, crop: area, ...readLevels(body) };
}

export const isNeutral = view => JSON.stringify(view) === JSON.stringify(neutralView);

export function attachImageViews(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS patient_document_views (
      document_id TEXT PRIMARY KEY NOT NULL REFERENCES patient_documents(id) ON DELETE CASCADE,
      data TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS studio_image_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    INSERT OR IGNORE INTO studio_image_settings (id, data) VALUES (1, '{}');
  `);
  const read = db.prepare('SELECT data FROM patient_document_views WHERE document_id = ?');
  const write = db.prepare(`INSERT INTO patient_document_views (document_id, data) VALUES (?, ?)
    ON CONFLICT(document_id) DO UPDATE SET data = excluded.data`);
  const remove = db.prepare('DELETE FROM patient_document_views WHERE document_id = ?');
  const readSettings = db.prepare('SELECT data, version FROM studio_image_settings WHERE id = 1');
  const updateSettings = db.prepare('UPDATE studio_image_settings SET data = ?, version = version + 1 WHERE id = 1 AND version = ?');

  function set(documentId, view) {
    if (isNeutral(view)) remove.run(documentId);
    else write.run(documentId, JSON.stringify(view));
  }

  // Regolazioni predefinite delle nuove radiografie e scala delle misure per le immagini che non ne hanno una (Gestione).
  const defaults = {
    get() {
      const { data, version } = readSettings.get();
      return { ...levels, scale: null, ...JSON.parse(data), version };
    },
    save(body) {
      const value = { ...readLevels(body ?? {}), scale: body.scale === undefined ? defaults.get().scale : readScale(body.scale) };
      if (!Number.isSafeInteger(body.version) || body.version < 1) throw new TypeError('Versione delle impostazioni non valida.');
      if (!updateSettings.run(JSON.stringify(value), body.version).changes) {
        throw new MountError(409, 'Le impostazioni delle immagini sono cambiate. Aggiorna e riprova.');
      }
      return defaults.get();
    },
  };
  return {
    get: documentId => JSON.parse(read.get(documentId)?.data ?? 'null') ?? { ...neutralView, crop: null },
    set,
    applyDefaults(documentId) {
      const { version, scale, ...value } = defaults.get();
      set(documentId, { ...neutralView, ...value });
    },
    defaults,
    // Presente solo se lo studio l'ha indicata.
    defaultScale() {
      const { scale } = defaults.get();
      return scale ? { defaultScale: scale } : {};
    },
  };
}
