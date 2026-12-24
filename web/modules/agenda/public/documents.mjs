import { today as studioToday } from './studio-zone.mjs';
import { bindDefinitions, definitionEntries, definitionLabel, definitionOptions } from './definitions.mjs';
import { mountAcquisition } from './acquisition.mjs';
import { createThumbnails } from './document-thumbnails.mjs';
import { imagesToPdf } from './image-pdf.mjs';
import { createImageWindows } from './image-windows.mjs';
import { mountCamera, mountCaptureQueue } from './captures.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { can } from './access.mjs';
import { zonedFormat } from './studio-zone.mjs';
import { mountDrawing } from './image-drawing.mjs';
import { composeMount, createViewport, flipView, neutralView, sameView, sourceSize, turnView, viewBounds } from './image-view.mjs';
import { imageItems } from './mount-layouts.mjs';
import { mountMounts, mountTexts } from './mounts.mjs';
import { kindLabels, mountDocumentDetails, signaturePad } from './document-details.mjs';
import { acceptAll, batchLimits, detailsFor, fileTypes, readBase64 } from './document-files.mjs';
import { composeImage, copyCanvas, exportCanvas, loadImage, printImages } from './document-output.mjs';

const maxPrinted = 60;
const sizes = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const nowTime = () => zonedFormat('it-IT', { hour: '2-digit', minute: '2-digit' }).format(new Date());
const toothNumbers = value => value.trim().split(/[\s,]+/).filter(Boolean);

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

function feedback(node, message = '', error = false) {
  node.textContent = message;
  node.classList.toggle('error', error);
  node.hidden = !message;
}

