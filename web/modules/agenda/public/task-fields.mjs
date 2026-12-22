import { definitionEntries, definitionOptions } from './definitions.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { zonedFormat } from './studio-zone.mjs';

const unitLabels = { day: 'Giorni', week: 'Settimane', month: 'Mesi', year: 'Anni' };
const intervalLimits = { day: 365, week: 52, month: 60, year: 10 };
// Il 1° gennaio 2024 è un lunedì.
const weekdayNames = [1, 2, 3, 4, 5, 6, 7].map(day => new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(Date.UTC(2024, 0, day)));

export const personLabel = (person, me) => person.id === me ? t('{0} (tu)', person.name) : person.name;

// Percorso dell'elenco («Segreteria › Ordini»), nell'ordine dell'albero.
export function listTree(lists) {
  const branch = (parentId, path, depth) => lists.filter(list => (list.parentId ?? null) === parentId)
    .flatMap(list => [{ ...list, depth, path: [...path, list.name].join(' › ') }, ...branch(list.id, [...path, list.name], depth + 1)]);
  return branch(null, [], 1);
}

export function repeatLabel(repeat) {
  if (!repeat) return '';
  const { every, interval, days = [] } = repeat;
  const text = interval === 1 ? t({ day: 'Ogni giorno', week: 'Ogni settimana', month: 'Ogni mese', year: 'Ogni anno' }[every])
    : t({ day: 'Ogni {0} giorni', week: 'Ogni {0} settimane', month: 'Ogni {0} mesi', year: 'Ogni {0} anni' }[every], interval);
  return days.length ? text + ': ' + days.map(day => weekdayNames[day - 1]).join(', ') : text;
}

export function priorityChip(id) {
  const entry = definitionEntries('task-priority').find(item => item.id === id);
  if (!entry) return null;
  const chip = document.createElement('span');
  chip.className = 'task-chip';
  chip.textContent = t(entry.name);
  if (entry.color) chip.style.borderColor = chip.style.color = entry.color;
  return chip;
}

