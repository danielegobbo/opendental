import { renderAgendaGrid } from './agenda-grid.mjs';
import { mountPatients } from './patients.mjs';
import { mountClinical } from './clinical.mjs';
import { mountTreatment } from './treatment.mjs';
import { mountAccount } from './account.mjs';
import { mountDocuments } from './documents.mjs';
import { mountRecalls } from './recalls.mjs';
import { mountInsurance } from './insurance.mjs';
import { mountReports } from './reports.mjs';
import { mountExchange } from './exchange.mjs';
import { initializeAccess } from './access.mjs';

const date = document.querySelector('#date');
const previous = document.querySelector('#previous-day');
const next = document.querySelector('#next-day');
const heading = document.querySelector('#selected-day');
const dayContext = document.querySelector('#day-context');
const results = document.querySelector('#results');
const tableWrap = document.querySelector('#table-wrap');
const list = document.querySelector('#appointment-list');
const empty = document.querySelector('#empty');
const emptyTitle = document.querySelector('#empty-title');
const feedback = document.querySelector('#feedback');
const createButton = document.querySelector('#new-appointment');
const dialog = document.querySelector('#appointment-dialog');
const form = document.querySelector('#appointment-form');
const formTitle = document.querySelector('#form-title');
const formContext = document.querySelector('#form-context');
const formFeedback = document.querySelector('#form-feedback');
const fields = document.querySelector('#edit-fields');
const grid = document.querySelector('#agenda-grid');
const gridButton = document.querySelector('#grid-view');
const listButton = document.querySelector('#list-view');
const operatory = document.querySelector('#operatory');
const appointmentDate = document.querySelector('#appointment-date');
const appointmentTime = document.querySelector('#appointment-time');
const duration = document.querySelector('#duration');
const submit = document.querySelector('#save-appointment');
const close = document.querySelector('#close-dialog');

const minuteMs = 60_000;
const dayMs = 24 * 60 * minuteMs;
const dayFormat = new Intl.DateTimeFormat('it-IT', { dateStyle: 'full', timeZone: 'UTC' });
const timeFormat = new Intl.DateTimeFormat('it-IT', { timeStyle: 'short', timeZone: 'UTC' });
const formModes = {
  create: { title: 'Nuovo appuntamento', button: 'Crea appuntamento', success: 'Appuntamento creato.' },
  move: { title: 'Sposta appuntamento', button: 'Sposta appuntamento', success: 'Appuntamento spostato.' },
  cancel: { title: 'Annulla appuntamento', button: 'Annulla appuntamento', success: 'Appuntamento annullato.' },
  delete: { title: 'Elimina appuntamento', button: 'Elimina definitivamente', success: 'Appuntamento eliminato.' },
};

let allowed = new Set();
let accessMode = 'demo';
let patientPanel;
let operatories = [];
let appointments;
let selectedPatient;
let view = 'grid';
let lastDate = todayUtc();
let loadId = 0;
let edit;
let saving = false;

function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function showMessage(element, message, error = false) {
  element.textContent = message;
  element.classList.toggle('error', error);
  element.hidden = !message;
}

async function request(path, { method = 'GET', body } = {}) {
  const options = { method };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error('Connessione non disponibile. Riprova.');
  }
  const data = await response.json().catch(() => null);
  if (response.status === 401 && accessMode === 'oidc') window.location.replace('/login');
  if (!response.ok || !data) {
    const error = new Error(data?.error || 'Risposta non disponibile. Riprova.');
    error.status = response.status;
    throw error;
  }
  return data;
}

function appendCell(row, value, className = '') {
  const cell = row.insertCell();
  cell.textContent = value;
  if (className) cell.className = className;
  return cell;
}

function addRowAction(container, label, mode, appointment) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.setAttribute('aria-label', label + ' appuntamento di ' + appointment.patientName);
  button.addEventListener('click', () => openDialog(mode, appointment));
  container.append(button);
}

