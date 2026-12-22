import { t } from './i18n.mjs';
import { today as studioToday } from './studio-zone.mjs';
import { definitionEntries, definitionLabel, definitionOptions, onDefinitions } from './definitions.mjs';

export const priorityLabels = { low: 'Bassa', normal: 'Normale', high: 'Alta' };
const surfaceNames = { M: 'Mesiale', O: 'Occlusale o incisale', D: 'Distale', B: 'Buccale', V: 'Vestibolare', L: 'Linguale', P: 'Palatale' };
const fieldNames = { tooth: 'Dente', surfaces: 'Superfici', date: 'Data', note: 'Nota', providerId: 'Operatore',
  diagnosis: 'Diagnosi', prognosis: 'Prognosi', priority: 'Priorità' };

function create(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

export const readSurfaces = input => [...new Set(input.value.toUpperCase().replace(/[^MODBLVP]/g, ''))].join('');

/** Pulsanti delle superfici accanto al campo di testo: un clic aggiunge o toglie la faccia. */
export function surfaceButtons(input) {
  const group = create('div', undefined, 'clinical-surfaces');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', t('Facce del dente'));
  const buttons = Object.entries(surfaceNames).map(([letter, name]) => {
    const button = create('button', letter);
    button.type = 'button';
    button.title = t(name);
    button.setAttribute('aria-label', letter + ' · ' + t(name));
    button.addEventListener('click', () => {
      const current = readSurfaces(input);
      const next = current.includes(letter) ? current.replace(letter, '') : current + letter;
      if (next.length > 5) return;
      input.value = next;
      refresh();
    });
    return button;
  });
  function refresh() {
    const current = readSurfaces(input);
    for (const button of buttons) button.setAttribute('aria-pressed', String(current.includes(button.textContent)));
  }
  input.addEventListener('input', refresh);
  group.append(...buttons);
  refresh();
  return { group, refresh };
}

const priorityOptions = () => Object.entries(priorityLabels).map(([value, name]) => new Option(t(name), value));

/** Menu di diagnosi, prognosi e priorità del modulo di inserimento, allineati alle Definizioni. */
export function fillDetailChoices({ diagnosis, prognosis, priority }) {
  const refresh = () => {
    for (const [select, category] of [[diagnosis, 'diagnosis'], [prognosis, 'prognosis']]) {
      const current = select.value;
      select.replaceChildren(new Option('—', ''), ...definitionOptions(category));
      if ([...select.options].some(option => option.value === current)) select.value = current;
    }
  };
  priority.replaceChildren(new Option('—', ''), ...priorityOptions());
  onDefinitions(refresh);
  refresh();
}

/** Pulsanti delle Prestazioni rapide: registrano i loro codici con i valori del modulo sui denti scelti. */
export function mountQuickButtons(container, onPick) {
  const refresh = () => {
    const entries = definitionEntries('quick-charge').filter(entry => entry.active && entry.codes?.length);
    container.hidden = !entries.length;
    container.replaceChildren(create('span', t('Prestazioni rapide'), 'clinical-meta'), ...entries.map(entry => {
      const button = create('button', t(entry.name));
      button.type = 'button';
      button.title = entry.codes.join(', ');
      button.addEventListener('click', () => onPick(entry));
      return button;
    }));
  };
  onDefinitions(refresh);
  refresh();
}

export const procedureDetails = entry => [
  entry.diagnosis && t('Diagnosi: {0}', definitionLabel('diagnosis', entry.diagnosis, entry.diagnosis)),
  entry.prognosis && t('Prognosi: {0}', definitionLabel('prognosis', entry.prognosis, entry.prognosis)),
  entry.priority && t('Priorità: {0}', t(priorityLabels[entry.priority]).toLowerCase()),
].filter(Boolean);

export const shortProcedure = entry => (entry.label ? t(entry.label) : entry.code) + (entry.tooth ? ' ' + entry.tooth : '');

/** Collegamenti con altre prestazioni: più visite (in corso o concluse) e spese di laboratorio. */
export const procedureLinks = entry => [
  entry.visitGroup && t(entry.visitGroup.inProcess ? 'In corso, più visite con {0}' : 'Più visite con {0}', entry.visitGroup.others.map(shortProcedure).join(', ')),
  entry.labFeeOf && t('Spesa di laboratorio di {0}', shortProcedure(entry.labFeeOf)),
  entry.labFees && t('Spese di laboratorio: {0}', entry.labFees.map(shortProcedure).join(', ')),
].filter(Boolean);

/** Quale delle prestazioni scelte è la principale: le altre diventano le sue spese di laboratorio. */
export function openLabFeeDialog({ container, entries, save }) {
  const dialog = create('dialog', undefined, 'clinical-procedure-editor');
  const form = create('form', undefined, 'clinical-fields');
  const title = create('h2', t('Collega spesa di laboratorio'));
  title.id = 'clinical-lab-fee-title';
  dialog.setAttribute('aria-labelledby', title.id);
  const label = create('label', t('Prestazione principale'));
  const select = create('select');
  select.append(...entries.map(entry => new Option(shortProcedure(entry), entry.id)));
  select.value = (entries.find(entry => entry.labFees) ?? entries[0]).id;
  label.append(select);
  const hint = create('p', undefined, 'clinical-meta');
  const refresh = () => { hint.textContent = t('Spese di laboratorio: {0}', entries.filter(entry => entry.id !== select.value).map(shortProcedure).join(', ')); };
  select.addEventListener('change', refresh);
  refresh();
  const feedback = create('p', undefined, 'feedback');
  feedback.setAttribute('role', 'status');
  feedback.hidden = true;
  const actions = create('div', undefined, 'dialog-actions');
  const close = create('button', t('Chiudi'));
  close.type = 'button';
  close.addEventListener('click', () => dialog.close());
  const submit = create('button', t('Collega'), 'primary');
  submit.type = 'submit';
  actions.append(close, submit);
  form.append(label, hint, feedback, actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    save({ form, parentId: select.value, ids: entries.map(entry => entry.id).filter(id => id !== select.value), close: () => dialog.close() });
  });
  dialog.append(title, form);
  dialog.addEventListener('close', () => dialog.remove());
  container.append(dialog);
  dialog.showModal();
  return dialog;
}

