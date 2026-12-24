import { randomUUID } from 'node:crypto';
import { readAeTitle } from './dicom-network.mjs';
import { MountError } from './mount-layouts.mjs';

// Dispositivi di acquisizione dello studio (Gestione): sensori e apparecchi DICOM, riconosciuti dal titolo AE, e sottocartelle dello scanner.
// Porta DICOM e cartella principale restano nella configurazione del server.
export const deviceKinds = ['dicom', 'folder'];
const maxDevices = 40;
const reserved = /^(?:importati|con|prn|aux|nul|com\d|lpt\d)$/i;

function readName(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 80 || /\p{Cc}/u.test(value)) {
    throw new TypeError('Indica il nome del dispositivo, massimo 80 caratteri.');
  }
  return value.trim();
}

function readSource(kind, value) {
  if (kind === 'dicom') {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError('Indica il titolo AE del dispositivo.');
    return readAeTitle(value.trim(), 'Titolo AE');
  }
  const folder = typeof value === 'string' ? value.trim() : null;
  // Una sola sottocartella, senza percorsi: vuota indica la cartella principale dello scanner.
  if (folder === null || (folder && (!/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,59}$/u.test(folder) || reserved.test(folder)))) {
    throw new TypeError('Il nome della sottocartella può avere lettere, numeri, spazi, trattini e trattini bassi, massimo 60 caratteri.');
  }
  return folder;
}

export function attachImagingDevices(db, { isFolder = () => true } = {}) {
  db.exec(`CREATE TABLE IF NOT EXISTS studio_imaging_devices (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('dicom', 'folder')),
    source TEXT COLLATE NOCASE NOT NULL,
    folder TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    position INTEGER NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    UNIQUE (kind, source)
  ) STRICT`);
  const rows = db.prepare('SELECT * FROM studio_imaging_devices ORDER BY position, rowid');
  const byId = db.prepare('SELECT * FROM studio_imaging_devices WHERE id = ?');
  const bySource = db.prepare('SELECT * FROM studio_imaging_devices WHERE kind = ? AND source = ?');
  const insert = db.prepare('INSERT INTO studio_imaging_devices (id, name, kind, source, folder, active, position) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const update = db.prepare(`UPDATE studio_imaging_devices SET name = ?, kind = ?, source = ?, folder = ?, active = ?, version = version + 1
    WHERE id = ? AND version = ?`);
  const remove = db.prepare('DELETE FROM studio_imaging_devices WHERE id = ? AND version = ?');
  const setPosition = db.prepare('UPDATE studio_imaging_devices SET position = ? WHERE id = ?');
  const device = ({ position, ...row }) => ({ ...row, active: row.active === 1 });
  const list = () => rows.all().map(device);

  // Salva, sposta (move: -1 o 1) o elimina (remove: true) un dispositivo.
  function save(body) {
    const { id, version } = body ?? {};
    const current = id === undefined ? null : typeof id === 'string' ? byId.get(id) : undefined;
    if (current === undefined) throw new MountError(404, 'Dispositivo non trovato.');
    if (current && version !== current.version) throw new MountError(409, 'Il dispositivo è cambiato. Aggiorna l’elenco e riprova.');
    if (current && body.remove === true) return void remove.run(id, version);
    const all = rows.all();
    if (current && Object.hasOwn(body, 'move')) {
      if (![-1, 1].includes(body.move)) throw new TypeError('Sposta il dispositivo di una posizione alla volta.');
      const order = all.map(row => row.id);
      const from = order.indexOf(id);
      const to = from + body.move;
      if (to < 0 || to >= order.length) return;
      order.splice(to, 0, ...order.splice(from, 1));
      for (const [position, key] of order.entries()) setPosition.run(position + 1, key);
      return;
    }
    const kind = body.kind ?? current?.kind;
    if (!deviceKinds.includes(kind)) throw new TypeError('Scegli il tipo di dispositivo.');
    const name = readName(body.name ?? current?.name);
    const source = readSource(kind, body.source ?? current?.source);
    const folder = body.folder ?? current?.folder;
    if (typeof folder !== 'string' || (folder !== current?.folder && !isFolder(folder))) throw new TypeError('Scegli una cartella valida.');
    const active = body.active ?? current?.active !== 0;
    if (typeof active !== 'boolean') throw new TypeError('Indica se il dispositivo è attivo.');
    const same = bySource.get(kind, source);
    if (same && same.id !== current?.id) {
      throw new MountError(409, kind === 'dicom' ? 'Esiste già un dispositivo con questo titolo AE.' : 'Esiste già un dispositivo con questa sottocartella.');
    }
    if (current) update.run(name, kind, source, folder, Number(active), id, version);
    else {
      if (all.length >= maxDevices) throw new MountError(409, 'Puoi configurare al massimo 40 dispositivi.');
      insert.run(randomUUID(), name, kind, source, folder, Number(active), (all.at(-1)?.position ?? 0) + 1);
    }
  }

  // Dispositivo da cui arriva un file. Quelli ammessi solo dalla configurazione del server valgono senza passare da Gestione.
  function match(kind, source) {
    const row = bySource.get(kind, source);
    // I titoli AE distinguono maiuscole e minuscole, le cartelle no.
    return row && (kind === 'folder' || row.source === source) ? device(row) : null;
  }

  // Dispositivi utilizzabili: quelli attivi in Gestione e quelli della configurazione del server non presenti in Gestione.
  function usable({ callingAes = [], scanner = false } = {}) {
    const extra = [...callingAes.map(source => ['dicom', source]), ...(scanner ? [['folder', '']] : [])].filter(([kind, source]) => !match(kind, source))
      .map(([kind, source]) => ({ id: kind + ':' + source, name: kind === 'dicom' ? source : 'Cartella dello scanner', kind, source, active: true,
        folder: kind === 'dicom' && isFolder('radiografie') ? 'radiografie' : 'altro' }));
    return [...list().filter(item => item.active), ...extra];
  }

  return { list, save, match, usable };
}