function renderList(appointments) {
  list.replaceChildren();
  const names = new Map(operatories.map(({ id, name }) => [id, name]));
  for (const appointment of appointments) {
    const row = list.insertRow();
    const start = appointment.startMinute * minuteMs;
    const end = start + appointment.pattern.length * 5 * minuteMs;
    appendCell(row, timeFormat.format(start) + '–' + timeFormat.format(end), 'time-cell');
    appendCell(row, appointment.patientName, 'patient-cell');
    appendCell(row, names.get(appointment.operatoryId) ?? appointment.operatoryId);
    const status = document.createElement('span');
    const broken = appointment.status === 'broken';
    status.className = broken ? 'status broken' : 'status';
    status.textContent = broken ? 'Annullato' : 'Prenotato';
    row.insertCell().append(status);
    const actions = appendCell(row, '', 'row-actions');
    if (!allowed.has('agenda:write')) continue;
    if (!broken) {
      addRowAction(actions, 'Sposta', 'move', appointment);
      addRowAction(actions, 'Annulla', 'cancel', appointment);
    }
    addRowAction(actions, 'Elimina', 'delete', appointment);
  }
}

function updateCreateButton() {
  createButton.disabled = !allowed.has('agenda:write') || !selectedPatient || !appointments || operatories.length === 0;
}

function renderAgenda() {
  if (!appointments) return;
  gridButton.setAttribute('aria-pressed', String(view === 'grid'));
  listButton.setAttribute('aria-pressed', String(view === 'list'));
  grid.hidden = view !== 'grid';
  tableWrap.hidden = view !== 'list' || appointments.length === 0;
  empty.hidden = view === 'grid' || appointments.length > 0;
  emptyTitle.textContent = 'Nessun appuntamento per questa data';
  if (view === 'grid') {
    const editable = allowed.has('agenda:write');
    renderAgendaGrid(grid, {
      appointments, operatories, date: lastDate, onAction: editable ? openDialog : undefined,
      onSlot: editable ? slot => {
        if (!selectedPatient) {
          showMessage(feedback, 'Seleziona un paziente per prenotare.');
          document.querySelector('#patient-query').focus();
          return;
        }
        openDialog('create', undefined, slot);
      } : undefined,
    });
  } else {
    renderList(appointments);
  }
}

async function loadAgenda(selectedDate) {
  const id = ++loadId;
  lastDate = selectedDate;
  date.value = selectedDate;
  previous.disabled = selectedDate === date.min;
  next.disabled = selectedDate === date.max;
  heading.textContent = dayFormat.format(new Date(selectedDate + 'T00:00:00Z'));
  dayContext.textContent = 'Orari in UTC';
  results.setAttribute('aria-busy', 'true');
  appointments = undefined;
  updateCreateButton();
  grid.hidden = true;
  tableWrap.hidden = true;
  empty.hidden = false;
  emptyTitle.textContent = 'Caricamento appuntamenti…';
  showMessage(feedback, '');
  try {
    const agenda = await request('/api/agenda?' + new URLSearchParams({ date: selectedDate }));
    if (id !== loadId) return false;
    operatories = agenda.operatories;
    appointments = agenda.appointments;
    renderAgenda();
    const count = agenda.appointments.length;
    dayContext.textContent = (count === 1 ? '1 appuntamento' : count + ' appuntamenti') + ' · orari in UTC';
    updateCreateButton();
    return true;
  } catch (error) {
    if (id !== loadId) return false;
    emptyTitle.textContent = 'Agenda non disponibile';
    showMessage(feedback, error.message, true);
    return false;
  } finally {
    if (id === loadId) results.setAttribute('aria-busy', 'false');
  }
}