/** Inserita in Cartella e non addebitata: si modificano tutti i campi e lo stato. */
export const fullyEditable = entry => !entry.voidedAt && Boolean(entry.pendingCharge || (entry.voidable && entry.status));

function valueText(field, value, providers) {
  if (!value) return '—';
  if (field === 'providerId') return providers.find(item => item.id === value)?.name ?? value;
  if (field === 'priority') return t(priorityLabels[value] ?? value);
  if (field === 'diagnosis' || field === 'prognosis') return definitionLabel(field, value, value);
  return value;
}

/** Storico delle modifiche di una prestazione: campo, valore precedente e nuovo, autore e data. */
export function revisionList(entry, providers, formatTimestamp) {
  const details = create('details', undefined, 'clinical-revisions');
  const list = create('ul');
  for (const revision of [...entry.revisions].reverse()) {
    list.append(create('li', formatTimestamp(revision.recordedAt) + ' · ' + revision.actor + ' · ' + Object.entries(revision.changes)
      .map(([field, [from, to]]) => t(fieldNames[field]) + ': ' + valueText(field, from, providers) + ' → ' + valueText(field, to, providers)).join(' · ')));
  }
  details.append(create('summary', t('Modifiche ({0})', entry.revisions.length)), list);
  return details;
}

/**
 * Editor di una prestazione o di più prestazioni insieme. Con più prestazioni i campi partono da «Non cambiare»
 * e si salvano solo quelli scelti; dente e superfici si cambiano una prestazione alla volta.
 */
