import { definitionOptions } from './definitions.mjs';
import { can } from './access.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { today as studioToday } from './studio-zone.mjs';

const receivedAt = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' });
const birthDates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const formatBirth = value => value ? birthDates.format(new Date(value + 'T00:00:00Z')) : '—';
const toothNumbers = value => value.trim().split(/[\s,]+/).filter(Boolean);

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function feedback(node, message = '', error = false) {
  node.textContent = message;
  node.classList.toggle('error', error);
  node.hidden = !message;
}

function folderSelect(value) {
  const select = element('select');
  select.name = 'folder';
  select.append(...definitionOptions('document-folder'));
  select.value = [...select.options].some(option => option.value === value) ? value : 'altro';
  return select;
}

// Fotocamera intraorale o webcam: anteprima dal vivo e scatti salvati come JPEG nella coda di acquisizione dei documenti.
// onShot(file, thumbnail) riceve il file e una miniatura disegnata su canvas (la CSP non ammette immagini blob:).
export function mountCamera({ container, onShot, isActive }) {
  container.innerHTML = translateMarkup(`
    <summary>Fotocamera intraorale</summary>
    <p class="muted" id="documents-camera-hint">Collega la fotocamera intraorale o usa una webcam. Gli scatti entrano tra gli allegati da acquisire
      con cartella Foto cliniche e data di oggi: indica i denti prima di salvarli.</p>
    <div class="documents-controls">
      <label>Dispositivo <select id="documents-camera-device"><option value="">Dispositivo predefinito</option></select></label>
    </div>
    <div class="documents-actions">
      <button type="button" id="documents-camera-start">Avvia fotocamera</button>
      <button type="button" id="documents-camera-shot" class="primary" disabled>Scatta foto</button>
      <button type="button" id="documents-camera-stop" disabled>Spegni fotocamera</button>
    </div>
    <video id="documents-camera-video" class="documents-camera-video" autoplay muted playsinline hidden
      aria-label="Anteprima della fotocamera"></video>
    <p id="documents-camera-feedback" class="feedback" role="status" hidden></p>`);
  const $ = selector => container.querySelector(selector);
  const devices = $('#documents-camera-device');
  const start = $('#documents-camera-start');
  const shot = $('#documents-camera-shot');
  const stop = $('#documents-camera-stop');
  const video = $('#documents-camera-video');
  const status = $('#documents-camera-feedback');
  const media = globalThis.navigator?.mediaDevices;
  let stream = null;
  let starting = 0;
  let shots = 0;

  function controls() {
    start.disabled = !media?.getUserMedia || Boolean(stream);
    shot.disabled = !stream;
    stop.disabled = !stream;
    video.hidden = !stream;
  }

  async function listDevices() {
    if (!media?.enumerateDevices) return;
    const chosen = devices.value;
    const inputs = (await media.enumerateDevices()).filter(device => device.kind === 'videoinput');
    devices.replaceChildren(new Option(t('Dispositivo predefinito'), ''), ...inputs.map((device, index) =>
      new Option(device.label || t('Fotocamera {0}', index + 1), device.deviceId)));
    devices.value = inputs.some(device => device.deviceId === chosen) ? chosen : '';
  }

  function halt(message = '') {
    starting++;
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
    video.srcObject = null;
    controls();
    feedback(status, message);
  }

  start.addEventListener('click', async () => {
    const token = ++starting;
    feedback(status, t('Avvio della fotocamera…'));
    try {
      const video = devices.value ? { deviceId: { exact: devices.value } } : { width: { ideal: 1920 }, height: { ideal: 1080 } };
      const opened = await media.getUserMedia({ video, audio: false });
      if (token !== starting || !isActive()) {
        for (const track of opened.getTracks()) track.stop();
        return;
      }
      stream = opened;
      $('#documents-camera-video').srcObject = stream;
      controls();
      feedback(status, t('Fotocamera attiva.'));
      await listDevices();
    } catch (error) {
      if (token !== starting) return;
      const denied = error?.name === 'NotAllowedError' || error?.name === 'SecurityError';
      const missing = error?.name === 'NotFoundError' || error?.name === 'OverconstrainedError';
      feedback(status, denied ? t('Accesso alla fotocamera negato: consentilo nelle impostazioni del browser.')
        : missing ? t('Nessuna fotocamera disponibile con questa scelta.') : t('Impossibile avviare la fotocamera.'), true);
    }
  });
  shot.addEventListener('click', async () => {
    if (!stream || !video.videoWidth) return feedback(status, t('Attendi l’immagine della fotocamera prima di scattare.'), true);
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
    if (!blob) return feedback(status, t('Impossibile salvare lo scatto.'), true);
    const day = studioToday();
    const file = new File([blob], 'foto-intraorale-' + day + '-' + String(++shots).padStart(2, '0') + '.jpg', { type: 'image/jpeg' });
    const thumbnail = document.createElement('canvas');
    thumbnail.className = 'documents-camera-thumbnail';
    thumbnail.width = 160;
    thumbnail.height = Math.max(1, Math.round(160 * canvas.height / canvas.width));
    thumbnail.getContext('2d').drawImage(canvas, 0, 0, thumbnail.width, thumbnail.height);
    thumbnail.setAttribute('role', 'img');
    thumbnail.setAttribute('aria-label', t('Miniatura di {0}', file.name));
    if (onShot(file, thumbnail)) feedback(status, t('Scatto aggiunto agli allegati da acquisire: {0}.', file.name));
  });
  stop.addEventListener('click', () => halt(t('Fotocamera spenta.')));
  devices.addEventListener('change', () => { if (stream) halt(t('Dispositivo cambiato: avvia di nuovo la fotocamera.')); });
  // La fotocamera si spegne quando si cambia paziente, si lascia il modulo o la scheda del browser.
  document.addEventListener('visibilitychange', () => { if (document.hidden && stream) halt(t('Fotocamera spenta.')); });
  globalThis.addEventListener?.('pagehide', () => halt());
  if (!media?.getUserMedia) feedback(status, t('Il browser non consente l’accesso alla fotocamera: serve una connessione HTTPS o locale.'), true);
  controls();
  return {
    stop: () => { if (stream) halt(); else starting++; },
    reset() { shots = 0; },
  };
}