/** Campi di un'attività, usati per crearla e per modificarla. `linked` toglie la scelta del paziente. */
export function mountTaskFields(form, { request, can }) {
  form.querySelector('[data-fields]').innerHTML = translateMarkup(`
    <label>Titolo <input name="title" maxlength="120" required></label>
    <label>Descrizione <textarea name="description" rows="2" maxlength="1000"></textarea></label>
    <div class="task-grid">
      <label>Scadenza <input name="dueDate" type="date" min="2000-01-01" max="2099-12-31"></label>
      <label>Assegna a <select name="assigneeId"></select></label>
      <label>Priorità <select name="priorityId"></select></label>
      <label>Elenco <select name="listId"></select></label>
    </div>
    <fieldset class="task-repeat">
      <legend>Promemoria ricorrente</legend>
      <label>Ripeti <select name="every"><option value="">Mai</option><option value="day">Ogni giorno o N giorni</option><option value="week">Ogni settimana, nei giorni scelti</option><option value="month">Ogni mese</option><option value="year">Ogni anno</option></select></label>
      <label data-interval hidden><span></span> <input name="interval" type="number" min="1" value="1"></label>
      <div class="task-days" data-days role="group" aria-label="Giorni della settimana" hidden></div>
    </fieldset>
    <fieldset class="task-patient" data-patient>
      <legend>Paziente</legend>
      <p data-chosen></p>
      <div class="task-search">
        <label>Cerca per nome <input type="search" data-query maxlength="120"></label>
        <button type="button" data-find>Cerca paziente</button>
        <button type="button" data-unlink hidden>Togli paziente</button>
      </div>
      <label data-results hidden>Risultati <select data-matches></select></label>
      <label data-visits hidden>Appuntamento collegato <select name="appointmentId"></select></label>
    </fieldset>`);
  const fields = form.elements;
  const $ = selector => form.querySelector(selector);
  let patient = null;
  let baseline = {};
  let anchor;
  let search = 0;

  $('[data-days]').append(...weekdayNames.map((name, index) => {
    const label = document.createElement('label');
    const input = Object.assign(document.createElement('input'), { type: 'checkbox', name: 'weekday', value: String(index + 1) });
    label.append(input, ' ' + name);
    return label;
  }));

  function showRepeat() {
    const every = fields.every.value;
    $('[data-interval]').hidden = !every;
    $('[data-days]').hidden = every !== 'week';
    if (!every) return;
    $('[data-interval] span').textContent = t('Ogni quanto ({0})', t(unitLabels[every]));
    fields.interval.max = intervalLimits[every];
    const boxes = [...form.querySelectorAll('[name="weekday"]')];
    if (every === 'week' && !boxes.some(box => box.checked) && fields.dueDate.value) {
      boxes[(new Date(fields.dueDate.value + 'T00:00:00Z').getUTCDay() + 6) % 7].checked = true;
    }
  }
  fields.every.addEventListener('change', showRepeat);

  // Appuntamenti del paziente scelto: servono i permessi sulla scheda e sull'agenda.
  async function showPatient(next, appointmentId = null) {
    patient = next;
    const token = ++search;
    $('[data-chosen]').textContent = patient?.name ?? t('Nessun paziente collegato.');
    $('[data-unlink]').hidden = !patient;
    $('[data-results]').hidden = true;
    $('[data-visits]').hidden = true;
    fields.appointmentId.replaceChildren(new Option(t('Nessun appuntamento'), ''));
    if (appointmentId) fields.appointmentId.append(new Option(t('Appuntamento attuale'), appointmentId, true, true));
    if (!patient || !can('agenda:read') || !can('patients:read')) return;
    const { appointments } = await request('/api/patients/' + encodeURIComponent(patient.id)).catch(() => ({ appointments: [] }));
    if (token !== search) return;
    const chosen = fields.appointmentId.value;
    const when = zonedFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
    fields.appointmentId.replaceChildren(new Option(t('Nessun appuntamento'), ''), ...appointments.map(visit => new Option(when.format(visit.startMinute * 60_000), visit.id)));
    if (chosen && !appointments.some(visit => visit.id === chosen)) fields.appointmentId.append(new Option(t('Appuntamento attuale'), chosen));
    fields.appointmentId.value = chosen;
    $('[data-visits]').hidden = !appointments.length;
  }

  async function find() {
    const query = $('[data-query]').value.trim();
    if (!query) return;
    const token = ++search;
    let patients;
    try {
      ({ patients } = await request('/api/patients?' + new URLSearchParams({ q: query })));
    } catch (error) {
      if (token === search) $('[data-chosen]').textContent = error.message;
      return;
    }
    if (token !== search) return;
    if (!patients.length) {
      $('[data-results]').hidden = true;
      $('[data-chosen]').textContent = t('Nessun paziente trovato.');
      return;
    }
    $('[data-matches]').replaceChildren(new Option(t('Scegli un paziente'), ''), ...patients.map(item => {
      const birth = item.birthDate && new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeZone: 'UTC' }).format(new Date(item.birthDate + 'T00:00:00Z'));
      return new Option([item.firstName + ' ' + item.lastName, birth].filter(Boolean).join(' · '), item.id);
    }));
    $('[data-results]').hidden = false;
    $('[data-matches]').focus();
  }
  $('[data-find]').addEventListener('click', find);
  $('[data-query]').addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    find();
  });
  $('[data-matches]').addEventListener('change', event => {
    const [option] = event.target.selectedOptions;
    if (option.value) showPatient({ id: option.value, name: option.textContent.split(' · ')[0] });
  });
  $('[data-unlink]').addEventListener('click', () => showPatient(null));

  // Persone ed elenchi della finestra, più i valori attuali non più disponibili; le scelte già fatte restano.
  function setOptions({ people, lists, me }, task = values()) {
    const replace = (select, options) => {
      const { value } = select;
      select.replaceChildren(...options);
      select.value = options.some(option => option.value === value) ? value : '';
    };
    const others = people.map(person => new Option(personLabel(person, me), person.id));
    if (task.assigneeId && !people.some(person => person.id === task.assigneeId)) others.push(new Option(task.assignee ?? task.assigneeId, task.assigneeId));
    replace(fields.assigneeId, [new Option(t('Nessuno'), ''), ...others]);
    replace(fields.listId, [new Option(t('Nessun elenco'), ''), ...listTree(lists).filter(list => !list.archived || list.id === task.listId)
      .map(list => new Option(list.path, list.id))]);
    replace(fields.priorityId, [new Option(t('Nessuna'), ''), ...definitionOptions('task-priority', task.priorityId ?? '')]);
  }

  function values() {
    const every = fields.every.value;
    const repeat = every && { every, interval: Number(fields.interval.value) || 1,
      ...(every === 'week' && { days: [...form.querySelectorAll('[name="weekday"]:checked')].map(box => Number(box.value)) }),
      ...(['month', 'year'].includes(every) && anchor && { day: anchor }) };
    return { title: fields.title.value, description: fields.description.value, dueDate: fields.dueDate.value || null, assigneeId: fields.assigneeId.value || null,
      priorityId: fields.priorityId.value || null, listId: fields.listId.value || null, repeat: repeat || null,
      patientId: patient?.id ?? null, appointmentId: fields.appointmentId.value || null };
  }

  return {
    options: setOptions,
    // Riempie i campi con i valori di un'attività.
    fill(task = {}, setup, { linked = false } = {}) {
      setOptions(setup, task);
      for (const name of ['title', 'description', 'dueDate', 'assigneeId', 'listId', 'priorityId']) fields[name].value = task[name] ?? '';
      anchor = task.repeat?.day;
      fields.every.value = task.repeat?.every ?? '';
      fields.interval.value = task.repeat?.interval ?? 1;
      for (const box of form.querySelectorAll('[name="weekday"]')) box.checked = task.repeat?.days?.includes(Number(box.value)) ?? false;
      showRepeat();
      $('[data-query]').value = '';
      $('[data-patient]').hidden = linked || !can('patients:read');
      const ready = showPatient(task.patientId ? { id: task.patientId, name: task.patientName } : null, task.appointmentId);
      baseline = values();
      return ready;
    },
    values,
    // Solo i campi cambiati: una nota arrivata nel frattempo non fa perdere il lavoro.
    changes() {
      const current = values();
      return Object.fromEntries(Object.entries(current).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(baseline[key])));
    },
  };
}
