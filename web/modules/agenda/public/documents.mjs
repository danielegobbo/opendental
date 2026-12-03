const maxBytes = 5 * 1024 * 1024;
const fileTypes = new Map([
  ['application/pdf', { category: 'document', label: 'Documento PDF' }],
  ['image/png', { category: 'image', label: 'Immagine PNG' }],
  ['image/jpeg', { category: 'image', label: 'Immagine JPEG' }],
]);
const mimeByExtension = new Map([
  ['pdf', 'application/pdf'], ['png', 'image/png'], ['jpeg', 'image/jpeg'], ['jpg', 'image/jpeg'],
]);
const sizes = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 1 });
const dates = new Intl.DateTimeFormat('it-IT', { dateStyle: 'medium', timeZone: 'UTC' });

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
  if (!type || mimeType !== suffixMime) throw new Error('Scegli un file PDF, PNG o JPEG con l’estensione corretta.');
  if (file.size < 1 || file.size > maxBytes) throw new Error('Scegli un file non vuoto di massimo 5 MiB.');
  return { name: file.name, category: type.category, mimeType };
}

function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result.slice(reader.result.indexOf(',') + 1)), { once: true });
    reader.addEventListener('error', () => reject(new Error('Impossibile leggere il file selezionato.')), { once: true });
    reader.readAsDataURL(file);
  });
}

function feedback(node, message = '', error = false) {
  node.textContent = message;
  node.classList.toggle('error', error);
  node.hidden = !message;
}

export function mountDocuments({ request, container }) {
  container.classList.add('documents-panel');
  container.setAttribute('aria-labelledby', 'documents-title');
  container.innerHTML = `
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
          <button class="primary" type="submit" disabled>Carica file</button>
        </div>
        <p id="documents-upload-feedback" class="feedback" role="status" hidden></p>
      </form>
      <section class="documents-library" aria-labelledby="documents-list-title">
        <h3 id="documents-list-title">Allegati del paziente</h3>
        <p id="documents-empty" class="muted">Nessun allegato caricato.</p>
        <ul id="documents-list" class="documents-list" hidden></ul>
      </section>
    </div>
    <dialog id="documents-preview" class="documents-preview" aria-labelledby="documents-preview-title">
      <h2 id="documents-preview-title">Anteprima</h2>
      <p class="muted" id="documents-preview-name"></p>
      <div id="documents-preview-content" class="documents-preview-content"></div>
      <div class="dialog-actions">
        <button id="documents-preview-close" type="button">Chiudi anteprima</button>
      </div>
    </dialog>`;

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

  let selected = null;
  let generation = 0;
  let saving = false;

  function endpoint() {
    return '/api/patients/' + encodeURIComponent(selected.id) + '/documents';
  }

  function showPreview(attachment, url) {
    previewName.textContent = attachment.name;
    const image = element('img');
    image.alt = 'Anteprima di ' + attachment.name;
    image.hidden = true;
    const status = element('p', 'Caricamento anteprima…', 'muted');
    status.setAttribute('role', 'status');
    image.addEventListener('load', () => {
      image.hidden = false;
      status.hidden = true;
    }, { once: true });
    image.addEventListener('error', () => {
      status.textContent = 'Anteprima non disponibile.';
    }, { once: true });
    previewContent.replaceChildren(status, image);
    image.src = url + '?preview=1';
    dialog.showModal();
  }

  function render(documents) {
    const rows = documents.map(attachment => {
      const row = element('li');
      const information = element('div', undefined, 'documents-file-info');
      const description = [
        fileTypes.get(attachment.mimeType)?.label, formatSize(attachment.sizeBytes), dates.format(new Date(attachment.createdAt)),
      ].filter(Boolean).join(' · ');
      information.append(element('strong', attachment.name), element('p', description, 'muted'));
      const actions = element('div', undefined, 'documents-actions');
      const url = endpoint() + '/' + encodeURIComponent(attachment.id);
      if (attachment.category === 'image' && fileTypes.get(attachment.mimeType)?.category === 'image') {
        const preview = element('button', 'Anteprima');
        preview.type = 'button';
        preview.setAttribute('aria-label', 'Anteprima di ' + attachment.name);
        preview.addEventListener('click', () => showPreview(attachment, url));
        actions.append(preview);
      }
      const download = element('a', 'Scarica', 'documents-download');
      download.href = url;
      download.download = '';
      download.setAttribute('aria-label', 'Scarica ' + attachment.name);
      actions.append(download);
      row.append(information, actions);
      return row;
    });
    list.replaceChildren(...rows);
    list.hidden = rows.length === 0;
    empty.hidden = rows.length > 0;
  }

  async function select(patient, { force = false } = {}) {
    if (!force && patient?.id === selected?.id) return;
    const token = ++generation;
    selected = patient;
    saving = false;
    if (dialog.open) dialog.close();
    previewName.textContent = '';
    previewContent.replaceChildren();
    list.replaceChildren();
    workspace.hidden = true;
    retry.hidden = true;
    subject.textContent = patient ? patient.firstName + ' ' + patient.lastName : '';
    form.reset();
    input.disabled = false;
    upload.disabled = true;
    feedback(uploadFeedback);
    state.hidden = false;
    state.textContent = patient ? 'Caricamento degli allegati…' : 'Seleziona un paziente per consultare i file.';
    if (!patient) return;
    try {
      const { documents } = await request(endpoint());
      if (token !== generation) return;
      render(documents);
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
    feedback(uploadFeedback, 'Caricamento del file…');
    try {
      const details = detailsFor(file);
      const contentBase64 = await readBase64(file);
      if (token !== generation) return;
      const { documents } = await request(url, { method: 'POST', body: { ...details, contentBase64 } });
      if (token !== generation) return;
      render(documents);
      form.reset();
      feedback(uploadFeedback, 'File caricato.');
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

  return { select };
}
