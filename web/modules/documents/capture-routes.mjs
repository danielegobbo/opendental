import { setTimeout } from 'node:timers/promises';
import { dicomIdentity } from './dicom.mjs';
import { dimseStatus } from './dicom-network.mjs';
import { CaptureError, captureStates } from './captures.mjs';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const capturePath = new RegExp('^/api/documents/captures(?:/(scan|' + uuid + '))?$');
const acquisitionPath = new RegExp('^/api/patients/(' + uuid + ')/documents/acquisition$');
const fail = (status, message) => {
  throw new CaptureError(status, message);
};

// Acquisizioni dai dispositivi: ricezione (con audit) e API della coda «Immagini da abbinare».
export function createCaptureRoutes({ store, json, parseBody, writeDocument, audit, auditAvailable }) {
  let dicom = null;
  let scanner = null;

  // Come per le richieste HTTP: con il registro degli accessi non disponibile la ricezione è sospesa. Restituisce null.
  function receive(actor, input) {
    const record = (targetId, status, changes) => audit({ actor, operation: 'documents:receive', targetId, status, ...(changes && { changes }) });
    if (!auditAvailable()) {
      record(null, 503);
      return null;
    }
    try {
      const result = store.captures.receive(input);
      // Come per un file caricato: l'evento apre lo storico del documento. Un'acquisizione avviata da una scheda riporta chi l'ha avviata.
      record(result.patientId ?? result.id, result.duplicate && !result.document ? 200 : 201, result.document && {
        record: [null, result.document.id], name: [null, result.document.name], createdAt: [null, result.document.createdAt],
        ...(result.actor && { 'avviata da': [null, result.actor] }), ...(result.mountId && { montaggio: [null, result.mountId] }) });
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

  const receiveScan = ({ name, originKey, content, folder = 'scanner', seenAt }) => receive('scanner', { source: 'scanner', origin: folder, originKey, name, content, seenAt });

  const view = state => ({
    state, captures: store.captures.list(state), counts: store.captures.counts(), devices: { dicom, scanner: scanner?.status() ?? null },
  });

  const connected = () => ({ dicom, scanner: Boolean(scanner) });
  // Dispositivi da cui si può acquisire: attivi e con il servizio corrispondente acceso.
  const usable = () => store.imagingDevices.usable({ callingAes: dicom?.callingAes, scanner: Boolean(scanner) })
    .filter(device => device.kind === 'dicom' ? dicom : scanner);
  const publicDevices = () => usable().map(({ id, name, kind, folder }) => ({ id, name, kind, folder }));

  // Acquisizione dal modulo: avvio, stato, casella, ripetizione e fine.
  async function handleAcquisition({ request, response, url, user, changesOf }, patientId) {
    const { method } = request;
    if (!store.patients.get(patientId)) fail(404, 'Paziente non trovato.');
    const { acquisitions } = store;
    const id = url.searchParams.get('id');
    if (method === 'GET') {
      if (!id) return json(response, 200, { devices: publicDevices() });
      // La cartella si controlla subito, senza attendere il passaggio periodico.
      await scanner?.scan();
      const before = acquisitions.poll(id, patientId);
      // Il segno di vita ogni due secondi non riempie il registro: gli arrivi hanno già il loro evento.
      response.auditSilent = true;
      return json(response, 200, { acquisition: before });
    }
    if (method === 'DELETE') {
      acquisitions.stop(id, patientId);
      return json(response, 200, { acquisition: null });
    }
    if (!['POST', 'PATCH'].includes(method)) fail(405, 'Metodo non supportato.');
    const body = await parseBody(request);
    try {
      if (method === 'POST') {
        const device = usable().find(item => item.id === body.deviceId);
        if (!device) fail(409, 'Il dispositivo non è disponibile. Controlla Gestione e la configurazione del server.');
        // I file già presenti nella cartella vengono visti prima dell'avvio e restano alla coda.
        await scanner?.pending();
        await scanner?.scan();
        // Un file visto nello stesso millisecondo dell'avvio non deve sembrare arrivato dopo.
        await setTimeout(2);
        const acquisition = acquisitions.start({ patientId, device, folder: body.folder, mountId: body.mountId ?? null, slot: body.slot ?? 0,
          actor: user?.name ?? 'Demo locale', owner: user?.sub ?? 'demo' });
        response.auditChanges = changesOf({}, { acquisizione: device.name, montaggio: body.mountId ?? null });
        return json(response, 201, { acquisition });
      }
      if (body.action === 'slot') return json(response, 200, { acquisition: acquisitions.select(body.id, patientId, body.slot) });
      if (body.action !== 'retake') fail(400, 'Scegli la casella o ripeti uno scatto.');
      const { index, view: acquisition } = acquisitions.retake(body.id, patientId, body.slot);
      response.auditChanges = changesOf({}, { montaggio: acquisition.mountId, 'scatto ripetuto, casella': index + 1 });
      return json(response, 200, { acquisition });
    } catch (error) {
      if (error instanceof TypeError) fail(400, error.message);
      throw error;
    }
  }

  // Permessi e audit della chiamata sono già applicati dal server. Restituisce true se la richiesta è stata gestita.
  async function handleStaff({ request, response, url, user, permissions, changesOf }) {
    const acquisition = acquisitionPath.exec(url.pathname);
    if (acquisition) {
      await handleAcquisition({ request, response, url, user, changesOf }, acquisition[1]);
      return true;
    }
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
      // L'abbinamento apre lo storico del documento.
      if (after.documentId) Object.assign(response.auditChanges, { record: [null, after.documentId], createdAt: [null, after.resolvedAt] });
      json(response, 200, view(state));
    } else fail(405, 'Metodo non supportato.');
    return true;
  }

  return {
    handleStaff, receiveDicom, receiveScan, connected,
    // Titoli AE ammessi: quelli della configurazione del server e quelli attivi in Gestione; uno disattivato in Gestione è rifiutato.
    allows: (title, configured) => store.imagingDevices.match('dicom', title)?.active ?? configured,
    folders: () => store.imagingDevices.list().filter(item => item.active && item.kind === 'folder' && item.source).map(item => item.source),
    connect(devices) {
      dicom = devices.dicom ?? dicom;
      scanner = devices.scanner ?? scanner;
    },
  };
}