function openDialog(mode, appointment, slot) {
  if (mode === 'create' && !selectedPatient) return;
  edit = { appointment, mode, patient: selectedPatient };
  const labels = formModes[mode];
  const editing = mode === 'create' || mode === 'move';
  form.reset();
  fields.hidden = !editing;
  for (const control of fields.querySelectorAll('input, select')) control.disabled = !editing;
  duration.disabled = mode !== 'create';
  document.querySelector('#duration-field').hidden = mode !== 'create';
  formTitle.textContent = labels.title;
  formContext.textContent = appointment
    ? appointment.patientName + (mode === 'delete' ? ' · questa azione è definitiva.' : '')
    : 'Paziente: ' + selectedPatient.firstName + ' ' + selectedPatient.lastName;
  submit.textContent = labels.button;
  submit.className = mode === 'delete' ? 'danger' : 'primary';
  showMessage(formFeedback, '');
  if (editing) {
    operatory.replaceChildren(...operatories.map(({ id, name }) => new Option(name, id)));
    const booking = appointment ?? slot;
    const start = booking ? new Date(booking.startMinute * minuteMs).toISOString() : '';
    operatory.value = booking?.operatoryId ?? operatories[0]?.id ?? '';
    appointmentDate.value = start ? start.slice(0, 10) : date.value;
    appointmentTime.value = start ? start.slice(11, 16) : '09:00';
  }
  dialog.showModal();
  if (editing) (mode === 'create' ? operatory : appointmentDate).focus();
  else close.focus();
}

async function saveAppointment(event) {
  event.preventDefault();
  if (saving || !edit) return;
  const { mode, appointment, patient } = edit;
  const labels = formModes[mode];
  const path = '/api/agenda' + (appointment ? '/' + encodeURIComponent(appointment.id) : '');
  const targetDate = mode === 'create' || mode === 'move' ? appointmentDate.value : lastDate;
  const slot = { operatoryId: operatory.value, startMinute: Date.parse(appointmentDate.value + 'T' + appointmentTime.value + ':00Z') / minuteMs };

  saving = true;
  submit.disabled = true;
  close.disabled = true;
  showMessage(formFeedback, '');
  try {
    switch (mode) {
      case 'create':
        await request(path, { method: 'POST', body: { ...slot, patientId: patient.id, pattern: 'X'.repeat(duration.valueAsNumber / 5) } });
        break;
      case 'move':
        await request(path, { method: 'PATCH', body: { ...slot, version: appointment.version } });
        break;
      case 'cancel':
        await request(path, { method: 'PATCH', body: { status: 'broken', version: appointment.version } });
        break;
      case 'delete':
        await request(path, { method: 'DELETE', body: { version: appointment.version } });
        break;
    }
  } catch (error) {
    showMessage(formFeedback, error.message, true);
    return;
  } finally {
    saving = false;
    submit.disabled = false;
    close.disabled = false;
  }
  dialog.close();
  const [loaded] = await Promise.all([loadAgenda(targetDate), patientPanel.refresh()]);
  if (loaded) showMessage(feedback, labels.success);
}

function moveDay(days) {
  const start = new Date(lastDate + 'T00:00:00Z');
  const adjacentDate = new Date(start.valueOf() + dayMs * days).toISOString().slice(0, 10);
  if (adjacentDate >= date.min && adjacentDate <= date.max) loadAgenda(adjacentDate);
}

const modules = {
  agenda: { button: document.querySelector('#agenda-module'), section: document.querySelector('#agenda-section') },
  clinical: { button: document.querySelector('#clinical-module'), section: document.querySelector('#clinical-section'), mount: mountClinical },
  treatment: { button: document.querySelector('#treatment-module'), section: document.querySelector('#treatment-section'), mount: mountTreatment },
  account: { button: document.querySelector('#account-module'), section: document.querySelector('#account-section'), mount: mountAccount },
  documents: { button: document.querySelector('#documents-module'), section: document.querySelector('#documents-section'), mount: mountDocuments },
  recalls: { button: document.querySelector('#recalls-module'), section: document.querySelector('#recalls-section'), mount: mountRecalls },
  insurance: { button: document.querySelector('#insurance-module'), section: document.querySelector('#insurance-section'), mount: mountInsurance },
  reports: { button: document.querySelector('#reports-module'), section: document.querySelector('#reports-section'), mount: mountReports, global: true },
  exchange: { button: document.querySelector('#exchange-module'), section: document.querySelector('#exchange-section'), mount: mountExchange },
  audit: { button: document.querySelector('#audit-module'), section: document.querySelector('#audit-section'), global: true },

};
let activeModule;

