import { randomUUID } from 'node:crypto';
import { builtinLayouts, imageItems } from '../agenda/public/mount-layouts.mjs';
import { studioClock } from '../studio/clock.mjs';
import { readAnnotations, readScale } from './annotations.mjs';
import { attachMountLayouts, MountError, readDesign, readTitle } from './mount-layouts.mjs';

// Montaggi radiografici del paziente. Ogni montaggio ha una copia dello schema (design), un'immagine o nessuna per casella (slots),
// la sua posizione nella casella (placements) e le immagini tolte ma ancora legate al montaggio (unmounted).
export { MountError };
const maxUnmounted = 100;

function readPlacements(value, count) {
  if (!Array.isArray(value) || value.length !== count) throw new TypeError('Indica la posizione dell’immagine o nessuna per ogni casella del montaggio.');
  return value.map(entry => {
    if (entry === null) return null;
    const { zoom, x, y } = entry ?? {};
    if (!(typeof zoom === 'number' && zoom >= 0.2 && zoom <= 8) || ![x, y].every(part => typeof part === 'number' && Math.abs(part) <= 8)) {
      throw new TypeError('La posizione di un’immagine nella casella non è valida.');
    }
    return zoom === 1 && !x && !y ? null : { zoom, x, y };
  });
}

// I disegni restano sugli stessi pixel quando cambiano le misure del montaggio.
function resizeAnnotations(annotations, from, to) {
  if (from.width === to.width && from.height === to.height) return annotations;
  const scaled = (value, axis) => Math.min(1, value * from[axis] / to[axis]);
  return annotations.map(entry => ({
    ...entry,
    ...(entry.points && { points: entry.points.map(({ x, y }) => ({ x: scaled(x, 'width'), y: scaled(y, 'height') })) }),
    ...(entry.x !== undefined && { x: scaled(entry.x, 'width'), y: scaled(entry.y, 'height') }),
    ...(entry.endX !== undefined && { endX: scaled(entry.endX, 'width'), endY: scaled(entry.endY, 'height') }),
    ...(entry.size !== undefined && { size: Math.max(0.01, Math.min(0.3, entry.size * from.height / to.height)) }),
  }));
}

