import { t, translateMarkup } from './i18n.mjs';

const endpoint = '/api/clinical/note-templates';

export function fillNoteTemplate(template, answers) {
  const values = new Map(template.prompts.map(prompt => [prompt, answers.get(prompt)?.trim() ?? '']));
  if ([...values.values()].some(value => !value || value.length > 300)) return null;
  return template.text.replace(/\[\[([^\[\]]+)\]\]/gu, (_, prompt) => values.get(prompt));
}

export function mountNoteTemplates({ container, request, note, canWrite }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'clinical-note-templates';
  dialog.setAttribute('aria-labelledby', 'clinical-template-title');
  dialog.innerHTML = translateMarkup(`
    <h2 id="clinical-template-title">Modelli di nota</h2>
    <p id="clinical-template-status" class="feedback" role="status" hidden></p>
    <button id="clinical-template-reload" type="button" hidden>Ricarica modelli</button>
    <form id="clinical-template-apply" class="clinical-fields">
      <label>Modello da applicare <select id="clinical-template-choice" required></select></label>
      <div id="clinical-template-prompts" class="clinical-fields"></div>
      <button type="submit" class="primary" disabled>Inserisci nella bozza</button>
    </form>
    <details id="clinical-template-management">
      <summary>Gestisci modelli</summary>
      <form id="clinical-template-config" class="clinical-fields">
        <label>Modello da configurare <select id="clinical-template-existing"></select></label>
        <label>Nome del modello <input name="name" maxlength="80" required></label>
        <label>Testo del modello <textarea name="text" rows="4" maxlength="1800" required aria-describedby="clinical-template-hint"></textarea></label>
        <p id="clinical-template-hint" class="clinical-meta">Usa il formato [[Campo]] per ciascuna risposta obbligatoria.</p>
        <label><input name="active" type="checkbox" checked> Modello attivo</label>
        <button type="submit">Salva modello</button>
      </form>
    </details>
    <div class="dialog-actions"><button type="button" id="clinical-template-close">Chiudi</button></div>`);
  container.append(dialog);
  const $ = selector => dialog.querySelector(selector);
  const status = $('#clinical-template-status');
  const reload = $('#clinical-template-reload');
  const applyForm = $('#clinical-template-apply');
  const choice = $('#clinical-template-choice');
  const promptFields = $('#clinical-template-prompts');
  const applyButton = applyForm.querySelector('button');
  const management = $('#clinical-template-management');
  const config = $('#clinical-template-config');
  const existing = $('#clinical-template-existing');
  const configButton = config.querySelector('button');
  let templates = [];
  let generation = 0;
  let ready = false;
  let saving = false;
  management.hidden = !canWrite;

  function feedback(message = '', error = false) {
    status.textContent = message;
    status.classList.toggle('error', error);
    status.hidden = !message;
  }

  function updatePrompts() {
    const template = templates.find(item => item.id === choice.value && item.active);
    promptFields.replaceChildren();
    for (const prompt of template?.prompts ?? []) {
      const label = document.createElement('label');
      label.textContent = prompt;
      const input = document.createElement('input');
      input.required = true;
      input.maxLength = 300;
      input.dataset.prompt = prompt;
      label.append(input);
      promptFields.append(label);
    }
    applyButton.disabled = !template;
  }

  function loadConfig() {
    const template = templates.find(item => item.id === existing.value);
    config.elements.name.value = template?.name ?? '';
    config.elements.text.value = template?.text ?? '';
    config.elements.active.checked = template?.active ?? true;
  }

  function render(next, selectedConfig = '') {
    templates = next;
    const active = templates.filter(item => item.active);
    choice.replaceChildren(new Option(t(active.length ? 'Seleziona un modello' : 'Nessun modello attivo'), ''),
      ...active.map(item => new Option(item.name, item.id)));
    existing.replaceChildren(new Option(t('Nuovo modello'), ''), ...templates.map(item =>
      new Option(item.active ? item.name : t('{0} (archiviato)', item.name), item.id)));
    existing.value = selectedConfig;
    updatePrompts();
    loadConfig();
  }

  async function load() {
    const token = ++generation;
    ready = false;
    choice.disabled = true;
    configButton.disabled = true;
    applyButton.disabled = true;
    reload.hidden = true;
    feedback(t('Caricamento dei modelli…'));
    try {
      const data = await request(endpoint);
      if (token !== generation || !dialog.open) return;
      render(data.templates);
      ready = true;
      choice.disabled = false;
      configButton.disabled = false;
      feedback();
    } catch (error) {
      if (token === generation && dialog.open) {
        reload.hidden = false;
        feedback(error.message, true);
      }
    }
  }

  choice.addEventListener('change', updatePrompts);
  existing.addEventListener('change', loadConfig);
  reload.addEventListener('click', load);
  $('#clinical-template-close').addEventListener('click', () => dialog.close());
  applyForm.addEventListener('submit', event => {
    event.preventDefault();
    const template = templates.find(item => item.id === choice.value && item.active);
    if (!ready || !canWrite || !template) return;
    const answers = new Map([...promptFields.querySelectorAll('input')].map(input => [input.dataset.prompt, input.value]));
    const result = fillNoteTemplate(template, answers);
    if (result === null) return feedback(t('Compila tutti i campi del modello.'), true);
    const draft = [note.value.trimEnd(), result].filter(Boolean).join('\n\n');
    if (draft.length > note.maxLength) return feedback(t('La bozza supera i 2000 caratteri.'), true);
    note.value = draft;
    dialog.close();
    note.focus();
  });
  config.addEventListener('submit', async event => {
    event.preventDefault();
    if (!ready || saving || !canWrite) return;
    const token = generation;
    const selected = templates.find(item => item.id === existing.value);
    const body = { name: config.elements.name.value, text: config.elements.text.value,
      active: config.elements.active.checked, ...(selected && { version: selected.version }) };
    saving = true;
    configButton.disabled = true;
    reload.hidden = true;
    feedback();
    try {
      const data = await request(endpoint + (selected ? '/' + encodeURIComponent(selected.id) : ''), {
        method: selected ? 'PUT' : 'POST', body,
      });
      if (token !== generation || !dialog.open) return;
      render(data.templates, selected?.id);
      feedback(t('Modello di nota salvato.'));
    } catch (error) {
      if (token === generation && dialog.open) {
        reload.hidden = error.status !== 409;
        feedback(error.message, true);
      }
    } finally {
      if (token === generation) {
        saving = false;
        configButton.disabled = false;
      }
    }
  });

  return {
    open() {
      if (dialog.open) return;
      saving = false;
      management.open = false;
      render([]);
      dialog.showModal();
      load();
    },
    close() {
      generation++;
      if (dialog.open) dialog.close();
    },
  };
}
