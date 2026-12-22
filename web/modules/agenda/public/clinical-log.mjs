import { t, locale, translateMarkup } from './i18n.mjs';
import { today, zonedFormat, localDate } from './studio-zone.mjs';
import { definitionLabel } from './definitions.mjs';
import { laboratoryStatusLabel } from './clinical-laboratory.mjs';
import { procedureDetails, procedureLinks, shortProcedure } from './clinical-procedures.mjs';
import { defaultLogSettings, filterLog, logFlags, logPeriods, logStatuses, logTypes, periodRange } from './clinical-log-filter.mjs';

const viewsPath = '/api/clinical/chart-views';
const typeLabels = { procedure: 'Prestazioni', note: 'Note', appointment: 'Visite', contact: 'Comunicazioni', message: 'E-mail e SMS',
  task: 'Attività', laboratory: 'Laboratorio', prescription: 'Ricette', sheet: 'Schede di visita' };
const entryLabels = { procedure: 'Prestazione', note: 'Nota', appointment: 'Visita', contact: 'Comunicazione', message: 'Messaggio',
  task: 'Attività', laboratory: 'Laboratorio', prescription: 'Ricetta', sheet: 'Scheda di visita' };
const statusLabels = { planned: 'Da eseguire', done: 'Eseguite', existing: 'Esistenti', 'existing-other': 'Eseguite altrove',
  referred: 'Riferite', condition: 'Condizioni' };
const periodLabels = { all: 'Tutte le date', today: 'Oggi', yesterday: 'Ieri', 'this-year': 'Quest’anno', 'last-year': 'Anno scorso' };
const flagLabels = { procedureNotes: 'Note delle prestazioni', voided: 'Annullate', selectedTeeth: 'Solo denti selezionati',
  automated: 'Comunicazioni automatiche', household: 'Comunicazioni del nucleo' };
const channels = { phone: 'Telefono', sms: 'SMS', email: 'E-mail', 'in-person': 'Di persona', other: 'Altro' };
const outcomes = { reached: 'Raggiunto', 'no-response': 'Nessuna risposta', 'message-left': 'Messaggio lasciato', other: 'Altro', simulated: 'Simulato' };
const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const day = value => dayFormat.format(new Date(value + 'T00:00:00Z'));
const pageSize = 200;

