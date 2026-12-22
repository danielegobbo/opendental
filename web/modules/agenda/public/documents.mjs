import { today as studioToday } from './studio-zone.mjs';
import { bindDefinitions, definitionLabel, definitionOptions } from './definitions.mjs';
import { mountCamera, mountCaptureQueue } from './captures.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { can } from './access.mjs';
import { zonedFormat } from './studio-zone.mjs';
import { createViewport, flipView, neutralView, sameView, turnView, viewBounds, viewedImage } from './image-view.mjs';

const maxBytes = 5 * 1024 * 1024;
const maxBatchBytes = 2 * maxBytes;
const maxBatchFiles = 10;
const fileTypes = new Map([
  ['application/pdf', { category: 'document', label: 'Documento PDF' }],
  ['image/png', { category: 'image', label: t('Immagine PNG') }],
  ['image/jpeg', { category: 'image', label: t('Immagine JPEG') }],
  ['application/dicom', { category: 'image', label: 'DICOM' }],
]);
const mimeByExtension = new Map([
  ['pdf', 'application/pdf'], ['png', 'image/png'], ['jpeg', 'image/jpeg'], ['jpg', 'image/jpeg'],
  ['dcm', 'application/dicom'], ['dicom', 'application/dicom'],
]);
const sizes = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const toothNumbers = value => value.trim().split(/[\s,]+/).filter(Boolean);
const annotationLabels = { point: 'Punto', line: 'Linea', text: 'Testo' };
const svgNs = 'http://www.w3.org/2000/svg';
const clampCoordinate = value => Math.round(Math.max(0, Math.min(1, value)) * 10000) / 10000;

function svgElement(tag, attributes = {}) {
  const node = document.createElementNS(svgNs, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function formatSize(bytes) {
  if (bytes < 1024) return sizes.format(bytes) + ' B';
  if (bytes < 1024 * 1024) return sizes.format(bytes / 1024) + ' KiB';
  return sizes.format(bytes / (1024 * 1024)) + ' MiB';
}

function detailsFor(file) {
  const name = file.name.trim();
  const dot = name.lastIndexOf('.');
  const suffixMime = dot > 0 ? mimeByExtension.get(name.slice(dot + 1).toLowerCase()) : undefined;
  const mimeType = !file.type || file.type === 'application/octet-stream' ? suffixMime : file.type;
  const type = fileTypes.get(mimeType);
  if (!type || mimeType !== suffixMime) throw new Error(t('Scegli un file PDF, PNG, JPEG o DICOM con l’estensione corretta.'));
  if (file.size < 1 || file.size > maxBytes) throw new Error(t('Scegli un file non vuoto di massimo 5 MiB.'));
  return { name: file.name, category: type.category, mimeType };
}

function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result.slice(reader.result.indexOf(',') + 1)), { once: true });
    reader.addEventListener('error', () => reject(new Error(t('Impossibile leggere il file selezionato.'))), { once: true });
    reader.readAsDataURL(file);
  });
}

function feedback(node, message = '', error = false) {
  node.textContent = message;
  node.classList.toggle('error', error);
  node.hidden = !message;
}