export function mountDocuments({ request, container, canEdit, canLink, onImagesChange, onTasks }) {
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
        <p id="documents-upload-hint" class="muted">PDF, PNG, JPEG, WebP, TIFF, DICOM, Word o Excel. Fino a 10 file, 20 MiB per file e 40 MiB complessivi. Dei TIFF si vede la prima pagina; Word ed Excel si possono solo scaricare. I DICOM possono essere in scala di grigi o a colori, non compressi oppure in RLE, JPEG baseline o JPEG senza perdita.</p>
        <label for="documents-file">File dimostrativi
          <input id="documents-file" type="file" accept="${acceptAll}"
            aria-describedby="documents-upload-hint" multiple>
        </label>
        <p class="muted">Puoi anche trascinare qui i file dal computer: entrano nella cartella scelta nei filtri, o in quella dell’elenco su cui li lasci.</p>
        <div class="documents-actions">
          <button type="button" id="documents-paste">Incolla dagli Appunti</button>
          <label id="documents-form-choice" class="documents-check" hidden>Modulo dello studio <select id="documents-studio-form"></select></label>
          <button type="button" id="documents-form-insert" hidden>Inserisci modulo</button>
        </div>
        <details id="documents-camera" class="documents-camera"></details>
        <details id="documents-acquisition" class="documents-camera"><summary>Acquisisci da un dispositivo</summary></details>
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
          <label>Formato
            <select name="category"><option value="">Tutti</option><option value="document">Documenti</option><option value="image">Immagini</option><option value="mount">Montaggi</option></select>
          </label>
          <label>Tipo <select name="kind"><option value="">Tutti</option></select></label>
          <label>Cartella
            <select name="folder"><option value="">Tutte</option></select>
          </label>
          <label>Dente FDI <input name="tooth" inputmode="numeric" maxlength="2"></label>
          <label>Dal <input name="from" type="date"></label>
          <label>Al <input name="to" type="date"></label>
          <label class="documents-check"><input name="archived" type="checkbox"> Mostra archiviati</label>
        </div>
        <div id="documents-list-view" class="documents-actions">
          <label class="documents-check"><input name="grouped" type="checkbox"> Raggruppa per cartella</label>
          <label class="documents-check"><input name="thumbnails" type="checkbox"> Miniature</label>
        </div>
        <div id="documents-windows" class="documents-actions" role="group" aria-label="Finestre delle immagini" hidden></div>
        <p class="documents-compare-bar">
          <button id="documents-compare" type="button" disabled>Confronta immagini selezionate</button>
          <span class="muted">Seleziona due immagini con “Confronta”.</span>
          <button id="documents-print-list" type="button" disabled>Stampa immagini in elenco</button>
        </p>
        <p id="documents-list-state" class="feedback" role="status" hidden></p>
        <p id="documents-empty" class="muted">Nessun allegato caricato.</p>
        <div id="documents-list" hidden></div>
      </section>
      <details id="documents-mounts" class="documents-consents"></details>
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
        <label data-mount hidden>Ingrandisci <select id="documents-mount-zoom"></select></label>
        <button data-adjust type="button" data-tool="rotate-left" aria-label="Ruota a sinistra">⟲</button>
        <button data-adjust type="button" data-tool="rotate-right" aria-label="Ruota a destra">⟳</button>
        <button data-adjust type="button" data-tool="rotate-half" aria-label="Ruota di 180 gradi">180°</button>
        <button data-adjust type="button" data-tool="flip">Ribalta</button>
        <button type="button" data-tool="crop" data-single aria-pressed="false">Ritaglia</button>
        <button type="button" data-tool="uncrop" data-single>Togli ritaglio</button>
        <label data-adjust>Luminosità <input type="range" data-tool="brightness" min="50" max="200" value="100"></label>
        <label data-adjust>Contrasto <input type="range" data-tool="contrast" min="50" max="200" value="100"></label>
        <label data-adjust class="documents-check"><input type="checkbox" data-tool="invert"> Negativo</label>
        <button data-adjust type="button" data-tool="reset">Torna all’originale</button>
        <button type="button" data-tool="save" data-single class="primary" disabled>Salva regolazioni</button>
      </div>
      <div id="documents-output" class="documents-viewer-tools" role="group" aria-label="Stampa ed esportazione">
        <button type="button" data-output="print">Stampa</button>
        <button type="button" data-output="copy">Copia immagine</button>
        <button type="button" data-output="png">Esporta PNG</button>
        <button type="button" data-output="tiff">Esporta TIFF</button>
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
      <section id="documents-annotations" aria-labelledby="documents-annotations-title" hidden></section>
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
        <label>Tipo <select name="kind"></select></label>
        <label>Descrizione <textarea name="description" maxlength="500" rows="3"></textarea></label>
        <label>Data di acquisizione <input name="acquiredOn" type="date"></label>
        <label>Ora <input name="acquiredTime" type="time"></label>
        <label>Operatore <select name="providerId"></select></label>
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
  const listState = $('#documents-list-state');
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
    onShot: (file, thumbnail) => Boolean(selected) && !saving && stageFiles([file], { folder: 'foto', acquiredOn: studioToday(), acquiredTime: nowTime(), thumbnail }),
  });
  const captureQueue = mountCaptureQueue({
    request, container: $('#documents-captures'), canEdit, current: () => selected,
    onAssigned: async patientId => {
      if (patientId !== selected?.id || workspace.hidden) return;
      const token = generation;
      try {
        await reload(token);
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
  const mountZoom = $('#documents-mount-zoom');
  const kindOptions = () => Object.entries(kindLabels).map(([value, label]) => new Option(t(label), value));
  filters.querySelector('[name="kind"]').append(...kindOptions());
  editForm.elements.kind.append(...kindOptions());
  const studioForms = $('#documents-studio-form');
  const pad = signaturePad(signature);
  let providers = [];
  let viewports = [];
  let preparedConsent = null;
  let preparedLetter = null;

  let selected = null;
  let generation = 0;
  let saving = false;
  let attachments = [];
  let listed = [];
  let savedMounts = [];
  const pending = new Map();
  let editing;
  let editSaving = false;
  let annotationView = null;
  const drawings = mountDrawing({
    panel: $('#documents-annotations'), canEdit, onSave: () => saveAnnotations(),
    onReload() {
      if (!annotationView || !mayDiscardAnnotations()) return;
      feedback(viewState);
      loadAnnotations(annotationView);
    },
  });

  function endpoint() {
    return '/api/patients/' + encodeURIComponent(selected.id) + '/documents';
  }

  async function loadAnnotations(context) {
    context.busy = true;
    drawings.feedback(t('Caricamento delle annotazioni…'));
    drawings.render();
    try {
      const data = await request(context.url);
      if (annotationView !== context || !dialog.open) return;
      const touched = context.version === null && viewDirty(context);
      const saved = data.view ?? neutralView;
      Object.assign(context, { version: data.version, entries: data.annotations, scale: data.scale ?? null, defaultScale: data.defaultScale ?? null,
        conflict: false, dirty: false, saved });
      if (context.attachment) Object.assign(context.attachment, { version: data.version, view: data.view });
      drawings.reset();
      // Alla prima lettura restano le regolazioni già toccate; una ricarica le sostituisce.
      if (!touched) context.viewport.view = saved;
      drawings.feedback();
    } catch (error) {
      if (annotationView === context && dialog.open) drawings.feedback(error.message, true);
    } finally {
      context.busy = false;
      if (annotationView === context && dialog.open) {
        drawings.render();
        showTools();
      }
    }
  }

  async function saveView() {
    const context = annotationView;
    if (!context?.attachment || !canEdit || context.busy || context.version === null) return;
    const chosen = context.viewport.view;
    context.busy = true;
    drawings.render();
    showTools();
    try {
      const { version, view } = await request(context.url, { method: 'PATCH', body: { version: context.version, view: chosen } });
      Object.assign(context, { version, saved: view });
      Object.assign(context.attachment, { version, view });
      mounts.refreshImage(context.attachment.id, view);
      onImagesChange?.();
      if (annotationView === context && dialog.open) feedback(viewState, t('Regolazioni salvate.'));
    } catch (error) {
      if (annotationView !== context || !dialog.open) return;
      context.conflict = error.status === 409;
      feedback(viewState, error.message, true);
    } finally {
      context.busy = false;
      if (annotationView === context && dialog.open) {
        drawings.render();
        showTools();
      }
    }
  }

  async function saveAnnotations() {
    const context = annotationView;
    if (!context?.ready || !context.dirty || context.busy || context.conflict) return;
    context.busy = true;
    drawings.render();
    try {
      const { version, annotations, scale = null } = await request(context.annotationsUrl, {
        method: 'PATCH', body: { version: context.version, annotations: context.entries, scale: context.scale },
      });
      // Il montaggio aperto nella pagina segue la versione solo se era quella appena superata.
      if (context.attachment) context.attachment.version = version;
      else if (context.mount.version === context.version) context.mount.version = version;
      if (annotationView !== context || !dialog.open) return;
      Object.assign(context, { version, entries: annotations, scale, dirty: false });
      drawings.feedback(t('Annotazioni salvate.'));
    } catch (error) {
      if (annotationView !== context || !dialog.open) return;
      context.conflict = error.status === 409;
      drawings.feedback(error.message, true);
    } finally {
      context.busy = false;
      if (annotationView === context && dialog.open) drawings.render();
    }
  }

  // Riquadro con i disegni per un'immagine o per un montaggio composto; own indica la voce a cui appartengono.
  function openDrawing({ image, name, url, own, saved = neutralView, size = null }) {
    previewName.textContent = name;
    const viewport = createViewport({ image, layers: [drawings.overlay], label: t('Immagine: rotella o + e − per lo zoom, trascina o usa le frecce per spostarti'), view: saved,
      onChange: () => { if (annotationView === context) changed(); } });
    const context = { ...own, image, url: url + '?include=' + (own.mount ? 'annotations' : 'view'), annotationsUrl: url + '?include=annotations', viewport, saved,
      version: null, entries: [], scale: null, defaultScale: null, busy: false, conflict: false, dirty: false, ready: false, size: null };
    context.show = () => {
      const { naturalWidth: width, naturalHeight: height } = sourceSize(image);
      Object.assign(context, { size: size ?? { width, height }, ready: true });
      viewport.host.hidden = false;
      if (annotationView !== context) return;
      // Il riquadro prende le misure al primo ridisegno della pagina: le etichette si adattano subito dopo.
      requestAnimationFrame(() => { if (annotationView === context) drawings.render(); });
      drawings.render();
      showTools();
    };
    annotationView = context;
    drawings.open(context);
    return context;
  }

  function showPreview(attachment, url) {
    const image = element('img');
    image.alt = t('Anteprima di ') + attachment.name;
    const context = openDrawing({ image, name: attachment.name, url, own: { attachment }, saved: attachment.view ?? neutralView });
    context.viewport.host.hidden = true;
    const status = element('p', t('Caricamento anteprima…'), 'muted');
    status.setAttribute('role', 'status');
    image.addEventListener('load', () => {
      status.hidden = true;
      context.show();
    }, { once: true });
    image.addEventListener('error', () => {
      status.textContent = t('Anteprima non disponibile.');
    }, { once: true });
    previewContent.replaceChildren(status, context.viewport.host);
    openViewer([context.viewport]);
    image.src = url + '?preview=1';
    dialog.showModal();
    loadAnnotations(context);
  }

  // Il montaggio si apre come un'unica immagine, su cui disegnare e misurare; le regolazioni restano quelle delle singole immagini.
  async function showMountDrawing({ mount }, pictures) {
    const token = generation;
    const base = endpoint();
    let canvas;
    try {
      canvas = await composeMount(mount.design, pictures, mountTexts(mount));
    } catch {
      if (token === generation) feedback(uploadFeedback, t('Anteprima non disponibile.'), true);
      return;
    }
    if (token !== generation || dialog.open) return;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', mount.title);
    const { width, height, color } = mount.design;
    const context = openDrawing({ image: canvas, name: mount.title, url: base + '/mounts/' + mount.id, own: { mount, color }, size: { width, height } });
    const cells = imageItems(mount.design);
    mountZoom.replaceChildren(new Option(t('Tutto il montaggio'), ''), ...cells.map((_item, index) => new Option(t('Casella {0}', index + 1), index)));
    mountZoom.onchange = () => {
      const cell = cells[mountZoom.value];
      if (mountZoom.value === '') context.viewport.fit();
      else context.viewport.focus({ x: cell.x / width, y: cell.y / height, width: cell.width / width, height: cell.height / height });
    };
    previewContent.replaceChildren(context.viewport.host);
    openViewer([context.viewport]);
    dialog.showModal();
    context.show();
    loadAnnotations(context);
  }

  const outputs = $('#documents-output');
  const patientName = () => selected.firstName + ' ' + selected.lastName;
  const providerName = id => providers.find(item => item.id === id)?.name;
  const shownDate = item => item.acquiredOn ? dates.format(new Date(item.acquiredOn + 'T00:00:00Z')) : dates.format(new Date(item.createdAt));
  const printPage = (item, canvas) => ({ canvas, title: item.name, note: item.description,
    details: [shownDate(item), item.acquiredTime, providerName(item.providerId), item.teeth?.length && t('Denti FDI {0}', item.teeth.join(', '))] });

  // Stampa, copia ed esportazione di quello che si vede: regolazioni anche non salvate e disegni, se sono mostrati.
  outputs.addEventListener('click', async event => {
    const action = event.target.closest('button')?.dataset.output;
    const context = annotationView;
    if (!action || !context?.ready) return;
    feedback(viewState);
    try {
      const canvas = composeImage(context.image, { view: context.viewport.view, entries: drawings.shown });
      const name = context.attachment?.name ?? context.mount.title;
      if (action === 'print') printImages(patientName(), [context.attachment ? printPage(context.attachment, canvas) : { title: name, details: [], canvas }]);
      else if (action === 'copy') {
        await copyCanvas(canvas);
        if (annotationView === context) feedback(viewState, t('Immagine copiata negli Appunti.'));
      } else await exportCanvas(canvas, name, action);
    } catch (error) {
      if (annotationView === context) feedback(viewState, error.name === 'NotAllowedError' ? t('Il browser non ha consentito la copia.') : error.message, true);
    }
  });

  // Stampa delle immagini in elenco, una per pagina, con regolazioni e disegni salvati. I PDF si stampano dalla loro finestra.
  const printList = $('#documents-print-list');
  printList.addEventListener('click', async () => {
    const images = listed.filter(item => item.category === 'image');
    const others = listed.length - images.length;
    if (images.length > maxPrinted) return feedback(listState, t('Puoi stampare al massimo {0} immagini per volta: restringi l’elenco con i filtri.', maxPrinted), true);
    const token = generation;
    printList.disabled = true;
    feedback(listState, t('Preparazione della stampa…'));
    try {
      const pages = [];
      for (const item of images) {
        const url = endpoint() + '/' + encodeURIComponent(item.id);
        const [image, { view, annotations }] = await Promise.all([loadImage(url + '?preview=1'), request(url + '?include=view')]);
        if (token !== generation) return;
        pages.push(printPage(item, composeImage(image, { view, entries: annotations, largest: 1800 })));
      }
      feedback(listState, others ? t('Documenti non compresi nella stampa: {0}. Aprili per stamparli.', others) : '');
      printImages(patientName(), pages);
    } catch (error) {
      if (token === generation) feedback(listState, error instanceof DOMException ? t('Una delle immagini non si può mostrare.') : error.message, true);
    } finally {
      if (token === generation) updatePrint();
    }
  });
  const updatePrint = () => { printList.disabled = !listed.some(item => item.category === 'image'); };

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
    drawings.close();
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
    for (const node of dialog.querySelectorAll('[data-single]')) node.hidden = shown.length !== 1 || Boolean(annotationView?.mount);
    for (const node of dialog.querySelectorAll('[data-adjust]')) node.hidden = Boolean(annotationView?.mount);
    mountZoom.parentElement.hidden = !annotationView?.mount;
    outputs.hidden = !annotationView;
    for (const node of outputs.querySelectorAll('[data-output]:not([data-output="print"])')) node.hidden = !can('documents:export');
    $('#documents-size').open = false;
    feedback(viewState);
    showTools();
  }

  const viewDirty = context => Boolean(context) && !sameView(context.viewport.view, context.saved);

  function changed() {
    drawings.refresh();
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
    tool('save').hidden = viewports.length !== 1 || !canEdit || Boolean(annotationView?.mount);
    tool('save').disabled = !annotationView?.ready || annotationView.busy || annotationView.conflict || annotationView.version === null || !viewDirty(annotationView);
    const { naturalWidth, naturalHeight } = first.host.querySelector('img') ?? {};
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

  // Raggruppamento, miniature e cartelle chiuse: ogni utente ritrova l'elenco come l'ha lasciato.
  const listView = $('#documents-list-view');
  const thumbnails = createThumbnails({ sourceOf: id => endpoint() + '/' + encodeURIComponent(id) + '?preview=1' });
  const windows = createImageWindows({ bar: $('#documents-windows') });
  let preferences = { grouped: true, thumbnails: true, collapsed: [] };
  let preferencesTimer;
  function showPreferences() {
    for (const name of ['grouped', 'thumbnails']) listView.querySelector(`[name="${name}"]`).checked = preferences[name];
  }
  const preferencesReady = request('/api/documents/preferences').then(data => { ({ preferences } = data); }).catch(() => {}).finally(showPreferences);
  function savePreferences(change) {
    preferences = { ...preferences, ...change };
    clearTimeout(preferencesTimer);
    preferencesTimer = setTimeout(() => {
      request('/api/documents/preferences', { method: 'PUT', body: preferences }).catch(error => feedback(listState, error.message, true));
    }, 400);
  }
  listView.addEventListener('change', event => {
    savePreferences({ [event.target.name]: event.target.checked });
    paint();
  });

  function openWindow(kind, id) {
    feedback(listState);
    if (!windows.open(selected.id, kind, id)) feedback(listState, t('Il browser ha bloccato la finestra: consenti le finestre popup per questo sito.'), true);
  }

  // Righe divise per cartella nell'ordine delle Definizioni; con un filtro attivo le cartelle si aprono tutte senza cambiare la preferenza.
  function groupRows(rows, forced) {
    const listOf = nodes => {
      const node = element('ul', undefined, 'documents-list');
      node.append(...nodes.map(({ row }) => row));
      return node;
    };
    if (!preferences.grouped) return rows.length ? [listOf(rows)] : [];
    const folders = Map.groupBy(rows, ({ folder }) => folder);
    const order = definitionEntries('document-folder').map(entry => entry.id);
    const position = id => order.includes(id) ? order.indexOf(id) : order.length;
    return [...folders].sort(([a], [b]) => position(a) - position(b)).map(([folder, nodes]) => {
      const group = element('details', undefined, 'documents-group');
      group.dataset.folder = folder;
      group.open = forced || !preferences.collapsed.includes(folder);
      const summary = element('summary', definitionLabel('document-folder', folder, t('Altro')) + ' (' + nodes.length + ')');
      group.append(summary, listOf(nodes));
      // «toggle» arriverebbe in ritardo e si perderebbe se l'elenco si ridisegna; il clic (anche da tastiera) precede il cambio.
      if (!forced) summary.addEventListener('click', () => {
        const others = preferences.collapsed.filter(id => id !== folder);
        savePreferences({ collapsed: group.open ? [...others, folder] : others });
      });
      return group;
    });
  }

  const button = (label, title, action) => {
    const node = element('button', label);
    node.type = 'button';
    node.setAttribute('aria-label', title);
    node.addEventListener('click', action);
    return node;
  };

  function mountRow(mount) {
    const row = element('li', undefined, 'documents-mount-row');
    const information = element('div', undefined, 'documents-file-info');
    information.append(element('strong', mount.title), element('p', [t('Montaggio'), t(mount.layoutName), dates.format(new Date(mount.date + 'T00:00:00Z')),
      t('{0} immagini su {1}', mount.slots.filter(Boolean).length, mount.slots.length), mount.fields.operatore].filter(Boolean).join(' · '), 'muted'));
    if (mount.note) information.append(element('p', t('Nota: {0}', mount.note), 'documents-note'));
    const actions = element('div', undefined, 'documents-actions');
    actions.append(button(t('Apri'), t('Apri {0} nei montaggi', mount.title), () => mounts.open(mount.id)),
      button(t('In finestra'), t('{0} in una finestra', mount.title), () => openWindow('mount', mount.id)));
    if (preferences.thumbnails) {
      row.append(thumbnails.mount(mount, mount.slots.map(id => id && { id, view: attachments.find(item => item.id === id)?.view })));
    }
    row.append(information, actions);
    return row;
  }

  function paint() {
    const filter = name => filters.querySelector('[name="' + name + '"]').value;
    const name = filter('name').trim().normalize('NFC').toLocaleLowerCase(locale);
    const category = filter('category');
    const folder = filter('folder');
    const kind = filter('kind');
    const from = filter('from');
    const to = filter('to');
    const tooth = filter('tooth').trim();
    listed = attachments.filter(attachment => {
      const date = attachment.acquiredOn || attachment.createdAt.slice(0, 10);
      return (!name || attachment.name.normalize('NFC').toLocaleLowerCase(locale).includes(name))
        && (!category || category === attachment.category) && (!folder || folder === attachment.folder) && (!kind || kind === attachment.kind)
        && (!from || date >= from) && (!to || date <= to) && (!tooth || attachment.teeth?.includes(tooth));
    });
    updatePrint();
    const holders = new Map();
    for (const mount of savedMounts) for (const id of [...mount.slots.filter(Boolean), ...mount.unmounted]) holders.set(id, mount.title);
    const shownMounts = savedMounts.filter(mount => (!name || mount.title.normalize('NFC').toLocaleLowerCase(locale).includes(name))
      && (!category || category === 'mount') && (!folder || folder === mount.folder) && !kind && !tooth && (!from || mount.date >= from) && (!to || mount.date <= to));
    const rows = listed.map(attachment => {
      const row = element('li');
      if (preferences.thumbnails) {
        const type = fileTypes.get(attachment.mimeType);
        row.append(attachment.category === 'image' && type?.category === 'image' ? thumbnails.image(attachment) : thumbnails.label(attachment.name.split('.').at(-1).toUpperCase()));
      }
      const information = element('div', undefined, 'documents-file-info');
      const description = [
        fileTypes.get(attachment.mimeType)?.label, formatSize(attachment.sizeBytes), dates.format(new Date(attachment.createdAt)),
        attachment.folder && definitionLabel('document-folder', attachment.folder, t('Altro')), attachment.kind && t(kindLabels[attachment.kind]),
        canLink && attachment.appointmentId && t('Appuntamento collegato'),
        attachment.archivedAt && t('Archiviato'),
      ].filter(Boolean).join(' · ');
      information.append(element('strong', attachment.name), element('p', description, 'muted'));
      const acquisition = [
        attachment.acquiredOn && t('Acquisito il {0}', [dates.format(new Date(attachment.acquiredOn + 'T00:00:00Z')), attachment.acquiredTime].filter(Boolean).join(' ')),
        providerName(attachment.providerId),
        attachment.teeth?.length && t('Denti FDI {0}', attachment.teeth.join(', ')),
      ].filter(Boolean).join(' · ');
      if (acquisition) information.append(element('p', acquisition, 'muted'));
      if (holders.has(attachment.id)) information.append(element('p', t('Nel montaggio {0}', holders.get(attachment.id)), 'muted'));
      if (attachment.description) information.append(element('p', attachment.description, 'documents-note'));
      if (attachment.note) information.append(element('p', t('Nota: {0}', attachment.note), 'documents-note'));
      if (attachment.signature) {
        information.append(element('p', t(attachment.signature === 'valid' ? 'Firmato' : 'Firma non più valida: la nota è cambiata'), attachment.signature === 'valid' ? 'muted' : 'error'));
      }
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
        actions.append(preview, button(t('In finestra'), t('{0} in una finestra', attachment.name), () => openWindow('document', attachment.id)), pick);
      }
      if (attachment.mimeType === 'application/pdf') actions.append(button(t('Apri'), t('Apri {0}', attachment.name), () => details.showPdf(attachment)));
      const download = element('a', t('Scarica'), 'documents-download');
      download.hidden = !can('documents:export');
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
      const more = element('details', undefined, 'documents-more');
      const summary = element('summary', t('Altro'));
      summary.setAttribute('aria-label', t('Altre azioni per {0}', attachment.name));
      const tools = element('div', undefined, 'documents-actions');
      tools.append(button(t('Nota e firma'), t('Nota e firma di {0}', attachment.name), () => details.showSignature(attachment)),
        button(t('Storico'), t('Storico di {0}', attachment.name), () => details.showHistory(attachment)));
      if (onTasks) tools.append(button(t('Attività collegate'), t('Attività collegate a {0}', attachment.name),
        () => onTasks({ documentId: attachment.id, patientName: patientName(), title: attachment.name.slice(0, 120) })));
      if (canEdit && can('documents:archive') && can('documents:create')) {
        tools.append(button(t('Sposta a un altro paziente'), t('Sposta {0} a un altro paziente', attachment.name), () => details.showMove(attachment)));
      }
      more.append(summary, tools);
      actions.append(more);
      row.append(information, actions);
      return { row, folder: attachment.folder ?? 'altro', createdAt: attachment.createdAt };
    });
    // Montaggi e allegati insieme, dal più recente.
    const all = [...rows, ...shownMounts.map(mount => ({ row: mountRow(mount), folder: mount.folder, createdAt: mount.createdAt }))]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    list.replaceChildren(...groupRows(all, Boolean(name || category || folder || kind || from || to || tooth)));
    updateCompare();
    list.hidden = all.length === 0;
    empty.hidden = all.length > 0;
    empty.textContent = t(attachments.length + savedMounts.length ? 'Nessun allegato corrisponde ai filtri.' : 'Nessun allegato caricato.');
  }

  function render(documents, staff) {
    if (staff) providers = staff;
    attachments = documents;
    paint();
  }

  function listUrl() {
    return endpoint() + '?include=edit' + (showArchived.checked ? '&archived=1' : '');
  }

  // Allegati e montaggi del paziente scelto; restituisce false se nel frattempo è cambiato.
  async function reload(token = generation) {
    const [{ documents, providers: staff }, { mounts: saved }] = await Promise.all([request(listUrl()), request(endpoint() + '/mounts')]);
    if (token !== generation) return false;
    savedMounts = saved;
    render(documents, staff);
    return true;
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

  function fillProviders(select, current = '') {
    select.replaceChildren(new Option(t('Nessuno'), ''), ...providers.map(item => new Option(item.name, item.id)));
    if (current && !providers.some(item => item.id === current)) select.append(new Option(t('Operatore non attivo'), current));
    select.value = current;
  }

  async function openEditor(attachment) {
    const token = generation;
    editing = attachment;
    editForm.elements.name.value = attachment.name;
    editFolder.set(attachment.folder ?? 'altro');
    editForm.elements.kind.value = attachment.kind;
    editForm.elements.acquiredTime.value = attachment.acquiredTime ?? '';
    fillProviders(editForm.elements.providerId, attachment.providerId);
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

  function stageFile(file, details, { folder: initialFolder = 'altro', acquiredOn = '', acquiredTime = '', thumbnail = null } = {}) {
    const row = element('div', undefined, 'documents-queue-entry');
    row.innerHTML = translateMarkup(`
      <div class="documents-queue-head"><strong></strong><button type="button">Rimuovi</button></div>
      <div class="documents-controls">
        <label>Cartella <select name="folder"></select></label>
        <label>Descrizione <input name="description" maxlength="500"></label>
        <label>Data di acquisizione <input type="date" name="acquiredOn"></label>
        <label>Ora <input type="time" name="acquiredTime"></label>
        <label>Operatore <select name="providerId"></select></label>
        <label>Denti FDI (separati da virgola o spazio) <input name="teeth" maxlength="207"></label>
      </div>`);
    row.querySelector('strong').textContent = file.name + ' · ' + formatSize(file.size);
    const folder = row.querySelector('[name="folder"]');
    folder.append(...definitionOptions('document-folder'));
    folder.value = [...folder.options].some(option => option.value === initialFolder) ? initialFolder : 'altro';
    const acquired = row.querySelector('[name="acquiredOn"]');
    acquired.max = studioToday();
    acquired.value = acquiredOn;
    row.querySelector('[name="acquiredTime"]').value = acquiredTime;
    fillProviders(row.querySelector('[name="providerId"]'));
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
      if (pending.size + files.length > batchLimits.files) throw new Error(t('Seleziona da 1 a 10 allegati per acquisizione.'));
      const currentBytes = [...pending.values()].reduce((sum, { file }) => sum + file.size, 0);
      if (files.reduce((sum, file) => sum + file.size, currentBytes) > batchLimits.bytes) {
        throw new Error(t('L’acquisizione supera il limite complessivo di 40 MiB.'));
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
    acquisition.reset();
    selected = patient;
    saving = false;
    editSaving = false;
    if (editor.open) editor.close();
    details.close();
    attachments = [];
    listed = [];
    savedMounts = [];
    thumbnails.reset();
    windows.close();
    feedback(listState);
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
    mounts.reset();
    updateQueue();
    feedback(uploadFeedback);
    state.hidden = false;
    state.textContent = patient ? t('Caricamento degli allegati…') : t('Seleziona un paziente per consultare i file.');
    if (!patient) return;
    try {
      await preferencesReady;
      if (token !== generation || !await reload(token)) return;
      await loadConsents(token);
      if (token !== generation) return;
      if (!formChoice.hidden) await loadForms(token);
      if (token !== generation) return;
      workspace.hidden = false;
      state.hidden = true;
    } catch (error) {
      if (token !== generation) return;
      state.textContent = error.message;
      retry.hidden = false;
    }
  }

  // Dopo una modifica dalle finestre di un allegato l'elenco si ricarica.
  const details = mountDocumentDetails({
    container, request, endpoint, session: () => selected && generation, canEdit, can,
    async onChanged(message = '', moved = null) {
      const token = generation;
      if (moved) onImagesChange?.();
      if (!await reload(token)) return;
      if (moved) mounts.reset();
      if (message) feedback(listState, message);
    },
  });

  // Moduli standard dello studio, configurati in Gestione.
  const formChoice = $('#documents-form-choice');
  const formInsert = $('#documents-form-insert');
  const mayAdd = canEdit && can('documents:create');
  formChoice.hidden = !mayAdd;
  async function loadForms(token) {
    const { forms } = await request(endpoint() + '/forms');
    if (token !== generation) return;
    studioForms.replaceChildren(...forms.map(item => new Option(item.name, item.id)));
    if (!forms.length) studioForms.append(new Option(t('Nessun modulo in Gestione'), ''));
    studioForms.disabled = !forms.length;
    formInsert.hidden = !forms.length;
  }
  formInsert.addEventListener('click', async () => {
    const token = generation;
    formInsert.disabled = true;
    try {
      await request(endpoint() + '/forms', { method: 'POST', body: { formId: studioForms.value } });
      if (!await reload(token)) return;
      feedback(uploadFeedback, t('Modulo inserito nella scheda.'));
    } catch (error) {
      if (token === generation) feedback(uploadFeedback, error.message, true);
    } finally {
      formInsert.disabled = false;
    }
  });

  // File incollati o trascinati: entrano tra gli allegati da acquisire, nella cartella scelta nei filtri.
  const chosenFolder = () => filters.querySelector('[name="folder"]').value || 'altro';
  function stagePasted(files) {
    const stamp = studioToday() + ' ' + nowTime().replace(':', '.');
    const named = files.map((file, index) => /^image\.\w+$/i.test(file.name)
      ? new File([file], t('Incollata {0}', stamp) + (index ? ' ' + (index + 1) : '') + file.name.slice(file.name.lastIndexOf('.')), { type: file.type }) : file);
    return stageFiles(named, { folder: chosenFolder(), acquiredOn: studioToday(), acquiredTime: nowTime() });
  }
  const receiving = () => mayAdd && Boolean(selected) && !saving && !workspace.hidden && !container.hidden && !document.querySelector('dialog[open]');
  document.addEventListener('paste', event => {
    const files = [...event.clipboardData?.files ?? []];
    if (!files.length || !receiving()) return;
    event.preventDefault();
    if (stagePasted(files)) form.scrollIntoView({ block: 'nearest' });
  });
  $('#documents-paste').addEventListener('click', async () => {
    const token = generation;
    feedback(uploadFeedback);
    try {
      if (!navigator.clipboard?.read) throw new Error(t('Il browser non consente di leggere gli Appunti da qui: usa Ctrl+V.'));
      const items = await navigator.clipboard.read();
      const files = [];
      for (const item of items) {
        const type = item.types.find(name => name === 'image/png') ?? item.types.find(name => name.startsWith('image/'));
        if (type) files.push(new File([await item.getType(type)], 'image.' + type.slice(6).replace('jpeg', 'jpg'), { type }));
      }
      if (token !== generation || !receiving()) return;
      if (!files.length) throw new Error(t('Negli Appunti non c’è un’immagine. I file copiati dal computer si incollano con Ctrl+V.'));
      stagePasted(files);
    } catch (error) {
      if (token === generation) feedback(uploadFeedback, error.name === 'NotAllowedError' ? t('Il browser non ha consentito di leggere gli Appunti: usa Ctrl+V.') : error.message, true);
    }
  });
  for (const zone of [form, $('.documents-library')]) {
    const over = value => zone.classList.toggle('is-dropping', value);
    zone.addEventListener('dragover', event => {
      if (!event.dataTransfer.types.includes('Files') || !receiving()) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      over(true);
    });
    zone.addEventListener('dragleave', event => { if (!zone.contains(event.relatedTarget)) over(false); });
    zone.addEventListener('drop', event => {
      over(false);
      const files = [...event.dataTransfer.files];
      if (!files.length || !receiving()) return;
      event.preventDefault();
      const folder = event.target.closest('.documents-group')?.dataset.folder ?? chosenFolder();
      if (stageFiles(files, { folder })) form.scrollIntoView({ block: 'nearest' });
    });
  }

  // Montaggi: caricati all'apertura della sezione; la sessione cambia con il paziente.
  const mounts = mountMounts({
    section: $('#documents-mounts'), request, canEdit, canDelete: can('documents:archive'), endpoint, session: () => selected && generation,
    async readFile(file) {
      return { ...detailsFor(file), contentBase64: await readBase64(file) };
    },
    onEnlarge: showMountDrawing,
    onAcquire: mayAdd ? target => acquisition.show(target) : undefined,
    onChoose: (index, filled) => acquisition.choose(index, filled),
    onWindow: mount => openWindow('mount', mount.id),
    // La voce dell'elenco e quella del montaggio condividono la versione aggiornata.
    onMove: mount => details.showMove({ id: mount.id, name: mount.title, version: mount.version, mount: true }),
    onImage: image => showPreview(attachments.find(item => item.id === image.id) ?? image, endpoint() + '/' + encodeURIComponent(image.id)),
    async onDocuments() {
      const token = generation;
      try {
        await reload(token);
      } catch (error) {
        if (token === generation) feedback(uploadFeedback, error.message, true);
      }
    },
  });

  // Dispositivi: le immagini ricevute entrano nella scheda o nel montaggio aperto.
  const acquisition = mountAcquisition({
    container: $('#documents-acquisition'), request, endpoint, session: () => selected && generation,
    onState: active => mounts.setAcquisition(active),
    async onReceived() {
      const token = generation;
      const mounted = Boolean(acquisition.active?.mountId);
      if (!await reload(token)) return;
      if (mounted) await mounts.refresh();
      onImagesChange?.();
    },
    onMerge: mergePages,
  });

  // Le pagine arrivate una per una diventano un solo PDF; le singole si possono archiviare.
  async function mergePages(ids) {
    const token = generation;
    const pages = [];
    const items = ids.map(id => attachments.find(item => item.id === id)).filter(item => item?.category === 'image');
    for (const item of items) {
      const canvas = composeImage(await loadImage(endpoint() + '/' + encodeURIComponent(item.id) + '?preview=1'), { view: item.view, largest: 2480 });
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85));
      if (!blob) throw new Error(t('Impossibile preparare il PDF.'));
      pages.push({ data: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height });
    }
    if (token !== generation) return '';
    const name = t('Scansione {0}', studioToday() + ' ' + nowTime().replace(':', '.')) + '.pdf';
    const file = new File([imagesToPdf(pages)], name, { type: 'application/pdf' });
    await request(endpoint(), { method: 'POST', body: { ...detailsFor(file), folder: items[0].folder, acquiredOn: studioToday(), acquiredTime: nowTime(),
      contentBase64: await readBase64(file) } });
    if (token !== generation) return '';
    if (can('documents:archive') && window.confirm(t('PDF di {0} pagine salvato. Archiviare le immagini delle singole pagine?', pages.length))) {
      for (const { id, version } of items) await request(endpoint() + '/' + encodeURIComponent(id), { method: 'PATCH', body: { version, archived: true } });
    }
    await reload(token);
    return t('Pagine unite in {0}.', name);
  }

  retry.addEventListener('click', () => select(selected, { force: true }));
  const mayDiscardAnnotations = () => (!annotationView?.dirty && !viewDirty(annotationView)) || window.confirm(t('Scartare le modifiche non salvate dell’immagine?'));
  closePreview.addEventListener('click', () => { if (mayDiscardAnnotations()) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (!mayDiscardAnnotations()) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    annotationView = null;
    viewports = [];
    drawings.close();
    previewContent.replaceChildren();
    previewName.textContent = '';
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
        return { ...details, folder, description, acquiredOn, acquiredTime: value('acquiredTime'), providerId: value('providerId') || null, teeth, contentBase64: await readBase64(file) };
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
      await reload(token);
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

  signatureClear.addEventListener('click', () => pad.clear());
  const consentBody = () => ({ template: consentTemplate.value, signer: consentSigner.value });
  function resetConsentPreview() {
    preparedConsent = null;
    consentSigning.hidden = true;
    consentText.textContent = '';
    pad.clear();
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
    if (!pad.signed) {
      feedback(consentFeedback, t('Aggiungi la firma prima di salvare il consenso.'), true);
      return;
    }
    const token = generation;
    const submit = consentForm.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      const signatureBase64 = pad.base64();
      const { version, textSha256 } = preparedConsent;
      const data = await request(endpoint() + '/consents', {
        method: 'POST', body: { ...consentBody(), signatureBase64, version, textSha256 },
      });
      if (token !== generation) return;
      renderConsents(data);
      resetConsentPreview();
      consentSigner.value = '';
      feedback(consentFeedback, t('Consenso firmato salvato.'));
      await reload(token);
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
      letterSave.disabled = !mayAdd;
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
  form.hidden = !mayAdd;
  // Fotocamera e acquisizione si fermano quando il modulo viene nascosto: nessun file entra in una scheda che non si vede.
  new MutationObserver(() => {
    if (!container.hidden) return;
    camera.stop();
    if (acquisition.active) acquisition.reset();
  }).observe(container, { attributes: true, attributeFilter: ['hidden'] });
  editClose.addEventListener('click', () => editor.close());
  editor.addEventListener('cancel', event => { if (editSaving) event.preventDefault(); });
  editForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!selected || !editing || editSaving) return;
    const token = generation;
    const body = {
      name: editForm.elements.name.value, version: editing.version,
      folder: editForm.elements.folder.value, description: editForm.elements.description.value,
      kind: editForm.elements.kind.value, acquiredTime: editForm.elements.acquiredTime.value, providerId: editForm.elements.providerId.value || null,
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

  return {
    select,
    // Il paziente può cambiare mentre è aperto un altro modulo: acquisizione e finestre non restano sul precedente.
    patientChanged(patient) {
      if (!selected || patient?.id === selected.id) return;
      acquisition.reset();
      windows.close();
    },
  };
}