export function openProcedureEditor({ container, entries, teeth, providers, save }) {
  const single = entries.length === 1 ? entries[0] : null;
  const full = entries.every(fullyEditable);
  const dialog = create('dialog', undefined, 'clinical-procedure-editor');
  const form = create('form', undefined, 'clinical-fields');
  const title = create('h2', single ? t('Modifica prestazione') : t('Modifica {0} prestazioni', entries.length));
  title.id = 'clinical-procedure-editor-title';
  dialog.setAttribute('aria-labelledby', title.id);
  const fields = {};
  const keep = '__keep';
  function field(name, control, initial, enabled = true) {
    const label = create('label', t(fieldNames[name]));
    control.name = name;
    control.disabled = !enabled;
    label.append(control);
    form.append(label);
    fields[name] = { control, initial };
    return control;
  }
  function choice(name, options, enabled) {
    const select = create('select');
    select.append(...(single ? [] : [new Option(t('Non cambiare'), keep)]), new Option('—', ''), ...options);
    select.value = single ? single[name] ?? '' : keep;
    return field(name, select, select.value, enabled);
  }
  if (single) {
    const tooth = create('select');
    tooth.append(new Option(t('Nessun dente'), ''), ...teeth.map(number => new Option(number, number)));
    tooth.value = single.tooth;
    field('tooth', tooth, single.tooth, full && !single.planId);
    const surfaces = create('input');
    surfaces.maxLength = 5;
    surfaces.value = single.surfaces ?? '';
    field('surfaces', surfaces, surfaces.value, full && !single.planId);
    if (!surfaces.disabled) form.append(surfaceButtons(surfaces).group);
  }
  const date = create('input');
  date.type = 'date';
  date.min = '2000-01-01';
  date.max = studioToday();
  date.value = single?.date ?? '';
  date.required = Boolean(single);
  field('date', date, date.value, full);
  choice('providerId', providers.map(item => new Option(item.name, item.id))
    .concat(single?.providerId && !providers.some(item => item.id === single.providerId)
      ? [new Option(single.providerName ?? single.providerId, single.providerId)] : []), full);
  choice('diagnosis', definitionOptions('diagnosis', single?.diagnosis));
  choice('prognosis', definitionOptions('prognosis', single?.prognosis));
  choice('priority', priorityOptions());
  const note = create('textarea');
  note.rows = 3;
  note.maxLength = 1000;
  note.value = single?.note ?? '';
  if (!single) note.placeholder = t('Vuota: le note non cambiano');
  field('note', note, note.value);
  if (!full) form.append(create('p', t('Di una prestazione addebitata, importata o registrata da una visita si modificano solo nota, diagnosi, prognosi e priorità.'), 'clinical-meta'));
  else if (single?.planId) form.append(create('p', t('La prestazione è collegata a un piano di cura: dente e superfici si cambiano nella voce del piano.'), 'clinical-meta'));
  const feedback = create('p', undefined, 'feedback');
  feedback.setAttribute('role', 'status');
  feedback.hidden = true;
  const actions = create('div', undefined, 'dialog-actions');
  const close = create('button', t('Chiudi'));
  close.type = 'button';
  close.addEventListener('click', () => dialog.close());
  const submit = create('button', t('Salva modifiche'), 'primary');
  submit.type = 'submit';
  actions.append(close, submit);
  form.append(feedback, actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    const changes = {};
    for (const [name, { control, initial }] of Object.entries(fields)) {
      const value = name === 'surfaces' ? readSurfaces(control) : control.value;
      if (!control.disabled && value !== initial) changes[name] = value;
    }
    if (!Object.keys(changes).length) {
      feedback.textContent = t('Nessuna modifica da salvare.');
      feedback.classList.remove('error');
      feedback.hidden = false;
      return;
    }
    save({ form, changes, close: () => dialog.close() });
  });
  dialog.append(title, form);
  dialog.addEventListener('close', () => dialog.remove());
  container.append(dialog);
  dialog.showModal();
  return dialog;
}