async function showAudit() {
  const state = document.querySelector('#audit-state');
  const list = document.querySelector('#audit-list');
  showMessage(state, 'Caricamento degli eventi…');
  try {
    const { events } = await request('/api/audit');
    list.replaceChildren(...events.map(event => {
      const row = document.createElement('tr');
      for (const value of [event.occurredAt, event.actor ?? '—', event.operation, event.targetId ?? '—', event.status]) {
        appendCell(row, value);
      }
      return row;
    }));
    showMessage(state, events.length ? '' : 'Nessun evento registrato.');
  } catch (error) {
    showMessage(state, error.message, true);
  }
}

function showModule(module) {
  const refreshInsurance = module === 'insurance' && activeModule !== module;
  activeModule = module;
  for (const [name, { button, section }] of Object.entries(modules)) {
    const active = name === module;
    section.hidden = !active;
    button.setAttribute('aria-pressed', String(active));
  }
  document.querySelector('#workspace-head').hidden = module !== 'agenda';
  if (module === 'agenda') renderAgenda();
  else if (module === 'audit') showAudit();
  else if (module && modules[module].global) modules[module].panel.select();
  else if (module) modules[module].panel.select(selectedPatient ?? null, { force: refreshInsurance });
}

function startAgenda(session) {
  allowed = new Set(session.permissions);
  accessMode = session.mode;
  document.querySelector('.demo').hidden = session.mode === 'oidc';
  document.querySelector('#patient-panel').hidden = !allowed.has('patients:read');
  document.querySelector('#new-patient').hidden = !allowed.has('patients:write');
  createButton.hidden = !allowed.has('agenda:write');
  const available = [];
  for (const [name, module] of Object.entries(modules)) {
    const canOpen = allowed.has(name + ':read');
    module.button.hidden = !canOpen;
    module.section.hidden = !canOpen;
    if (!canOpen) continue;
    available.push(name);
    module.panel = module.mount?.({ request, container: module.section, onPatient: id => patientPanel.select(id) });
    module.button.addEventListener('click', () => showModule(name));
  }
  document.querySelector('#audit-refresh').addEventListener('click', showAudit);
  document.querySelector('#no-modules').hidden = available.length > 0;
  showModule(available[0]);
  if (allowed.has('patients:read')) patientPanel = mountPatients({
    request,
    onSelect(patient) {
      selectedPatient = patient;
      updateCreateButton();
      if (activeModule && !modules[activeModule].global) modules[activeModule].panel?.select(patient);
    },
    onAppointment(appointment) {
      const targetDate = new Date(appointment.startMinute * minuteMs).toISOString().slice(0, 10);
      showModule('agenda');
      loadAgenda(targetDate);
      heading.scrollIntoView({ block: 'center' });
    },
  });
  for (const [button, selectedView] of [[gridButton, 'grid'], [listButton, 'list']]) {
    button.addEventListener('click', () => {
      view = selectedView;
      renderAgenda();
    });
  }

  form.addEventListener('submit', saveAppointment);
  dialog.addEventListener('cancel', (event) => {
    if (saving) event.preventDefault();
  });
  close.addEventListener('click', () => dialog.close());
  createButton.addEventListener('click', () => openDialog('create'));
  previous.addEventListener('click', () => moveDay(-1));
  next.addEventListener('click', () => moveDay(1));
  document.querySelector('#today').addEventListener('click', () => loadAgenda(todayUtc()));
  date.addEventListener('change', () => {
    if (date.value && date.validity.valid) loadAgenda(date.value);
    else date.value = lastDate;
  });
  if (allowed.has('agenda:read')) loadAgenda(todayUtc());
}

const session = await initializeAccess();
if (session) startAgenda(session);
