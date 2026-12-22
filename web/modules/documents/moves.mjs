import { MountError } from './mount-layouts.mjs';

/** Sposta un documento, o un montaggio con le sue immagini, nella scheda di un altro paziente. */
export function attachDocumentMoves(db, write, { documents, mounts, registry }) {
  const target = db.prepare('SELECT name, version, archived_at AS archivedAt, size_bytes + COALESCE(original_size, 0) AS bytes FROM patient_documents WHERE patient_id = ? AND id = ?');
  const moveDocument = db.prepare('UPDATE patient_documents SET patient_id = ?, version = version + 1 WHERE id = ?');
  const moveMount = db.prepare('UPDATE patient_document_mounts SET patient_id = ?, version = version + 1 WHERE id = ?');
  const unlinkVisit = db.prepare('DELETE FROM patient_document_appointments WHERE document_id = ?');
  const moveTasks = db.prepare('UPDATE tasks SET patient_id = ?, appointment_id = NULL, version = version + 1 WHERE document_id = ?');
  const moveCapture = db.prepare('UPDATE capture_queue SET patient_id = ? WHERE document_id = ?');

  function destination(patientId, toId) {
    const patient = typeof toId === 'string' ? registry.get(toId) : null;
    if (!patient) throw new MountError(404, 'Paziente non trovato.');
    if (patient.id === patientId) throw new TypeError('Scegli un paziente diverso.');
    if (patient.archivedAt || patient.mergedAt) throw new MountError(409, 'Riattiva il paziente prima di spostare l’allegato.');
    return patient.id;
  }

  const contents = mount => [...new Set([...mount.slots.filter(Boolean), ...mount.unmounted])];

  function transfer(patientId, toId, ids) {
    const rows = ids.map(id => target.get(patientId, id)).filter(row => row && !row.archivedAt);
    documents.checkQuota(toId, rows.length, rows.reduce((sum, row) => sum + row.bytes, 0));
    for (const id of ids) {
      if (documents.isConsent(id)) throw new MountError(409, 'La firma di un consenso resta nella scheda in cui è stata raccolta.');
      moveDocument.run(toId, id);
      unlinkVisit.run(id);
      moveTasks.run(toId, id);
      moveCapture.run(toId, id);
    }
  }

  return {
    document(patientId, id, { version, patientId: toId }) {
      if (!Number.isSafeInteger(version)) throw new TypeError('Versione dell’allegato non valida.');
      return write(() => {
        const row = target.get(patientId, id);
        if (!row) throw new MountError(404, 'Allegato non trovato.');
        if (row.version !== version) throw new MountError(409, 'L’allegato è cambiato. Aggiorna l’elenco e riprova.');
        const to = destination(patientId, toId);
        const holder = mounts.list(patientId).find(mount => contents(mount).includes(id));
        if (holder) throw new MountError(409, 'L’immagine è in un montaggio: toglila dal montaggio oppure sposta tutto il montaggio.');
        transfer(patientId, to, [id]);
        return { name: row.name, to, ids: [id] };
      });
    },
    mount(patientId, id, { version, patientId: toId }) {
      if (!Number.isSafeInteger(version)) throw new TypeError('Versione del montaggio non valida.');
      return write(() => {
        const all = mounts.list(patientId);
        const mount = all.find(item => item.id === id);
        if (!mount) throw new MountError(404, 'Montaggio non trovato.');
        if (mount.version !== version) throw new MountError(409, 'Il montaggio è cambiato. Ricarica e riprova.');
        const to = destination(patientId, toId);
        const ids = contents(mount);
        if (all.some(other => other.id !== id && contents(other).some(image => ids.includes(image)))) {
          throw new MountError(409, 'Alcune immagini sono anche in un altro montaggio: toglile da lì prima di spostare questo.');
        }
        if (mounts.list(to).length >= 50) throw new MountError(409, 'Il paziente ha già 50 montaggi.');
        transfer(patientId, to, ids);
        moveMount.run(to, id);
        return { name: mount.title, to, ids };
      });
    },
  };
}