export function attachMounts(db, { documents, defaultScale = () => ({}), providers = () => [], patient = () => null, studioName = () => '' } = {}) {
  const isFolder = documents?.isFolder ?? (() => true);
  const clock = studioClock(db);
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
  for (const [name, definition] of [['annotations', "TEXT NOT NULL DEFAULT '[]'"], ['scale', 'TEXT'], ['layout_name', 'TEXT'], ['design', 'TEXT'],
    ['placements', 'TEXT'], ['unmounted', "TEXT NOT NULL DEFAULT '[]'"], ['info', 'TEXT']]) {
    if (!existing.includes(name)) db.exec(`ALTER TABLE patient_document_mounts ADD COLUMN ${name} ${definition}`);
  }
  const layouts = attachMountLayouts(db, { isFolder });
  const byPatient = db.prepare('SELECT * FROM patient_document_mounts WHERE patient_id = ? ORDER BY created_at DESC, rowid DESC');
  const byId = db.prepare('SELECT * FROM patient_document_mounts WHERE patient_id = ? AND id = ?');
  const insert = db.prepare(`INSERT INTO patient_document_mounts (id, patient_id, title, layout, layout_name, design, slots, scale, info, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update = db.prepare(`UPDATE patient_document_mounts SET title = ?, slots = ?, placements = ?, unmounted = ?, info = ?, design = ?, annotations = ?,
    version = version + 1 WHERE patient_id = ? AND id = ? AND version = ?`);
  const remove = db.prepare('DELETE FROM patient_document_mounts WHERE patient_id = ? AND id = ? AND version = ?');
  const updateDrawings = db.prepare(`UPDATE patient_document_mounts SET annotations = ?, scale = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ?`);
  const count = db.prepare('SELECT COUNT(*) AS total FROM patient_document_mounts WHERE patient_id = ?');
  const image = db.prepare(`SELECT teeth FROM patient_documents
    WHERE patient_id = ? AND id = ? AND category = 'image' AND archived_at IS NULL`);
  const updateTeeth = db.prepare(`UPDATE patient_documents SET teeth = ?, version = version + 1 WHERE patient_id = ? AND id = ?`);

  // Partecipa alla transazione già aperta da chi riceve i file dei dispositivi.
  function transaction(work) {
    if (db.isTransaction) return work();
    db.exec('BEGIN IMMEDIATE');
    try {
      work();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  // Caselle libere nell'ordine di acquisizione: da quella indicata in avanti, poi dall'inizio.
  function freeSlots({ slots }, start) {
    const free = slots.flatMap((slot, index) => slot ? [] : [index]);
    return [...free.filter(index => index >= start), ...free.filter(index => index < start)];
  }

  // Mette documenti già registrati nelle caselle libere; quelli in più restano non montati. Restituisce il montaggio e le caselle usate.
  function arrange(patientId, id, before, added, start) {
    const order = freeSlots(before, start);
    const slots = [...before.slots];
    const placements = [...before.placements];
    const unmounted = [...before.unmounted];
    const cells = imageItems(before.design);
    // Un TIFF senza anteprima non si può montare: resta tra i documenti.
    const used = added.map(({ id: documentId, category }) => {
      if (category !== 'image') return null;
      const index = order.shift() ?? null;
      if (index === null) {
        unmounted.push(documentId);
        return null;
      }
      slots[index] = documentId;
      placements[index] = null;
      const { rotate } = cells[index];
      if (rotate) {
        const { version: current, view } = documents.getView(patientId, documentId);
        documents.adjust(patientId, documentId, { version: current, view: { ...view, rotation: rotate } });
      }
      return index;
    });
    return { mount: change(patientId, id, { version: before.version, slots, placements, unmounted }), used };
  }

  function mount(row) {
    const design = row.design ? JSON.parse(row.design) : builtinLayouts[row.layout].design;
    const slots = JSON.parse(row.slots);
    const info = JSON.parse(row.info ?? 'null') ?? { date: clock.dateOfTime(Date.parse(row.created_at)), time: '', folder: 'radiografie', providerId: null, note: '' };
    return {
      id: row.id, title: row.title, layout: row.layout, layoutName: row.layout_name ?? builtinLayouts[row.layout]?.name ?? row.layout,
      createdAt: row.created_at, version: row.version, design, slots, placements: JSON.parse(row.placements ?? 'null') ?? slots.map(() => null),
      unmounted: JSON.parse(row.unmounted), ...info,
    };
  }
  // Valori per i segnaposto delle caselle di testo.
  function publicMount(row) {
    const value = mount(row);
    const person = patient(row.patient_id);
    return { ...value, fields: {
      paziente: person ? person.lastName + ' ' + person.firstName : '', nascita: person?.birthDate ?? '', data: value.date, titolo: value.title,
      operatore: providers().find(item => item.id === value.providerId)?.name ?? '', studio: studioName() ?? '',
    } };
  }

  function readInfo(body, current) {
    const { date, time, folder, providerId, note } = { ...current, ...body };
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date + 'T00:00:00Z').toJSON()?.slice(0, 10) !== date || date > clock.today()) {
      throw new TypeError('Inserisci una data di acquisizione valida e non futura.');
    }
    if (time !== '' && !(typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time))) throw new TypeError('Inserisci un’ora valida.');
    if (typeof folder !== 'string' || (folder !== current.folder && !isFolder(folder))) throw new TypeError('Scegli una cartella valida.');
    if (providerId !== null && providerId !== current.providerId && !providers().some(item => item.id === providerId)) throw new TypeError('Scegli un operatore valido.');
    if (typeof note !== 'string' || note.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(note)) {
      throw new TypeError('La nota del montaggio può avere al massimo 2.000 caratteri.');
    }
    return { date, time, folder, providerId, note: note.trim() };
  }

  function currentMount(patientId, id, version) {
    const row = byId.get(patientId, id);
    if (!row) throw new MountError(404, 'Montaggio non trovato.');
    if (version !== undefined) {
      if (!Number.isSafeInteger(version)) throw new TypeError('Versione del montaggio non valida.');
      if (row.version !== version) throw new MountError(409, 'Il montaggio è cambiato. Ricarica e riprova.');
    }
    return row;
  }

  function getAnnotations(patientId, id) {
    const row = currentMount(patientId, id);
    return { version: row.version, annotations: JSON.parse(row.annotations), ...(row.scale && { scale: JSON.parse(row.scale) }), ...defaultScale() };
  }

  // I denti della casella passano all'immagine, se non sono stati cambiati a mano: vuoti o uguali a quelli della casella lasciata.
  function copyTeeth(patientId, before, design, slots) {
    const teethOf = (cells, index) => JSON.stringify([...cells[index]?.teeth ?? []].sort());
    const [was, now] = [imageItems(before.design), imageItems(design)];
    for (const [index, slot] of slots.entries()) {
      if (!slot || before.slots[index] === slot || !now[index].teeth.length) continue;
      const teeth = image.get(patientId, slot)?.teeth;
      const left = before.slots.indexOf(slot);
      if (teeth === '[]' || (left >= 0 && teeth === teethOf(was, left))) {
        if (teeth !== teethOf(now, index)) updateTeeth.run(teethOf(now, index), patientId, slot);
      }
    }
  }

  // Si inviano solo le parti cambiate. Ogni casella accetta un'immagine attiva del paziente, oppure una già presente nel montaggio
  // anche se nel frattempo è stata archiviata; null lascia la casella vuota.
  function change(patientId, id, body) {
    if (!Number.isSafeInteger(body?.version)) throw new TypeError('Versione del montaggio non valida.');
    const row = currentMount(patientId, id, body.version);
    const before = mount(row);
    const design = body.design === undefined ? before.design : readDesign(body.design);
    const cells = imageItems(design).length;
    const slots = body.slots ?? before.slots;
    if (!Array.isArray(slots) || slots.length !== cells) throw new TypeError('Indica un’immagine o nessuna per ogni casella del montaggio.');
    const present = new Set([...before.slots, ...before.unmounted]);
    const accepted = entry => typeof entry === 'string' && (present.has(entry) || Boolean(image.get(patientId, entry)));
    if (!slots.every(slot => slot === null || accepted(slot))) throw new TypeError('Ogni casella accetta solo un’immagine attiva del paziente.');
    const placements = readPlacements(body.placements ?? (cells === before.placements.length ? before.placements : slots.map(() => null)), cells);
    const unmounted = body.unmounted ?? before.unmounted.filter(entry => !slots.includes(entry));
    if (!Array.isArray(unmounted) || unmounted.length > maxUnmounted || new Set(unmounted).size !== unmounted.length
      || !unmounted.every(entry => accepted(entry) && !slots.includes(entry))) {
      throw new TypeError('Le immagini non montate devono appartenere al paziente e non occupare una casella.');
    }
    const info = readInfo(body.info ?? {}, before);
    const annotations = resizeAnnotations(JSON.parse(row.annotations), before.design, design);
    const title = readTitle(body.title ?? before.title);
    transaction(() => {
      update.run(title, JSON.stringify(slots), JSON.stringify(slots.map((slot, index) => slot && placements[index])),
        JSON.stringify(unmounted), JSON.stringify(info), JSON.stringify(design), JSON.stringify(annotations), patientId, id, body.version);
      copyTeeth(patientId, before, design, slots);
    });
    return publicMount(byId.get(patientId, id));
  }

  return {
    getAnnotations, layouts, update: change,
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
    list: patientId => byPatient.all(patientId).map(publicMount),
    providers: () => providers().filter(item => item.active !== false).map(({ id, name }) => ({ id, name })),
    create(patientId, body) {
      const layout = layouts.find(body?.layout);
      if (!layout) throw new TypeError('Scegli uno schema di montaggio valido.');
      if (count.get(patientId).total >= 50) throw new MountError(409, 'Il paziente ha già 50 montaggi.');
      const id = randomUUID();
      const time = new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', timeZone: clock.timeZone() });
      insert.run(id, patientId, readTitle(body.title), layout.id, layout.name, JSON.stringify(layout.design), JSON.stringify(imageItems(layout.design).map(() => null)),
        layout.scale && JSON.stringify(layout.scale), JSON.stringify({ date: clock.today(), time, folder: layout.folder, providerId: null, note: '' }), new Date().toISOString());
      return publicMount(byId.get(patientId, id));
    },
    // Acquisisce file nuovi nelle caselle libere, in ordine, a partire da quella indicata; quelli in più restano non montati.
    place(patientId, id, { version, files, start = 0 }) {
      if (!Number.isSafeInteger(version)) throw new TypeError('Versione del montaggio non valida.');
      const before = mount(currentMount(patientId, id, version));
      if (!Number.isInteger(start) || start < 0 || (start && start >= before.slots.length)) throw new TypeError('Scegli una casella del montaggio.');
      if (!Array.isArray(files) || !files.length || files.some(file => file?.category !== 'image')) throw new TypeError('Nelle caselle si possono acquisire solo immagini.');
      const free = freeSlots(before, start).length;
      if (before.unmounted.length + files.length - free > maxUnmounted) throw new TypeError('Il montaggio ha troppe immagini non montate.');
      const added = documents.addBatch(patientId, files.map(file => ({ ...file, folder: file.folder ?? before.folder })));
      return arrange(patientId, id, before, added, start).mount;
    },
    nextSlot: (value, start) => freeSlots(value, start)[0] ?? null,
    // Immagine appena ricevuta da un dispositivo: restituisce la casella, o null se resta non montata.
    receive: (patientId, id, document, start) => arrange(patientId, id, mount(currentMount(patientId, id)), [document], start).used[0],
    takeOut(patientId, id, index) {
      const { version, slots, unmounted } = mount(currentMount(patientId, id));
      const taken = slots[index];
      const left = slots.map((slot, position) => position === index ? null : slot);
      return change(patientId, id, { version, slots: left, unmounted: left.includes(taken) || unmounted.includes(taken) ? unmounted : [...unmounted, taken] });
    },
    // Elimina il montaggio con i suoi disegni; le immagini restano tra i documenti del paziente.
    remove(patientId, id, version) {
      currentMount(patientId, id, version);
      remove.run(patientId, id, version);
    },
  };
}
