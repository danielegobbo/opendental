import { noteContact, watchSession } from './session-idle.mjs';
import { locale, t } from './i18n.mjs';
import { inProduction } from './edition.mjs';

import { appointmentStatusLabel, gridSlotAt, renderAgendaGrid } from './agenda-grid.mjs';
import { createPinboard } from './agenda-pinboard.mjs';
import { renderMonth } from './agenda-month.mjs';
import { renderProduction } from './agenda-production.mjs';
import { mountAgendaContact, mountAppointmentCommunications, telHref } from './agenda-contact.mjs';
import { mountAgendaCheckin } from './agenda-checkin.mjs';
import { mountAgendaTasks } from './agenda-tasks.mjs';
import { mountStaffAlerts } from './staff-alerts.mjs';
import { mountStaffMessages } from './staff-messages.mjs';
import { mountInventory } from './inventory.mjs';
import { mountMail } from './mail.mjs';
import { mountMailSettings } from './mail-settings.mjs';
import { mountBackups } from './backups.mjs';
import { mountReportSettings } from './report-settings.mjs';
import { mountTimeclock, stateLabels } from './timeclock.mjs';
import { mountOrthoChart } from './ortho-chart.mjs';
import { agendaPrintModel, labelLines, printSheet, renderAgendaPrint, renderLabel, renderRouteSheet } from './agenda-print.mjs';
import { confirmationLabel, mountAgendaConfirmations } from './agenda-confirmations.mjs';
import { mountAgendaConflicts } from './agenda-conflicts.mjs';
import { mountAppointmentTreatment } from './appointment-treatment.mjs';
import { mountAppointmentInsurance, mountInsuranceVerification } from './agenda-insurance.mjs';
import { mountAppointmentHistory } from './appointment-history.mjs';
import { bindDefinitions, loadDefinitions, onDefinitions } from './definitions.mjs';
import { accountActions, agendaActions, auditActions, clinicalActions, documentsActions, exchangeActions, insuranceActions, inventoryActions, mailActions,
  recallsActions, reportsActions, tablesActions, treatmentActions } from './module-actions.mjs';
import { watchTableLabels } from './table-labels.mjs';
import { mountPatientBar } from './patient-bar.mjs';
import { mountPatients } from './patients.mjs';
import { mountPatientTables } from './patient-tables.mjs';
import { mountClinical } from './clinical.mjs';
import { mountTreatment } from './treatment.mjs';
import { mountAccount } from './account.mjs';
import { mountDocuments } from './documents.mjs';
import { mountRecalls } from './recalls.mjs';
import { mountOnlineRequests } from './communications.mjs';
import { mountInsurance } from './insurance.mjs';
import { mountReports } from './reports.mjs';
import { mountExchange } from './exchange.mjs';
import { mountProgramLinks, mountProgramLinkTable } from './program-links.mjs';
import { initializeAccess } from './access.mjs';
import { mountProcedureTables } from './procedure-tables.mjs';
import { mountUsers } from './users.mjs';
import { availabilityLabel } from './agenda-availability.mjs';
import { arrivalLabel, mountAgendaPlanning, renderWeek, weekStart } from './agenda-planning.mjs';
import { mountSavedViews } from './agenda-views.mjs';
import {
  addDays, clockMinute, dayRange, localDate, localMinuteOfDay, setStudioTimeZone, studioTimeZone, timeOfDay, today as studioToday,
  zonedFormat, zonedMinute,
} from './studio-zone.mjs';

watchTableLabels();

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
// Chiamata rapida (B15): compone il numero del paziente selezionato.
const quickCall = document.querySelector('#quick-call');
const dialog = document.querySelector('#appointment-dialog');
const form = document.querySelector('#appointment-form');
const formTitle = document.querySelector('#form-title');
const formContext = document.querySelector('#form-context');
const formFeedback = document.querySelector('#form-feedback');
const fields = document.querySelector('#edit-fields');
const brokenFields = document.querySelector('#broken-fields');
const grid = document.querySelector('#agenda-grid');
const gridButton = document.querySelector('#grid-view');
const listButton = document.querySelector('#list-view');
const weekButton = document.querySelector('#week-view');
const monthButton = document.querySelector('#month-view');
const monthView = document.querySelector('#agenda-month');
const week = document.querySelector('#agenda-week');
const agendaFilters = document.querySelector('#agenda-filters');
const showFreeControl = document.querySelector('#agenda-show-free-field');
const showFreeInput = document.querySelector('#agenda-show-free');
const providerFilter = document.querySelector('#agenda-provider');
const chairFilter = document.querySelector('#agenda-chair');
const statusFilter = document.querySelector('#agenda-status');
const clearFilters = document.querySelector('#agenda-clear-filters');
const presets = document.querySelector('#agenda-presets');
const viewSelect = document.querySelector('#agenda-view-select');
let agendaConfiguration;
let viewStorageKey;
let selectedPreset = '';
let pendingPersonal;

function sharedView() {
  return agendaConfiguration?.studioViews.find(item => 'studio:' + item.id === selectedPreset);
}

function visibleOperatories(filter = chairFilter.value) {
  const ids = sharedView()?.operatoryIds ?? operatories.map(chair => chair.id);
  const byId = new Map(operatories.map(chair => [chair.id, chair]));
  return ids.filter(id => !filter || id === filter).map(id => byId.get(id)).filter(Boolean);
}

function selectPreset(value) {
  selectedPreset = value;
  viewSelect.value = value;
  try { localStorage.setItem(viewStorageKey, value); } catch { /* preferenza non salvata */ }
}

function renderPresetOptions() {
  const { studioViews, personalViews } = agendaConfiguration;
  const group = (label, items, prefix) => {
    const node = document.createElement('optgroup');
    node.label = t(label);
    node.append(...items.map(item => new Option(item.name, prefix + item.id)));
    return node;
  };
  viewSelect.replaceChildren(new Option(t('Vista predefinita'), ''),
    group('Viste dello studio', studioViews, 'studio:'), group('Viste personali', personalViews, 'personal:'));
  viewSelect.value = selectedPreset;
  if (!viewSelect.value && selectedPreset) selectPreset('');
}

function applyPersonal(saved) {
  selectPreset('personal:' + saved.id);
  pendingPersonal = saved;
  applyAgendaView(saved.view);
}
const releasedSlot = document.querySelector('#released-slot');
const operatory = document.querySelector('#operatory');
const providerSelect = document.querySelector('#appointment-provider');
const dayAvailability = document.querySelector('#day-availability');
const dayProduction = document.querySelector('#day-production');
// Produzione del giorno letta con l'agenda (permesso Report); undefined finché non arriva.
let production;
const appointmentDate = document.querySelector('#appointment-date');
const appointmentTime = document.querySelector('#appointment-time');
const duration = document.querySelector('#duration');
const assistantBefore = document.querySelector('#assistant-before');
const assistantAfter = document.querySelector('#assistant-after');