export function mountDocuments({ request, container, canEdit, canLink, onImagesChange }) {
  container.classList.add('documents-panel');
  container.setAttribute('aria-labelledby', 'documents-title');
  container.innerHTML = translateMarkup(`
    <header class="schedule-head">
      <div>
        <h2 id="documents-title">Documenti e immagini</h2>
        <p id="documents-subject" class="muted"></p>
      </div>
    </header>
    <p id="documents-state" class="documents-state" role="status">Seleziona un paziente per consultare i file.</p>
    <button id="documents-retry" type="button" hidden>Riprova</button>
    <details id="documents-captures" class="documents-consents documents-captures"></details>
    <div id="documents-workspace" class="documents-workspace" hidden>
      <form id="documents-form" class="documents-upload">
        <h3>Acquisisci allegati</h3>
        <p id="documents-upload-hint" class="muted">PDF, PNG, JPEG o DICOM. Fino a 10 file, 5 MiB per file e 10 MiB complessivi. Per DICOM, usa immagini monocromatiche a singolo fotogramma, non compresse, Little Endian.</p>
        <label for="documents-file">File dimostrativi
          <input id="documents-file" type="file" accept=".pdf,.png,.jpg,.jpeg,.dcm,.dicom,application/pdf,image/png,image/jpeg,application/dicom"
            aria-describedby="documents-upload-hint" multiple>
        </label>
        <details id="documents-camera" class="documents-camera"></details>
        <fieldset id="documents-queue" hidden>
          <legend>Allegati da acquisire</legend>
          <div id="documents-queue-entries"></div>
        </fieldset>
        <button class="primary" type="submit" disabled>Acquisisci file</button>
        <p id="documents-upload-feedback" class="feedback" role="status" hidden></p>
      </form>
      <section class="documents-library" aria-labelledby="documents-list-title">
        <h3 id="documents-list-title">Allegati del paziente</h3>
        <div id="documents-filters" class="documents-controls">
          <label>Nome file <input name="name" type="search" maxlength="160"></label>
          <label>Tipo
            <select name="category"><option value="">Tutti</option><option value="document">Documento PDF</option><option value="image">Immagini</option></select>
          </label>
          <label>Cartella
            <select name="folder"><option value="">Tutte</option></select>
          </label>
          <label>Dente FDI <input name="tooth" inputmode="numeric" maxlength="2"></label>
          <label>Dal <input name="from" type="date"></label>
          <label>Al <input name="to" type="date"></label>
          <label class="documents-check"><input name="archived" type="checkbox"> Mostra archiviati</label>
        </div>
        <p class="documents-compare-bar">
          <button id="documents-compare" type="button" disabled>Confronta immagini selezionate</button>
          <span class="muted">Seleziona due immagini con “Confronta”.</span>
        </p>
        <p id="documents-empty" class="muted">Nessun allegato caricato.</p>
        <ul id="documents-list" class="documents-list" hidden></ul>
      </section>
      <details id="documents-mounts" class="documents-consents">
        <summary>Montaggi radiografici</summary>
        <p class="muted">Raccogli le immagini in uno schema (status completo, bitewing, endorali o griglia) e visualizzale insieme.</p>
        <form id="documents-mount-form" class="documents-upload">
          <label>Titolo <input id="documents-mount-title" maxlength="80" required></label>
          <label>Schema <select id="documents-mount-layout"></select></label>
          <button type="submit">Crea montaggio</button>
        </form>
        <ul id="documents-mount-list" class="documents-list"></ul>
        <div id="documents-mount-view" hidden></div>
        <p id="documents-mount-feedback" class="feedback" role="status" hidden></p>
      </details>
      <section class="documents-consents" aria-labelledby="documents-letters-title">
        <h3 id="documents-letters-title">Lettere da modello</h3>
        <p class="muted">Compila una lettera con i dati del paziente, controlla l’anteprima e salvala come PDF negli allegati.</p>
        <form id="documents-letter-form">
          <div class="documents-controls">
            <label>Modello
              <select id="documents-letter-template" required></select>
            </label>
            <label>Destinatario <input id="documents-letter-recipient" maxlength="120"></label>
            <label>Testo aggiuntivo <input id="documents-letter-note" maxlength="1500"></label>
          </div>
          <div class="documents-actions">
            <button type="submit">Anteprima lettera</button>
            <button type="button" id="documents-letter-save" class="primary" disabled>Salva PDF negli allegati</button>
          </div>
        </form>
        <p id="documents-letter-feedback" class="feedback" role="status" hidden></p>
        <pre id="documents-letter-preview" class="documents-letter-preview" hidden></pre>
      </section>
      <section class="documents-consents" aria-labelledby="documents-consents-title">
        <h3 id="documents-consents-title">Consensi firmati</h3>
        <p class="muted">Il testo firmato viene conservato integralmente con l’impronta SHA-256. La firma diventa un’immagine nella cartella Consensi.</p>
        <form id="documents-consent-form" hidden>
          <div class="documents-controls">
            <label for="documents-consent-template">Modello
              <select id="documents-consent-template" required></select>
            </label>
            <label for="documents-consent-signer">Firmatario
              <input id="documents-consent-signer" maxlength="120" required>
            </label>
          </div>
          <button type="button" id="documents-consent-prepare">Anteprima consenso</button>
          <div id="documents-consent-signing" hidden>
            <pre id="documents-consent-text" class="documents-letter-preview"></pre>
            <p class="muted" id="documents-consent-hint">Firma nel riquadro con il mouse, la penna o il dito.</p>
            <canvas id="documents-signature" class="documents-signature" width="600" height="180"
              aria-label="Riquadro per la firma" aria-describedby="documents-consent-hint"></canvas>
            <div class="documents-actions">
              <button type="button" id="documents-signature-clear">Cancella firma</button>
              <button type="submit" class="primary">Salva consenso firmato</button>
            </div>
          </div>
        </form>
        <p id="documents-consent-feedback" class="feedback" role="status" hidden></p>
        <p id="documents-consent-empty" class="muted">Nessun consenso firmato.</p>
        <ul id="documents-consent-list" class="documents-list"></ul>
      </section>
    </div>
    <dialog id="documents-preview" class="documents-preview" aria-labelledby="documents-preview-title">
      <h2 id="documents-preview-title">Anteprima</h2>
      <p class="muted" id="documents-preview-name"></p>
      <div class="documents-viewer-tools" role="group" aria-label="Strumenti immagine">
        <button type="button" data-tool="zoom-out" aria-label="Riduci">−</button>
        <label>Zoom <input type="range" data-tool="zoom" min="25" max="800" step="5" value="100"></label>
        <output data-zoom-value>100%</output>
        <button type="button" data-tool="zoom-in" aria-label="Ingrandisci">+</button>
        <button type="button" data-tool="fit">Adatta alla finestra</button>
        <button type="button" data-tool="rotate-left" aria-label="Ruota a sinistra">⟲</button>
        <button type="button" data-tool="rotate-right" aria-label="Ruota a destra">⟳</button>
        <button type="button" data-tool="rotate-half" aria-label="Ruota di 180 gradi">180°</button>
        <button type="button" data-tool="flip">Ribalta</button>
        <button type="button" data-tool="crop" data-single aria-pressed="false">Ritaglia</button>
        <button type="button" data-tool="uncrop" data-single>Togli ritaglio</button>
        <label>Luminosità <input type="range" data-tool="brightness" min="50" max="200" value="100"></label>
        <label>Contrasto <input type="range" data-tool="contrast" min="50" max="200" value="100"></label>
        <label class="documents-check"><input type="checkbox" data-tool="invert"> Negativo</label>
        <button type="button" data-tool="reset">Torna all’originale</button>
        <button type="button" data-tool="save" data-single class="primary" disabled>Salva regolazioni</button>
      </div>
      <details id="documents-size" data-single>
        <summary>Dimensione e rotazione</summary>
        <p class="muted" id="documents-size-original"></p>
        <form id="documents-size-form" class="documents-controls">
          <label>Gradi di rotazione <input name="rotation" type="number" min="0" max="359" required></label>
          <label class="documents-check"><input name="flipped" type="checkbox"> Ribaltata in orizzontale</label>
          <label>Ritaglio da sinistra (pixel) <input name="x" type="number" min="0" required></label>
          <label>Ritaglio dall’alto (pixel) <input name="y" type="number" min="0" required></label>
          <label>Larghezza (pixel) <input name="width" type="number" min="1" required></label>
          <label>Altezza (pixel) <input name="height" type="number" min="1" required></label>
          <button type="submit">Applica</button>
        </form>
      </details>
      <p id="documents-view-state" class="feedback" role="status" hidden></p>
      <div id="documents-preview-content" class="documents-preview-content"></div>
      <section id="documents-annotations" aria-labelledby="documents-annotations-title" hidden>
        <h3 id="documents-annotations-title">Annotazioni immagine</h3>
        <div class="documents-viewer-tools" id="documents-annotation-controls" hidden>
          <label>Strumento annotazione <select id="documents-annotation-kind">
            <option value="">Seleziona</option><option value="point">Punto</option>
            <option value="line">Linea</option><option value="text">Testo</option>
          </select></label>
          <label id="documents-annotation-text-label" hidden>Testo <input id="documents-annotation-text" maxlength="120"></label>
          <button type="button" class="primary" id="documents-annotations-save" disabled>Salva annotazioni</button>
        </div>
        <p id="documents-annotation-hint" class="muted" hidden>Seleziona un punto sull’immagine. Per una linea seleziona due punti. Puoi usare le frecce e Invio sull’immagine.</p>
        <p id="documents-annotation-state" class="feedback" role="status" hidden></p>
        <button type="button" id="documents-annotations-reload" hidden>Ricarica immagine</button>
        <ol id="documents-annotation-list"></ol>
      </section>
      <div class="dialog-actions">
        <button id="documents-preview-close" type="button">Chiudi anteprima</button>
      </div>
    </dialog>`);
  const editor = document.createElement('dialog');
  editor.setAttribute('aria-labelledby', 'documents-edit-title');
  editor.innerHTML = translateMarkup(`
    <form>
      <h2 id="documents-edit-title">Modifica allegato</h2>
      <div class="fields">
        <label>Nome file <input name="name" maxlength="160" required></label>
        <label>Cartella <select name="folder"></select></label>
        <label>Descrizione <textarea name="description" maxlength="500" rows="3"></textarea></label>
        <label>Data di acquisizione <input name="acquiredOn" type="date"></label>
        <label>Denti FDI (separati da virgola o spazio) <input name="teeth" maxlength="207"></label>
        <label data-visit>Appuntamento <select name="appointmentId"></select></label>
      </div>
      <p class="feedback" role="status" hidden></p>
      <div class="dialog-actions">
        <button type="button" data-close>Chiudi</button>
        <button type="submit" class="primary">Salva</button>
      </div>
    </form>`);
  container.append(editor);

  const $ = (selector) => container.querySelector(selector);
  const subject = $('#documents-subject');
  const state = $('#documents-state');
  const retry = $('#documents-retry');
  const workspace = $('#documents-workspace');
  const form = $('#documents-form');
  const input = $('#documents-file');
  const upload = form.querySelector('button[type="submit"]');
  const queue = $('#documents-queue');
  const entries = $('#documents-queue-entries');
  const uploadFeedback = $('#documents-upload-feedback');
  const list = $('#documents-list');
  const empty = $('#documents-empty');
  const dialog = $('#documents-preview');
  const previewName = $('#documents-preview-name');
  const previewContent = $('#documents-preview-content');
  const viewState = $('#documents-view-state');
  const sizeForm = $('#documents-size-form');
  const closePreview = $('#documents-preview-close');
  const filters = $('#documents-filters');
  const editForm = editor.querySelector('form');
  const camera = mountCamera({
    container: $('#documents-camera'),
    isActive: () => Boolean(selected) && !container.hidden && !saving,
    onShot: (file, thumbnail) => Boolean(selected) && !saving && stageFiles([file], { folder: 'foto', acquiredOn: studioToday(), thumbnail }),
  });
  const captureQueue = mountCaptureQueue({
    request, container: $('#documents-captures'), canEdit, current: () => selected,
    onAssigned: async patientId => {
      if (patientId !== selected?.id || workspace.hidden) return;
      const token = generation;
      try {
        const { documents } = await request(listUrl());
        if (token === generation) render(documents);
      } catch (error) {
        if (token === generation) feedback(uploadFeedback, error.message, true);
      }
    },
  });
  const editFolder = bindDefinitions(editForm.elements.folder, 'document-folder');
  bindDefinitions(filters.querySelector('[name="folder"]'), 'document-folder', { includeInactive: true });
  const editFeedback = editor.querySelector('[role="status"]');
  const editSave = editor.querySelector('[type="submit"]');
  const visitLabel = editor.querySelector('[data-visit]');
  const visit = editForm.elements.appointmentId;
  const editClose = editor.querySelector('[data-close]');
  const showArchived = filters.querySelector('[name="archived"]');
  const viewerTools = container.querySelector('.documents-viewer-tools');
  const annotationsPanel = $('#documents-annotations');
  const annotationControls = $('#documents-annotation-controls');
  const annotationKind = $('#documents-annotation-kind');
  const annotationText = $('#documents-annotation-text');
  const annotationList = $('#documents-annotation-list');
  const annotationState = $('#documents-annotation-state');
  const annotationHint = $('#documents-annotation-hint');
  const annotationSave = $('#documents-annotations-save');
  const annotationReload = $('#documents-annotations-reload');
  const consentForm = $('#documents-consent-form');
  const consentTemplate = $('#documents-consent-template');
  const consentSigner = $('#documents-consent-signer');
  const consentFeedback = $('#documents-consent-feedback');
  const consentList = $('#documents-consent-list');
  const consentEmpty = $('#documents-consent-empty');
  const consentSigning = $('#documents-consent-signing');
  const consentText = $('#documents-consent-text');
  const letterTemplate = $('#documents-letter-template');
  const signature = $('#documents-signature');
  const signatureClear = $('#documents-signature-clear');
  let viewports = [];
  let signed = false;
  let preparedConsent = null;
  let preparedLetter = null;

  let selected = null;
  let generation = 0;
  let saving = false;
  let attachments = [];
  const pending = new Map();
  let editing;
  let editSaving = false;
  let annotationView = null;

  function endpoint() {
    return '/api/patients/' + encodeURIComponent(selected.id) + '/documents';
  }

  function renderAnnotations(context) {
    const editable = canEdit && context.version !== null && context.ready;
    const working = editable && !context.busy && !context.conflict;
    const placing = working && Boolean(annotationKind.value);
    annotationControls.hidden = !editable;
    annotationHint.hidden = !placing;
    annotationKind.disabled = !working;
    annotationText.disabled = !working;
    $('#documents-annotation-text-label').hidden = annotationKind.value !== 'text';
    annotationSave.disabled = !working || !context.dirty;
    annotationReload.hidden = !context.conflict && context.version !== null || context.busy;
    context.overlay.classList.toggle('is-placing', placing);
    context.overlay.tabIndex = placing ? 0 : -1;
    context.overlay.setAttribute('aria-hidden', String(!placing));
    context.overlay.replaceChildren();
    annotationList.replaceChildren();
    for (const [index, annotation] of context.entries.entries()) {
      const { x, y, endX, endY, kind, text } = annotation;
      if (kind === 'line') context.overlay.append(svgElement('line', { x1: x * 1000, y1: y * 1000, x2: endX * 1000, y2: endY * 1000 }));
      context.overlay.append(svgElement('circle', { cx: x * 1000, cy: y * 1000, r: 12 }));
      // In un'immagine ribaltata il numero resta leggibile, dal lato opposto del punto.
      const { flipped } = context.viewport.view;
      const [left, top] = [flipped ? Math.max(34, x * 1000 - 14) : Math.min(966, x * 1000 + 14), Math.max(32, y * 1000 - 14)];
      const number = svgElement('text', { x: 0, y: 0, transform: `translate(${left} ${top})` + (flipped ? ' scale(-1 1)' : '') });
      number.textContent = String(index + 1);
      context.overlay.append(number);
      const item = element('li', text ?? t(annotationLabels[kind]));
      if (editable) {
        const remove = element('button', t('Rimuovi'));
        remove.type = 'button';
        remove.disabled = !working;
        remove.setAttribute('aria-label', t('Rimuovi annotazione {0}', index + 1));
        remove.addEventListener('click', () => {
          context.entries.splice(index, 1);
          context.dirty = true;
          renderAnnotations(context);
          annotationSave.focus();
        });
        item.append(' ', remove);
      }
      annotationList.append(item);
    }
    if (placing) {
      const { x, y } = context.keyboardPoint;
      context.overlay.append(svgElement('circle', { cx: x * 1000, cy: y * 1000, r: 20, class: 'documents-annotation-cursor' }));
    }
    if (context.firstPoint) {
      const { x, y } = context.firstPoint;
      context.overlay.append(svgElement('circle', { cx: x * 1000, cy: y * 1000, r: 12 }));
    }
  }

  function placeAnnotation(context, position) {
    if (annotationView !== context || context.overlay.tabIndex < 0) return;
    if (context.entries.length >= 30) return feedback(annotationState, t('Sono consentite al massimo 30 annotazioni per immagine.'), true);
    const kind = annotationKind.value;
    const text = annotationText.value.trim();
    if (kind === 'text' && !text) {
      annotationText.focus();
      return feedback(annotationState, t('Scrivi il testo dell’annotazione.'), true);
    }
    if (kind === 'line' && !context.firstPoint) {
      context.firstPoint = position;
      renderAnnotations(context);
      return feedback(annotationState, t('Seleziona il secondo punto della linea.'));
    }
    if (kind === 'line' && context.firstPoint.x === position.x && context.firstPoint.y === position.y) {
      return feedback(annotationState, t('Scegli un secondo punto diverso dal primo.'), true);
    }
    const entry = kind === 'line' ? { kind, ...context.firstPoint, endX: position.x, endY: position.y } : { kind, ...position };
    if (kind === 'text') entry.text = text;
    context.entries.push(entry);
    context.firstPoint = null;
    context.dirty = true;
    feedback(annotationState);
    renderAnnotations(context);
  }

  async function loadAnnotations(context) {
    context.busy = true;
    feedback(annotationState, t('Caricamento delle annotazioni…'));
    renderAnnotations(context);
    try {
      const data = await request(context.url);
      if (annotationView !== context || !dialog.open) return;
      const touched = context.version === null && viewDirty(context);
      Object.assign(context, { version: data.version, entries: data.annotations, conflict: false, dirty: false, firstPoint: null, saved: data.view });
      Object.assign(context.attachment, { version: data.version, view: data.view });
      // Alla prima lettura restano le regolazioni già toccate; una ricarica le sostituisce.
      if (!touched) context.viewport.view = data.view;
      feedback(annotationState);
    } catch (error) {
      if (annotationView === context && dialog.open) feedback(annotationState, error.message, true);
    } finally {
      context.busy = false;
      if (annotationView === context && dialog.open) {
        renderAnnotations(context);
        showTools();
      }
    }
  }

  async function saveView() {
    const context = annotationView;
    if (!context || !canEdit || context.busy || context.version === null) return;
    const chosen = context.viewport.view;
    context.busy = true;
    renderAnnotations(context);
    showTools();
    try {
      const { version, view } = await request(context.url, { method: 'PATCH', body: { version: context.version, view: chosen } });
      Object.assign(context, { version, saved: view });
      Object.assign(context.attachment, { version, view });
      refreshMountImage(context.attachment.id, view);
      onImagesChange?.();
      if (annotationView === context && dialog.open) feedback(viewState, t('Regolazioni salvate.'));
    } catch (error) {
      if (annotationView !== context || !dialog.open) return;
      context.conflict = error.status === 409;
      feedback(viewState, error.message, true);
    } finally {
      context.busy = false;
      if (annotationView === context && dialog.open) {
        renderAnnotations(context);
        showTools();
      }
    }
  }

  async function saveAnnotations() {
    const context = annotationView;
    if (!context || annotationSave.disabled) return;
    context.busy = true;
    renderAnnotations(context);
    try {
      const { version, annotations } = await request(context.annotationsUrl, {
        method: 'PATCH', body: { version: context.version, annotations: context.entries },
      });
      if (annotationView !== context || !dialog.open) return;
      Object.assign(context, { version, entries: annotations, dirty: false, firstPoint: null });
      context.attachment.version = version;
      feedback(annotationState, t('Annotazioni salvate.'));
    } catch (error) {
      if (annotationView !== context || !dialog.open) return;
      context.conflict = error.status === 409;
      feedback(annotationState, error.message, true);
    } finally {
      context.busy = false;
      if (annotationView === context && dialog.open) renderAnnotations(context);
    }
  }

  function showPreview(attachment, url) {
    previewName.textContent = attachment.name;
    const image = element('img');
    image.alt = t('Anteprima di ') + attachment.name;
    const overlay = svgElement('svg', { viewBox: '0 0 1000 1000', preserveAspectRatio: 'none',
      class: 'documents-image-overlay', role: 'button', 'aria-label': t('Posiziona annotazione'), tabindex: '-1' });
    const saved = attachment.view ?? neutralView;
    const viewport = createViewport({ image, layers: [overlay], label: t('Immagine: rotella o + e − per lo zoom, trascina o usa le frecce per spostarti'), view: saved,
      onChange: () => { if (annotationView === context) changed(context); } });
    viewport.host.hidden = true;
    const context = { attachment, url: url + '?include=view', annotationsUrl: url + '?include=annotations', overlay, viewport, saved, drawnFlipped: saved.flipped, version: null, entries: [],
      busy: false, conflict: false, dirty: false, ready: false, firstPoint: null, keyboardPoint: { x: .5, y: .5 } };
    annotationView = context;
    annotationKind.value = '';
    annotationText.value = '';
    annotationsPanel.hidden = false;
    renderAnnotations(context);
    const status = element('p', t('Caricamento anteprima…'), 'muted');
    status.setAttribute('role', 'status');
    image.addEventListener('load', () => {
      viewport.host.hidden = false;
      status.hidden = true;
      context.ready = true;
      if (annotationView === context) {
        renderAnnotations(context);
        showTools();
      }
    }, { once: true });
    image.addEventListener('error', () => {
      status.textContent = t('Anteprima non disponibile.');
    }, { once: true });
    overlay.addEventListener('click', event => {
      const matrix = overlay.getScreenCTM();
      if (!matrix) return;
      const position = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
      placeAnnotation(context, { x: clampCoordinate(position.x / 1000), y: clampCoordinate(position.y / 1000) });
    });
    overlay.addEventListener('keydown', event => {
      if (overlay.tabIndex < 0) return;
      const offsets = { ArrowLeft: [-.02, 0], ArrowRight: [.02, 0], ArrowUp: [0, -.02], ArrowDown: [0, .02] };
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        placeAnnotation(context, context.keyboardPoint);
      } else if (Object.hasOwn(offsets, event.key)) {
        event.preventDefault();
        const [dx, dy] = offsets[event.key];
        context.keyboardPoint = { x: clampCoordinate(context.keyboardPoint.x + dx), y: clampCoordinate(context.keyboardPoint.y + dy) };
        renderAnnotations(context);
      }
    });
    previewContent.replaceChildren(status, viewport.host);
    openViewer([viewport]);
    image.src = url + '?preview=1';
    dialog.showModal();
    loadAnnotations(context);
  }

  const compareIds = new Set();
  const compareButton = $('#documents-compare');
  function updateCompare() {
    for (const id of compareIds) if (!attachments.some(item => item.id === id)) compareIds.delete(id);
    compareButton.disabled = compareIds.size !== 2;
  }
  // Confronto affiancato di due immagini (es. radiografie prima e dopo), ordinate per data.
  compareButton.addEventListener('click', () => {
    const chosen = attachments.filter(item => compareIds.has(item.id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    if (chosen.length !== 2) return;
    annotationView = null;
    annotationsPanel.hidden = true;
    previewName.textContent = chosen.map(item => item.name).join(' ↔ ');
    const grid = element('div', undefined, 'documents-compare-grid');
    const shown = [];
    for (const item of chosen) {
      const figure = element('figure');
      const image = element('img');
      image.alt = t('Anteprima di ') + item.name;
      const viewport = createViewport({ image, label: t('Anteprima di ') + item.name, view: item.view, onChange: () => { if (viewports.length > 1) showTools(); } });
      shown.push(viewport);
      image.src = endpoint() + '/' + encodeURIComponent(item.id) + '?preview=1';
      figure.append(viewport.host, element('figcaption', item.name + ' · ' + dates.format(new Date(item.createdAt))));
      grid.append(figure);
    }
    previewContent.replaceChildren(grid);
    openViewer(shown);
    dialog.showModal();
  });

  // Gli strumenti agiscono su tutte le immagini mostrate, anche nel confronto affiancato; si salva solo l'immagine singola.
  function openViewer(shown) {
    viewports = shown;
    for (const node of dialog.querySelectorAll('[data-single]')) node.hidden = shown.length !== 1;
    $('#documents-size').open = false;
    feedback(viewState);
    showTools();
  }

  const viewDirty = context => Boolean(context) && !sameView(context.viewport.view, context.saved);

  function changed(context) {
    // I numeri delle annotazioni si ridisegnano solo se cambia il verso dell'immagine.
    const { flipped } = context.viewport.view;
    if (flipped !== context.drawnFlipped) {
      context.drawnFlipped = flipped;
      renderAnnotations(context);
    }
    showTools();
  }

  function showTools() {
    const [first] = viewports;
    if (!first) return;
    const tool = name => viewerTools.querySelector('[data-tool="' + name + '"]');
    const { view, zoom } = first;
    const percent = Math.round(zoom * 100);
    tool('zoom').value = percent;
    viewerTools.querySelector('[data-zoom-value]').textContent = percent + '%';
    tool('brightness').value = view.brightness;
    tool('contrast').value = view.contrast;
    tool('invert').checked = view.invert;
    tool('crop').setAttribute('aria-pressed', String(first.cropping));
    tool('uncrop').disabled = !view.crop;
    tool('save').hidden = viewports.length !== 1 || !canEdit;
    tool('save').disabled = !annotationView?.ready || annotationView.busy || annotationView.conflict || annotationView.version === null || !viewDirty(annotationView);
    const { naturalWidth, naturalHeight } = first.host.querySelector('img');
    if (viewports.length > 1 || !naturalWidth) return;
    const bounds = viewBounds(view, naturalWidth, naturalHeight);
    $('#documents-size-original').textContent = t('Immagine originale: {0} × {1} pixel', naturalWidth, naturalHeight);
    const fields = sizeForm.elements;
    fields.rotation.value = view.rotation;
    fields.flipped.checked = view.flipped;
    for (const name of ['x', 'y', 'width', 'height']) fields[name].value = Math.round(bounds[name]);
  }

  sizeForm.addEventListener('submit', event => {
    event.preventDefault();
    const [viewport] = viewports;
    const { naturalWidth, naturalHeight } = viewport.host.querySelector('img');
    const fields = sizeForm.elements;
    const next = { ...viewport.view, rotation: fields.rotation.valueAsNumber, flipped: fields.flipped.checked };
    const [x, y, width, height] = ['x', 'y', 'width', 'height'].map(name => fields[name].valueAsNumber);
    const before = viewBounds(viewport.view, naturalWidth, naturalHeight);
    const cropChanged = ['x', 'y', 'width', 'height'].some(name => fields[name].valueAsNumber !== Math.round(before[name]));
    // Il ritaglio dipende dall'inquadratura: con un'altra rotazione va scelto di nuovo.
    if (next.rotation !== viewport.view.rotation || next.flipped !== viewport.view.flipped) {
      if (next.crop || cropChanged) return feedback(viewState, t('Togli il ritaglio prima di cambiare rotazione o verso, poi ritaglia di nuovo.'), true);
    } else if (cropChanged) {
      const { box } = before;
      if (x + width > Math.round(box.width) || y + height > Math.round(box.height)) return feedback(viewState, t('Il ritaglio deve restare dentro l’immagine.'), true);
      const full = !x && !y && width === Math.round(box.width) && height === Math.round(box.height);
      next.crop = full ? null : { x: x / box.width, y: y / box.height, width: Math.min(width / box.width, 1 - x / box.width),
        height: Math.min(height / box.height, 1 - y / box.height) };
    }
    feedback(viewState);
    viewport.view = next;
  });

  function paint() {
    const filter = name => filters.querySelector('[name="' + name + '"]').value;
    const name = filter('name').trim().normalize('NFC').toLocaleLowerCase(locale);
    const category = filter('category');
    const folder = filter('folder');
    const from = filter('from');
    const to = filter('to');
    const tooth = filter('tooth').trim();
    const documents = attachments.filter(attachment => {
      const date = attachment.acquiredOn || attachment.createdAt.slice(0, 10);
      return (!name || attachment.name.normalize('NFC').toLocaleLowerCase(locale).includes(name))
        && (!category || category === attachment.category) && (!folder || folder === attachment.folder)
        && (!from || date >= from) && (!to || date <= to) && (!tooth || attachment.teeth?.includes(tooth));
    });
    const rows = documents.map(attachment => {
      const row = element('li');
      const information = element('div', undefined, 'documents-file-info');
      const description = [
        fileTypes.get(attachment.mimeType)?.label, formatSize(attachment.sizeBytes), dates.format(new Date(attachment.createdAt)),
        attachment.folder && definitionLabel('document-folder', attachment.folder, t('Altro')),
        canLink && attachment.appointmentId && t('Appuntamento collegato'),
        attachment.archivedAt && t('Archiviato'),
      ].filter(Boolean).join(' · ');
      information.append(element('strong', attachment.name), element('p', description, 'muted'));
      const acquisition = [
        attachment.acquiredOn && t('Acquisito il {0}', dates.format(new Date(attachment.acquiredOn + 'T00:00:00Z'))),
        attachment.teeth?.length && t('Denti FDI {0}', attachment.teeth.join(', ')),
      ].filter(Boolean).join(' · ');
      if (acquisition) information.append(element('p', acquisition, 'muted'));
      if (attachment.description) information.append(element('p', attachment.description, 'documents-note'));
      if (attachment.archivedAt) row.classList.add('documents-archived');
      const actions = element('div', undefined, 'documents-actions');
      const url = endpoint() + '/' + encodeURIComponent(attachment.id);
      if (attachment.category === 'image' && fileTypes.get(attachment.mimeType)?.category === 'image') {
        const preview = element('button', t('Anteprima'));
        preview.type = 'button';
        preview.setAttribute('aria-label', t('Anteprima di ') + attachment.name);
        preview.addEventListener('click', () => showPreview(attachment, url));
        const pick = element('label', undefined, 'documents-check');
        const box = element('input');
        box.type = 'checkbox';
        box.checked = compareIds.has(attachment.id);
        box.addEventListener('change', () => {
          if (box.checked) compareIds.add(attachment.id); else compareIds.delete(attachment.id);
          if (compareIds.size > 2) {
            compareIds.delete(attachment.id);
            box.checked = false;
          }
          updateCompare();
        });
        pick.append(box, ' ' + t('Confronta'));
        actions.append(preview, pick);
      }
      const download = element('a', t('Scarica'), 'documents-download');
      download.href = url;
      download.download = '';
      download.setAttribute('aria-label', t('Scarica ') + attachment.name);
      actions.append(download);
      if (canEdit) {
        const edit = element('button', t('Modifica'));
        edit.type = 'button';
        edit.setAttribute('aria-label', t('Modifica allegato {0}', attachment.name));
        edit.addEventListener('click', () => openEditor(attachment));
        const archive = element('button', t(attachment.archivedAt ? 'Ripristina' : 'Archivia'));
        archive.type = 'button';
        archive.setAttribute('aria-label', t(attachment.archivedAt ? 'Ripristina allegato {0}' : 'Archivia allegato {0}', attachment.name));
        archive.addEventListener('click', () => toggleArchive(attachment));
        archive.hidden = !can('documents:archive');
        actions.append(edit, archive);
      }
      row.append(information, actions);
      return row;
    });
    list.replaceChildren(...rows);
    updateCompare();
    list.hidden = rows.length === 0;
    empty.hidden = rows.length > 0;
    empty.textContent = t(attachments.length ? 'Nessun allegato corrisponde ai filtri.' : 'Nessun allegato caricato.');
  }

  function render(documents) {
    attachments = documents;
    paint();
  }

  function listUrl() {
    return endpoint() + '?include=edit' + (showArchived.checked ? '&archived=1' : '');
  }

  async function toggleArchive(attachment) {
    const token = generation;
    try {
      const { documents } = await request(endpoint() + '/' + encodeURIComponent(attachment.id) + (showArchived.checked ? '?archived=1' : ''), {
        method: 'PATCH', body: { version: attachment.version, archived: !attachment.archivedAt },
      });
      if (token === generation) {
        render(documents);
        feedback(uploadFeedback, t(attachment.archivedAt ? 'Allegato ripristinato.' : 'Allegato archiviato.'));
      }
    } catch (error) {
      if (token === generation) feedback(uploadFeedback, error.message, true);
    }
  }

  function clearSignature() {
    signature.getContext('2d').clearRect(0, 0, signature.width, signature.height);
    signed = false;
  }

  function renderConsents({ templates, consents, letterTemplates }) {
    function renderOptions(select, options) {
      const current = select.value;
      select.replaceChildren(...options.map(template => new Option(t(template.title), template.id)));
      if (options.some(template => template.id === current)) select.value = current;
    }
    renderOptions(consentTemplate, templates);
    renderOptions(letterTemplate, letterTemplates);
    consentList.replaceChildren(...consents.map(consent => {
      const row = element('li');
      const information = element('div', undefined, 'documents-file-info');
      information.append(
        element('strong', t(consent.title)),
        element('p', [t('Firmato da {0}', consent.signer), dates.format(new Date(consent.signedAt)),
          t('Registrato da {0}', consent.recordedBy)].join(' · '), 'muted'),
        element('p', 'SHA-256 ' + consent.textSha256, 'documents-hash'),
      );
      const text = element('details');
      text.append(element('summary', t('Testo firmato')), element('p', consent.text));
      information.append(text);
      const actions = element('div', undefined, 'documents-actions');
      const image = element('a', t('Firma'), 'documents-download');
      image.href = endpoint() + '/' + encodeURIComponent(consent.documentId);
      image.download = '';
      actions.append(image);
      row.append(information, actions);
      return row;
    }));
    consentEmpty.hidden = consents.length > 0;
  }

  async function loadConsents(token) {
    const data = await request(endpoint() + '/consents');
    if (token === generation) renderConsents(data);
  }

  async function openEditor(attachment) {
    const token = generation;
    editing = attachment;
    editForm.elements.name.value = attachment.name;
    editFolder.set(attachment.folder ?? 'altro');
    editForm.elements.description.value = attachment.description ?? '';
    editForm.elements.acquiredOn.max = studioToday();
    editForm.elements.acquiredOn.value = attachment.acquiredOn ?? '';
    editForm.elements.teeth.value = attachment.teeth?.join(', ') ?? '';
    visit.replaceChildren(new Option(t('Nessun appuntamento collegato'), ''));
    visit.disabled = true;
    visitLabel.hidden = !canLink;
    editSave.disabled = canLink;
    feedback(editFeedback);
    editor.showModal();
    if (!canLink) return;
    try {
      const { appointments } = await request('/api/patients/' + encodeURIComponent(selected.id));
      if (token !== generation || editing !== attachment || !editor.open) return;
      visit.append(...appointments.map(appointment => {
        const when = zonedFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(appointment.startMinute * 60_000);
        return new Option(when, appointment.id);
      }));
      visit.value = attachment.appointmentId ?? '';
      visit.disabled = false;
    } catch (error) {
      if (token === generation && editing === attachment && editor.open) feedback(editFeedback, error.message, true);
    } finally {
      if (token === generation && editing === attachment) editSave.disabled = false;
    }
  }

  function updateQueue() {
    queue.hidden = pending.size === 0;
    queue.disabled = saving;
    input.disabled = saving;
    upload.disabled = saving || pending.size === 0;
  }

  function stageFile(file, details, { folder: initialFolder = 'altro', acquiredOn = '', thumbnail = null } = {}) {
    const row = element('div', undefined, 'documents-queue-entry');
    row.innerHTML = translateMarkup(`
      <div class="documents-queue-head"><strong></strong><button type="button">Rimuovi</button></div>
      <div class="documents-controls">
        <label>Cartella <select name="folder"></select></label>
        <label>Descrizione <input name="description" maxlength="500"></label>
        <label>Data di acquisizione <input type="date" name="acquiredOn"></label>
        <label>Denti FDI (separati da virgola o spazio) <input name="teeth" maxlength="207"></label>
      </div>`);
    row.querySelector('strong').textContent = file.name + ' · ' + formatSize(file.size);
    const folder = row.querySelector('[name="folder"]');
    folder.append(...definitionOptions('document-folder'));
    folder.value = [...folder.options].some(option => option.value === initialFolder) ? initialFolder : 'altro';
    const acquired = row.querySelector('[name="acquiredOn"]');
    acquired.max = studioToday();
    acquired.value = acquiredOn;
    if (thumbnail) row.querySelector('.documents-queue-head').prepend(thumbnail);
    const remove = row.querySelector('button');
    remove.setAttribute('aria-label', t('Rimuovi {0}', file.name));
    remove.addEventListener('click', () => {
      pending.delete(row);
      row.remove();
      feedback(uploadFeedback);
      updateQueue();
      input.focus();
    });
    pending.set(row, { file, details });
    entries.append(row);
  }

  // Controlla i limiti dell'acquisizione e aggiunge i file agli allegati da acquisire. Restituisce true se aggiunti.
  function stageFiles(files, options) {
    feedback(uploadFeedback);
    try {
      if (pending.size + files.length > maxBatchFiles) throw new Error(t('Seleziona da 1 a 10 allegati per acquisizione.'));
      const currentBytes = [...pending.values()].reduce((sum, { file }) => sum + file.size, 0);
      if (files.reduce((sum, file) => sum + file.size, currentBytes) > maxBatchBytes) {
        throw new Error(t('L’acquisizione supera il limite complessivo di 10 MiB.'));
      }
      const batch = files.map(file => {
        try {
          return { file, details: detailsFor(file) };
        } catch (error) {
          throw new Error(file.name + ': ' + error.message);
        }
      });
      for (const { file, details } of batch) stageFile(file, details, options);
      updateQueue();
      return true;
    } catch (error) {
      feedback(uploadFeedback, error.message, true);
      return false;
    }
  }

  async function select(patient, { force = false } = {}) {
    captureQueue.refresh();
    if (!force && patient?.id === selected?.id) return;
    const token = ++generation;
    camera.stop();
    camera.reset();
    selected = patient;
    saving = false;
    editSaving = false;
    if (editor.open) editor.close();
    attachments = [];
    annotationView = null;
    if (dialog.open) dialog.close();
    previewName.textContent = '';
    previewContent.replaceChildren();
    list.replaceChildren();
    workspace.hidden = true;
    retry.hidden = true;
    subject.textContent = patient ? patient.firstName + ' ' + patient.lastName : '';
    form.reset();
    pending.clear();
    entries.replaceChildren();
    consentForm.reset();
    resetConsentPreview();
    $('#documents-letter-form').reset();
    resetLetter();
    consentList.replaceChildren();
    feedback(consentFeedback);
    mountSection.open = false;
    openMount = null;
    mountView.hidden = true;
    $('#documents-mount-list').replaceChildren();
    feedback(mountFeedback);
    updateQueue();
    feedback(uploadFeedback);
    state.hidden = false;
    state.textContent = patient ? t('Caricamento degli allegati…') : t('Seleziona un paziente per consultare i file.');
    if (!patient) return;
    try {
      const { documents } = await request(listUrl());
      if (token !== generation) return;
      render(documents);
      await loadConsents(token);
      if (token !== generation) return;
      workspace.hidden = false;
      state.hidden = true;
    } catch (error) {
      if (token !== generation) return;
      state.textContent = error.message;
      retry.hidden = false;
    }
  }

  // Montaggi: caricati all'apertura della sezione con l'elenco delle immagini attive del paziente.
  const mountSection = $('#documents-mounts');
  const mountFeedback = $('#documents-mount-feedback');
  const mountView = $('#documents-mount-view');
  let mountImages = [];
  let drawSlots = null;
  function refreshMountImage(id, view) {
    const image = mountImages.find(item => item.id === id);
    if (!image) return;
    image.view = view;
    drawSlots?.();
  }
  let mountState = { mounts: [], layouts: [] };
  let openMount = null;
  function renderMountList() {
    const layoutSelect = $('#documents-mount-layout');
    if (!layoutSelect.options.length) layoutSelect.replaceChildren(...mountState.layouts.map(item => new Option(t(item.name), item.id)));
    $('#documents-mount-form').hidden = !canEdit;
    $('#documents-mount-list').replaceChildren(...mountState.mounts.map(mount => {
      const item = element('li');
      const filled = mount.slots.filter(Boolean).length;
      const open = element('button', t('Apri'));
      open.type = 'button';
      open.setAttribute('aria-label', t('Apri montaggio {0}', mount.title));
      open.addEventListener('click', () => showMount(mount.id));
      item.append(element('span', mount.title + ' · ' + t(mount.layoutName) + ' · ' + t('{0} immagini su {1}', filled, mount.slots.length)), ' ', open);
      return item;
    }));
  }
  function showMount(id) {
    const mount = mountState.mounts.find(item => item.id === id);
    openMount = mount ?? null;
    mountView.hidden = !mount;
    if (!mount) return;
    const slots = [...mount.slots];
    const refreshers = [];
    drawSlots = () => refreshers.forEach(refresh => refresh());
    const grid = element('div', undefined, 'documents-mount-grid');
    let index = 0;
    for (const row of mount.rows) {
      const line = element('div', undefined, 'documents-mount-row');
      for (const label of row) {
        const position = index++;
        const cell = element('figure', undefined, 'documents-mount-cell');
        const picture = element('div', undefined, 'documents-mount-picture');
        const caption = element('figcaption', t(label));
        const refresh = () => {
          const id = slots[position];
          picture.replaceChildren(...(id ? [viewedImage(endpoint() + '/' + encodeURIComponent(id) + '?preview=1', t('Casella {0}', t(label)),
            mountImages.find(image => image.id === id)?.view)] : []));
        };
        cell.append(picture, caption);
        if (canEdit) {
          const choose = element('select');
          choose.setAttribute('aria-label', t('Immagine della casella {0}', t(label)));
          choose.append(new Option(t('Vuota'), ''), ...mountImages.filter(image => !image.archivedAt).map(image => new Option(image.name, image.id)));
          choose.value = slots[position] ?? '';
          choose.addEventListener('change', () => { slots[position] = choose.value || null; refresh(); });
          cell.append(choose);
        }
        refreshers.push(refresh);
        refresh();
        line.append(cell);
      }
      grid.append(line);
    }
    const heading = element('h4', mount.title + ' · ' + t(mount.layoutName));
    mountView.replaceChildren(heading, grid);
    if (canEdit) {
      const save = element('button', t('Salva montaggio'));
      save.type = 'button';
      save.className = 'primary';
      save.addEventListener('click', () => mountCall({ suffix: '/' + mount.id, method: 'PATCH', body: { version: mount.version, slots } },
        t('Montaggio salvato.'), mount.id));
      mountView.append(save);
    }
  }
  async function mountCall({ suffix = '', method, body } = {}, message = '', reopen = null) {
    try {
      const [{ documents }, state] = await Promise.all([
        request(endpoint() + '?include=edit&archived=1'),
        request(endpoint() + '/mounts' + suffix, method ? { method, body } : undefined),
      ]);
      mountImages = documents.filter(item => item.category === 'image');
      mountState = state;
      renderMountList();
      showMount(reopen ?? openMount?.id);
      feedback(mountFeedback, message);
      return true;
    } catch (error) {
      feedback(mountFeedback, error.message, true);
      return false;
    }
  }
  mountSection.addEventListener('toggle', () => { if (mountSection.open && selected) mountCall(); });
  $('#documents-mount-form').addEventListener('submit', async event => {
    event.preventDefault();
    const title = $('#documents-mount-title');
    if (await mountCall({ method: 'POST', body: { title: title.value, layout: $('#documents-mount-layout').value } }, t('Montaggio creato.'))) {
      title.value = '';
    }
  });

  retry.addEventListener('click', () => select(selected, { force: true }));
  const mayDiscardAnnotations = () => (!annotationView?.dirty && !viewDirty(annotationView)) || window.confirm(t('Scartare le modifiche non salvate dell’immagine?'));
  closePreview.addEventListener('click', () => { if (mayDiscardAnnotations()) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (!mayDiscardAnnotations()) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    annotationView = null;
    viewports = [];
    annotationsPanel.hidden = true;
    previewContent.replaceChildren();
    previewName.textContent = '';
  });
  annotationSave.addEventListener('click', saveAnnotations);
  annotationReload.addEventListener('click', () => {
    if (!annotationView || !mayDiscardAnnotations()) return;
    feedback(viewState);
    loadAnnotations(annotationView);
  });
  annotationKind.addEventListener('change', () => {
    if (!annotationView) return;
    annotationView.firstPoint = null;
    renderAnnotations(annotationView);
    feedback(annotationState);
  });
  input.addEventListener('change', () => {
    feedback(uploadFeedback);
    const files = [...input.files];
    input.value = '';
    if (files.length) stageFiles(files);
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!canEdit || saving || !selected || !pending.size) return;
    const token = generation;
    const url = endpoint();
    saving = true;
    updateQueue();
    feedback(uploadFeedback, t('Acquisizione degli allegati…'));
    try {
      const files = await Promise.all([...pending].map(async ([row, { file, details }]) => {
        const value = name => row.querySelector('[name="' + name + '"]').value;
        const folder = value('folder');
        const description = value('description');
        const acquiredOn = value('acquiredOn');
        const teeth = toothNumbers(value('teeth'));
        return { ...details, folder, description, acquiredOn, teeth, contentBase64: await readBase64(file) };
      }));
      if (token !== generation) return;
      const { documents } = await request(url + '?include=edit' + (showArchived.checked ? '&archived=1' : ''), {
        method: 'POST', body: { files },
      });
      if (token !== generation) return;
      render(documents);
      form.reset();
      pending.clear();
      entries.replaceChildren();
      feedback(uploadFeedback, files.length === 1 ? t('File caricato.') : t('Allegati acquisiti: {0}.', files.length));
    } catch (error) {
      if (token === generation) feedback(uploadFeedback, error.message, true);
    } finally {
      if (token === generation) {
        saving = false;
        updateQueue();
      }
    }
  });

  filters.addEventListener('input', event => {
    if (event.target === showArchived) return;
    paint();
  });
  showArchived.addEventListener('change', async () => {
    if (!selected) return;
    const token = generation;
    try {
      const { documents } = await request(listUrl());
      if (token === generation) render(documents);
    } catch (error) {
      if (token === generation) feedback(uploadFeedback, error.message, true);
    }
  });
  viewerTools.addEventListener('click', event => {
    const tool = event.target.closest('button')?.dataset.tool;
    if (!tool) return;
    if (tool === 'save') return saveView();
    feedback(viewState);
    const { zoom } = viewports[0];
    const change = {
      reset: () => neutralView, flip: flipView, uncrop: view => ({ ...view, crop: null }),
      'rotate-left': view => turnView(view, 3), 'rotate-right': view => turnView(view, 1), 'rotate-half': view => turnView(view, 2),
    }[tool];
    for (const viewport of viewports) {
      if (change) viewport.view = change(viewport.view);
      else if (tool === 'fit') viewport.fit();
      else if (tool === 'zoom-in' || tool === 'zoom-out') viewport.setZoom(zoom * (tool === 'zoom-in' ? 1.25 : 0.8));
      else if (tool === 'crop') viewport.setCropping(!viewport.cropping);
    }
    if (tool === 'crop' && viewports[0].cropping) feedback(viewState, t('Trascina sull’immagine per scegliere la parte da tenere. Esc per annullare.'));
    showTools();
  });
  viewerTools.addEventListener('input', event => {
    const tool = event.target.dataset.tool;
    for (const viewport of viewports) {
      if (tool === 'zoom') viewport.setZoom(event.target.valueAsNumber / 100);
      else viewport.view = { ...viewport.view, [tool]: tool === 'invert' ? event.target.checked : event.target.valueAsNumber };
    }
  });

  const pen = signature.getContext('2d');
  let drawing = false;
  const point = event => {
    const box = signature.getBoundingClientRect();
    return [(event.clientX - box.left) * signature.width / box.width, (event.clientY - box.top) * signature.height / box.height];
  };
  signature.addEventListener('pointerdown', event => {
    drawing = true;
    signature.setPointerCapture(event.pointerId);
    pen.lineWidth = 2.5;
    pen.lineCap = 'round';
    pen.strokeStyle = '#1b2b27';
    pen.beginPath();
    pen.moveTo(...point(event));
  });
  signature.addEventListener('pointermove', event => {
    if (!drawing) return;
    pen.lineTo(...point(event));
    pen.stroke();
    signed = true;
  });
  for (const type of ['pointerup', 'pointercancel']) signature.addEventListener(type, () => { drawing = false; });
  signatureClear.addEventListener('click', clearSignature);
  const consentBody = () => ({ template: consentTemplate.value, signer: consentSigner.value });
  function resetConsentPreview() {
    preparedConsent = null;
    consentSigning.hidden = true;
    consentText.textContent = '';
    clearSignature();
  }
  for (const input of [consentTemplate, consentSigner]) input.addEventListener('input', resetConsentPreview);
  $('#documents-consent-prepare').addEventListener('click', async () => {
    if (!selected || !consentForm.reportValidity()) return;
    const token = generation;
    const body = consentBody();
    resetConsentPreview();
    try {
      const result = await request(endpoint() + '/consents', { method: 'POST', body: { ...body, action: 'preview' } });
      if (token !== generation || JSON.stringify(body) !== JSON.stringify(consentBody())) return;
      preparedConsent = result;
      consentText.textContent = [result.title, '', result.text].join('\n');
      consentSigning.hidden = false;
      feedback(consentFeedback);
    } catch (error) {
      if (token === generation) feedback(consentFeedback, error.message, true);
    }
  });
  consentForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!selected || !preparedConsent) return;
    if (!signed) {
      feedback(consentFeedback, t('Aggiungi la firma prima di salvare il consenso.'), true);
      return;
    }
    const token = generation;
    const submit = consentForm.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      const signatureBase64 = signature.toDataURL('image/png').split(',')[1];
      const { version, textSha256 } = preparedConsent;
      const data = await request(endpoint() + '/consents', {
        method: 'POST', body: { ...consentBody(), signatureBase64, version, textSha256 },
      });
      if (token !== generation) return;
      renderConsents(data);
      resetConsentPreview();
      consentSigner.value = '';
      feedback(consentFeedback, t('Consenso firmato salvato.'));
      const { documents } = await request(listUrl());
      if (token === generation) render(documents);
    } catch (error) {
      if (token === generation) feedback(consentFeedback, error.message, true);
    } finally {
      submit.disabled = false;
    }
  });
  consentForm.hidden = !canEdit || !can('documents:sign');
  const letterFeedback = $('#documents-letter-feedback');
  const letterPreview = $('#documents-letter-preview');
  const letterSave = $('#documents-letter-save');
  const letterBody = () => ({ template: letterTemplate.value,
    recipient: $('#documents-letter-recipient').value, note: $('#documents-letter-note').value });
  const resetLetter = () => {
    preparedLetter = null;
    letterPreview.hidden = true;
    letterSave.disabled = true;
    feedback(letterFeedback);
  };
  $('#documents-letter-form').addEventListener('input', resetLetter);
  $('#documents-letter-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!selected) return;
    const token = generation;
    const body = letterBody();
    resetLetter();
    try {
      const letter = await request('/api/patients/' + encodeURIComponent(selected.id) + '/letters?' + new URLSearchParams(body));
      if (token !== generation || JSON.stringify(body) !== JSON.stringify(letterBody())) return;
      preparedLetter = { ...body, version: letter.version };
      letterPreview.textContent = [letter.title, '', ...letter.paragraphs].join('\n');
      letterPreview.hidden = false;
      letterSave.disabled = !canEdit;
      feedback(letterFeedback);
    } catch (error) {
      if (token === generation) feedback(letterFeedback, error.message, true);
    }
  });
  letterSave.addEventListener('click', async () => {
    if (!selected || letterSave.disabled || !preparedLetter) return;
    const token = generation;
    letterSave.disabled = true;
    try {
      const { documents } = await request('/api/patients/' + encodeURIComponent(selected.id) + '/letters', { method: 'POST', body: preparedLetter });
      if (token !== generation) return;
      render(documents);
      feedback(letterFeedback, t('Lettera salvata negli allegati.'));
    } catch (error) {
      if (token === generation) {
        feedback(letterFeedback, error.message, true);
        letterSave.disabled = false;
      }
    }
  });
  form.hidden = !canEdit;
  // Fotocamera e coda dei dispositivi: la fotocamera si spegne quando il modulo viene nascosto.
  new MutationObserver(() => { if (container.hidden) camera.stop(); }).observe(container, { attributes: true, attributeFilter: ['hidden'] });
  editClose.addEventListener('click', () => editor.close());
  editor.addEventListener('cancel', event => { if (editSaving) event.preventDefault(); });
  editForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!selected || !editing || editSaving) return;
    const token = generation;
    const body = {
      name: editForm.elements.name.value, version: editing.version,
      folder: editForm.elements.folder.value, description: editForm.elements.description.value,
      acquiredOn: editForm.elements.acquiredOn.value, teeth: toothNumbers(editForm.elements.teeth.value),
    };
    if (canLink && !visit.disabled) body.appointmentId = visit.value || null;
    editSaving = true;
    editSave.disabled = true;
    editClose.disabled = true;
    try {
      const { documents } = await request(endpoint() + '/' + encodeURIComponent(editing.id) + (showArchived.checked ? '?archived=1' : ''), {
        method: 'PATCH', body,
      });
      if (token !== generation) return;
      render(documents);
      editor.close();
    } catch (error) {
      if (token === generation) feedback(editFeedback, error.message, true);
    } finally {
      editSaving = false;
      editSave.disabled = false;
      editClose.disabled = false;
    }
  });

  return { select };
}
