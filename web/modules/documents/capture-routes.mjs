import { dicomIdentity } from './dicom.mjs';
import { dimseStatus } from './dicom-network.mjs';
import { CaptureError, captureStates } from './captures.mjs';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const capturePath = new RegExp('^/api/documents/captures(?:/(scan|' + uuid + '))?$');
const fail = (status, message) => {
  throw new CaptureError(status, message);
};

// Acquisizioni dai dispositivi: ricezione (con audit) e API della coda «Immagini da abbinare».
export function createCaptureRoutes({ store, json, parseBody, writeDocument, audit, auditAvailable }) {
  let dicom = null;
  let scanner = null;

  // Come per le richieste HTTP: con il registro degli accessi non disponibile la ricezione è sospesa. Restituisce null.
  function receive(actor, input) {
    const record = (targetId, status) => audit({ actor, operation: 'documents:receive', targetId, status });
    if (!auditAvailable()) {
      record(null, 503);
      return null;
    }
    try {
      const result = store.captures.receive(input);
      record(result.patientId ?? result.id, result.duplicate ? 200 : 201);
      return result;
    } catch (error) {
      record(null, error instanceof TypeError ? 400 : error.status ?? 500);
      throw error;
    }
  }

  // Oggetto C-STORE: restituisce lo stato DIMSE.
  function receiveDicom({ callingAe, sopClass, sopInstance, file }) {
    try {
      const identity = dicomIdentity(file);
      if (identity.sopClass !== sopClass || identity.sopInstance !== sopInstance) return dimseStatus.dataSetMismatch;
      return receive('dicom:' + callingAe, { source: 'dicom', origin: callingAe, originKey: sopInstance, content: file })
        ? dimseStatus.success : dimseStatus.outOfResources;
    } catch (error) {
      if (error instanceof TypeError) return dimseStatus.cannotUnderstand;
      if (error instanceof CaptureError) return dimseStatus.outOfResources;
      throw error;
    }
  }

  const receiveScan = ({ name, originKey, content }) => receive('scanner', { source: 'scanner', origin: 'scanner', originKey, name, content });

  const view = state => ({
    state, captures: store.captures.list(state), counts: store.captures.counts(), devices: { dicom, scanner: scanner?.status() ?? null },
  });

  // Permessi e audit della chiamata sono già applicati dal server. Restituisce true se la richiesta è stata gestita.
  async function handleStaff({ request, response, url, user, permissions, changesOf }) {
    const match = capturePath.exec(url.pathname);
    if (!match) return false;
    const [, id] = match;
    const { method } = request;
    const state = url.searchParams.get('state') ?? 'pending';
    if (!captureStates.includes(state)) fail(400, 'Stato dell’acquisizione non valido.');
    if (id === 'scan') {
      if (method !== 'POST') fail(405, 'Metodo non supportato.');
      if (!scanner) fail(409, 'La cartella dello scanner non è configurata.');
      await scanner.scan();
      json(response, 200, view(state));
    } else if (!id) {
      if (method !== 'GET') fail(405, 'Metodo non supportato.');
      json(response, 200, view(state));
    } else if (method === 'GET') {
      const preview = url.searchParams.get('preview') === '1';
      if (!preview && !permissions.includes('documents:export')) fail(403, 'Permesso insufficiente.');
      const file = store.captures.content(id, { preview });
      if (!file) fail(404, 'Acquisizione non trovata.');
      writeDocument(response, file, preview && file.metadata.mimeType.startsWith('image/'));
    } else if (method === 'PATCH') {
      const body = await parseBody(request);
      const actor = user?.name ?? 'Demo locale';
      const before = store.captures.get(id);
      let after;
      try {
        if (body.action === 'assign') after = store.captures.assign(id, body, actor);
        else if (body.action === 'discard') after = store.captures.discard(id, body, actor);
        else if (body.action === 'restore') after = store.captures.restore(id, body);
        else fail(400, 'Scegli se abbinare, scartare o rimettere in coda l’acquisizione.');
      } catch (error) {
        if (error instanceof TypeError) fail(400, error.message);
        throw error;
      }
      if (after.patientId) response.auditTarget = after.patientId;
      response.auditChanges = changesOf({ stato: before.state, acquisizione: null, documento: null, nota: before.note },
        { stato: after.state, acquisizione: id, documento: after.documentId, nota: after.note });
      json(response, 200, view(state));
    } else fail(405, 'Metodo non supportato.');
    return true;
  }

  return {
    handleStaff, receiveDicom, receiveScan,
    connect(devices) {
      dicom = devices.dicom ?? dicom;
      scanner = devices.scanner ?? scanner;
    },
  };
}