// Pattern a slot di 5 minuti: "/" tempo dell'assistente in apertura e chiusura, "X" tempo dell'operatore.
function edgeSlots(pattern) {
  const before = pattern.match(/^\/*/)[0].length;
  return { before, after: pattern.length === before ? 0 : pattern.match(/\/*$/)[0].length };
}

// Schema dei tempi (E06): le caselle da 5 minuti si cambiano una per una; cambiando durata o tempi ai bordi
// si riparte dallo schema con l'assistente solo all'inizio e alla fine.
let customPattern = null;

function buildPattern() {
  const base = edgePattern();
  return base !== null && customPattern?.length === base.length && customPattern.includes('X') ? customPattern : base;
}

function edgePattern() {
  const slots = duration.valueAsNumber / 5;
  const before = assistantBefore.valueAsNumber / 5;
  const after = assistantAfter.valueAsNumber / 5;
  if (![slots, before, after].every(Number.isInteger) || before < 0 || after < 0 || before + after >= slots) return null;
  return '/'.repeat(before) + 'X'.repeat(slots - before - after) + '/'.repeat(after);
}
const appointmentNote = document.querySelector('#appointment-note');
const appointmentType = document.querySelector('#appointment-type');
const cardFields = document.querySelector('#appointment-card-fields');
const hygienistSelect = document.querySelector('#appointment-hygienist');
const assistantSelect = document.querySelector('#appointment-assistant');
const arrivalTime = document.querySelector('#appointment-arrival');
const hygieneFlag = document.querySelector('#appointment-hygiene');
const newPatientFlag = document.querySelector('#appointment-new-patient');
const timeLockedFlag = document.querySelector('#appointment-time-locked');
const ownColor = document.querySelector('#appointment-own-color');
const colorInput = document.querySelector('#appointment-color');
const customFieldsSection = document.querySelector('#appointment-custom-fields');
const customFieldsList = document.querySelector('#appointment-custom-fields-list');
const appointmentZone = document.querySelector('#appointment-zone');
const submit = document.querySelector('#save-appointment');
const close = document.querySelector('#close-dialog');
const savePlanned = document.querySelector('#save-planned');
const saveNote = document.querySelector('#save-patient-note');

const minuteMs = 60_000;
// Le date di calendario restano stringhe AAAA-MM-GG; gli istanti si mostrano nel fuso dello studio.
const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' });
const zonedDay = () => zonedFormat(locale, { dateStyle: 'full' });
const timeFormat = () => zonedFormat(locale, { timeStyle: 'short' });
const auditDate = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'medium', timeZone: 'UTC' });
const formModes = {
  create: { title: t('Nuovo appuntamento'), button: t('Crea appuntamento'), success: t('Appuntamento creato.') },
  move: { title: t('Modifica appuntamento'), button: t('Salva modifica'), success: t('Appuntamento aggiornato.') },
  cancel: { title: t('Annulla appuntamento'), button: t('Annulla appuntamento'), success: t('Appuntamento annullato.') },
  delete: { title: t('Elimina appuntamento'), button: t('Elimina definitivamente'), success: t('Appuntamento eliminato.') },
  history: { title: t('Storico dell’appuntamento'), button: '' },
  reschedule: { title: t('Riprogramma visita disdetta'), button: t('Riprogramma'), success: t('Visita riprogrammata.') },
};

let allowed = new Set();
const insurancePermissions = { has: permission => allowed.has(permission) };
const appointmentInsurance = mountAppointmentInsurance({ request, allowed: insurancePermissions, date: appointmentDate });
const insuranceVerification = mountInsuranceVerification({ request, allowed: insurancePermissions, onSaved: () => loadAgenda(lastDate) });
let accessMode = 'demo';
let patientPanel;
let patientBar;
let operatories = [];
let providers = [];
let appointmentTypes = [];
let patientNotes = [];
let staffShifts = [];
let appointmentFields = [];
let windows = [];
let appointments;
let selectedPatient;
let view = 'grid';
let lastDate;
let loadId = 0;
let edit;
let saving = false;
let vacancy;
let pinboard;
let monthDays;
let showFree = true;
let showFreeKey = '';
const monthFormat = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });

function useStudioZone(timeZone) {
  if (typeof timeZone === 'string' && timeZone !== studioTimeZone()) setStudioTimeZone(timeZone);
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
    throw new Error(t('Connessione non disponibile. Riprova.'));
  }
  const data = await response.json().catch(() => null);
  if (response.status === 401 && accessMode !== 'demo') window.location.replace('/login?expired=session');
  else if (accessMode !== 'demo') noteContact();
  // Un rifiuto inatteso può dipendere da una modifica del gruppo in Gestione: la pagina lo segnala.
  if (response.status === 403 && accessMode !== 'demo' && data && !data.setupRequired) {
    const current = await fetch('/api/session').then(reply => reply.ok ? reply.json() : null).catch(() => null);
    if (current && current.permissions.join() !== [...allowed].join()) data.error += ' ' + t('I permessi del tuo gruppo sono cambiati: ricarica la pagina.');
  }
  if (!response.ok || !data) {
    const error = new Error(data?.error || t('Risposta non disponibile. Riprova.'));
    error.status = response.status;
    error.details = data;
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
  button.setAttribute('aria-label', label + t(' appuntamento di ') + appointment.patientName);
  button.addEventListener('click', () => openDialog(mode, appointment));
  container.append(button);
}

function appointmentActions(appointment) {
  const history = [t('Storico'), 'history'];
  const actions = [];
  const taskActions = appointment.patientId ? [
    ...allowed.has('tasks:read') ? [[t('Attività collegate'), 'tasks']] : [],
    ...allowed.has('tasks:write') ? [[t('Invia all’elenco attività'), 'task-new']] : [],
    ...allowed.has('clinical:read') ? [[t('Scheda ortodontica'), 'ortho']] : [],
  ] : [];
  if (appointment.status === 'completed') return [...taskActions, history];
  if (appointment.unscheduled && allowed.has('agenda:write') && allowed.has('agenda:create')) actions.push([t('Riprogramma'), 'reschedule']);
  if (appointment.status === 'scheduled') {
    actions.push([t('Conferma'), 'confirmation']);
    if (appointment.patientId) actions.push([t('Contatta'), 'contact']);
    if (appointment.patientId && allowed.has('workflow:write')) actions.push([t('Prestazioni appuntamento'), 'treatment']);
    if (allowed.has('agenda:write')) {
      if (allowed.has('agenda:edit')) actions.push([t('Modifica'), 'move'], [t('Cerca un altro orario'), 'alternatives']);
      if (allowed.has('agenda:break')) actions.push([t('Annulla'), 'cancel']);
      if (appointment.arrivalStatus === 'arrived') actions.push([t('Fai accomodare'), 'arrival-seated']);
      else if (appointment.arrivalStatus === 'seated') actions.push([t('Registra uscita'), 'arrival-left'], [t('Riporta in attesa'), 'arrival-arrived']);
      else if (appointment.arrivalStatus === 'left') actions.push([t('Riporta in poltrona'), 'arrival-seated']);
      else actions.push([t('Registra arrivo'), 'arrival-arrived']);
      if (appointment.arrivalStatus) actions.push([t('Annulla arrivo'), 'arrival-expected']);
      if (appointment.patientId && dayOf(appointment.startMinute) === studioToday()) {
        actions.push([t('Codice QR di accettazione'), 'checkin-code']);
      }
    }
    if (appointment.patientId && allowed.has('agenda:write')) {
      actions.push([t('Aggiungi alla lista d’attesa'), 'waitlist'], [t('Promemoria'), 'reminder']);
    }
  }
  // Elenco attività (C06, E19): anche per le visite completate o annullate.
  actions.push(...taskActions);
  if (pinboard && appointment.patientId) actions.push([t('Copia nel pinboard'), 'pinboard']);
  if (appointment.patientId && appointment.status === 'scheduled') {
    actions.push([t('Foglio di percorso'), 'route-sheet']);
    if (allowed.has('patients:read')) actions.push([t('Etichetta paziente'), 'label-patient'], [t('Etichetta del nucleo'), 'label-household']);
  }
  actions.push(history);
  if (allowed.has('agenda:write') && allowed.has('agenda:delete')) actions.push([t('Elimina'), 'delete']);
  return actions;
}

function renderList(appointments) {
  list.replaceChildren();
  const names = new Map(operatories.map(({ id, name }) => [id, name]));
  const providerNames = new Map(providers.map(({ id, name }) => [id, name]));
  for (const appointment of appointments) {
    const row = list.insertRow();
    const start = appointment.startMinute * minuteMs;
    const end = start + appointment.pattern.length * 5 * minuteMs;
    appendCell(row, timeFormat().format(start) + '–' + timeFormat().format(end), 'time-cell');
    appendCell(row, appointment.patientName, 'patient-cell');
    appendCell(row, names.get(appointment.operatoryId) ?? appointment.operatoryId);
    appendCell(row, providerNames.get(appointment.providerId) ?? '—');
    const status = document.createElement('span');
    const broken = appointment.status === 'broken';
    status.className = broken ? 'status broken' : 'status';
    status.textContent = appointmentStatusLabel(appointment.status, appointment.brokenKind);
    const statusCell = row.insertCell();
    statusCell.append(status);
    if (appointment.arrivalStatus) {
      const arrival = document.createElement('span');
      arrival.className = 'agenda-confirmation-status';
      arrival.textContent = arrivalLabel(appointment.arrivalStatus);
      statusCell.append(arrival);
    }
    if (appointment.confirmationStatus) {
      const confirmation = document.createElement('span');
      confirmation.className = 'agenda-confirmation-status';
      confirmation.textContent = confirmationLabel(appointment.confirmationStatus);
      statusCell.append(confirmation);
    }
    const actions = appendCell(row, '', 'row-actions');
    for (const [label, mode] of appointmentActions(appointment)) addRowAction(actions, label, mode, appointment);
  }
}

function openingWarning(start, minutes) {
  if (!agendaConfiguration?.preferences.warnOutsideHours || !Array.isArray(openingHours)
    || !Number.isSafeInteger(start) || !Number.isFinite(minutes) || minutes < 5) return '';
  const day = localDate(start);
  const opening = openingHours[(new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7];
  if (!opening || start < zonedMinute(day, opening.start)
    || start + minutes > (opening.end === 1440 ? dayRange(day).end : zonedMinute(day, opening.end))) {
    return t('Appuntamento fuori dall’orario di apertura.');
  }
  return '';
}

function refreshOpeningWarning() {
  const minute = clockMinute(appointmentTime.value);
  const editing = ['create', 'move', 'reschedule'].includes(edit?.mode);
  const warning = editing && appointmentDate.value && Number.isFinite(minute)
    ? openingWarning(zonedMinute(appointmentDate.value, minute), duration.valueAsNumber) : '';
  showMessage(document.querySelector('#agenda-opening-warning'), warning);
}

function updateCreateButton() {
  const dial = selectedPatient && !selectedPatient.deceasedOn ? telHref(selectedPatient.phone) : null;
  quickCall.hidden = !dial;
  if (dial) {
    quickCall.href = dial;
    quickCall.textContent = t('Chiama {0}', selectedPatient.phone);
    quickCall.setAttribute('aria-label', t('Chiama {0} al numero {1}', selectedPatient.firstName + ' ' + selectedPatient.lastName, selectedPatient.phone));
  }
  createButton.disabled = !allowed.has('agenda:write') || !allowed.has('agenda:create') || !selectedPatient || Boolean(selectedPatient.archivedAt)
    || !appointments || operatories.length === 0;
}

// Il filtro della persona comprende le visite in cui è igienista o assistente; igiene e nuovi pazienti sono filtri della scheda.
function filteredAgenda(operatoryId, multiDay = false) {
  const shared = sharedView();
  const chairs = new Set(visibleOperatories(operatoryId).map(chair => chair.id));
  const people = multiDay ? [] : shared?.providerIds ?? (providerFilter.value ? [providerFilter.value] : []);
  const status = multiDay ? '' : statusFilter.value;
  const shown = appointments.filter(appointment =>
    (!people.length || [appointment.providerId, appointment.hygienistId, appointment.assistantId].some(id => people.includes(id)))
    && ((!shared && !operatoryId) || chairs.has(appointment.operatoryId))
    && (!status || appointment.status === status || appointment.confirmationStatus === status || appointment.arrivalStatus === status
      || (status === 'hygiene' && appointment.isHygiene) || (status === 'new-patient' && appointment.isNewPatient)));
  const visibleWindows = windows.filter(window =>
    (!people.length || !window.providerId || people.includes(window.providerId))
    && ((!shared && !operatoryId) || !window.operatoryId || chairs.has(window.operatoryId)));
  return { shown, visibleWindows };
}

function renderAgenda() {
  if (!appointments) return;
  for (const [select, values, label] of [[providerFilter, providers, 'Qualsiasi operatore'], [chairFilter, operatories, 'Qualsiasi poltrona']]) {
    const current = pendingPersonal ? (select === chairFilter ? pendingPersonal.operatoryId : pendingPersonal.providerId) : select.value;
    select.replaceChildren(new Option(t(label), ''), ...values.map(item => new Option(item.name, item.id)));
    if (values.some(item => item.id === current)) select.value = current;
  }
  if (pendingPersonal) statusFilter.value = pendingPersonal.status;
  pendingPersonal = undefined;
  const providerId = providerFilter.value;
  const operatoryId = chairFilter.value;
  const status = statusFilter.value;
  const shared = sharedView();
  const preferences = agendaConfiguration.preferences;
  const { shown, visibleWindows } = filteredAgenda(operatoryId, view === 'month' || (view === 'week' && Boolean(shared)));
  const visibleChairs = visibleOperatories(operatoryId);
  const gridAppointments = preferences.showBroken ? shown : shown.filter(item => item.status !== 'broken');
  agendaFilters.hidden = false;
  showFreeControl.hidden = view !== 'grid';
  presets.hidden = !allowed.has('agenda:write') || view === 'month';
  // Delle viste dello studio, Settimana e Mese applicano solo la scelta delle poltrone.
  providerFilter.disabled = Boolean(shared) || view === 'month';
  chairFilter.disabled = Boolean(shared);
  statusFilter.disabled = view === 'month' || (view === 'week' && Boolean(shared));
  document.querySelector('#agenda-print-open').hidden = view === 'month';
  clearFilters.disabled = !(providerId || operatoryId || status);
  const count = view === 'grid' ? gridAppointments.length : shown.length;
  dayContext.textContent = view === 'month' ? t('Vista mensile in sola lettura · fuso orario {0}', studioTimeZone())
    : (count === 1 ? t('1 appuntamento') : count + t(' appuntamenti')) + t(' · fuso orario {0}', studioTimeZone());
  gridButton.setAttribute('aria-pressed', String(view === 'grid'));
  listButton.setAttribute('aria-pressed', String(view === 'list'));
  weekButton.setAttribute('aria-pressed', String(view === 'week'));
  monthButton.setAttribute('aria-pressed', String(view === 'month'));
  monthView.hidden = view !== 'month';
  week.hidden = view !== 'week';
  grid.hidden = view !== 'grid';
  tableWrap.hidden = view !== 'list' || count === 0;
  empty.hidden = view !== 'list' || count > 0;
  emptyTitle.textContent = t('Nessun appuntamento per questa data');
  dayAvailability.hidden = view === 'week' || view === 'month' || visibleWindows.length + staffShifts.length === 0;
  dayProduction.hidden = view === 'week' || view === 'month' || !production;
  if (!dayProduction.hidden) renderProduction(dayProduction, production, providerId);
  // Personale non operatore in servizio (A11): sempre elencato, indipendentemente dai filtri di operatore e poltrona.
  const staffItems = staffShifts.map(shift => {
    const item = document.createElement('li');
    item.textContent = t('Personale: {0}', shift.name + (shift.job ? ' (' + shift.job + ')' : '')) + ' · '
      + timeOfDay(localMinuteOfDay(shift.startMinute)) + '–' + timeOfDay(localMinuteOfDay(shift.endMinute)) + (shift.note ? ' · ' + shift.note : '');
    return item;
  });
  dayAvailability.querySelector('ul').replaceChildren(...visibleWindows.map(window => {
    const item = document.createElement('li');
    item.textContent = availabilityLabel(window, providers, operatories);
    return item;
  }), ...staffItems);
  if (view === 'grid') {
    const editable = allowed.has('agenda:write') && allowed.has('agenda:create');
    renderAgendaGrid(grid, {
      appointments: gridAppointments, operatories: visibleChairs, providers, windows: visibleWindows, appointmentTypes, appointmentFields,
      minutesPerRow: shared?.minutesPerRow, cardFields: shared?.cardFields, preferences,
      date: lastDate, actionsFor: appointmentActions, onAction: openDialog, openingHours, showFree,
      occupancyAppointments: appointments, occupancyWindows: windows,
      patientNotes: patientNotes.filter(note => visibleChairs.some(chair => chair.id === note.operatoryId)), onNote: openPatientNote,
      onMove: allowed.has('agenda:write') ? moveAppointment : undefined,
      onSlot: editable ? slot => {
        if (!selectedPatient) {
          showMessage(feedback, t('Seleziona un paziente per prenotare.'));
          document.querySelector('#patient-query').focus();
          return;
        }
        openDialog('create', undefined, { ...slot, providerId: providerId || null });
      } : undefined,
    });
  } else if (view === 'month') {
    renderMonth(monthView, {
      days: monthDays, operatories: visibleChairs, today: studioToday(),
      onDay(day) { view = 'grid'; loadAgenda(day); },
    });
  } else if (view === 'week') {
    renderWeek(week.querySelector('#week-columns'), {
      start: lastWeekStart, appointments: shown, providers, operatories: visibleChairs, windows: visibleWindows, appointmentTypes,
      completedColor: preferences.completedColor,
      onDay(day) { view = 'grid'; loadAgenda(day); },
    });
  } else {
    renderList(shown);
  }
}

async function loadAgenda(selectedDate) {
  const id = ++loadId;
  // Ricaricando lo stesso giorno la griglia resta visibile: la pagina non perde la posizione.
  const refreshing = view === 'grid' && !grid.hidden && selectedDate === lastDate;
  releasedSlot.hidden = true;
  vacancy = undefined;
  lastDate = selectedDate;
  date.value = selectedDate;
  previous.disabled = selectedDate === date.min;
  next.disabled = selectedDate === date.max;
  dayContext.textContent = t('Fuso orario {0}', studioTimeZone());
  results.setAttribute('aria-busy', 'true');
  appointments = undefined;
  production = undefined;
  updateCreateButton();
  if (!refreshing) {
    grid.hidden = true;
    week.hidden = true;
    presets.hidden = true;
    monthView.hidden = true;
    dayAvailability.hidden = true;
    dayProduction.hidden = true;
    tableWrap.hidden = true;
    empty.hidden = false;
    emptyTitle.textContent = t('Caricamento appuntamenti…');
  }
  showMessage(feedback, '');
  try {
    const config = await request('/api/agenda/configuration');
    if (id !== loadId) return false;
    if (!agendaConfiguration) {
      const saved = config.personalViews.find(item => 'personal:' + item.id === selectedPreset);
      if (saved) {
        pendingPersonal = saved;
        view = saved.view;
      }
    }
    agendaConfiguration = config;
    renderPresetOptions();
    lastWeekStart = weekStart(selectedDate, config.preferences.weekStartsOn);
    const start = view === 'week' ? (lastWeekStart < date.min ? date.min : lastWeekStart) : selectedDate;
    heading.textContent = view === 'week' ? t('Settimana del {0}', dayFormat.format(new Date(start + 'T00:00:00Z')))
      : view === 'month' ? monthFormat.format(new Date(selectedDate + 'T00:00:00Z'))
        : dayFormat.format(new Date(selectedDate + 'T00:00:00Z'));
    if (view === 'month') {
      const summary = await request('/api/agenda/month?' + new URLSearchParams({ date: selectedDate }));
      if (id !== loadId) return false;
      useStudioZone(summary.timeZone);
      operatories = summary.operatories;
      monthDays = summary.days;
      windows = [];
      appointments = [];
      renderAgenda();
      updateCreateButton();
      return true;
    }
    const productionRequest = view !== 'week' && allowed.has('reports:read')
      ? request('/api/agenda/production?' + new URLSearchParams({ date: selectedDate })).catch(() => undefined) : undefined;
    const agenda = await request('/api/agenda?' + new URLSearchParams({
      date: start, include: 'confirmations,availability,arrivals,lab,notes,insurance,staff'
        + (view === 'grid' && allowed.has('patients:read') && sharedView()?.cardFields.includes('phone') ? ',phones' : ''),
      ...(view === 'week' && { days: 7 }),
    }));
    const productionReport = await productionRequest;
    if (id !== loadId) return false;
    production = productionReport;
    useStudioZone(agenda.timeZone);
    openingHours = agenda.openingHours;
    operatories = agenda.operatories;
    providers = agenda.providers;
    appointmentTypes = agenda.appointmentTypes ?? [];
    appointmentFields = agenda.appointmentFields ?? [];
    windows = agenda.windows;
    appointments = agenda.appointments;
    patientNotes = agenda.patientNotes ?? [];
    staffShifts = agenda.staffShifts ?? [];
    renderAgenda();
    updateCreateButton();
    return true;
  } catch (error) {
    if (id !== loadId) return false;
    emptyTitle.textContent = t('Agenda non disponibile');
    showMessage(feedback, error.message, true);
    return false;
  } finally {
    if (id === loadId) results.setAttribute('aria-busy', 'false');
  }
}

// Trascinamento o frecce in griglia: stessa modifica del dialogo, con la versione letta. Se il server rifiuta
// (sovrapposizione, orario bloccato, fuori turno, versione superata) la scheda torna al suo posto con il messaggio.
async function moveAppointment(appointment, change) {
  let updated;
  try {
    ({ appointment: updated } = await request('/api/agenda/' + encodeURIComponent(appointment.id), {
      method: 'PATCH', body: { version: appointment.version, ...change },
    }));
  } catch (error) {
    showMessage(feedback, error.message, true);
    return false;
  }
  if (await loadAgenda(lastDate)) {
    showMessage(feedback, [t('Appuntamento spostato.'), openingWarning(updated.startMinute, updated.pattern.length * 5)].filter(Boolean).join(' '));
    grid.querySelector('[data-appointment-id="' + CSS.escape(appointment.id) + '"]')?.focus();
  }
  return true;
}

function pinAppointment(kind, appointment) {
  if (pinboard.add(kind, appointment)) {
    showMessage(feedback, t('{0} nel pinboard.', appointment.patientName));
    return true;
  }
  showMessage(feedback, t('Il pinboard contiene già 20 voci: posane o togline qualcuna.'), true);
  return false;
}

// Posa una voce del pinboard: la copia crea una nuova visita dalla struttura dell'originale (il server collega
// il piano di cura solo se è libero), la disdetta viene riprogrammata con la versione letta dall'elenco.
async function placePinned(item, { operatoryId, startMinute, date: day }) {
  let result;
  try {
    result = item.kind === 'copy'
      ? await request('/api/agenda', { method: 'POST', body: { copyOf: item.appointmentId, operatoryId, startMinute } })
      : item.kind === 'planned'
      ? await request('/api/agenda', { method: 'POST', body: {
        plannedVisitId: item.appointmentId, plannedVersion: item.version, operatoryId, startMinute } })
      : await request('/api/agenda/' + encodeURIComponent(item.appointmentId) + '/reschedule', {
        method: 'POST', body: { version: item.version, operatoryId, startMinute, pattern: item.pattern } });
  } catch (error) {
    showMessage(feedback, error.message, true);
    return false;
  }
  stalePatientModules.add('treatment');
  if (await loadAgenda(day)) {
    const message = item.kind === 'copy'
      ? t('Copia posata in agenda.') + (result.planSkipped ? ' ' + t('Il piano di cura resta collegato alla visita di origine.') : '')
      : item.kind === 'planned'
      ? t('Visita pianificata prenotata.') + (result.planSkipped ? ' ' + t('Il piano di cura è già collegato a un’altra visita aperta.') : '')
      : t('Visita riprogrammata.');
    const appointment = result.appointment;
    showMessage(feedback, [message, appointment && openingWarning(appointment.startMinute, appointment.pattern.length * 5)].filter(Boolean).join(' '));
  }
  return true;
}

// Controlli dei campi aggiuntivi attivi, ordinati come in Gestione. I campi disattivati non si mostrano
// ma i loro valori restano nell'appuntamento e vengono riportati da copia e riprogrammazione.
function renderCustomFieldControls(values = {}, editable = true) {
  const active = appointmentFields.filter(field => field.active)
    .sort((left, right) => (left.position ?? 0) - (right.position ?? 0));
  customFieldsSection.hidden = active.length === 0;
  customFieldsList.replaceChildren(...active.map(field => {
    const label = document.createElement('label');
    label.textContent = field.name;
    let control;
    if (field.type === 'list') {
      control = document.createElement('select');
      control.append(new Option(t('Non indicato'), ''), ...(field.choices ?? []).map(choice => new Option(choice, choice)));
      control.value = typeof values[field.id] === 'string' ? values[field.id] : '';
    } else if (field.type === 'boolean') {
      control = document.createElement('select');
      control.append(new Option(t('Non indicato'), ''), new Option(t('Sì'), 'true'), new Option(t('No'), 'false'));
      control.value = typeof values[field.id] === 'boolean' ? String(values[field.id]) : '';
    } else {
      control = document.createElement('input');
      control.type = 'text';
      control.maxLength = 255;
      control.value = typeof values[field.id] === 'string' ? values[field.id] : '';
    }
    control.dataset.customFieldId = field.id;
    control.disabled = !editable;
    label.append(control);
    return label;
  }));
}

function customFieldValues() {
  const values = {};
  for (const control of customFieldsList.querySelectorAll('[data-custom-field-id]')) {
    const field = appointmentFields.find(item => item.id === control.dataset.customFieldId);
    if (!field) continue;
    if (field.type === 'boolean') values[field.id] = control.value === '' ? null : control.value === 'true';
    else values[field.id] = control.value;
  }
  return values;
}

function openDialog(mode, appointment, slot, plan) {
  if (mode.startsWith('arrival-')) return changeArrival(appointment, mode.slice('arrival-'.length));
  if (mode === 'confirmation') {
    return confirmations.openAppointment(appointment.id, allowed.has('agenda:write'));
  }
  if (mode === 'treatment') return visitTreatment.open(appointment);
  if (mode === 'pinboard') return pinAppointment('copy', appointment);
  if (mode === 'route-sheet' || mode.startsWith('label-')) return printAppointment(mode, appointment);
  if (mode === 'waitlist') return planning.addWaitlist(appointment);
  if (mode === 'reminder') return planning.openReminder(appointment);
  if (mode === 'contact') return contact.open(appointment);
  if (mode === 'checkin-code') return checkin.open(appointment);
  if (mode === 'ortho') {
    return orthoChart.open({ patientId: appointment.patientId, patientName: appointment.patientName,
      date: dayOf(appointment.startMinute), appointmentId: appointment.id });
  }
  if (mode === 'tasks' || mode === 'task-new') {
    return tasks.open({ appointmentId: appointment.id, patientName: appointment.patientName,
      title: t('Contattare {0}', appointment.patientName) }, { create: mode === 'task-new' });
  }
  if (mode === 'alternatives') return planning.openSearch(dayOf(appointment.startMinute), undefined, appointment);
  if (mode === 'create' && (!selectedPatient || selectedPatient.archivedAt)) {
    showMessage(feedback, t(selectedPatient ? 'Riattiva il paziente prima di prenotare.' : 'Seleziona un paziente per prenotare.'), true);
    return;
  }
  edit = { appointment, mode, patient: selectedPatient, plan, waitlistId: slot?.waitlistId };
  householdRecallOpen.hidden = true;
  const labels = formModes[mode];
  const editing = mode === 'create' || mode === 'move' || mode === 'reschedule';
  form.reset();
  fields.hidden = !editing;
  for (const control of fields.querySelectorAll('input, select, textarea')) control.disabled = !editing;
  // Annullamento: mancato o disdetto e destinazione dell'appuntamento, come nel desktop.
  brokenFields.hidden = mode !== 'cancel';
  for (const control of brokenFields.querySelectorAll('input, select')) control.disabled = mode !== 'cancel';
  duration.readOnly = Boolean(slot?.waitlistId);
  document.querySelector('#duration-field').hidden = !editing;
  document.querySelector('#assistant-time-field').hidden = !editing;
  formTitle.textContent = plan ? t('Prenota appuntamento') : labels.title;
  formContext.textContent = appointment
    ? appointment.patientName + (mode === 'delete' ? t(' · questa azione è definitiva.') : '')
    : t('Paziente: ') + selectedPatient.firstName + ' ' + selectedPatient.lastName;
  if (plan) formContext.textContent += ' · ' + t('Piano di cura: {0}', plan.title);
  submit.textContent = labels.button;
  submit.hidden = mode === 'history';
  // Visita pianificata (E01): solo una nuova visita senza richiamo né lista d'attesa, con il pinboard disponibile.
  savePlanned.hidden = !(mode === 'create' && pinboard && !slot?.waitlistId && allowed.has('agenda:create'));
  saveNote.hidden = !(mode === 'create' && !slot?.waitlistId && allowed.has('agenda:create'));
  appointmentHistory.show(appointment?.id, mode === 'history');
  appointmentCommunications.show(mode === 'create' ? null : appointment);
  submit.className = mode === 'delete' ? 'danger' : 'primary';
  showMessage(formFeedback, '');
  if (editing) {
    operatory.replaceChildren(...operatories.filter(chair => !chair.inactive).map(({ id, name }) => new Option(name, id)));
    // Ruoli: gli assistenti non sono operatori della visita; ogni elenco tiene la persona già assegnata.
    const people = (roles, current) => providers.filter(person => roles.includes(person.role ?? 'dentist') || person.id === current)
      .map(({ id, name }) => new Option(name, id));
    providerSelect.replaceChildren(new Option(t('Nessun operatore assegnato'), ''),
      ...people(['dentist', 'hygienist'], appointment?.providerId));
    hygienistSelect.replaceChildren(new Option(t('Nessun igienista'), ''), ...people(['hygienist'], appointment?.hygienistId));
    assistantSelect.replaceChildren(new Option(t('Nessun assistente'), ''), ...people(['assistant'], appointment?.assistantId));
    const booking = slot ?? appointment;
    operatory.value = booking?.operatoryId ?? visibleOperatories().find(chair => !chair.inactive)?.id ?? '';
    if (!operatory.value) operatory.selectedIndex = -1;
    providerSelect.value = booking ? booking.providerId ?? '' : providerFilter.value;
    appointmentDate.value = booking ? localDate(booking.startMinute) : date.value;
    appointmentTime.value = booking ? timeOfDay(localMinuteOfDay(booking.startMinute)) : '09:00';
    appointmentZone.textContent = t('Data e ora nel fuso dello studio: {0}', studioTimeZone());
    // Il tipo propone durata e colore; i tipi disattivati restano visibili solo sugli appuntamenti che li usano già.
    const currentType = appointment ? appointment.typeId : slot?.typeId;
    const offered = appointmentTypes.filter(type => type.active !== false || type.id === currentType);
    appointmentType.replaceChildren(new Option(t('Nessun tipo'), ''), ...offered.map(type => new Option(type.name + ' · ' + t('{0} min', type.minutes), type.id)));
    appointmentType.value = offered.some(type => type.id === currentType) ? currentType : '';
    appointmentType.disabled = mode === 'reschedule';
    document.querySelector('#appointment-type-field').hidden = mode === 'reschedule' || offered.length === 0;
    if (slot?.duration) duration.value = slot.duration;
    else if (appointment?.pattern) duration.value = appointment.pattern.length * 5;
    else duration.value = agendaConfiguration?.preferences.defaultDuration ?? 30;
    const edges = appointment?.pattern ? edgeSlots(appointment.pattern) : { before: 0, after: 0 };
    assistantBefore.value = edges.before * 5;
    assistantAfter.value = edges.after * 5;
    customPattern = appointment?.pattern ?? null;
    renderPatternEditor();
    appointmentNote.value = mode === 'move' ? appointment?.note ?? '' : '';
    document.querySelector('#appointment-note-field').hidden = mode === 'reschedule';
    appointmentNote.disabled = mode === 'reschedule';
    // Scheda dell'appuntamento: nella riprogrammazione la nuova visita parte senza questi campi.
    const card = mode === 'move' ? appointment ?? {} : {};
    cardFields.hidden = mode === 'reschedule';
    for (const control of cardFields.querySelectorAll('input, select')) control.disabled = mode === 'reschedule';
    hygienistSelect.value = card.hygienistId ?? '';
    // Nuova visita: senza operatore scelto valgono operatore e igienista predefiniti della poltrona (G01).
    if (mode === 'create') applyChairDefaults();
    assistantSelect.value = card.assistantId ?? '';
    arrivalTime.value = Number.isSafeInteger(card.requestedArrival) ? timeOfDay(localMinuteOfDay(card.requestedArrival)) : '';
    hygieneFlag.checked = Boolean(card.isHygiene);
    newPatientFlag.checked = Boolean(card.isNewPatient);
    timeLockedFlag.checked = Boolean(card.timeLocked);
    ownColor.checked = Boolean(card.color);
    colorInput.value = card.color ?? appointmentTypes.find(type => type.id === card.typeId)?.color ?? '#2f6f9f';
    colorInput.disabled = mode === 'reschedule' || !ownColor.checked;
    renderCustomFieldControls(mode === 'move' ? appointment?.customFields ?? {} : {}, editing && mode !== 'reschedule');
    customFieldsSection.hidden = customFieldsSection.hidden || mode === 'reschedule';
  }
  appointmentInsurance.show(appointment, appointment?.patientId ?? (mode === 'create' ? selectedPatient.id : null), mode);
  dialog.showModal();
  if (mode === 'reschedule') appointmentDate.value = date.value > appointmentDate.value ? date.value : appointmentDate.value;
  refreshOpeningWarning();
  if (editing) (mode === 'create' ? operatory : appointmentDate).focus();
  else if (mode === 'cancel') brokenFields.querySelector('input').focus();
  else close.focus();
}

function applyChairDefaults() {
  const chair = operatories.find(item => item.id === operatory.value);
  for (const [select, id] of [[providerSelect, chair?.providerId], [hygienistSelect, chair?.hygienistId]]) {
    if (!select.value && id && [...select.options].some(option => option.value === id)) select.value = id;
  }
}

// Elenco delle visite disdette da riprogrammare: riprogramma con il dialogo dell'appuntamento o togli dall'elenco.
async function openUnscheduled() {
  const unscheduledDialog = document.querySelector('#unscheduled-dialog');
  const list = document.querySelector('#unscheduled-list');
  const message = document.querySelector('#unscheduled-feedback');
  const render = appointments => {
    list.replaceChildren(...appointments.map(appointment => {
      const item = document.createElement('li');
      const start = appointment.startMinute * minuteMs;
      const text = document.createElement('span');
      text.textContent = appointment.patientName + ' · ' + zonedDay().format(start) + ' ' + timeFormat().format(start) + ' · '
        + t('{0} min', appointment.pattern.length * 5);
      const again = document.createElement('button');
      again.type = 'button';
      again.textContent = t('Riprogramma');
      again.addEventListener('click', () => {
        unscheduledDialog.close();
        openDialog('reschedule', appointment);
      });
      const drop = document.createElement('button');
      drop.type = 'button';
      drop.textContent = t('Togli dall’elenco');
      drop.addEventListener('click', async () => {
        try {
          render((await request('/api/agenda/' + encodeURIComponent(appointment.id) + '/unscheduled-close', {
            method: 'POST', body: { version: appointment.version } })).appointments);
          showMessage(message, t('Visita tolta dall’elenco.'));
        } catch (error) {
          showMessage(message, error.message, true);
        }
      });
      const pin = document.createElement('button');
      pin.type = 'button';
      pin.textContent = t('Nel pinboard');
      pin.hidden = !pinboard;
      pin.addEventListener('click', () => {
        if (pinAppointment('reschedule', appointment)) unscheduledDialog.close();
      });
      item.append(text, again, pin, drop);
      return item;
    }));
    document.querySelector('#unscheduled-empty').hidden = appointments.length > 0;
  };
  showMessage(message, '');
  list.replaceChildren();
  unscheduledDialog.showModal();
  try {
    render((await request('/api/agenda/unscheduled')).appointments);
  } catch (error) {
    showMessage(message, error.message, true);
  }
}

// Foglio di percorso ed etichette dal menu della scheda: i dati arrivano dal server secondo i permessi dell'utente.
async function printAppointment(mode, appointment) {
  showMessage(feedback, '');
  try {
    const sheet = await request('/api/agenda/' + encodeURIComponent(appointment.id) + '/route-sheet');
    if (mode === 'route-sheet') {
      printSheet('route-sheet', root => renderRouteSheet(root, sheet));
      return;
    }
    const person = mode === 'label-patient' ? sheet.patient : sheet.household;
    const lines = labelLines(person);
    if (!lines) {
      throw new Error(t('Nella scheda di {0} manca l’indirizzo.', person ? person.firstName + ' ' + person.lastName : appointment.patientName));
    }
    printSheet('label', root => renderLabel(root, lines));
  } catch (error) {
    showMessage(feedback, error.message, true);
  }
}

// Stampa dell'agenda del giorno: poltrone, fascia oraria, nota e telefono; vale il filtro di operatore e stato della griglia.
const printDialog = document.querySelector('#agenda-print-dialog');
const printForm = document.querySelector('#agenda-print-form');
const printFeedback = document.querySelector('#agenda-print-feedback');
let printNote = false;

function openAgendaPrint() {
  if (!appointments || !lastDate) return;
  const chairs = document.querySelector('#agenda-print-chairs');
  const legend = chairs.querySelector('legend');
  const shared = sharedView();
  chairs.replaceChildren(legend, ...visibleOperatories('').map(chair => {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.name = 'chair';
    box.value = chair.id;
    box.checked = !chairFilter.value || chairFilter.value === chair.id;
    label.append(box, ' ' + chair.name);
    return label;
  }));
  const opening = Array.isArray(openingHours) ? openingHours[(new Date(lastDate + 'T00:00:00Z').getUTCDay() + 6) % 7] : null;
  printForm.elements.from.value = timeOfDay(opening?.start ?? 8 * 60);
  printForm.elements.to.value = timeOfDay(Math.min(opening?.end ?? 19 * 60, 24 * 60 - 5));
  printForm.elements.phone.disabled = !allowed.has('patients:read') || Boolean(shared && !shared.cardFields.includes('phone'));
  printForm.elements.phone.checked = !printForm.elements.phone.disabled && Boolean(shared);
  printForm.elements.note.disabled = Boolean(shared && !shared.cardFields.includes('note'));
  printForm.elements.note.checked = shared ? shared.cardFields.includes('note') : printNote;
  document.querySelector('#agenda-print-context').textContent = dayFormat.format(new Date(lastDate + 'T00:00:00Z'));
  showMessage(printFeedback, '');
  printDialog.showModal();
}

printDialog.querySelector('[data-close]').addEventListener('click', () => printDialog.close());
printForm.addEventListener('submit', async event => {
  event.preventDefault();
  const day = lastDate;
  const data = new FormData(printForm);
  const from = clockMinute(data.get('from'));
  const to = clockMinute(data.get('to'));
  const note = data.get('note') === 'on';
  const phone = data.get('phone') === 'on';
  if (!sharedView()) printNote = note;
  try {
    let { shown, visibleWindows } = filteredAgenda('');
    if (phone) {
      const fresh = await request('/api/agenda?' + new URLSearchParams({ date: day, include: 'phones,lab' }));
      const updated = new Map(fresh.appointments.map(item => [item.id, item]));
      // Il caso di laboratorio segue la lettura aggiornata: se nel frattempo è stato tolto, la stampa non lo riporta.
      shown = shown.map(({ lab, customFields, ...item }) => {
        const current = updated.get(item.id);
        return { ...item, patientPhone: current?.patientPhone, ...(current?.lab && { lab: current.lab }),
          ...(current?.customFields && { customFields: current.customFields }) };
      });
    }
    const model = agendaPrintModel({
      appointments: shown, operatories: visibleOperatories(''), providers, windows: visibleWindows, appointmentTypes, appointmentFields, date: day,
      operatoryIds: data.getAll('chair'), from, to, note, phone, cardFields: sharedView()?.cardFields,
      completedColor: agendaConfiguration.preferences.completedColor,
    });
    printDialog.close();
    printSheet('agenda', root => renderAgendaPrint(root, model, {
      title: dayFormat.format(new Date(day + 'T00:00:00Z')),
      subtitle: t('Dalle {0} alle {1} · fuso orario {2}', timeOfDay(from), timeOfDay(to), studioTimeZone()),
    }));
  } catch (error) {
    showMessage(printFeedback, error.message, true);
  }
});

// Fogli di percorso di tutte le visite del giorno (Routing Slips): poltrone e fascia scelte, un foglio per pagina.
const routesButton = document.querySelector('#agenda-print-routes');
routesButton.addEventListener('click', async () => {
  if (!printForm.reportValidity()) return;
  const data = new FormData(printForm);
  const [from, to] = ['from', 'to'].map(name => clockMinute(data.get(name)));
  const submit = printForm.querySelector('[type="submit"]');
  showMessage(printFeedback, '');
  routesButton.disabled = submit.disabled = true;
  try {
    const { shown } = filteredAgenda('');
    const model = agendaPrintModel({ appointments: shown, operatories: visibleOperatories(''), providers, windows: [], appointmentTypes, appointmentFields, date: lastDate,
      operatoryIds: data.getAll('chair'), from, to });
    const included = new Set(model.columns.flatMap(column => column.items.map(item => item.id)));
    // Le visite senza scheda paziente non hanno un foglio di percorso.
    const visits = shown.filter(visit => included.has(visit.id) && visit.patientId).sort((a, b) => a.startMinute - b.startMinute);
    if (!visits.length) throw new Error(t('Nessun appuntamento nella fascia scelta.'));
    const sheets = [];
    for (const visit of visits) {
      showMessage(printFeedback, t('Preparazione dei fogli di percorso: {0} di {1}', sheets.length + 1, visits.length));
      sheets.push(await request('/api/agenda/' + encodeURIComponent(visit.id) + '/route-sheet'));
    }
    if (!printDialog.open) return;
    printDialog.close();
    printSheet('route-sheet', root => {
      for (const sheet of sheets) {
        const page = document.createElement('article');
        page.className = 'route-sheet__page';
        renderRouteSheet(page, sheet);
        root.append(page);
      }
    });
  } catch (error) {
    showMessage(printFeedback, error.message, true);
  } finally {
    routesButton.disabled = submit.disabled = false;
  }
});

async function bookFromPlan(plan) {
  const patient = selectedPatient;
  if (!patient || plan.patientId !== patient.id || dialog.open) return;
  if (patient.archivedAt) throw new Error(t('Riattiva il paziente prima di prenotare.'));
  if (!operatories.length && !await loadAgenda(lastDate)) throw new Error(t('Agenda non disponibile'));
  if (selectedPatient?.id === patient.id && activeModule === 'treatment' && !dialog.open) {
    openDialog('create', undefined, undefined, plan);
  }
}

const plannedOpen = document.querySelector('#planned-open');
const plannedDialog = document.querySelector('#planned-dialog');
const plannedFilters = document.querySelector('#planned-filters');
const plannedResults = document.querySelector('#planned-results');
const plannedFeedback = document.querySelector('#planned-feedback');
const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
let plannedSearch = 0;

// Visite pianificate senza orario (E01): nel pinboard per posarle in agenda, oppure tolte dall'elenco.
const plannedVisitsSection = document.querySelector('#planned-visits');
const plannedVisitsList = document.querySelector('#planned-visits-list');
const plannedVisitsFeedback = document.querySelector('#planned-visits-feedback');

async function loadPlannedVisits() {
  plannedVisitsList.replaceChildren();
  plannedVisitsFeedback.textContent = t('Caricamento…');
  try {
    const { visits } = await request('/api/agenda/planned-visits');
    plannedVisitsFeedback.textContent = visits.length ? '' : t('Nessuna visita pianificata.');
    plannedVisitsList.replaceChildren(...visits.map(visit => {
      const row = document.createElement('li');
      const summary = document.createElement('p');
      const type = appointmentTypes.find(item => item.id === visit.typeId);
      summary.textContent = [visit.patientName, t('{0} min', visit.minutes), type && type.name, visit.planTitle && t('Piano di cura: {0}', visit.planTitle),
        visit.note, t('Pianificata il {0}', zonedDay().format(new Date(visit.createdAt)))].filter(Boolean).join(' · ');
      row.append(summary);
      if (pinboard && allowed.has('agenda:create')) {
        const pin = document.createElement('button');
        pin.type = 'button';
        pin.textContent = t('Nel pinboard');
        pin.addEventListener('click', () => {
          if (pinAppointment('planned', visit)) plannedDialog.close();
        });
        row.append(pin);
      }
      if (allowed.has('agenda:write')) {
        const drop = document.createElement('button');
        drop.type = 'button';
        drop.textContent = t('Togli dall’elenco');
        drop.addEventListener('click', async () => {
          drop.disabled = true;
          try {
            await request('/api/agenda/planned-visits/' + encodeURIComponent(visit.id), { method: 'PATCH', body: { removed: true, version: visit.version } });
            await loadPlannedVisits();
            plannedVisitsFeedback.textContent = t('Visita pianificata tolta dall’elenco.');
          } catch (error) {
            drop.disabled = false;
            plannedVisitsFeedback.textContent = error.message;
          }
        });
        row.append(drop);
      }
      return row;
    }));
  } catch (error) {
    plannedVisitsFeedback.textContent = error.message;
  }
}

async function loadPlanned() {
  if (!allowed.has('treatment:read')) return;
  const search = ++plannedSearch;
  plannedResults.replaceChildren();
  plannedFeedback.textContent = t('Caricamento…');
  try {
    const { plans } = await request('/api/agenda/planned?' + new URLSearchParams(new FormData(plannedFilters)));
    if (search !== plannedSearch) return;
    plannedFeedback.textContent = plans.length ? '' : t('Nessun piano da prenotare.');
    for (const plan of plans) {
      const row = document.createElement('li');
      const summary = document.createElement('p');
      summary.textContent = t('{0} · {1} · Accettato il {2} ({3} giorni) · Residuo {4}',
        plan.patientName, plan.title, dayFormat.format(new Date(plan.acceptedDate)), plan.daysSinceAcceptance,
        euro.format(plan.remainingCents / 100));
      const contactInfo = document.createElement('p');
      contactInfo.textContent = plan.lastContactAt
        ? t('Ultimo contatto: {0}', timeFormat().format(new Date(plan.lastContactAt)) + ' · ' + zonedDay().format(new Date(plan.lastContactAt)))
        : t('Nessun contatto registrato.');
      row.append(summary, contactInfo);
      function action(label, run) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = t(label);
        button.addEventListener('click', async () => {
          button.disabled = true;
          try {
            await patientPanel.select(plan.patientId);
            if (selectedPatient?.id !== plan.patientId) throw new Error(t('Paziente non disponibile.'));
            plannedDialog.close();
            await run();
          } catch (error) {
            plannedFeedback.textContent = error.message;
          } finally {
            button.disabled = false;
          }
        });
        row.append(button);
      }
      if (allowed.has('patients:read') && allowed.has('agenda:write') && allowed.has('agenda:create') && allowed.has('workflow:write')) {
        action('Prenota', () => openDialog('create', undefined, undefined, plan));
      }
      if (allowed.has('patients:read')) {
        action('Contatta', async () => {
          if (allowed.has('recalls:read') && allowed.has('recalls:write')) {
            await showModule('recalls');
            document.querySelector('#communication-channel').focus();
          }
        });
      }
      plannedResults.append(row);
    }
  } catch (error) {
    if (search === plannedSearch) plannedFeedback.textContent = error.message;
  }
}

plannedOpen.addEventListener('click', () => {
  plannedFilters.elements.providerId.replaceChildren(new Option(t('Qualsiasi operatore'), ''),
    ...providers.map(person => new Option(person.name, person.id)));
  plannedFilters.hidden = !allowed.has('treatment:read');
  plannedVisitsSection.hidden = false;
  plannedDialog.showModal();
  loadPlanned();
  loadPlannedVisits();
});
plannedFilters.addEventListener('submit', event => { event.preventDefault(); loadPlanned(); });

const householdRecallOpen = document.querySelector('#household-recall-open');
const householdDialog = document.querySelector('#household-recall-dialog');
const householdSearch = document.querySelector('#household-recall-search');
const householdFeedback = document.querySelector('#household-recall-feedback');
const householdResults = document.querySelector('#household-recall-results');
const householdBook = document.querySelector('#household-recall-book');
let householdProposal;
let householdSearchId = 0;

function resetHouseholdProposal() {
  householdSearchId += 1;
  householdProposal = undefined;
  householdBook.disabled = true;
  householdResults.replaceChildren();
  householdFeedback.textContent = '';
}

householdRecallOpen.addEventListener('click', () => {
  resetHouseholdProposal();
  householdSearch.elements.date.value = appointmentDate.value;
  householdSearch.elements.time.value = appointmentTime.value;
  document.querySelector('#household-recall-chairs').replaceChildren(...operatories.filter(chair => !chair.inactive).map(chair => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.name = 'chair';
    input.value = chair.id;
    input.checked = true;
    label.append(input, chair.name);
    return label;
  }));
  householdDialog.showModal();
});
householdSearch.addEventListener('input', resetHouseholdProposal);
householdDialog.addEventListener('close', resetHouseholdProposal);
householdSearch.addEventListener('submit', async event => {
  event.preventDefault();
  resetHouseholdProposal();
  const search = householdSearchId;
  const { recall, household } = edit;
  const fields = new FormData(householdSearch);
  const date = fields.get('date');
  const patientIds = household.map(member => member.patientId);
  const operatoryIds = fields.getAll('chair');
  const notBefore = zonedMinute(date, clockMinute(fields.get('time')));
  const query = new URLSearchParams({ date, notBefore, recallId: recall.id });
  for (const id of patientIds) query.append('patientId', id);
  for (const id of operatoryIds) query.append('operatoryId', id);
  householdFeedback.textContent = t('Caricamento…');
  try {
    const { slots } = await request('/api/agenda/household-recall?' + query);
    if (search !== householdSearchId) return;
    householdProposal = { date, notBefore, patientIds, operatoryIds, recallId: recall.id, expectedSlots: slots };
    householdResults.replaceChildren(...slots.map(slot => {
      const row = document.createElement('li');
      row.textContent = t('{0} · {1} · {2} · {3} min', slot.patientName, timeOfDay(localMinuteOfDay(slot.startMinute)),
        operatories.find(chair => chair.id === slot.operatoryId)?.name ?? slot.operatoryId, slot.duration);
      return row;
    }));
    householdFeedback.textContent = '';
    householdBook.disabled = false;
  } catch (error) {
    if (search === householdSearchId) householdFeedback.textContent = error.message;
  }
});
householdBook.addEventListener('click', async () => {
  const body = householdProposal;
  if (!body) return;
  resetHouseholdProposal();
  for (const control of householdDialog.querySelectorAll('button, input')) control.disabled = true;
  const blockCancel = event => event.preventDefault();
  householdDialog.addEventListener('cancel', blockCancel);
  try {
    await request('/api/agenda/household-recall', { method: 'POST', body });
    householdDialog.close();
    dialog.close();
    stalePatientModules.add('recalls');
    showModule('agenda');
    await Promise.all([loadAgenda(body.date), patientPanel.refresh()]);
    showMessage(feedback, t('Appuntamenti del nucleo prenotati.'));
  } catch (error) {
    householdFeedback.textContent = error.message;
  } finally {
    householdDialog.removeEventListener('cancel', blockCancel);
    for (const control of householdDialog.querySelectorAll('button, input')) control.disabled = control === householdBook;
  }
});

// Prenotazione dal richiamo: apre la scheda del paziente e il dialogo del nuovo appuntamento alla data di scadenza
// (o a oggi se è già passata), alle 9:00 nel fuso dello studio.
async function bookFromRecall(recall) {
  if (dialog.open || !patientPanel) return;
  await patientPanel.select(recall.patientId);
  if (selectedPatient?.id !== recall.patientId) throw new Error(t('Paziente non disponibile.'));
  if (selectedPatient.archivedAt) throw new Error(t('Riattiva il paziente prima di prenotare.'));
  if (!operatories.length && !await loadAgenda(lastDate)) throw new Error(t('Agenda non disponibile'));
  const day = recall.dueDate > studioToday() ? recall.dueDate : studioToday();
  const chair = operatories.find(item => !item.inactive)?.id;
  openDialog('create', undefined, { startMinute: zonedMinute(day, 9 * 60), duration: recall.duration ?? 30, ...(chair && { operatoryId: chair }) });
  const booking = edit;
  booking.recall = recall;
  savePlanned.hidden = true;
  saveNote.hidden = true;
  formContext.textContent += ' · ' + t('Richiamo: {0}', t(recall.title));
  const query = new URLSearchParams({ patientId: recall.patientId, recallId: recall.id });
  try {
    const { recalls } = await request('/api/agenda/household-recall?' + query);
    if (edit === booking && dialog.open) {
      booking.household = recalls;
      householdRecallOpen.hidden = recalls.length < 2;
    }
  } catch (error) {
    if (edit === booking && dialog.open) showMessage(formFeedback, error.message, true);
  }
}

async function saveAppointment(event) {
  event.preventDefault();
  if (saving || !edit || edit.mode === 'history') return;
  const { mode, appointment, patient, plan, waitlistId, recall } = edit;
  const labels = formModes[mode];
  const path = '/api/agenda' + (appointment ? '/' + encodeURIComponent(appointment.id) : '');
  const targetDate = ['create', 'move', 'reschedule'].includes(mode) ? appointmentDate.value : lastDate;
  const slot = {
    operatoryId: operatory.value, providerId: providerSelect.value || null,
    startMinute: zonedMinute(appointmentDate.value, clockMinute(appointmentTime.value)),
  };
  const typeChoice = appointmentType.value || null;
  const card = {
    hygienistId: hygienistSelect.value || null, assistantId: assistantSelect.value || null,
    isHygiene: hygieneFlag.checked, isNewPatient: newPatientFlag.checked, timeLocked: timeLockedFlag.checked,
    color: ownColor.checked ? colorInput.value : null,
    // Arrivo richiesto nello stesso giorno della visita, nel fuso dello studio.
    requestedArrival: arrivalTime.value ? zonedMinute(appointmentDate.value, clockMinute(arrivalTime.value)) : null,
  };
  // In creazione solo i campi compilati; nello spostamento quelli cambiati, con l'arrivo sempre esplicito.
  const cardChanges = previous => Object.fromEntries(Object.entries(card).filter(([key, value]) => previous
    ? key === 'requestedArrival' ? value !== null || Number.isSafeInteger(previous[key]) : (previous[key] ?? (typeof value === 'boolean' ? false : null)) !== value
    : value !== null && value !== false));
  const customValues = appointmentFields.some(field => field.active) ? customFieldValues() : null;
  let updatedVisit;
  const pattern = ['create', 'move', 'reschedule'].includes(mode) ? buildPattern() : '';
  if (pattern === null) {
    showMessage(formFeedback, t('Il tempo dell’assistente deve lasciare almeno 5 minuti all’operatore.'), true);
    return;
  }
  // Uno spostamento conserva il pattern registrato (anche con tempi interni dell'assistente) se durata e tempi non cambiano.
  const keepPattern = appointment?.pattern === pattern;

  saving = true;
  submit.disabled = true;
  close.disabled = true;
  showMessage(formFeedback, '');
  try {
    switch (mode) {
      case 'create':
        await request(path, { method: 'POST', body: {
          ...slot, patientId: patient.id, pattern, ...appointmentInsurance.selection(),
          ...(recall && { recallId: recall.id, recallVersion: recall.version }),
          ...(plan && { planId: plan.id }), ...(typeChoice && { typeId: typeChoice }),
          ...(appointmentNote.value.trim() && { note: appointmentNote.value }), ...cardChanges(),
          ...(customValues && { customFields: customValues }),
        } });
        break;
      case 'move':
        ({ appointment: updatedVisit } = await request(path, { method: 'PATCH', body: {
          ...slot, version: appointment.version, waitlistId, ...appointmentInsurance.selection(),
          ...((appointment.typeId ?? null) !== typeChoice && { typeId: typeChoice }),
          ...((appointment.note ?? '') !== appointmentNote.value.trim() && { note: appointmentNote.value }),
          ...(appointment.pattern && !keepPattern && { pattern }), ...cardChanges(appointment),
          ...(customValues && { customFields: customValues }),
        } }));
        break;
      case 'cancel':
        await request(path, { method: 'PATCH', body: {
          status: 'broken', version: appointment.version,
          brokenKind: form.elements['broken-kind'].value, brokenOutcome: form.elements['broken-outcome'].value,
        } });
        break;
      case 'reschedule':
        await request(path + '/reschedule', { method: 'POST', body: {
          ...slot, version: appointment.version, pattern: keepPattern ? appointment.pattern : pattern,
        } });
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
  if (plan || mode === 'cancel' || mode === 'delete') stalePatientModules.add('treatment');
  if (recall) stalePatientModules.add('recalls');
  if (plan || recall) showModule('agenda');
  const [loaded] = await Promise.all([loadAgenda(targetDate), patientPanel.refresh()]);
  if (loaded) showMessage(feedback, [plan ? t('Appuntamento prenotato e collegato al piano.') : labels.success,
    pattern && openingWarning(slot.startMinute, pattern.length * 5)].filter(Boolean).join(' '));
  const released = mode === 'move' && appointment.pattern ? releasedPart(appointment, updatedVisit)
    : mode === 'cancel' || (mode === 'delete' && appointment.status === 'scheduled') ? releasedPart(appointment) : null;
  if (loaded && released && released.startMinute * minuteMs > Date.now()) {
    vacancy = released;
    releasedSlot.hidden = false;
  }
}

// Salva la struttura della visita senza giorno né ora: tipo, durata, tempi dell'assistente, nota, operatori e indicatori.
savePlanned.addEventListener('click', async () => {
  if (saving || edit?.mode !== 'create' || edit.recall) return;
  const { patient, plan } = edit;
  const pattern = buildPattern();
  if (pattern === null) {
    showMessage(formFeedback, t('Il tempo dell’assistente deve lasciare almeno 5 minuti all’operatore.'), true);
    return;
  }
  const fields = {
    providerId: providerSelect.value || null, hygienistId: hygienistSelect.value || null, assistantId: assistantSelect.value || null,
    isHygiene: hygieneFlag.checked, isNewPatient: newPatientFlag.checked, color: ownColor.checked ? colorInput.value : null,
  };
  const body = {
    patientId: patient.id, pattern, ...(plan && { planId: plan.id }), ...(appointmentType.value && { typeId: appointmentType.value }),
    ...(appointmentNote.value.trim() && { note: appointmentNote.value }),
    ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null && value !== false)),
  };
  saving = true;
  for (const button of [submit, close, savePlanned]) button.disabled = true;
  showMessage(formFeedback, '');
  try {
    const { visit } = await request('/api/agenda/planned-visits', { method: 'POST', body });
    dialog.close();
    if (plan) stalePatientModules.add('treatment');
    modules.clinical.panel?.refreshSummary();
    showMessage(feedback, t('Visita pianificata per {0}: portala nel pinboard da Piani da prenotare.', visit.patientName));
  } catch (error) {
    showMessage(formFeedback, error.message, true);
  } finally {
    saving = false;
    for (const button of [submit, close, savePlanned]) button.disabled = false;
  }
});

// Nota del paziente (E01): poltrona, giorno, ora, durata e testo dal dialogo; il testo è la nota dell'appuntamento.
saveNote.addEventListener('click', async () => {
  if (saving || edit?.mode !== 'create' || edit.recall) return;
  const text = appointmentNote.value.trim();
  if (!text) {
    showMessage(formFeedback, t('Scrivi il testo della nota nel campo Nota.'), true);
    appointmentNote.focus();
    return;
  }
  saving = true;
  for (const button of [submit, close, savePlanned, saveNote]) button.disabled = true;
  showMessage(formFeedback, '');
  const day = appointmentDate.value;
  try {
    await request('/api/agenda/notes', { method: 'POST', body: {
      patientId: edit.patient.id, operatoryId: operatory.value, duration: duration.valueAsNumber,
      startMinute: zonedMinute(day, clockMinute(appointmentTime.value)), text,
    } });
    dialog.close();
    if (await loadAgenda(day)) showMessage(feedback, t('Nota del paziente aggiunta in agenda.'));
  } catch (error) {
    showMessage(formFeedback, error.message, true);
  } finally {
    saving = false;
    for (const button of [submit, close, savePlanned, saveNote]) button.disabled = false;
  }
});

const noteDialog = document.querySelector('#patient-note-dialog');
const noteForm = document.querySelector('#patient-note-form');
const noteText = document.querySelector('#patient-note-text');
const noteDone = document.querySelector('#patient-note-done');
const noteFeedback = document.querySelector('#patient-note-feedback');
let openNote = null;

function openPatientNote(note) {
  openNote = note;
  const editable = allowed.has('agenda:write');
  const start = note.startMinute * minuteMs;
  document.querySelector('#patient-note-context').textContent = [note.patientName, zonedDay().format(start) + ' ' + timeFormat().format(start),
    t('{0} min', note.duration), t('Scritta da {0}', note.createdBy),
    note.doneAt && t('Fatta da {0}', note.doneBy)].filter(Boolean).join(' · ');
  noteText.value = note.text;
  noteDone.checked = Boolean(note.doneAt);
  for (const control of [noteText, noteDone]) control.disabled = !editable;
  document.querySelector('#patient-note-save').hidden = !editable;
  document.querySelector('#patient-note-remove').hidden = !editable;
  showMessage(noteFeedback, '');
  noteDialog.showModal();
}

async function changePatientNote(change, success) {
  try {
    await request('/api/agenda/notes/' + encodeURIComponent(openNote.id), { method: 'PATCH', body: { version: openNote.version, ...change } });
    noteDialog.close();
    if (await loadAgenda(lastDate)) showMessage(feedback, success);
  } catch (error) {
    showMessage(noteFeedback, error.message, true);
  }
}

noteForm.addEventListener('submit', event => {
  event.preventDefault();
  changePatientNote({ text: noteText.value, done: noteDone.checked }, t('Nota del paziente aggiornata.'));
});
document.querySelector('#patient-note-remove').addEventListener('click', () =>
  changePatientNote({ removed: true }, t('Nota del paziente eliminata.')));
document.querySelector('#patient-note-close').addEventListener('click', () => noteDialog.close());

function renderPatternEditor() {
  const editor = document.querySelector('#pattern-editor');
  const pattern = buildPattern();
  editor.replaceChildren();
  if (!pattern) return;
  [...pattern].forEach((slot, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pattern-editor__slot' + (slot === '/' ? ' pattern-editor__slot--assistant' : '');
    button.textContent = slot;
    button.disabled = assistantBefore.disabled;
    button.setAttribute('aria-pressed', String(slot === '/'));
    button.setAttribute('aria-label', t('Minuti {0}–{1}: {2}', index * 5, index * 5 + 5, t(slot === '/' ? 'solo assistente' : 'operatore')));
    button.addEventListener('click', () => {
      const next = [...pattern];
      next[index] = slot === '/' ? 'X' : '/';
      if (!next.includes('X')) {
        showMessage(formFeedback, t('Il tempo dell’assistente deve lasciare almeno 5 minuti all’operatore.'), true);
        return;
      }
      showMessage(formFeedback, '');
      customPattern = next.join('');
      const edges = edgeSlots(customPattern);
      assistantBefore.value = edges.before * 5;
      assistantAfter.value = edges.after * 5;
      renderPatternEditor();
      document.querySelectorAll('#pattern-editor button')[index]?.focus();
    });
    editor.append(button);
  });
}

function releasedPart(before, after) {
  const oldStart = before.startMinute;
  const oldEnd = oldStart + before.pattern.length * 5;
  const result = (startMinute, endMinute) => ({
    operatoryId: before.operatoryId, startMinute, duration: endMinute - startMinute,
  });
  if (!after || after.operatoryId !== before.operatoryId) return result(oldStart, oldEnd);
  const newEnd = after.startMinute + after.pattern.length * 5;
  const leading = result(oldStart, Math.min(oldEnd, after.startMinute));
  const trailing = result(Math.max(oldStart, newEnd), oldEnd);
  const largest = leading.duration >= trailing.duration ? leading : trailing;
  return largest.duration >= 5 ? largest : null;
}

function dayOf(minute) {
  return localDate(minute);
}

async function changeArrival(appointment, status) {
  try {
    await request('/api/agenda/' + appointment.id + '/arrival', {
      method: 'PATCH', body: { version: appointment.version, status },
    });
    if (await loadAgenda(lastDate)) showMessage(feedback, t('Stato di arrivo aggiornato.'));
  } catch (error) {
    if (error.status === 409) await loadAgenda(lastDate);
    showMessage(feedback, error.message, true);
  }
}

// Mese precedente o successivo nella vista mensile: si parte dal primo del mese.
function shiftMonth(day, months) {
  const [year, month] = day.split('-').map(Number);
  const first = new Date(Date.UTC(year, month - 1 + months, 1));
  return first.toISOString().slice(0, 10);
}

function moveDay(days) {
  const adjacentDate = view === 'month' ? shiftMonth(lastDate, days) : addDays(lastDate, days * (view === 'week' ? 7 : 1));
  if (adjacentDate >= date.min && adjacentDate <= date.max) loadAgenda(adjacentDate);
}

const stalePatientModules = new Set();
const tasksButton = document.querySelector('#tasks-open');
const showTaskCounts = counts => {
  tasksButton.textContent = counts.fresh ? t('Attività ({0} · nuove {1})', counts.open, counts.fresh) : counts.open ? t('Attività ({0})', counts.open) : t('Attività');
  tasksButton.classList.toggle('has-due', counts.due > 0);
  tasksButton.setAttribute('aria-label', counts.due ? t('Attività: {0} da fare, {1} scadute o in scadenza oggi', counts.open, counts.due)
    : t('Attività: {0} da fare', counts.open));
};
const orthoChart = mountOrthoChart({ container: document.querySelector('#ortho-chart'), request, can: permission => allowed.has(permission) });
const tasks = mountAgendaTasks({
  container: document.querySelector('#agenda-tasks'), detailContainer: document.querySelector('#task-detail'), request, can: permission => allowed.has(permission),
  getPatient: () => selectedPatient, onCounts: counts => counts ? showTaskCounts(counts) : staffAlerts?.refresh(),
  onOpenPatient(id) {
    patientPanel?.select(id);
    if (allowed.has('patients:read')) showModule('patients');
  },
  onOpenDay(minute) {
    view = 'grid';
    showModule('agenda');
    loadAgenda(localDate(minute));
  },
});
tasksButton.addEventListener('click', () => tasks.open());
// Messaggi interni e avvisi a comparsa, disponibili in ogni modulo.
let staffAlerts;
const staffMessages = mountStaffMessages({ container: document.querySelector('#staff-messages'), request, can: permission => allowed.has(permission),
  onChanged: () => staffAlerts?.refresh() });
const messagesButton = document.querySelector('#staff-messages-open');
messagesButton.addEventListener('click', () => staffMessages.open());
const timeclockButton = document.querySelector('#timeclock-open');
const showClockState = state => {
  timeclockButton.textContent = state === 'home' ? t('Timbrature') : t('Timbrature: {0}', t(stateLabels[state]).toLowerCase());
};
const timeclock = mountTimeclock({ container: document.querySelector('#timeclock'), request, can: permission => allowed.has(permission), onState: showClockState });
timeclockButton.addEventListener('click', () => timeclock.open());
const contact = mountAgendaContact({
  container: document.querySelector('#agenda-contact'), request, can: permission => allowed.has(permission),
  onSent: () => loadAgenda(lastDate),
});
const checkin = mountAgendaCheckin({ container: document.querySelector('#agenda-checkin'), request });
const planning = mountAgendaPlanning({
  container: document.querySelector('#agenda-planning'), request,
  resources: () => ({ providers, operatories, appointmentTypes }),
  canOffer: () => allowed.has('agenda:write') && allowed.has('messages:send'),
  canSendOffer: () => allowed.has('agenda:create') && allowed.has('messages:send'),
  canReadOffers: () => allowed.has('agenda:read'),
  canWrite: () => allowed.has('agenda:write'),
  onArrivalChanged: () => loadAgenda(lastDate),
  onSlot(slot, waiting, moving) {
    if (waiting) {
      openDialog('move', {
        id: waiting.appointmentId, version: waiting.version, patientName: waiting.firstName + ' ' + waiting.lastName,
        startMinute: waiting.startMinute, operatoryId: waiting.operatoryId, pattern: 'X'.repeat(waiting.duration / 5),
      }, { ...slot, waitlistId: waiting.id });
    } else if (moving) {
      openDialog('move', moving, slot);
    } else if (selectedPatient) {
      openDialog('create', undefined, slot);
    } else {
      showMessage(feedback, t('Seleziona un paziente per prenotare.'), true);
      document.querySelector('#patient-query').focus();
    }
  },
});
const appointmentHistory = mountAppointmentHistory({ request, panel: document.querySelector('#appointment-history') });
const appointmentCommunications = mountAppointmentCommunications({
  request, panel: document.querySelector('#appointment-communications'), onContact: visit => contact.open(visit),
});
const confirmations = mountAgendaConfirmations({
  dialog: document.querySelector('#confirmation-dialog'), request, onChanged: () => loadAgenda(lastDate),
});
const conflicts = mountAgendaConflicts({
  dialog: document.querySelector('#conflicts-dialog'), request,
  async onAppointment(day, id) {
    view = 'grid';
    selectPreset('');
    for (const field of [providerFilter, chairFilter, statusFilter]) field.value = '';
    showModule('agenda');
    if (!await loadAgenda(day)) return;
    const card = grid.querySelector('[data-appointment-id="' + CSS.escape(id) + '"]');
    if (!card) {
      showMessage(feedback, t('L’appuntamento non è più visibile in agenda.'), true);
      return;
    }
    card.classList.add('agenda-grid__event--conflict-target');
    card.scrollIntoView({ block: 'center', inline: 'nearest' });
    card.focus({ preventScroll: true });
    card.addEventListener('blur', () => card.classList.remove('agenda-grid__event--conflict-target'), { once: true });
  },
});
const visitTreatment = mountAppointmentTreatment({
  dialog: document.querySelector('#visit-treatment-dialog'),
  request,
  onChanged(completed) {
    stalePatientModules.add('treatment');
    if (completed) {
      stalePatientModules.add('clinical');
      stalePatientModules.add('account');
      patientPanel?.refresh();
    }
    loadAgenda(lastDate);
  },
});
// Comandi della Cartella verso gli altri moduli: ognuno compare solo con i permessi del modulo di arrivo.
const clinicalLinks = {
  available: link => ({
    ortho: () => allowed.has('clinical:read'),
    consent: () => allowed.has('documents:write') && allowed.has('documents:sign'),
    plans: () => allowed.has('treatment:read'),
    newPlan: () => allowed.has('treatment:read') && allowed.has('treatment:write'),
    planned: () => Boolean(pinboard),
  })[link](),
  async open(link, patient) {
    if (link === 'ortho') return orthoChart.open({ patientId: patient.id, patientName: patient.firstName + ' ' + patient.lastName, date: studioToday() });
    if (link === 'planned') {
      if (patient.archivedAt) throw new Error(t('Riattiva il paziente prima di prenotare.'));
      if (!operatories.length && !await loadAgenda(lastDate)) throw new Error(t('Agenda non disponibile'));
      if (selectedPatient?.id === patient.id && activeModule === 'clinical' && !dialog.open) openDialog('create');
      return;
    }
    const module = link === 'consent' ? 'documents' : 'treatment';
    await showModule(module);
    if (activeModule !== module) return;
    if (link === 'consent') document.querySelector('#documents-consent-template').focus();
    if (link === 'newPlan') document.querySelector('#treatment-new').click();
  },
  canPin: () => Boolean(pinboard),
  pin: visit => pinAppointment('planned', visit),
  patientChanged: () => patientPanel?.refresh(),
};
const modules = {
  agenda: { button: document.querySelector('#agenda-module'), section: document.querySelector('#agenda-section') },
  patients: { button: document.querySelector('#patients-module'), section: document.querySelector('#patient-panel'), global: true },
  clinical: { button: document.querySelector('#clinical-module'), section: document.querySelector('#clinical-section'),
    mount: options => mountClinical({ ...options, canWrite: allowed.has('clinical:write'), onBillingChange: () => stalePatientModules.add('account'),
      canSaveImage: allowed.has('documents:write') && allowed.has('documents:create'), onDocumentsChange: () => stalePatientModules.add('documents'),
      onCommunication: () => stalePatientModules.add('recalls'), links: clinicalLinks }) },
  treatment: {
    button: document.querySelector('#treatment-module'), section: document.querySelector('#treatment-section'),
    mount: options => mountTreatment({ ...options, onBook: allowed.has('agenda:write') && allowed.has('workflow:write')
      ? bookFromPlan : undefined }),
  },
  account: { button: document.querySelector('#account-module'), section: document.querySelector('#account-section'),
    mount: options => mountAccount({ ...options, canWrite: allowed.has('account:write') }) },
  documents: {
    button: document.querySelector('#documents-module'), section: document.querySelector('#documents-section'),
    mount: options => mountDocuments({ ...options, canEdit: allowed.has('documents:write'), canLink: allowed.has('agenda:read'),
      onTasks: allowed.has('tasks:read') ? scope => tasks.open(scope) : undefined,
      onImagesChange: () => modules.clinical.panel?.refreshSummary() }),
  },
  recalls: {
    button: document.querySelector('#recalls-module'), section: document.querySelector('#recalls-section'),
    mount: options => mountRecalls({ ...options, onBook: allowed.has('agenda:write') && allowed.has('agenda:create')
      && allowed.has('agenda:read') && allowed.has('patients:read') ? bookFromRecall : undefined,
      canReadMessages: allowed.has('messages:read'), canWriteMessages: allowed.has('messages:write') }),
  },
  messages: { button: document.querySelector('#messages-module'), section: document.querySelector('#messages-section'), global: true,
    mount: options => mountMail({ ...options, selectedPatient: () => selectedPatient }) },
  insurance: { button: document.querySelector('#insurance-module'), section: document.querySelector('#insurance-section'), mount: mountInsurance },
  reports: { button: document.querySelector('#reports-module'), section: document.querySelector('#reports-section'), global: true,
    // Le pratiche in sospeso mostrano pazienti e compagnie: si aprono dalla riga nel modulo Assicurazioni.
    mount: options => mountReports({ ...options, userName, onClaimsCreated: () => modules.insurance.panel?.refreshClaims(), onPatient: allowed.has('patients:read') ? openReportPatient : undefined,
      onClaim: allowed.has('insurance:read') && allowed.has('patients:read') ? openClaim : undefined }) },
  inventory: { button: document.querySelector('#inventory-module'), section: document.querySelector('#inventory-section'), global: true, mount: mountInventory },
  exchange: { button: document.querySelector('#exchange-module'), section: document.querySelector('#exchange-section'),
    mount: options => mountExchange({ ...options, canImport: allowed.has('exchange:write') }) },
  tables: {
    button: document.querySelector('#tables-module'), section: document.querySelector('#tables-section'), global: true,
    mount: options => {
      const panel = mountProcedureTables({
        ...options,
        onCatalogChange: () => ['clinical', 'treatment', 'account', 'insurance'].forEach(name => stalePatientModules.add(name)),
        onDocumentTemplatesChange: () => stalePatientModules.add('documents'),
        agendaDate: () => lastDate,
        agendaSettingsWritable: allowed.has('tables:write'),
        availabilityContainer: document.querySelector('#tables-availability-editor'),
        onAvailabilityChange: () => { if (allowed.has('agenda:read')) loadAgenda(lastDate); },
        onOpenConflicts: allowed.has('agenda:read') ? () => conflicts.open(29) : undefined,
      });
      mountProgramLinkTable({ ...options, onChanged: () => programLinks?.refresh() });
      mountPatientTables({ ...options, canWrite: allowed.has('tables:write') });
      if (allowed.has('users:manage')) mountUsers({ request, container: options.container });
      mountMailSettings({ request, container: options.container });
      mountReportSettings({ request, container: options.container });
      if (allowed.has('backup:create')) mountBackups({ request, container: options.container });
      return panel;
    },
  },
  audit: { button: document.querySelector('#audit-module'), section: document.querySelector('#audit-section'), global: true },

};
let activeModule;
let programLinks;
let auditGeneration = 0;
let auditNext = null;
const auditCategoryNames = new Map();

async function showAudit(before = null) {
  const generation = ++auditGeneration;
  const state = document.querySelector('#audit-state');
  const list = document.querySelector('#audit-list');
  const filters = document.querySelector('#audit-filters');
  const first = document.querySelector('#audit-first');
  const older = document.querySelector('#audit-next');
  const csv = document.querySelector('#audit-csv');
  const query = new URLSearchParams({ page: '1' });
  for (const [key, value] of new FormData(filters)) {
    if (value) query.set(key, value);
  }
  if (before !== null) query.set('before', before);
  auditNext = null;
  first.disabled = true;
  older.disabled = true;
  csv.removeAttribute('href');
  list.replaceChildren();
  showMessage(state, t('Caricamento degli eventi…'));
  // Riepilogo e nomi delle categorie arrivano insieme, prima dell'elenco.
  const filtersOnly = new URLSearchParams(query);
  for (const key of ['page', 'before']) filtersOnly.delete(key);
  await showAuditSummary(filtersOnly, generation);
  if (generation !== auditGeneration) return;
  try {
    const { events, next } = await request('/api/audit?' + query);
    if (generation !== auditGeneration) return;
    list.replaceChildren(...events.map(event => {
      const row = document.createElement('tr');
      for (const value of [auditDate.format(new Date(event.occurredAt)), event.actor ?? '—', t(auditCategoryNames.get(event.category) ?? 'Altre operazioni'), event.operation]) {
        appendCell(row, value);
      }
      if (event.targetId) {
        const reference = row.insertCell();
        const filterByReference = document.createElement('button');
        filterByReference.type = 'button';
        filterByReference.textContent = event.targetId;
        filterByReference.setAttribute('aria-label', t('Filtra per riferimento {0}', event.targetId));
        filterByReference.addEventListener('click', () => {
          filters.elements.targetId.value = event.targetId;
          filters.elements.targetId.focus();
          showAudit();
        });
        reference.append(filterByReference);
      } else {
        appendCell(row, '—');
      }
      appendCell(row, event.status);
      // Dettaglio: campo, valore precedente e nuovo valore.
      const detail = row.insertCell();
      if (event.changes) {
        const items = document.createElement('ul');
        items.className = 'audit-changes';
        for (const [field, [was, now]] of Object.entries(event.changes)) {
          const item = document.createElement('li');
          item.textContent = t('{0}: {1} → {2}', field, was === null || was === '' ? '—' : String(was), now === null || now === '' ? '—' : String(now));
          items.append(item);
        }
        detail.append(items);
      } else {
        detail.textContent = '—';
      }
      return row;
    }));
    auditNext = next;
    csv.href = '/api/audit.csv?' + filtersOnly;
    first.disabled = before === null;
    older.disabled = next === null;
    showMessage(state, events.length ? '' : t('Nessun evento registrato.'));
  } catch (error) {
    if (generation === auditGeneration) showMessage(state, error.message, true);
  }
}

async function showAuditSummary(filters, generation) {
  const range = new URLSearchParams();
  for (const key of ['from', 'to', 'targetId']) if (filters.get(key)) range.set(key, filters.get(key));
  try {
    const { operations, categories = [], deniedActors, alerts = [] } = await request('/api/audit/summary?' + range);
    if (generation !== auditGeneration) return;
    const categoryFilter = document.querySelector('#audit-filters').elements.category;
    if (categoryFilter.options.length === 1) {
      categoryFilter.append(...categories.map(({ id, label }) => new Option(t(label), id)));
      for (const { id, label } of categories) auditCategoryNames.set(id, label);
    }
    document.querySelector('#audit-categories').replaceChildren(...categories.map(({ id, label, description, total, denied, errors }) => {
      const row = document.createElement('tr');
      const filter = document.createElement('button');
      filter.type = 'button';
      filter.textContent = t(label);
      filter.setAttribute('aria-label', t('Filtra per categoria {0}', t(label)));
      filter.addEventListener('click', () => {
        categoryFilter.value = id;
        categoryFilter.focus();
        showAudit();
      });
      row.insertCell().append(filter);
      for (const value of [t(description), total, denied, errors]) appendCell(row, value);
      return row;
    }));
    const alertText = {
      'many-targets': entry => t('{0}: {1} schede diverse in un’ora ({2})', entry.actor, entry.total, auditDate.format(new Date(entry.at))),
      'off-hours': entry => t('{0}: {1} eventi fuori orario, ultimo {2}', entry.actor, entry.total, auditDate.format(new Date(entry.at))),
      denied: entry => t('{0}: {1} accessi negati, ultimo {2}', entry.actor ?? '—', entry.total, auditDate.format(new Date(entry.at))),
    };
    document.querySelector('#audit-alerts').replaceChildren(...(alerts.length ? alerts.map(entry => {
      const item = document.createElement('li');
      item.textContent = alertText[entry.kind](entry);
      return item;
    }) : [Object.assign(document.createElement('li'), { textContent: t('Nessuna segnalazione nel periodo.') })]));
    document.querySelector('#audit-operations').replaceChildren(...operations.slice(0, 20).map(entry => {
      const row = document.createElement('tr');
      for (const value of [entry.operation, entry.total, entry.denied, entry.errors]) appendCell(row, value);
      return row;
    }));
    document.querySelector('#audit-denied').replaceChildren(...deniedActors.map(entry => {
      const row = document.createElement('tr');
      for (const value of [entry.actor ?? '—', entry.denied, auditDate.format(new Date(entry.lastAt))]) appendCell(row, value);
      return row;
    }));
  } catch {
    // Il riepilogo è accessorio: l'elenco degli eventi resta disponibile.
  }
}

async function verifyAudit() {
  const output = document.querySelector('#audit-integrity');
  showMessage(output, t('Verifica in corso…'));
  try {
    const { ok, checked, brokenAt } = await request('/api/audit/verify');
    showMessage(output, ok ? t('Catena integra: {0} eventi verificati.', checked)
      : t('Catena interrotta all’evento {0}: il registro è stato modificato.', brokenAt), !ok);
  } catch (error) {
    showMessage(output, error.message, true);
  }
}

// Apre la pratica dal report delle pratiche in sospeso: scheda del paziente, poi modulo Assicurazioni sulla pratica.
async function openClaim(patientId, claimId) {
  await patientPanel?.select(patientId);
  modules.insurance.panel?.focusClaim(claimId);
  showModule('insurance');
}

// Dalla riga di un report alla scheda del paziente, nel modulo più utile tra quelli consentiti.
async function openReportPatient(patientId, module) {
  await patientPanel?.select(patientId);
  const target = [module, 'clinical', 'account', 'insurance', 'treatment', 'recalls'].find(name => name && allowed.has(name + ':read'));
  showModule(target ?? 'patients');
  window.scrollTo({ top: 0 });
}

function showModule(module) {
  const refreshPatientModule = (module === 'insurance' && activeModule !== module)
    || stalePatientModules.delete(module);
  activeModule = module;
  patientBar?.setModule(module);
  for (const [name, { button, section }] of Object.entries(modules)) {
    const active = name === module;
    section.hidden = !active;
    button.setAttribute('aria-pressed', String(active));
  }
  document.querySelector('#workspace-head').hidden = module !== 'agenda';
  if (module === 'agenda') renderAgenda();
  else if (module === 'audit') showAudit();
  else if (module && modules[module].global) modules[module].panel?.select();
  else if (module) return modules[module].panel.select(selectedPatient ?? null, { force: refreshPatientModule });
}

// Orari di apertura dello studio per ombreggiare le ore di chiusura nella griglia.
let openingHours;
let userName = '';
let lastWeekStart;

async function startAgenda(session) {
  useStudioZone(session.studio?.timeZone);
  openingHours = session.studio?.openingHours;
  userName = session.user.name;
  lastDate = studioToday();
  allowed = new Set(session.permissions);
  viewStorageKey = 'opendental-agenda-view:' + session.user.id;
  try { selectedPreset = localStorage.getItem(viewStorageKey) ?? ''; } catch { /* preferenza non disponibile */ }
  insuranceVerification.show();
  document.body.classList.toggle('no-data-export', !allowed.has('data:export'));
  accessMode = session.mode;
  watchSession(session.session);
  // Le schermate leggono le voci dalle Definizioni: si caricano prima di costruire i moduli.
  let definitionsError;
  if (allowed.has('definitions:read')) await loadDefinitions(request).catch(error => { definitionsError = error; });
  onDefinitions(() => {
    for (const name of ['clinical', 'treatment', 'account', 'documents', 'insurance']) stalePatientModules.add(name);
    renderAgenda();
  });
  bindDefinitions(statusFilter, 'confirmation-status', { includeInactive: true });
  if (definitionsError) showMessage(feedback, definitionsError.message, true);
  document.querySelector('.demo').hidden = inProduction || session.mode === 'oidc';
  document.querySelector('#new-patient').hidden = !allowed.has('patients:write');
  createButton.hidden = !allowed.has('agenda:write') || !allowed.has('agenda:create');
  tasksButton.hidden = !allowed.has('tasks:read');
  messagesButton.hidden = !allowed.has('intercom:read');
  timeclockButton.hidden = !allowed.has('timeclock:use');
  if (['tasks:read', 'intercom:read', 'timeclock:use', 'backup:create'].some(permission => allowed.has(permission))) staffAlerts = mountStaffAlerts({
    onCounts: showTaskCounts, onClock: showClockState, onOpenTask: id => tasks.openTask(id),
    onReadTask: id => request('/api/tasks/' + encodeURIComponent(id) + '/read', { method: 'POST', body: {} }).catch(() => {}).finally(() => staffAlerts.refresh()),
    onAcknowledge: id => staffMessages.acknowledge(id), onReply: allowed.has('intercom:write') ? message => staffMessages.open(message) : undefined,
    onMessagesChange: () => staffMessages.refresh(),
    onOpenBackups() {
      if (!allowed.has('tables:read')) return;
      showModule('tables');
      const backups = document.querySelector('#backups');
      backups.open = true;
      backups.scrollIntoView({ block: 'start' });
    },
  });
  plannedOpen.hidden = !allowed.has('treatment:read') && !allowed.has('agenda:read');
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
  document.querySelector('#audit-refresh').addEventListener('click', () => showAudit());
  document.querySelector('#audit-verify').addEventListener('click', verifyAudit);
  document.querySelector('#audit-first').addEventListener('click', () => showAudit());
  document.querySelector('#audit-next').addEventListener('click', () => showAudit(auditNext));
  document.querySelector('#audit-filters').addEventListener('submit', event => { event.preventDefault(); showAudit(); });
  const auditSelectedPatient = document.querySelector('#audit-selected-patient');
  auditSelectedPatient.hidden = !allowed.has('patients:read');
  auditSelectedPatient.addEventListener('click', () => {
    if (!selectedPatient) return;
    document.querySelector('#audit-filters').elements.targetId.value = selectedPatient.id;
    showAudit();
  });
  if (allowed.has('patients:read')) patientBar = mountPatientBar({
    request, userId: session.user.id, onSelect: id => patientPanel.select(id), onOpen: () => showModule('patients'),
    moduleActions: Object.fromEntries(Object.entries({
      agenda: agendaActions, clinical: clinicalActions, treatment: treatmentActions, account: accountActions, documents: documentsActions,
      recalls: recallsActions, messages: mailActions, insurance: insuranceActions, reports: reportsActions, inventory: inventoryActions,
      exchange: exchangeActions, tables: tablesActions, audit: auditActions,
    }).filter(([name]) => available.includes(name)).map(([name, actions]) => [name, { container: modules[name].section, ...actions }])),
    onSearchAll(text) {
      showModule('patients');
      patientPanel.find(text);
    },
  });
  document.querySelector('.module-nav').hidden = available.length === 0;
  document.querySelector('#no-modules').hidden = available.length > 0;
  const insuranceLink = new URLSearchParams(location.search).has('insuranceStatus') && available.includes('insurance');
  showModule(insuranceLink ? 'insurance' : available[0]);
  if (allowed.has('programs:launch')) {
    // Barre dei programmi nella scheda paziente e, se visibili, in Cartella clinica e Documenti.
    const targets = { patient: document.querySelector('#patient-program-links') };
    for (const name of ['clinical', 'documents']) {
      if (!available.includes(name)) continue;
      const bar = targets.patient.cloneNode();
      bar.id = name + '-program-links';
      modules[name].section.prepend(bar);
      targets[name] = bar;
    }
    programLinks = mountProgramLinks({ request, targets });
  }
  if (allowed.has('patients:read')) patientPanel = mountPatients({
    request,
    canWrite: allowed.has('patients:write'),
    canMerge: allowed.has('patients:merge'),
    messaging: allowed.has('messages:read') ? { canWrite: allowed.has('messages:write'), canBook: allowed.has('agenda:write') } : undefined,
    onModule(module) { if (allowed.has(module + ':read')) return showModule(module); },
    canDelete: allowed.has('patients:delete') && allowed.has('patients:read'),
    canArchive: allowed.has('patients:archive') && allowed.has('patients:write'),
    onRegistrationChanged(before, after) {
      if (allowed.has('agenda:read')) loadAgenda(lastDate);
      if ((before.feeScheduleId ?? '') === (after.feeScheduleId ?? '')) return;
      // Con un altro listino cambiano i prezzi proposti da Contabilità e Piani di cura.
      for (const name of ['account', 'treatment']) {
        if (activeModule === name) modules[name].panel.select(selectedPatient, { force: true });
        else stalePatientModules.add(name);
      }
    },
    onSelect(patient) {
      selectedPatient = patient;
      patientBar.show(patient);
      modules.documents.panel?.patientChanged(patient);
      programLinks?.select(patient);
      auditSelectedPatient.disabled = !patient;
      updateCreateButton();
      if (activeModule && !modules[activeModule].global) modules[activeModule].panel?.select(patient);
    },
    // Le azioni di arrivo restano alla sala d'attesa del giorno.
    appointmentActions: appointment => allowed.has('agenda:read')
      ? appointmentActions(appointment).filter(([, mode]) => !mode.startsWith('arrival-')) : [],
    onAppointmentAction: (mode, appointment) => openDialog(mode, appointment),
    onAppointment(appointment) {
      const targetDate = localDate(appointment.startMinute);
      showModule('agenda');
      loadAgenda(targetDate);
      heading.scrollIntoView({ block: 'center' });
    },
  });
  for (const [button, selectedView] of [[gridButton, 'grid'], [listButton, 'list'], [weekButton, 'week'], [monthButton, 'month']]) {
    button.addEventListener('click', () => applyAgendaView(selectedView));
  }
  if (allowed.has('agenda:write')) mountSavedViews(presets, {
    request,
    readView: () => ({ view, providerId: providerFilter.value || null, operatoryId: chairFilter.value || null, status: statusFilter.value }),
    applyView: applyPersonal,
    onChange: () => loadAgenda(lastDate),
  });
  viewSelect.addEventListener('change', () => {
    const value = viewSelect.value;
    const personal = agendaConfiguration.personalViews.find(item => 'personal:' + item.id === value);
    if (personal) return applyPersonal(personal);
    for (const field of [providerFilter, chairFilter, statusFilter]) field.value = '';
    selectPreset(value);
    loadAgenda(lastDate);
  });
  for (const field of [appointmentDate, appointmentTime, duration]) field.addEventListener('input', refreshOpeningWarning);
  // Preferenza locale per utente: di serie i posti liberi si mostrano.
  showFreeKey = 'opendental-show-free:' + (session.user?.name ?? '');
  try { showFree = localStorage.getItem(showFreeKey) !== 'false'; } catch { showFree = true; }
  showFreeInput.checked = showFree;
  showFreeInput.addEventListener('change', () => {
    showFree = showFreeInput.checked;
    try { localStorage.setItem(showFreeKey, String(showFree)); } catch { /* preferenza non salvata */ }
    renderAgenda();
  });
  for (const field of [providerFilter, chairFilter, statusFilter]) field.addEventListener('change', renderAgenda);
  clearFilters.addEventListener('click', () => {
    for (const field of [providerFilter, chairFilter, statusFilter]) field.value = '';
    renderAgenda();
  });
  releasedSlot.querySelector('button').addEventListener('click', () => { if (vacancy) planning.openMatches(vacancy); });
  const openings = document.querySelector('#openings-open');
  const waitlist = document.querySelector('#waitlist-open');
  const availability = document.querySelector('#availability-open');
  openings.hidden = !allowed.has('agenda:write');
  waitlist.hidden = !allowed.has('agenda:read');
  availability.hidden = !allowed.has('tables:write');
  openings.addEventListener('click', () => planning.openSearch(lastDate));
  waitlist.addEventListener('click', () => planning.openWaitlist());
  document.querySelector('#agenda-print-open').addEventListener('click', openAgendaPrint);
  document.querySelector('#arrivals-open').addEventListener('click',
    () => planning.openArrivals(lastDate, allowed.has('agenda:write')));
  const onlineRequests = document.querySelector('#online-requests-open');
  onlineRequests.hidden = !allowed.has('agenda:write') || !allowed.has('agenda:online');
  if (allowed.has('agenda:write') && allowed.has('agenda:online')) {
    mountOnlineRequests({
      dialog: document.querySelector('#online-requests-dialog'), opener: onlineRequests, request,
      canWrite: true, canRegister: allowed.has('patients:write'), resources: () => ({ providers, operatories }),
      onChanged: () => { loadAgenda(lastDate); patientPanel?.refresh(); },
    });
  }
  availability.addEventListener('click', () => modules.tables.panel.openAvailability());
  if (allowed.has('agenda:write') && allowed.has('agenda:create')) {
    pinboard = createPinboard({
      section: document.querySelector('#agenda-pinboard'), storageKey: 'opendental-pinboard:' + (session.user?.name ?? ''),
      chairs: () => operatories, currentDate: () => lastDate, slotAt: gridSlotAt, onPlace: placePinned,
    });
  }
  const unscheduledOpen = document.querySelector('#unscheduled-open');
  unscheduledOpen.hidden = !allowed.has('agenda:write');
  unscheduledOpen.addEventListener('click', openUnscheduled);
  document.querySelector('#unscheduled-close').addEventListener('click', () => document.querySelector('#unscheduled-dialog').close());

  form.addEventListener('submit', saveAppointment);
  ownColor.addEventListener('change', () => { colorInput.disabled = !ownColor.checked; });
  operatory.addEventListener('change', () => { if (edit?.mode === 'create') applyChairDefaults(); });
  appointmentType.addEventListener('change', () => {
    const type = appointmentTypes.find(item => item.id === appointmentType.value);
    if (type && !duration.readOnly) {
      duration.value = type.minutes;
      // Schema del tipo (G02): tempi dell'assistente all'inizio e alla fine.
      assistantBefore.value = type.assistantBefore ?? 0;
      assistantAfter.value = type.assistantAfter ?? 0;
      customPattern = null;
      renderPatternEditor();
    }
    refreshOpeningWarning();
  });
  for (const input of [duration, assistantBefore, assistantAfter]) {
    input.addEventListener('input', () => {
      customPattern = null;
      renderPatternEditor();
    });
  }
  dialog.addEventListener('cancel', (event) => {
    if (saving) event.preventDefault();
  });
  close.addEventListener('click', () => dialog.close());
  createButton.addEventListener('click', () => openDialog('create'));
  document.querySelector('#confirmations-open').addEventListener('click',
    () => confirmations.openList(lastDate, allowed.has('agenda:write')));
  document.querySelector('#conflicts-open').addEventListener('click', () => conflicts.open());
  previous.addEventListener('click', () => moveDay(-1));
  next.addEventListener('click', () => moveDay(1));
  document.querySelector('#today').addEventListener('click', () => loadAgenda(studioToday()));
  date.addEventListener('change', () => {
    if (date.value && date.validity.valid) loadAgenda(date.value);
    else date.value = lastDate;
  });
  if (allowed.has('agenda:read')) loadAgenda(studioToday());
}

function applyAgendaView(selectedView) {
  // Giorno, settimana e mese leggono dati diversi: cambiando gruppo si ricarica.
  const span = name => name === 'week' || name === 'month' ? name : 'day';
  const reload = span(view) !== span(selectedView) || (selectedView === 'grid' && view !== 'grid' && sharedView()?.cardFields.includes('phone'));
  view = selectedView;
  if (reload) loadAgenda(lastDate);
  else renderAgenda();
}

const session = await initializeAccess();
if (session) startAgenda(session);
