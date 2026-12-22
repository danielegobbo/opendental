import { definitionEntries } from './definitions.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { addDays, today as studioToday, zonedFormat } from './studio-zone.mjs';
import { mountTaskDetail } from './task-detail.mjs';
import { listTree, mountTaskFields, personLabel, priorityChip, repeatLabel } from './task-fields.mjs';

// Elenco attività dello studio: viste, elenchi, ricerca e creazione. Dall'Agenda anche le attività di una visita (C06)
// e l'invio di una nuova attività (E19).
const calendarDay = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const longDay = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' });
const utc = date => new Date(date + 'T00:00:00Z');

export function taskLabel(task, today = studioToday()) {
  const due = task.dueDate ? calendarDay.format(utc(task.dueDate)) : null;
  return [
    task.title,
    task.patientName,
    Number.isSafeInteger(task.appointmentStart)
      && t('Visita del {0}', zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(task.appointmentStart * 60_000)),
    task.documentId && t('Allegato collegato'),
    due && (task.status === 'open' && task.dueDate < today ? t('Scaduta il {0}', due) : t('Scadenza {0}', due)),
    repeatLabel(task.repeat),
    task.assignee && t('Assegnata a {0}', task.assignee),
    task.listName,
    task.status === 'done' ? t('Fatta da {0}', task.doneBy) : t('Creata da {0}', task.createdBy),
    task.noteCount && t('Note: {0}', task.noteCount),
    task.fileCount && t('Allegati: {0}', task.fileCount),
  ].filter(Boolean).join(' · ');
}

// Primo e ultimo giorno della vista a calendario che contiene la data.
export function taskPeriod(view, date) {
  if (view === 'week') {
    const monday = addDays(date, -((utc(date).getUTCDay() + 6) % 7));
    return { from: monday, to: addDays(monday, 6) };
  }
  if (view === 'month') {
    const [year, month] = date.split('-').map(Number);
    return { from: date.slice(0, 8) + '01', to: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10) };
  }
  return { from: date, to: date };
}