// Coda «Immagini da abbinare»: acquisizioni dal servizio DICOM e dalla cartella dello scanner.
export function mountCaptureQueue({ request, container, canEdit, current, onAssigned }) {
  container.innerHTML = translateMarkup(`
    <summary>Immagini da abbinare <span id="documents-captures-count" class="documents-count"></span></summary>
    <p class="muted">Immagini ricevute dalla rete DICOM e dalla cartella dello scanner senza un paziente sicuro. Abbinale a una scheda
      o scartale indicando il motivo: un’immagine scartata resta archiviata e si può rimettere in coda.</p>
    <div class="documents-controls">
      <label>Stato
        <select id="documents-captures-state">
          <option value="pending">Da abbinare</option><option value="assigned">Abbinate</option><option value="discarded">Scartate</option>
        </select>
      </label>
    </div>
    <div class="documents-actions">
      <button type="button" id="documents-captures-refresh">Aggiorna coda</button>
      <button type="button" id="documents-captures-scan" hidden>Controlla cartella scanner</button>
    </div>
    <ul id="documents-captures-devices" class="documents-devices"></ul>
    <p id="documents-captures-feedback" class="feedback" role="status" hidden></p>
    <p id="documents-captures-empty" class="muted" hidden>Nessuna immagine in questo stato.</p>
    <ul id="documents-captures-list" class="documents-list"></ul>`);
  const $ = selector => container.querySelector(selector);
  const stateSelect = $('#documents-captures-state');
  const count = $('#documents-captures-count');
  const list = $('#documents-captures-list');
  const empty = $('#documents-captures-empty');
  const status = $('#documents-captures-feedback');
  const scan = $('#documents-captures-scan');
  const deviceList = $('#documents-captures-devices');
  let generation = 0;
  let busy = false;

  function deviceLines({ dicom, scanner }) {
    const lines = [dicom
      ? t('Servizio DICOM {0} su {1}:{2}, dispositivi ammessi: {3}.', dicom.aeTitle, dicom.host, dicom.port, dicom.callingAes.join(', '))
      : t('Servizio DICOM non attivo.')];
    if (!scanner) lines.push(t('Cartella dello scanner non configurata.'));
    else {
      lines.push(t('Cartella dello scanner: {0} file in attesa, ultimo controllo {1}.', scanner.waiting,
        scanner.lastScanAt ? receivedAt.format(new Date(scanner.lastScanAt)) : '—'));
      if (scanner.problem) lines.push(t(scanner.problem));
      for (const file of scanner.rejected) lines.push(t('{0}: {1}', file.name, t(file.reason)));
    }
    return lines.map(line => element('li', line));
  }

  function sourceLine(capture) {
    const origin = capture.source === 'dicom' ? t('DICOM da {0}', capture.origin) : [t('Scanner'), capture.origin !== 'scanner' && capture.origin].filter(Boolean).join(' ');
    const parts = [origin, t('ricevuta il {0}', receivedAt.format(new Date(capture.receivedAt)))];
    if (capture.modality) parts.push(t('modalità {0}', capture.modality));
    return parts.join(' · ');
  }

  function deviceIdentity(capture) {
    if (capture.source !== 'dicom') return '';
    const name = [capture.deviceLastName, capture.deviceFirstName].filter(Boolean).join(' ') || '—';
    return t('Dati del dispositivo: scheda {0}, {1}, nato il {2}', capture.devicePatientId || '—', name, formatBirth(capture.deviceBirthDate));
  }

  async function call(body, capture, message) {
    if (busy) return;
    busy = true;
    for (const button of list.querySelectorAll('button')) button.disabled = true;
    try {
      const view = await request('/api/documents/captures/' + capture.id + '?state=' + stateSelect.value, {
        method: 'PATCH', body: { version: capture.version, ...body },
      });
      busy = false;
      render(view);
      feedback(status, message);
      if (body.action === 'assign') onAssigned?.(body.patientId);
    } catch (error) {
      busy = false;
      for (const button of list.querySelectorAll('button')) button.disabled = false;
      feedback(status, error.message, true);
    }
  }

  function pendingControls(capture, item) {
    const selected = current();
    const choices = [];
    if (capture.suggestion) choices.push([capture.suggestion.id, t('Suggerito: {0} {1}, nato il {2}', capture.suggestion.firstName,
      capture.suggestion.lastName, formatBirth(capture.suggestion.birthDate))]);
    if (selected && selected.id !== capture.suggestion?.id) choices.push([selected.id, t('Paziente selezionato: {0} {1}', selected.firstName, selected.lastName)]);
    const form = element('form', undefined, 'documents-capture-form');
    const patient = element('select');
    patient.name = 'patientId';
    patient.append(new Option(choices.length ? t('Scegli il paziente') : t('Seleziona prima un paziente dalla ricerca'), ''),
      ...choices.map(([id, label]) => new Option(label, id)));
    if (choices.length === 1) patient.value = choices[0][0];
    const date = element('input');
    Object.assign(date, { type: 'date', name: 'acquiredOn', value: capture.acquiredOn, max: studioToday() });
    const teeth = element('input');
    Object.assign(teeth, { name: 'teeth', maxLength: 207 });
    const description = element('input');
    Object.assign(description, { name: 'description', maxLength: 500 });
    const label = (text, control) => {
      const node = element('label', t(text) + ' ');
      node.append(control);
      return node;
    };
    const fields = element('div', undefined, 'documents-controls');
    fields.append(label('Paziente', patient), label('Cartella', folderSelect(capture.mimeType === 'application/dicom' ? 'radiografie' : 'altro')),
      label('Data di acquisizione', date), label('Denti FDI (separati da virgola o spazio)', teeth), label('Descrizione', description));
    const assign = element('button', t('Abbina'), 'primary');
    assign.type = 'submit';
    assign.setAttribute('aria-label', t('Abbina {0}', capture.name));
    const reason = element('input');
    Object.assign(reason, { name: 'reason', maxLength: 200, placeholder: t('Motivo dello scarto') });
    reason.setAttribute('aria-label', t('Motivo dello scarto di {0}', capture.name));
    const discard = element('button', t('Scarta'));
    discard.type = 'button';
    discard.setAttribute('aria-label', t('Scarta {0}', capture.name));
    const actions = element('div', undefined, 'documents-actions');
    actions.append(assign, reason, discard);
    form.append(fields, actions);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!patient.value) return feedback(status, t('Scegli il paziente a cui abbinare l’immagine.'), true);
      const value = name => form.elements[name].value;
      call({ action: 'assign', patientId: patient.value, folder: value('folder'), acquiredOn: value('acquiredOn'),
        teeth: toothNumbers(value('teeth')), description: value('description').trim() }, capture, t('Immagine abbinata.'));
    });
    discard.addEventListener('click', () => {
      if (!reason.value.trim()) {
        reason.focus();
        return feedback(status, t('Indica il motivo dello scarto, massimo 200 caratteri.'), true);
      }
      call({ action: 'discard', reason: reason.value }, capture, t('Immagine scartata.'));
    });
    item.append(form);
  }

  function row(capture) {
    const item = element('li', undefined, 'documents-capture');
    if (capture.state !== 'assigned') {
      const picture = element('img', undefined, 'documents-capture-preview');
      picture.alt = t('Anteprima di {0}', capture.name);
      picture.loading = 'lazy';
      picture.addEventListener('error', () => { picture.hidden = true; }, { once: true });
      picture.src = '/api/documents/captures/' + capture.id + '?preview=1';
      if (capture.mimeType !== 'application/pdf') item.append(picture);
    }
    const info = element('div', undefined, 'documents-file-info');
    info.append(element('strong', capture.name), element('p', sourceLine(capture), 'muted'));
    const identity = deviceIdentity(capture);
    if (identity) info.append(element('p', identity, 'muted'));
    if (capture.note && capture.state === 'pending') info.append(element('p', t(capture.note), 'muted'));
    if (capture.state === 'assigned') {
      info.append(element('p', t('Abbinata a {0} {1} il {2} ({3})', capture.firstName ?? '', capture.lastName ?? '',
        receivedAt.format(new Date(capture.resolvedAt)), t(capture.resolvedBy ?? '')), 'muted'));
    }
    if (capture.state === 'discarded') {
      info.append(element('p', t('Scartata il {0} da {1}: {2}', receivedAt.format(new Date(capture.resolvedAt)), capture.resolvedBy ?? '—', capture.note), 'muted'));
    }
    const download = element('a', t('Scarica originale'), 'documents-download');
    if (capture.state !== 'assigned' && can('documents:export')) {
      download.href = '/api/documents/captures/' + capture.id;
      download.setAttribute('aria-label', t('Scarica {0}', capture.name));
      info.append(download);
    }
    item.append(info);
    if (canEdit && can('documents:create') && capture.state === 'pending') pendingControls(capture, item);
    if (canEdit && capture.state === 'discarded') {
      const restore = element('button', t('Rimetti in coda'));
      restore.type = 'button';
      restore.setAttribute('aria-label', t('Rimetti in coda {0}', capture.name));
      restore.addEventListener('click', () => call({ action: 'restore' }, capture, t('Immagine rimessa in coda.')));
      item.append(restore);
    }
    return item;
  }

  function render({ captures, counts, devices }) {
    const pending = counts.pending ?? 0;
    count.textContent = pending ? '(' + pending + ')' : '';
    container.classList.toggle('documents-captures-waiting', pending > 0);
    scan.hidden = !canEdit || !devices.scanner;
    deviceList.replaceChildren(...deviceLines(devices));
    list.replaceChildren(...captures.map(row));
    empty.hidden = captures.length > 0;
  }

  async function load(path = '', method) {
    const token = ++generation;
    try {
      const view = await request('/api/documents/captures' + path + '?state=' + stateSelect.value, method ? { method } : undefined);
      if (token !== generation) return;
      render(view);
      if (!method) feedback(status);
      else feedback(status, t('Cartella dello scanner controllata.'));
    } catch (error) {
      if (token === generation) feedback(status, error.message, true);
    }
  }

  stateSelect.addEventListener('change', () => load());
  $('#documents-captures-refresh').addEventListener('click', () => load());
  scan.addEventListener('click', () => load('/scan', 'POST'));
  container.addEventListener('toggle', () => { if (container.open) load(); });
  return { refresh: () => load() };
}