function create(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

const due = entry => entry.dueDate ? t('Scadenza {0}', day(entry.dueDate)) : '';
const joined = (...parts) => parts.filter(Boolean).join(' · ');

// Una riga uguale per tutti i tipi: data, tipo, dente, descrizione, stato, persona e nota.
function describe(entry, procedureStatuses) {
  const common = { ...entry, typeLabel: t(entryLabels[entry.type]), date: entry.date ?? localDate(Math.floor(Date.parse(entry.at) / 60_000)) };
  switch (entry.type) {
    case 'appointment': return { ...common, title: entry.title ?? t('Visita'),
      statusLabel: t(entry.status === 'completed' ? 'Completato' : entry.status === 'broken'
        ? { missed: 'Mancato', cancelled: 'Disdetto' }[entry.brokenKind] ?? 'Annullato' : 'Programmato') };
    case 'contact': return { ...common, title: t(channels[entry.channel] ?? entry.channel), statusLabel: t(outcomes[entry.outcome] ?? entry.outcome),
      person: entry.otherPatient };
    case 'message': return { ...common, title: t(channels[entry.channel] ?? entry.channel),
      statusLabel: joined(t(entry.direction === 'in' ? 'Ricevuto' : 'Inviato'), entry.automated && t('Automatica')), person: entry.otherPatient };
    case 'task': return { ...common, title: joined(entry.title, due(entry)), statusLabel: t(entry.status === 'done' ? 'Completata' : 'Aperta') };
    case 'laboratory': return { ...common, title: joined(entry.title, due(entry)), statusLabel: laboratoryStatusLabel(entry.status) };
    case 'prescription': return { ...common, title: joined(entry.title, entry.sig), voided: Boolean(entry.voidedAt),
      statusLabel: entry.voidedAt ? t('Annullata') : '', note: joined(entry.note, entry.voidReason) };
    case 'sheet': return { ...common, voided: Boolean(entry.voidedAt), note: entry.voidReason,
      statusLabel: entry.voidedAt ? t('Annullata') : entry.signedAt ? t('Firmata') : t('Da firmare') };
    case 'note': return { ...common, note: entry.text, title: joined(definitionLabel('clinical-note-type', entry.typeId) || (entry.procedures ? '' : t('Nota clinica')), entry.procedures && t('Nota di gruppo'),
      entry.procedures?.map(shortProcedure).join(', ')),
      person: entry.author, statusLabel: entry.validatedAt ? t('Validata') : '' };
    default: {
      const status = entry.status ?? 'done';
      return { ...common, status, title: joined((entry.label ? t(entry.label) : entry.code) + (entry.quantity ? ' × ' + entry.quantity : '')
        + (entry.surfaces ? ' ' + entry.surfaces : ''), ...procedureDetails(entry), ...procedureLinks(entry)),
      statusLabel: joined(t(procedureStatuses[status]), status === 'done' && entry.visitGroup?.inProcess && t('In corso'), entry.voidedAt && t('Annullata')),
      voided: Boolean(entry.voidedAt), person: entry.providerName, note: joined(entry.note, entry.voidReason) };
    }
  }
}

/** Registro unico della Cartella: tutte le voci del paziente con filtri combinabili, ricerca e viste salvate. */
export function mountClinicalLog({ request, container, canWrite, procedureStatuses, readTeeth, onEdit, onSheet }) {
  const boxes = (name, values, labels) => values.map(value =>
    `<label><input type="checkbox" name="${name}" value="${value}"> <span>${labels[value]}</span></label>`).join('');
  container.innerHTML = translateMarkup(`
    <div class="clinical-card-head">
      <h3 id="clinical-log-title">Registro unico</h3>
      <div class="clinical-log-view">
        <label>Vista <select name="view"></select></label>
        <button type="button" data-refresh>Aggiorna registro</button>
      </div>
    </div>
    <div class="clinical-log-main">
      <label>Cerca nel registro <input name="search" type="search" maxlength="100"></label>
      <label>Periodo <select name="period">${logPeriods.map(value => `<option value="${value}">${periodLabels[value]}</option>`).join('')}
        <option value="custom">Intervallo…</option></select></label>
      <label data-custom hidden>Dal <input name="from" type="date"></label>
      <label data-custom hidden>Al <input name="to" type="date"></label>
    </div>
    <details class="clinical-log-filters">
      <summary>Filtri e viste</summary>
      <fieldset><legend>Tipi di voce</legend>${boxes('types', logTypes, typeLabels)}</fieldset>
      <fieldset><legend>Stato delle prestazioni</legend>${boxes('statuses', logStatuses, statusLabels)}</fieldset>
      <fieldset><legend>Altre opzioni</legend>${logFlags.map(flag =>
        `<label><input type="checkbox" name="${flag}"> <span>${flagLabels[flag]}</span></label>`).join('')}</fieldset>
      <form class="clinical-log-save" data-write>
        <label>Nome della vista <input name="name" maxlength="50" required></label>
        <button type="submit">Salva come nuova vista</button>
        <button type="button" data-update>Aggiorna vista</button>
        <button type="button" data-up>Sposta prima</button>
        <button type="button" data-remove>Elimina vista</button>
      </form>
    </details>
    <p class="feedback" role="status" hidden></p>
    <p class="clinical-meta" data-count aria-live="polite"></p>
    <div class="clinical-log-scroll" role="region" aria-labelledby="clinical-log-title" tabindex="0">
      <table class="clinical-log-table">
        <thead><tr><th scope="col">Data</th><th scope="col">Tipo</th><th scope="col">Dente</th><th scope="col">Descrizione</th>
          <th scope="col">Stato</th><th scope="col">Persona</th><th scope="col"><span class="visually-hidden">Azioni</span></th></tr></thead>
        <tbody></tbody>
      </table>
    </div>
    <button type="button" data-more hidden>Mostra altre voci</button>`);
  const find = selector => container.querySelector(selector);
  const viewSelect = find('[name="view"]');
  const period = find('[name="period"]');
  const search = find('[name="search"]');
  const saveForm = find('form');
  const feedback = find('.feedback');
  const more = find('[data-more]');
  let patient = null;
  let chart = null;
  let others = [];
  let allowed = [...logTypes];
  let views = null;
  let generation = 0;
  let shown = pageSize;
  let busy = false;
  saveForm.hidden = !canWrite;

  function notice(text = '', error = false) {
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
    feedback.hidden = !text;
  }

  const checked = name => [...container.querySelectorAll(`input[name="${name}"]:checked`)].map(input => input.value);
  const readSettings = () => ({ types: checked('types'), statuses: checked('statuses'), period: period.value,
    ...Object.fromEntries(logFlags.map(flag => [flag, find(`[name="${flag}"]`).checked])) });

  function applySettings(settings) {
    for (const name of ['types', 'statuses']) {
      for (const input of container.querySelectorAll(`input[name="${name}"]`)) input.checked = settings[name].includes(input.value);
    }
    for (const flag of logFlags) find(`[name="${flag}"]`).checked = settings[flag];
    period.value = settings.period;
    showCustom();
  }

  function showCustom() {
    for (const label of container.querySelectorAll('[data-custom]')) label.hidden = period.value !== 'custom';
  }

  function render() {
    if (!chart) return;
    const settings = readSettings();
    const range = period.value === 'custom' ? { from: find('[name="from"]').value, to: find('[name="to"]').value } : periodRange(period.value, today());
    const entries = [...chart.procedures.map(entry => ({ ...entry, type: 'procedure' })),
      ...chart.notes.map(entry => ({ ...entry, type: 'note', ...(entry.serviceDate ? { date: entry.serviceDate } : { at: entry.createdAt }) })), ...others].map(entry => describe(entry, procedureStatuses));
    const rows = filterLog(entries, settings, { ...range, teeth: readTeeth(), search: search.value });
    const time = zonedFormat(locale, { timeStyle: 'short' });
    find('tbody').replaceChildren(...rows.slice(0, shown).map(entry => {
      const row = create('tr');
      row.dataset.type = entry.type;
      if (entry.voided) row.className = 'clinical-log-voided';
      const description = create('td');
      description.append(create('span', entry.title));
      if (entry.note && (entry.type !== 'procedure' || settings.procedureNotes)) description.append(create('p', entry.note, 'clinical-detail'));
      const actions = create('td');
      if (entry.type === 'sheet' || (entry.type === 'procedure' && canWrite && !entry.voided)) {
        const edit = create('button', t('Apri'));
        edit.type = 'button';
        edit.setAttribute('aria-label', t('Apri {0}', entry.title + (entry.tooth ? ' ' + entry.tooth : '')));
        edit.addEventListener('click', () => entry.type === 'sheet' ? onSheet(entry.id) : onEdit(entry.id));
        actions.append(edit);
      }
      row.append(create('td', day(entry.date) + (entry.at ? ' ' + time.format(new Date(entry.at)) : '')), create('td', entry.typeLabel),
        create('td', entry.tooth ?? ''), description, create('td', entry.statusLabel ?? ''), create('td', entry.person ?? ''), actions);
      return row;
    }));
    find('[data-count]').textContent = settings.selectedTeeth && !readTeeth().size
      ? t('Seleziona uno o più denti nell’odontogramma per vedere le loro prestazioni.') + ' ' + t('Voci: {0} di {1}', rows.length, entries.length)
      : t('Voci: {0} di {1}', rows.length, entries.length);
    more.hidden = rows.length <= shown;
  }

  function renderViews(selected = viewSelect.value) {
    viewSelect.replaceChildren(new Option(t('Tutte le voci'), ''), ...views.map(view => new Option(view.name, view.id)));
    viewSelect.value = views.some(view => view.id === selected) ? selected : '';
    updateButtons();
  }

  function updateButtons() {
    for (const button of saveForm.querySelectorAll('button')) button.disabled = busy;
    for (const name of ['update', 'up', 'remove']) saveForm.querySelector(`[data-${name}]`).disabled ||= !viewSelect.value;
    saveForm.querySelector('[data-up]').disabled ||= views?.[0]?.id === viewSelect.value;
  }

  function applyView() {
    const view = views.find(item => item.id === viewSelect.value);
    saveForm.elements.name.value = view?.name ?? '';
    applySettings(view?.settings ?? defaultLogSettings());
    updateButtons();
    refilter();
  }

  // Le voci degli altri membri del nucleo si leggono solo quando servono.
  async function load() {
    if (!patient) return;
    const token = ++generation;
    const household = find('[name="household"]').checked;
    try {
      if (!views) {
        ({ views } = await request(viewsPath));
        renderViews(views[0]?.id ?? '');
        if (views.length) {
          const [first] = views;
          saveForm.elements.name.value = first.name;
          applySettings(first.settings);
        }
        if (token !== generation) return;
        if (find('[name="household"]').checked !== household) return void await load();
      }
      const data = await request('/api/patients/' + encodeURIComponent(patient.id) + '/clinical/timeline' + (household ? '?household=1' : ''));
      if (token !== generation) return;
      others = data.entries;
      allowed = data.types;
      for (const input of container.querySelectorAll('input[name="types"]')) input.closest('label').hidden = !allowed.includes(input.value);
      render();
    } catch (error) {
      if (token === generation) notice(error.message, true);
    }
  }

  async function saveView(suffix, method, body, message, select) {
    if (busy) return;
    busy = true;
    updateButtons();
    notice();
    try {
      const data = await request(viewsPath + suffix, { method, ...(body && { body }) });
      views = data.views;
      renderViews(select ?? data.id);
      if (method === 'DELETE') applyView();
      notice(message);
    } catch (error) {
      notice(error.message, true);
      if (error.status === 409 || error.status === 404) {
        ({ views } = await request(viewsPath).catch(() => ({ views })));
        renderViews();
      }
    } finally {
      busy = false;
      updateButtons();
    }
  }

  // Un intervallo libero vale per la consultazione: una vista conserva solo i periodi relativi.
  function viewBody() {
    const settings = readSettings();
    if (settings.period === 'custom') {
      notice(t('Una vista non conserva un intervallo di date: scegli un altro periodo.'), true);
      return null;
    }
    return { name: saveForm.elements.name.value, settings };
  }

  function refilter() {
    shown = pageSize;
    render();
  }

  saveForm.addEventListener('submit', event => {
    event.preventDefault();
    const body = viewBody();
    if (body) saveView('', 'POST', body, t('Vista salvata.'));
  });
  saveForm.addEventListener('click', event => {
    const { update, up, remove } = event.target.dataset ?? {};
    const view = views?.find(item => item.id === viewSelect.value);
    if (!view) return;
    if (update !== undefined) {
      const body = saveForm.reportValidity() && viewBody();
      if (body) saveView('/' + view.id, 'PATCH', { ...body, version: view.version }, t('Vista aggiornata.'));
    } else if (up !== undefined) saveView('/' + view.id, 'PATCH', { action: 'move-up' }, t('Vista spostata.'));
    else if (remove !== undefined && window.confirm(t('Eliminare la vista {0} per tutto lo studio?', view.name))) {
      saveView('/' + view.id, 'DELETE', undefined, t('Vista eliminata.'), '');
    }
  });
  viewSelect.addEventListener('change', () => {
    notice();
    const before = find('[name="household"]').checked;
    applyView();
    if (find('[name="household"]').checked !== before) load();
  });
  container.addEventListener('input', event => {
    if (event.target === viewSelect || saveForm.contains(event.target)) return;
    if (event.target === period) showCustom();
    refilter();
    if (event.target.name === 'household') load();
  });
  more.addEventListener('click', () => {
    shown += pageSize;
    render();
  });
  find('[data-refresh]').addEventListener('click', load);
  applySettings(defaultLogSettings());
  updateButtons();

  return {
    /** Nuovo paziente: si svuota subito il registro del precedente. */
    select(next) {
      patient = next;
      chart = null;
      others = [];
      generation += 1;
      shown = pageSize;
      search.value = '';
      find('tbody').replaceChildren();
      find('[data-count]').textContent = '';
      more.hidden = true;
      notice();
    },
    update(next) {
      const first = !chart;
      chart = next;
      render();
      if (first) load();
    },
    reload: load,
    render,
  };
}