export function mountAgendaTasks({ container, detailContainer, request, can, getPatient = () => null, onCounts, onOpenDay = () => {}, onOpenPatient = () => {} }) {
  container.innerHTML = translateMarkup(`
    <dialog aria-labelledby="tasks-title" class="agenda-tasks">
      <h2 id="tasks-title"></h2>
      <p class="muted" data-scope></p>
      <details class="agenda-tasks__create" data-new>
        <summary>Nuova attività</summary>
        <form class="fields" data-create><div class="fields" data-fields></div><div><button type="submit" class="primary">Aggiungi attività</button></div></form>
      </details>
      <div class="agenda-tasks__body">
        <section class="agenda-tasks__lists" aria-label="Elenchi" data-lists>
          <h3>Elenchi</h3>
          <div data-tree></div>
          <label class="task-check" data-follow hidden><input type="checkbox"> Avvisami delle attività di questo elenco</label>
          <form data-list-form>
            <label>Nome dell’elenco <input name="name" maxlength="60" required></label>
            <div class="task-actions"><button type="submit" value="create"></button><button type="submit" value="rename">Rinomina</button><button type="button" data-archive></button><button type="button" data-remove>Elimina elenco</button></div>
          </form>
        </section>
        <section class="agenda-tasks__main" aria-label="Attività trovate">
          <form class="agenda-tasks__filters" data-filter>
            <label data-view>Vista
              <select name="view">
                <option value="all">Tutte le attività</option>
                <option value="fresh">Nuove per me</option>
                <option value="mine">Assegnate a me</option>
                <option value="created">Aperte da me</option>
                <option value="patient">Del paziente selezionato</option>
                <option value="day">Giorno</option>
                <option value="week">Settimana</option>
                <option value="month">Mese</option>
              </select>
            </label>
            <label>Mostra
              <select name="status">
                <option value="open">Da fare</option>
                <option value="done">Fatte</option>
                <option value="all">Tutte</option>
              </select>
            </label>
            <label>Cerca nel testo, nelle note o nel paziente <input name="q" type="search" maxlength="120"></label>
            <button type="submit">Cerca</button>
            <details data-more>
              <summary>Altri filtri</summary>
              <div class="task-grid">
                <label>Persona <select name="assigneeId"></select></label>
                <label>Priorità <select name="priorityId"></select></label>
                <label>Dal <input name="from" type="date" min="2000-01-01" max="2099-12-31"></label>
                <label>Al <input name="to" type="date" min="2000-01-01" max="2099-12-31"></label>
              </div>
            </details>
          </form>
          <div class="agenda-tasks__period" data-period hidden>
            <button type="button" data-step="-1" aria-label="Periodo precedente">‹</button>
            <strong></strong>
            <button type="button" data-step="1" aria-label="Periodo successivo">›</button>
            <button type="button" data-step="0">Oggi</button>
          </div>
          <ul class="agenda-tasks__list"></ul>
          <p class="muted" data-limit hidden>Sono mostrate le prime 200 attività: restringi la ricerca.</p>
        </section>
      </div>
      <p class="feedback" role="status" hidden></p>
      <div class="dialog-actions"><button type="button" data-close>Chiudi</button></div>
    </dialog>
  `);
  const dialog = container.querySelector('dialog');
  const $ = selector => container.querySelector(selector);
  const feedback = $('.feedback');
  const form = $('[data-create]');
  const filters = $('[data-filter]').elements;
  const listForm = $('[data-list-form]');
  const list = $('.agenda-tasks__list');
  const fields = mountTaskFields(form, { request, can });
  let setup = { me: '', people: [], lists: [] };
  let scope = null;
  let listId = null;
  let day = null;
  let generation = 0;

  const loadOptions = async () => { setup = await request('/api/tasks/options'); return setup; };
  const detail = mountTaskDetail({ container: detailContainer, request, can, options: loadOptions, onOpenDay, onOpenPatient,
    onChanged(text = '', { close = false } = {}) {
      if (close) return dialog.close();
      if (text) message(text);
      return refresh();
    } });
  const link = () => scope?.appointmentId ? { appointmentId: scope.appointmentId } : scope?.documentId ? { documentId: scope.documentId } : {};

  function message(text = '', error = false) {
    feedback.hidden = !text;
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
  }
  function button(label, action, accessibleName) {
    const node = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
    if (accessibleName) node.setAttribute('aria-label', accessibleName);
    node.addEventListener('click', action);
    return node;
  }

  // ---- Elenchi ------------------------------------------------------------------------------------------------------

  function paintLists() {
    const tree = listTree(setup.lists);
    if (listId && !tree.some(item => item.id === listId)) listId = null;
    const row = (id, label, depth) => {
      const node = button(label, () => { listId = id; paintLists(); load(); });
      node.className = 'agenda-tasks__node depth-' + depth;
      node.setAttribute('aria-pressed', String(id === listId));
      return node;
    };
    $('[data-tree]').replaceChildren(row(null, t('Tutti gli elenchi'), 1), ...tree.map(item =>
      row(item.id, [item.name + (item.open ? ' (' + item.open + ')' : ''), item.subscribed && t('seguito'), item.archived && t('archiviato')].filter(Boolean).join(' · '), item.depth)));
    const selected = tree.find(item => item.id === listId);
    $('[data-follow]').hidden = !selected;
    $('[data-follow] input').checked = selected?.subscribed ?? false;
    listForm.hidden = !can('tasks:manage');
    listForm.elements.name.value = selected?.name ?? '';
    listForm.querySelector('[value="create"]').textContent = t(selected ? 'Nuovo sottoelenco' : 'Nuovo elenco');
    listForm.querySelector('[value="rename"]').hidden = $('[data-archive]').hidden = $('[data-remove]').hidden = !selected;
    $('[data-archive]').textContent = t(selected?.archived ? 'Riapri elenco' : 'Archivia elenco');
  }
  const selectedList = () => setup.lists.find(item => item.id === listId);
  async function changeList(path, method, body, done) {
    message();
    try {
      ({ lists: setup.lists } = await request('/api/tasks/lists' + path, { method, ...(body && { body }) }));
      paintLists();
      fields.options(setup);
      message(t(done));
      await load();
    } catch (error) {
      message(error.message, true);
      paintLists();
    }
  }
  listForm.addEventListener('submit', event => {
    event.preventDefault();
    const name = listForm.elements.name.value;
    const selected = selectedList();
    if (event.submitter?.value === 'rename' && selected) changeList('/' + selected.id, 'PATCH', { version: selected.version, name }, 'Elenco aggiornato.');
    else changeList('', 'POST', { name, parentId: listId }, 'Elenco creato.');
  });
  $('[data-archive]').addEventListener('click', () => {
    const { id, version, archived } = selectedList();
    changeList('/' + id, 'PATCH', { version, archived: !archived }, archived ? 'Elenco riaperto.' : 'Elenco archiviato.');
  });
  $('[data-remove]').addEventListener('click', () => {
    const { id, version, name } = selectedList();
    if (window.confirm(t('Eliminare l’elenco «{0}»?', name))) changeList('/' + id + '?version=' + version, 'DELETE', undefined, 'Elenco eliminato.');
  });
  $('[data-follow] input').addEventListener('change', event =>
    changeList('/' + listId + '/subscription', 'PUT', { subscribed: event.target.checked }, event.target.checked ? 'Riceverai gli avvisi di questo elenco.' : 'Non riceverai più gli avvisi di questo elenco.'));

  // ---- Attività -----------------------------------------------------------------------------------------------------

  function row(task) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = taskLabel(task);
    if (task.unread) {
      const badge = Object.assign(document.createElement('strong'), { className: 'task-chip is-new', textContent: t('Nuova') });
      item.classList.add('is-new');
      item.append(badge);
    }
    const chip = priorityChip(task.priorityId);
    if (chip) item.append(chip);
    item.append(label);
    if (task.description) {
      const description = document.createElement('p');
      description.className = 'muted';
      description.textContent = task.description;
      item.append(description);
    }
    if (task.status === 'open' && task.dueDate && task.dueDate < studioToday()) item.classList.add('agenda-tasks__late');
    if (!task.description) item.append(document.createElement('br'));
    item.append(button(t('Apri'), () => openTask(task.id), t('Apri attività: {0}', task.title)));
    if (can('tasks:write')) {
      const label = t(task.status === 'open' ? 'Segna come fatta' : 'Riapri');
      item.append(button(label, () => change(task, task.status === 'open' ? 'done' : 'open'), label + ': ' + task.title));
    }
    if (Number.isSafeInteger(task.appointmentStart) && !scope?.appointmentId && can('agenda:read')) {
      item.append(button(t('Apri il giorno'), () => {
        dialog.close();
        onOpenDay(task.appointmentStart);
      }));
    }
    return item;
  }

  function render(tasks) {
    const dated = ['day', 'week', 'month'].includes(filters.view.value);
    let heading = null;
    list.replaceChildren(...tasks.flatMap(task => {
      if (!dated || task.dueDate === heading) return [row(task)];
      heading = task.dueDate;
      return [Object.assign(document.createElement('li'), { className: 'agenda-tasks__day', textContent: longDay.format(utc(heading)) }), row(task)];
    }), ...tasks.length ? [] : [Object.assign(document.createElement('li'), { textContent: t('Nessuna attività.') })]);
    $('[data-limit]').hidden = tasks.length < 200;
  }

  // Filtri della richiesta: nelle attività di una visita o di un allegato resta solo lo stato.
  function query() {
    const base = { status: filters.status.value, ...link() };
    if (scope) return base;
    const view = filters.view.value;
    const chosen = { q: filters.q.value.trim(), assigneeId: filters.assigneeId.value, priorityId: filters.priorityId.value, from: filters.from.value, to: filters.to.value, listId };
    if (['fresh', 'mine', 'created'].includes(view)) chosen[view] = '1';
    if (view === 'patient') chosen.patientId = getPatient()?.id;
    if (['day', 'week', 'month'].includes(view)) Object.assign(chosen, taskPeriod(view, day));
    return { ...base, ...Object.fromEntries(Object.entries(chosen).filter(([, value]) => value)) };
  }

  function paintPeriod() {
    const view = filters.view.value;
    const dated = ['day', 'week', 'month'].includes(view);
    $('[data-period]').hidden = !dated || Boolean(scope);
    filters.from.disabled = filters.to.disabled = dated;
    filters.status.disabled = view === 'fresh';
    if (!dated) return;
    const { from, to } = taskPeriod(view, day);
    $('[data-period] strong').textContent = view === 'day' ? longDay.format(utc(from)) : calendarDay.format(utc(from)) + ' – ' + calendarDay.format(utc(to));
  }

  async function load() {
    const token = ++generation;
    paintPeriod();
    if (!scope && filters.view.value === 'patient' && !getPatient()) {
      render([]);
      return message(t('Seleziona prima un paziente.'), true);
    }
    try {
      const data = await request('/api/tasks?' + new URLSearchParams(query()));
      if (token !== generation) return;
      render(data.tasks);
      onCounts(data.counts);
    } catch (error) {
      if (token === generation) message(error.message, true);
    }
  }

  async function change(task, next) {
    message();
    try {
      const { task: saved } = await request('/api/tasks/' + encodeURIComponent(task.id), { method: 'PATCH', body: { version: task.version, status: next } });
      message(t(next === 'done' ? 'Attività completata.' : 'Attività riaperta.')
        + (saved.nextDueDate ? ' ' + t('Prossimo promemoria: {0}.', calendarDay.format(utc(saved.nextDueDate))) : ''));
    } catch (error) {
      message(error.message, true);
    }
    await refresh();
  }

  // Dopo un cambiamento: avvisi e pulsante; con la finestra aperta, anche elenchi e attività.
  async function refresh() {
    onCounts();
    if (!dialog.open) return;
    await loadOptions().then(paintLists, () => {});
    await load();
  }
  const openTask = id => detail.open(id).catch(error => message(error.message, true));
  const blank = () => fields.fill({ dueDate: studioToday(), listId, patientName: scope?.patientName }, setup, { linked: Boolean(scope) });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    message();
    try {
      const { patientId, appointmentId, ...body } = fields.values();
      await request('/api/tasks', { method: 'POST', body: { ...body, ...(scope ? link() : { patientId, appointmentId }) } });
      blank();
      // Dall'elenco generale il modulo si richiude, così si vede l'attività aggiunta.
      $('[data-new]').open = Boolean(scope);
      message(t('Attività aggiunta.'));
      filters.status.value = 'open';
      await refresh();
    } catch (error) {
      message(error.message, true);
    }
  });
  $('[data-filter]').addEventListener('submit', event => {
    event.preventDefault();
    message();
    load();
  });
  for (const name of ['view', 'status', 'assigneeId', 'priorityId', 'from', 'to']) filters[name].addEventListener('change', () => { message(); load(); });
  for (const step of container.querySelectorAll('[data-step]')) step.addEventListener('click', () => {
    const { from, to } = taskPeriod(filters.view.value, day);
    const next = { '-1': addDays(from, -1), 1: addDays(to, 1), 0: studioToday() }[step.dataset.step];
    if (next >= '2000-01-01' && next <= '2099-12-31') day = next;
    load();
  });
  $('[data-close]').addEventListener('click', () => dialog.close());

  // scope: null per tutte le attività; { appointmentId, patientName, title } per quelle di una visita, { documentId, … } per quelle di un allegato.
  async function open(nextScope = null, { create = false } = {}) {
    scope = nextScope;
    listId = null;
    day = studioToday();
    $('h2').textContent = scope ? t('Attività di {0}', scope.patientName) : t('Elenco attività');
    $('[data-scope]').textContent = scope?.documentId ? t('Collegate all’allegato {0}.', scope.title) : scope ? t('Collegate all’appuntamento selezionato.') : '';
    $('[data-new]').hidden = !can('tasks:write');
    // Da una visita o da un allegato si scrive subito; dall'elenco generale la creazione si apre quando serve.
    $('[data-new]').open = Boolean(scope);
    for (const node of [$('[data-lists]'), $('[data-view]'), $('[data-more]'), filters.q.parentElement, $('[data-filter] [type="submit"]')]) node.hidden = Boolean(scope);
    $('[data-filter]').reset();
    message();
    list.replaceChildren();
    if (!dialog.open) dialog.showModal();
    blank();
    if (create && scope?.title) form.elements.title.value = scope.title;
    if (create) form.elements.title.focus();
    try {
      await loadOptions();
    } catch (error) {
      return message(error.message, true);
    }
    // Le opzioni arrivano dopo: i campi già scritti restano.
    fields.options(setup);
    filters.assigneeId.replaceChildren(new Option(t('Tutte le persone'), ''), ...setup.people.map(person => new Option(personLabel(person, setup.me), person.id)));
    filters.priorityId.replaceChildren(new Option(t('Tutte le priorità'), ''), ...definitionEntries('task-priority').map(entry => new Option(t(entry.name), entry.id)));
    paintLists();
    return load();
  }

  return { open, openTask, refresh: load };
}
