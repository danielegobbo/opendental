import { locale, t, translateMarkup } from './i18n.mjs';

const maxBytes = 5 * 1024 * 1024;
const fileTypes = new Map([
  ['application/pdf', { category: 'document', label: 'Documento PDF' }],
  ['image/png', { category: 'image', label: t('Immagine PNG') }],
  ['image/jpeg', { category: 'image', label: t('Immagine JPEG') }],
]);
const mimeByExtension = new Map([
  ['pdf', 'application/pdf'], ['png', 'image/png'], ['jpeg', 'image/jpeg'], ['jpg', 'image/jpeg'],
]);
const folderLabels = new Map([
  ['radiografie', 'Radiografie'], ['foto', 'Foto cliniche'], ['consensi', 'Consensi'],
  ['referti', 'Referti'], ['amministrativi', 'Amministrativi'], ['altro', 'Altro'],
]);
const folderOptions = [...folderLabels].map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
const sizes = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });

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
  const mimeType = file.type || suffixMime;
  const type = fileTypes.get(mimeType);
  if (!type || mimeType !== suffixMime) throw new Error(t('Scegli un file PDF, PNG o JPEG con l’estensione corretta.'));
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

export function mountDocuments({ request, container, canEdit, canLink }) {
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
    <div id="documents-workspace" class="documents-workspace" hidden>
      <form id="documents-form" class="documents-upload">
        <h3>Carica un allegato</h3>
        <p id="documents-upload-hint" class="muted">Usa solo file dimostrativi con dati fittizi. PDF, PNG o JPEG, massimo 5 MiB.</p>
        <div class="documents-controls">
          <label for="documents-file">File dimostrativo
            <input id="documents-file" type="file" accept=".pdf,.png,.jpg,.jpeg,application/pdf,image/png,image/jpeg"
              aria-describedby="documents-upload-hint" required>
          </label>
          <label for="documents-folder">Cartella
            <select id="documents-folder">${folderOptions}</select>
          </label>
          <label for="documents-description">Descrizione
            <input id="documents-description" maxlength="500">
          </label>
          <button class="primary" type="submit" disabled>Carica file</button>
        </div>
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
            <select name="folder"><option value="">Tutte</option>${folderOptions}</select>
          </label>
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
          <p class="muted" id="documents-consent-hint">Firma nel riquadro con il mouse, la penna o il dito.</p>
          <canvas id="documents-signature" class="documents-signature" width="600" height="180"
            aria-label="Riquadro per la firma" aria-describedby="documents-consent-hint"></canvas>
          <div class="documents-actions">
            <button type="button" id="documents-signature-clear">Cancella firma</button>
            <button type="submit" class="primary">Salva consenso firmato</button>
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
        <button type="button" data-tool="rotate-left" aria-label="Ruota a sinistra">⟲</button>
        <button type="button" data-tool="rotate-right" aria-label="Ruota a destra">⟳</button>
        <button type="button" data-tool="zoom-out" aria-label="Riduci">−</button>
        <button type="button" data-tool="zoom-in" aria-label="Ingrandisci">+</button>
        <label>Luminosità <input type="range" data-tool="brightness" min="50" max="200" value="100"></label>
        <label>Contrasto <input type="range" data-tool="contrast" min="50" max="200" value="100"></label>
        <label class="documents-check"><input type="checkbox" data-tool="invert"> Negativo</label>
        <button type="button" data-tool="reset">Ripristina vista</button>
      </div>
      <div id="documents-preview-content" class="documents-preview-content"></div>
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
        <label>Cartella <select name="folder">${folderOptions}</select></label>
        <label>Descrizione <textarea name="description" maxlength="500" rows="3"></textarea></label>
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
  const uploadFeedback = $('#documents-upload-feedback');
  const list = $('#documents-list');
  const empty = $('#documents-empty');
  const dialog = $('#documents-preview');
  const previewName = $('#documents-preview-name');
  const previewContent = $('#documents-preview-content');
  const closePreview = $('#documents-preview-close');
  const filters = $('#documents-filters');
  const editForm = editor.querySelector('form');
  const editFeedback = editor.querySelector('[role="status"]');
  const editSave = editor.querySelector('[type="submit"]');
  const visitLabel = editor.querySelector('[data-visit]');
  const visit = editForm.elements.appointmentId;
  const editClose = editor.querySelector('[data-close]');
  const uploadFolder = $('#documents-folder');
  const uploadDescription = $('#documents-description');
  const showArchived = filters.querySelector('[name="archived"]');
  const viewerTools = container.querySelector('.documents-viewer-tools');
  const consentForm = $('#documents-consent-form');
  const consentTemplate = $('#documents-consent-template');
  const consentSigner = $('#documents-consent-signer');
  const consentFeedback = $('#documents-consent-feedback');
  const consentList = $('#documents-consent-list');
  const consentEmpty = $('#documents-consent-empty');
  const signature = $('#documents-signature');
  const signatureClear = $('#documents-signature-clear');
  let view = { rotation: 0, zoom: 1, brightness: 100, contrast: 100, invert: false };
  let signed = false;

  let selected = null;
  let generation = 0;
  let saving = false;
  let attachments = [];
  let editing;
  let editSaving = false;

  function endpoint() {
    return '/api/patients/' + encodeURIComponent(selected.id) + '/documents';
  }

  function showPreview(attachment, url) {
    previewName.textContent = attachment.name;
    const image = element('img');
    image.alt = t('Anteprima di ') + attachment.name;
    image.hidden = true;
    const status = element('p', t('Caricamento anteprima…'), 'muted');
    status.setAttribute('role', 'status');
    image.addEventListener('load', () => {
      image.hidden = false;
      status.hidden = true;
    }, { once: true });
    image.addEventListener('error', () => {
      status.textContent = t('Anteprima non disponibile.');
    }, { once: true });
    previewContent.replaceChildren(status, image);
    resetView();
    image.src = url + '?preview=1';
    dialog.showModal();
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
    previewName.textContent = chosen.map(item => item.name).join(' ↔ ');
    const grid = element('div', undefined, 'documents-compare-grid');
    for (const item of chosen) {
      const figure = element('figure');
      const image = element('img');
      image.alt = t('Anteprima di ') + item.name;
      image.src = endpoint() + '/' + encodeURIComponent(item.id) + '?preview=1';
      figure.append(image, element('figcaption', item.name + ' · ' + dates.format(new Date(item.createdAt))));
      grid.append(figure);
    }
    previewContent.replaceChildren(grid);
    resetView();
    dialog.showModal();
  });

  function applyView() {
    // Gli strumenti agiscono su tutte le immagini mostrate, anche nel confronto affiancato.
    for (const image of previewContent.querySelectorAll('img')) {
      image.style.transform = `rotate(${view.rotation}deg) scale(${view.zoom})`;
      image.style.filter = `brightness(${view.brightness}%) contrast(${view.contrast}%)` + (view.invert ? ' invert(1)' : '');
    }
  }

  function resetView() {
    view = { rotation: 0, zoom: 1, brightness: 100, contrast: 100, invert: false };
    viewerTools.querySelector('[data-tool="brightness"]').value = 100;
    viewerTools.querySelector('[data-tool="contrast"]').value = 100;
    viewerTools.querySelector('[data-tool="invert"]').checked = false;
    applyView();
  }

  function paint() {
    const filter = name => filters.querySelector('[name="' + name + '"]').value;
    const name = filter('name').trim().normalize('NFC').toLocaleLowerCase(locale);
    const category = filter('category');
    const folder = filter('folder');
    const from = filter('from');
    const to = filter('to');
    const documents = attachments.filter(attachment => {
      const date = attachment.createdAt.slice(0, 10);
      return (!name || attachment.name.normalize('NFC').toLocaleLowerCase(locale).includes(name))
        && (!category || category === attachment.category) && (!folder || folder === attachment.folder)
        && (!from || date >= from) && (!to || date <= to);
    });
    const rows = documents.map(attachment => {
      const row = element('li');
      const information = element('div', undefined, 'documents-file-info');
      const description = [
        fileTypes.get(attachment.mimeType)?.label, formatSize(attachment.sizeBytes), dates.format(new Date(attachment.createdAt)),
        attachment.folder && t(folderLabels.get(attachment.folder) ?? 'Altro'),
        canLink && attachment.appointmentId && t('Appuntamento collegato'),
        attachment.archivedAt && t('Archiviato'),
      ].filter(Boolean).join(' · ');
      information.append(element('strong', attachment.name), element('p', description, 'muted'));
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

  function renderConsents({ templates, consents }) {
    const current = consentTemplate.value;
    consentTemplate.replaceChildren(...templates.map(template => new Option(t(template.title), template.id)));
    if (templates.some(template => template.id === current)) consentTemplate.value = current;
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
    editForm.elements.folder.value = attachment.folder ?? 'altro';
    editForm.elements.description.value = attachment.description ?? '';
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
        const start = new Date(appointment.startMinute * 60_000).toISOString();
        return new Option(dates.format(new Date(start)) + ' · ' + start.slice(11, 16) + ' UTC', appointment.id);
      }));
      visit.value = attachment.appointmentId ?? '';
      visit.disabled = false;
    } catch (error) {
      if (token === generation && editing === attachment && editor.open) feedback(editFeedback, error.message, true);
    } finally {
      if (token === generation && editing === attachment) editSave.disabled = false;
    }
  }

  async function select(patient, { force = false } = {}) {
    if (!force && patient?.id === selected?.id) return;
    const token = ++generation;
    selected = patient;
    saving = false;
    editSaving = false;
    if (editor.open) editor.close();
    attachments = [];
    if (dialog.open) dialog.close();
    previewName.textContent = '';
    previewContent.replaceChildren();
    list.replaceChildren();
    workspace.hidden = true;
    retry.hidden = true;
    subject.textContent = patient ? patient.firstName + ' ' + patient.lastName : '';
    form.reset();
    consentForm.reset();
    clearSignature();
    consentList.replaceChildren();
    feedback(consentFeedback);
    input.disabled = false;
    upload.disabled = true;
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

  retry.addEventListener('click', () => select(selected, { force: true }));
  closePreview.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    previewContent.replaceChildren();
    previewName.textContent = '';
  });
  input.addEventListener('change', () => {
    upload.disabled = true;
    feedback(uploadFeedback);
    const file = input.files[0];
    if (!file) return;
    try {
      detailsFor(file);
      upload.disabled = false;
    } catch (error) {
      feedback(uploadFeedback, error.message, true);
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const file = input.files[0];
    if (saving || !selected || !file) return;
    const token = generation;
    const url = endpoint();
    saving = true;
    input.disabled = true;
    upload.disabled = true;
    feedback(uploadFeedback, t('Caricamento del file…'));
    try {
      const details = detailsFor(file);
      const contentBase64 = await readBase64(file);
      if (token !== generation) return;
      const { documents } = await request(url + '?include=edit' + (showArchived.checked ? '&archived=1' : ''), {
        method: 'POST', body: { ...details, contentBase64, folder: uploadFolder.value, description: uploadDescription.value },
      });
      if (token !== generation) return;
      render(documents);
      form.reset();
      feedback(uploadFeedback, t('File caricato.'));
    } catch (error) {
      if (token === generation) feedback(uploadFeedback, error.message, true);
    } finally {
      if (token === generation) {
        saving = false;
        input.disabled = false;
        upload.disabled = !input.files.length;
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
    if (tool === 'reset') return resetView();
    if (tool === 'rotate-left') view.rotation = (view.rotation + 270) % 360;
    if (tool === 'rotate-right') view.rotation = (view.rotation + 90) % 360;
    if (tool === 'zoom-in') view.zoom = Math.min(4, view.zoom * 1.25);
    if (tool === 'zoom-out') view.zoom = Math.max(0.25, view.zoom / 1.25);
    applyView();
  });
  viewerTools.addEventListener('input', event => {
    const tool = event.target.dataset.tool;
    if (tool === 'brightness' || tool === 'contrast') view[tool] = Number(event.target.value);
    if (tool === 'invert') view.invert = event.target.checked;
    applyView();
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
  consentForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!selected) return;
    if (!signed) {
      feedback(consentFeedback, t('Aggiungi la firma prima di salvare il consenso.'), true);
      return;
    }
    const token = generation;
    const submit = consentForm.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      const signatureBase64 = signature.toDataURL('image/png').split(',')[1];
      const data = await request(endpoint() + '/consents', {
        method: 'POST', body: { template: consentTemplate.value, signer: consentSigner.value, signatureBase64 },
      });
      if (token !== generation) return;
      renderConsents(data);
      clearSignature();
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
  consentForm.hidden = !canEdit;
  form.hidden = !canEdit;
  editClose.addEventListener('click', () => editor.close());
  editor.addEventListener('cancel', event => { if (editSaving) event.preventDefault(); });
  editForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!selected || !editing || editSaving) return;
    const token = generation;
    const body = {
      name: editForm.elements.name.value, version: editing.version,
      folder: editForm.elements.folder.value, description: editForm.elements.description.value,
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
