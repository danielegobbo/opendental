import { randomUUID } from 'node:crypto';
import { CaptureError, samePerson } from './captures.mjs';

// Acquisizioni in corso: finché sono aperte, i file di un dispositivo entrano nella scheda o nel montaggio scelto senza passare dalla coda.
// Stanno solo in memoria: un riavvio del server le chiude e i file tornano alla coda «Immagini da abbinare».
const silentAfterMs = 90_000;
const idleAfterMs = 15 * 60_000;

export function createAcquisitions({ registry, mounts, isFolder, now = Date.now }) {
  const open = new Map();

  // Chiusa da sola se la pagina non dà più segni di vita o se non arriva nulla per 15 minuti.
  function live(session) {
    if (session && (now() - session.seenAt > silentAfterMs || now() - session.activeAt > idleAfterMs)) {
      open.delete(session.id);
      return null;
    }
    return session ?? null;
  }
  const forDevice = ({ kind, source }) => live([...open.values()].find(item => item.device.kind === kind && item.device.source.toLowerCase() === source.toLowerCase()));
  function mountOf(patientId, mountId) {
    const mount = mounts.list(patientId).find(item => item.id === mountId);
    if (!mount) throw new CaptureError(404, 'Montaggio non trovato.');
    return mount;
  }
  function readSlot(mount, slot) {
    if (!Number.isInteger(slot) || slot < 0 || (slot && slot >= mount.slots.length)) throw new TypeError('Scegli una casella del montaggio.');
    return slot;
  }

  function current(id, patientId) {
    const session = live(open.get(id));
    if (!session || session.patientId !== patientId) throw new CaptureError(410, 'L’acquisizione è terminata. Avviala di nuovo.');
    return session;
  }

  function view(session) {
    const mount = session.mountId && mounts.list(session.patientId).find(item => item.id === session.mountId);
    return {
      id: session.id, deviceId: session.device.id, deviceName: session.device.name, folder: session.folder, mountId: session.mountId,
      ...(session.mountId && { next: mount ? mounts.nextSlot(mount, session.slot) : null }),
      received: session.received, problems: session.problems,
    };
  }

  return {
    start({ patientId, device, folder, mountId = null, slot = 0, actor, owner }) {
      const patient = registry.get(patientId);
      if (!patient || patient.archivedAt || patient.mergedAt) throw new CaptureError(409, 'Riattiva il paziente prima di acquisire immagini.');
      const target = folder ?? device.folder;
      if (typeof target !== 'string' || !isFolder(target)) throw new TypeError('Scegli una cartella valida.');
      if (mountId !== null) readSlot(mountOf(patientId, mountId), slot);
      const busy = forDevice(device);
      if (busy && busy.owner !== owner) throw new CaptureError(409, 'Il dispositivo è in uso da un altro utente. Attendi che termini l’acquisizione.');
      if (busy) open.delete(busy.id);
      const session = { id: randomUUID(), device, patientId, folder: target, mountId, slot, actor, owner, received: [], problems: [],
        startedAt: now(), seenAt: now(), activeAt: now() };
      open.set(session.id, session);
      return view(session);
    },
    // Segno di vita della pagina che acquisisce.
    poll(id, patientId) {
      const session = current(id, patientId);
      session.seenAt = now();
      return view(session);
    },
    select(id, patientId, slot) {
      const session = current(id, patientId);
      if (!session.mountId) throw new TypeError('Scegli una casella del montaggio.');
      session.slot = readSlot(mountOf(patientId, session.mountId), slot);
      session.activeAt = now();
      return view(session);
    },
    // Lo scatto da ripetere passa tra le immagini non montate e la sua casella diventa la prossima.
    retake(id, patientId, slot) {
      const session = current(id, patientId);
      if (!session.mountId) throw new TypeError('La ripetizione di uno scatto vale per i montaggi.');
      const mount = mountOf(patientId, session.mountId);
      const last = session.received.findLast(item => item.slot !== null && mount.slots[item.slot] === item.documentId)?.slot;
      const index = slot === undefined || slot === null ? last : readSlot(mount, slot);
      if (index === undefined || !mount.slots[index]) throw new CaptureError(409, 'Non c’è uno scatto precedente da ripetere.');
      mounts.takeOut(patientId, mount.id, index);
      session.slot = index;
      session.activeAt = now();
      return { index, view: view(session) };
    },
    stop(id, patientId) {
      const session = open.get(id);
      if (session?.patientId === patientId) open.delete(id);
    },
    // Acquisizione a cui spetta un file; seenAt è quando il server l'ha visto per la prima volta.
    // I file arrivati prima dell'avvio seguono la coda: potrebbero essere di un altro paziente.
    claim({ kind, source, seenAt }) {
      const session = forDevice({ kind, source });
      return session && seenAt >= session.startedAt ? session : null;
    },
    // I dati del dispositivo, se presenti, non devono contraddire la scheda.
    contradicts(session, identity, referencedId) {
      if (!identity) return false;
      const patient = registry.get(session.patientId);
      if (referencedId && referencedId !== patient.id) return true;
      const named = identity.lastName || identity.firstName;
      return named ? !samePerson(identity, patient) : Boolean(identity.birthDate && patient.birthDate && identity.birthDate !== patient.birthDate);
    },
    received(session, item) {
      session.activeAt = now();
      session.received.push(item);
    },
    problem(session, name, message) {
      session.activeAt = now();
      session.problems = [...session.problems, { name, message }].slice(-20);
    },
  };
}
