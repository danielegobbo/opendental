import { locale, t, translateMarkup } from './i18n.mjs';
import { can } from './access.mjs';
import { today } from './studio-zone.mjs';

const templatesPath = '/api/clinical/exam-templates';
const kindLabels = { text: 'Testo breve', note: 'Testo lungo', number: 'Numero', date: 'Data', check: 'Casella', choice: 'Scelta', heading: 'Titolo' };
const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const timeFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
const day = value => dayFormat.format(new Date(value + 'T00:00:00Z'));

function create(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function button(text, run, label) {
  const element = create('button', text);
  element.type = 'button';
  if (label) element.setAttribute('aria-label', label);
  element.addEventListener('click', run);
  return element;
}

/** Risposta leggibile di un campo, per la stampa e lo storico. */
export function answerText({ kind }, value) {
  if (kind === 'check') return t(value ? 'Sì' : 'No');
  if (value === '') return '—';
  if (kind === 'date') return day(value);
  if (kind === 'number') return new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(Number(value));
  return value;
}

/** Schede di visita del paziente (Exam Sheets del desktop): compilazione, firma, stampa, storico e modelli dello studio. */
export function mountExamSheets({ request, container, canWrite, onChange }) {
  container.innerHTML = translateMarkup(`
    <dialog class="clinical-exam" aria-labelledby="clinical-exam-title">
      <h2 id="clinical-exam-title">Schede di visita</h2>
      <p class="clinical-meta" data-patient></p>
      <p class="feedback" role="status" hidden></p>
      <div class="clinical-exam-columns">
        <div>
          <form class="clinical-fields" data-new>
            <label>Nuova scheda <select name="templateId" required></select></label>
            <button type="submit">Crea scheda</button>
          </form>
          <label class="clinical-filter">Mostra <select data-filter></select></label>
          <ul class="clinical-history" data-list aria-label="Schede del paziente"></ul>
          <p class="clinical-empty">Nessuna scheda compilata.</p>
        </div>
        <form class="clinical-fields" data-sheet hidden></form>
      </div>
      <details data-manage>
        <summary>Gestisci modelli di scheda</summary>
        <form class="clinical-fields" data-template>
          <label>Modello da modificare <select name="existing"></select></label>
          <label>Nome del modello <input name="name" maxlength="80" required></label>
          <ol class="clinical-exam-fields" aria-label="Campi della scheda"></ol>
          <button type="button" data-add>Aggiungi campo</button>
          <label class="clinical-check"><input name="active" type="checkbox" checked> Modello attivo</label>
          <button type="submit">Salva modello di scheda</button>
        </form>
      </details>
      <div class="dialog-actions"><button type="button" data-close>Chiudi</button></div>
    </dialog>`);
  const find = selector => container.querySelector(selector);
  const dialog = find('dialog');
  const feedback = find('.feedback');
  const newForm = find('[data-new]');
  const filter = find('[data-filter]');
  const sheetForm = find('[data-sheet]');
  const manage = find('[data-manage]');
  const templateForm = find('[data-template]');
  const fieldList = find('.clinical-exam-fields');
  let patient = null;
  let sheets = [];
  let templates = [];
  let current = null;
  let busy = false;
  let token = 0;
  newForm.hidden = manage.hidden = !canWrite;

  function say(text = '', error = false) {
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
    feedback.hidden = !text;
  }
  const path = () => '/api/patients/' + encodeURIComponent(patient.id) + '/clinical/exam-sheets';
  const shown = () => sheets.find(sheet => sheet.id === current);
  const locked = sheet => !canWrite || Boolean(sheet.signedAt || sheet.voidedAt);

  const answerOf = ({ kind }, input) => kind === 'heading' ? '' : kind === 'check' ? input.checked : input.value;
  const readAnswers = sheet => sheet.fields.map((field, index) => answerOf(field, sheetForm.querySelector(`[data-answer="${index}"]`)));
  function dirty() {
    const sheet = shown();
    return Boolean(sheet && !locked(sheet) && sheetForm.elements.date
      && (sheetForm.elements.date.value !== sheet.date || JSON.stringify(readAnswers(sheet)) !== JSON.stringify(sheet.answers)));
  }
  const leave = () => !dirty() || window.confirm(t('Abbandonare le modifiche non salvate della scheda?'));

  function control(field, value, index, disabled) {
    let input;
    if (field.kind === 'choice') {
      input = create('select');
      input.append(new Option('—', ''), ...field.options.map(option => new Option(option, option)));
    } else {
      input = create(field.kind === 'note' ? 'textarea' : 'input');
      if (field.kind === 'note') input.rows = 3;
      else input.type = { check: 'checkbox', number: 'number', date: 'date' }[field.kind] ?? 'text';
      if (field.kind === 'number') input.step = 'any';
      if (field.kind === 'text') input.maxLength = 200;
      if (field.kind === 'note') input.maxLength = 2000;
    }
    if (field.kind === 'check') input.checked = value;
    else input.value = value;
    input.disabled = disabled;
    input.dataset.answer = index;
    const label = create('label', undefined, field.kind === 'check' ? 'clinical-check' : undefined);
    const name = field.label + (field.required ? ' *' : '');
    label.append(...field.kind === 'check' ? [input, ' ' + name] : [name, input]);
    return label;
  }

  const stateText = sheet => sheet.voidedAt ? t('Annullata da {0}: {1}', sheet.voidedBy, sheet.voidReason)
    : sheet.signedAt ? t('Firmata da {0} il {1}', sheet.signedBy, timeFormat.format(new Date(sheet.signedAt)))
    : sheet.missing ? t('Da completare: {0}', sheet.missing.join(', ')) : t('Da firmare');

  function renderSheet() {
    const sheet = shown();
    sheetForm.hidden = !sheet;
    sheetForm.replaceChildren();
    if (!sheet) return;
    const closed = locked(sheet);
    const date = create('input');
    Object.assign(date, { type: 'date', name: 'date', min: '2000-01-01', max: today(), required: true, value: sheet.date, disabled: closed });
    const dateLabel = create('label', t('Data della scheda'));
    dateLabel.append(date);
    sheetForm.append(create('h3', sheet.name), create('p', stateText(sheet), 'clinical-meta'), dateLabel,
      ...sheet.fields.map((field, index) => field.kind === 'heading' ? create('h4', field.label) : control(field, sheet.answers[index], index, closed)));
    const actions = create('div', undefined, 'patient-actions');
    if (!closed) {
      const save = create('button', t('Salva scheda'), 'primary');
      save.type = 'submit';
      actions.append(save);
      if (can('clinical:sign')) {
        actions.append(button(t('Firma e chiudi la scheda'), () => {
          if (dirty()) return say(t('Salva la scheda prima di firmarla.'), true);
          change({ action: 'sign' }, t('Scheda firmata.'));
        }));
      }
    }
    actions.append(button(t('Stampa scheda'), () => print(sheet)));
    sheetForm.append(actions);
    if (canWrite && !sheet.voidedAt && can('clinical:sign')) {
      const reason = create('input');
      reason.maxLength = 300;
      reason.placeholder = t('Motivo dell’annullamento');
      reason.setAttribute('aria-label', t('Motivo dell’annullamento'));
      const row = create('div', undefined, 'clinical-void');
      row.append(reason, button(t('Annulla scheda'), () => change({ action: 'void', reason: reason.value }, t('Scheda annullata.'))));
      sheetForm.append(row);
    }
    if (sheet.history) {
      const details = create('details', undefined, 'clinical-revisions');
      const list = create('ul');
      list.append(...sheet.history.map(item => create('li', [timeFormat.format(new Date(item.savedAt)), item.author, day(item.date),
        ...sheet.fields.map((field, index) => field.kind !== 'heading' && item.answers[index] !== '' && item.answers[index] !== false
          && field.label + ': ' + answerText(field, item.answers[index]))].filter(Boolean).join(' · '))));
      details.append(create('summary', t('Versioni precedenti ({0})', sheet.history.length)), list);
      sheetForm.append(details);
    }
  }

  function renderList() {
    const names = [...new Set(sheets.map(sheet => sheet.name))].sort((a, b) => a.localeCompare(b, locale));
    const chosen = names.includes(filter.value) ? filter.value : '';
    filter.replaceChildren(new Option(t('Tutte le schede'), ''), ...names.map(name => new Option(name, name)));
    filter.value = chosen;
    const rows = sheets.filter(sheet => !chosen || sheet.name === chosen);
    find('[data-list]').replaceChildren(...rows.map(sheet => {
      const item = create('li');
      const open = button(day(sheet.date) + ' · ' + sheet.name, () => {
        if (sheet.id === current || !leave()) return;
        current = sheet.id;
        say();
        render();
      });
      open.setAttribute('aria-pressed', String(sheet.id === current));
      item.append(open, create('p', stateText(sheet), 'clinical-meta'));
      return item;
    }));
    find('.clinical-empty').hidden = rows.length > 0;
  }

  function renderTemplates() {
    const active = templates.filter(item => item.active);
    const choice = newForm.elements.templateId;
    const before = choice.value;
    choice.replaceChildren(new Option(t(active.length ? 'Seleziona un modello' : 'Nessun modello attivo'), ''), ...active.map(item => new Option(item.name, item.id)));
    if (active.some(item => item.id === before)) choice.value = before;
  }

  function render() {
    renderList();
    renderSheet();
  }

  function fieldRow(field = { kind: 'text', label: '' }) {
    const item = create('li');
    const name = create('input');
    Object.assign(name, { maxLength: 120, required: true, value: field.label });
    name.dataset.part = 'label';
    name.setAttribute('aria-label', t('Nome del campo'));
    const kind = create('select');
    kind.dataset.part = 'kind';
    kind.setAttribute('aria-label', t('Tipo di campo'));
    kind.append(...Object.entries(kindLabels).map(([value, text]) => new Option(t(text), value)));
    kind.value = field.kind;
    const options = create('input');
    Object.assign(options, { maxLength: 950, placeholder: t('Risposte separate da punto e virgola'), value: (field.options ?? []).join('; ') });
    options.dataset.part = 'options';
    options.setAttribute('aria-label', t('Risposte possibili'));
    const required = create('input');
    Object.assign(required, { type: 'checkbox', checked: Boolean(field.required) });
    required.dataset.part = 'required';
    const requiredLabel = create('label', undefined, 'clinical-check');
    requiredLabel.append(required, ' ' + t('Obbligatorio'));
    const refresh = () => {
      options.hidden = kind.value !== 'choice';
      requiredLabel.hidden = kind.value === 'heading';
    };
    kind.addEventListener('change', refresh);
    refresh();
    item.append(name, kind, options, requiredLabel,
      button('↑', () => item.previousElementSibling?.before(item), t('Sposta il campo prima')),
      button('↓', () => item.nextElementSibling?.after(item), t('Sposta il campo dopo')),
      button('✕', () => item.remove(), t('Togli il campo')));
    return item;
  }

  function loadTemplate(id = '') {
    templateForm.elements.existing.replaceChildren(new Option(t('Nuovo modello'), ''),
      ...templates.map(item => new Option(item.active ? item.name : t('{0} (archiviato)', item.name), item.id)));
    templateForm.elements.existing.value = id;
    const template = templates.find(item => item.id === id);
    templateForm.elements.name.value = template?.name ?? '';
    templateForm.elements.active.checked = template?.active ?? true;
    fieldList.replaceChildren(...(template?.fields ?? [undefined]).map(field => fieldRow(field)));
  }

  async function send(url, options, accept) {
    if (busy || !patient) return;
    const mine = token;
    busy = true;
    say();
    for (const item of dialog.querySelectorAll('[type="submit"]')) item.disabled = true;
    try {
      const data = await request(url, options);
      if (mine === token) accept(data);
    } catch (error) {
      if (mine === token) say(error.message, true);
    } finally {
      busy = false;
      for (const item of dialog.querySelectorAll('[type="submit"]')) item.disabled = false;
    }
  }

  function accept(data, message) {
    ({ sheets, templates } = data);
    if (data.id) current = data.id;
    renderTemplates();
    render();
    if (message) {
      say(message);
      onChange?.();
    }
  }

  const change = (body, message) => send(path() + '/' + encodeURIComponent(current), { method: 'PATCH', body: { ...body, version: shown().version } },
    data => accept(data, message));

  function print(sheet) {
    if (dirty()) return say(t('Salva la scheda prima di stamparla.'), true);
    document.body.querySelector(':scope > .clinical-print-sheet')?.remove();
    const page = create('article', undefined, 'clinical-print-sheet');
    page.append(create('h3', sheet.name), create('p', patient.firstName + ' ' + patient.lastName + ' · ' + day(sheet.date)), create('p', stateText(sheet)),
      ...sheet.fields.map((field, index) => field.kind === 'heading' ? create('h4', field.label)
        : create('p', field.label + ': ' + answerText(field, sheet.answers[index]), 'clinical-detail')));
    document.body.append(page);
    window.addEventListener('afterprint', () => page.remove(), { once: true });
    window.print();
  }

  newForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!leave()) return;
    send(path(), { method: 'POST', body: { templateId: newForm.elements.templateId.value } }, data => {
      filter.value = '';
      accept(data, t('Scheda creata: compila i campi e salva.'));
    });
  });
  sheetForm.addEventListener('submit', event => {
    event.preventDefault();
    change({ action: 'save', date: sheetForm.elements.date.value, answers: readAnswers(shown()) }, t('Scheda salvata.'));
  });
  filter.addEventListener('change', renderList);
  templateForm.elements.existing.addEventListener('change', event => loadTemplate(event.target.value));
  find('[data-add]').addEventListener('click', () => {
    const item = fieldRow();
    fieldList.append(item);
    item.querySelector('input').focus();
  });
  templateForm.addEventListener('submit', event => {
    event.preventDefault();
    const template = templates.find(item => item.id === templateForm.elements.existing.value);
    const part = (item, name) => item.querySelector(`[data-part="${name}"]`);
    const fields = [...fieldList.children].map(item => {
      const kind = part(item, 'kind').value;
      return { kind, label: part(item, 'label').value, required: kind !== 'heading' && part(item, 'required').checked,
        ...(kind === 'choice' && { options: part(item, 'options').value.split(';').map(option => option.trim()).filter(Boolean) }) };
    });
    send(templatesPath + (template ? '/' + template.id : ''), { method: template ? 'PUT' : 'POST',
      body: { name: templateForm.elements.name.value, active: templateForm.elements.active.checked, fields, ...(template && { version: template.version }) } }, data => {
      ({ templates } = data);
      renderTemplates();
      loadTemplate(data.id);
      say(t('Modello di scheda salvato.'));
    });
  });
  find('[data-close]').addEventListener('click', () => { if (leave()) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (!leave()) event.preventDefault(); });

  return {
    /** Apre l'elenco delle schede; con un identificativo mostra subito quella scheda. */
    open(id = null) {
      if (!patient || dialog.open) return;
      token += 1;
      sheets = [];
      templates = [];
      current = id;
      manage.open = false;
      find('[data-patient]').textContent = patient.firstName + ' ' + patient.lastName;
      renderTemplates();
      render();
      dialog.showModal();
      send(path(), undefined, data => {
        accept(data);
        current ??= sheets[0]?.id ?? null;
        render();
        loadTemplate();
        manage.open = canWrite && !templates.length;
      });
    },
    select(next) {
      patient = next;
      token += 1;
      busy = false;
      if (dialog.open) dialog.close();
    },
  };
}
