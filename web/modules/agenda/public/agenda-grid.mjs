import { locale, t } from './i18n.mjs';
import { confirmationLabel } from './agenda-confirmations.mjs';
import { availabilityLabel } from './agenda-availability.mjs';
import { arrivalLabel } from './agenda-planning.mjs';

const minutesPerDay = 24 * 60;
const millisecondsPerMinute = 60_000;
const pixelsPerMinute = 1.2;
const minimumCardHeight = 32;
const utcTime = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', timeStyle: 'short' });
const utcDateTime = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', dateStyle: 'short', timeStyle: 'short' });

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function trackAppointments(appointments, dayStart) {
  const dayEnd = dayStart + minutesPerDay;
  const items = [];
  for (const appointment of appointments) {
    const start = appointment.startMinute;
    const end = start + appointment.pattern.length * 5;
    if (start >= dayEnd || end <= dayStart) continue;
    const top = (Math.max(start, dayStart) - dayStart) * pixelsPerMinute;
    const bottom = (Math.min(end, dayEnd) - dayStart) * pixelsPerMinute;
    items.push({ appointment, start, end, top, height: Math.max(bottom - top, minimumCardHeight) });
  }
  items.sort((left, right) => left.top - right.top
    || Number(left.appointment.status === 'broken') - Number(right.appointment.status === 'broken')
    || right.height - left.height);

  let width = 1;
  let group = [];
  let ends = [];
  let groupEnd = 0;
  function finishGroup() {
    width = Math.max(width, ends.length);
    for (const item of group) item.lanes = ends.length;
    group = [];
    ends = [];
    groupEnd = 0;
  }

  for (const item of items) {
    if (item.top >= groupEnd && group.length) finishGroup();
    const available = ends.findIndex(end => end <= item.top);
    item.lane = available === -1 ? ends.length : available;
    ends[item.lane] = item.top + item.height;
    groupEnd = Math.max(groupEnd, ends[item.lane]);
    group.push(item);
  }
  finishGroup();
  return { items, width };
}

function minuteLabel(minute, dayStart) {
  if (minute === dayStart + minutesPerDay) return '24:00';
  return minute < dayStart || minute > dayStart + minutesPerDay
    ? utcDateTime.format(minute * millisecondsPerMinute)
    : utcTime.format(minute * millisecondsPerMinute);
}

export function appointmentStatusLabel(status) {
  if (status === 'completed') return t('Appuntamento completato');
  return status === 'broken' ? t('Annullato') : t('Prenotato');
}

function showActions(popover, button, item, chairName, provider, dayStart, actionsFor, onAction) {
  const { appointment, start, end } = item;
  const heading = element('h3', 'agenda-grid__popover-name', appointment.patientName);
  const when = minuteLabel(start, dayStart) + '–' + minuteLabel(end, dayStart);
  const details = element('p', 'agenda-grid__popover-details', [chairName, when + ' UTC', provider].filter(Boolean).join(' · '));
  const status = element('p', 'agenda-grid__popover-status', [
    appointmentStatusLabel(appointment.status),
    ...(appointment.arrivalStatus ? [arrivalLabel(appointment.arrivalStatus)] : []),
    ...(appointment.confirmationStatus ? [confirmationLabel(appointment.confirmationStatus)] : []),
  ].join(' · '));
  const actions = element('div', 'agenda-grid__popover-actions');
  for (const [label, mode] of actionsFor(appointment)) {
    const action = element('button', 'agenda-grid__popover-action', label);
    action.type = 'button';
    action.setAttribute('aria-label', label + t(' appuntamento di ') + appointment.patientName);
    action.addEventListener('click', () => {
      popover.hidePopover();
      button.focus();
      onAction(mode, appointment);
    });
    actions.append(action);
  }
  const close = element('button', 'agenda-grid__popover-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', t('Chiudi azioni appuntamento'));
  close.addEventListener('click', () => {
    popover.hidePopover();
    button.focus();
  });
  popover.replaceChildren(heading, details, status, actions, close);
  popover.showPopover({ source: button });
  const initialFocus = actions.firstElementChild ?? close;
  initialFocus.focus();
}

function renderCard(item, chairName, provider, dayStart, popover, actionsFor, onAction) {
  const { appointment, start, end, top, height, lane, lanes } = item;
  const broken = appointment.status === 'broken';
  const range = (start < dayStart ? '← ' : '') + utcTime.format(Math.max(start, dayStart) * millisecondsPerMinute)
    + '–' + (end >= dayStart + minutesPerDay ? '24:00' : utcTime.format(end * millisecondsPerMinute))
    + (end > dayStart + minutesPerDay ? ' →' : '');
  const button = element('button', 'agenda-grid__event' + (broken ? ' agenda-grid__event--broken' : ''));
  button.type = 'button';
  if (appointment.confirmationStatus) button.dataset.confirmation = appointment.confirmationStatus;
  button.style.setProperty('--event-top', top + 'px');
  button.style.setProperty('--event-height', height + 'px');
  button.style.setProperty('--event-lane', lane);
  button.style.setProperty('--event-lanes', lanes);
  const realRange = minuteLabel(start, dayStart) + '–' + minuteLabel(end, dayStart);
  const confirmation = appointment.confirmationStatus ? confirmationLabel(appointment.confirmationStatus) : '';
  const arrival = appointment.arrivalStatus && arrivalLabel(appointment.arrivalStatus);
  const description = [appointment.patientName, chairName, provider, realRange + ' UTC',
    appointmentStatusLabel(appointment.status), arrival, confirmation].filter(Boolean).join(', ');
  button.setAttribute('aria-label', t('Azioni per ') + description);
  button.title = description;
  const title = element('span', 'agenda-grid__event-name', appointment.patientName);
  const prefix = appointment.status === 'scheduled' ? '' : appointmentStatusLabel(appointment.status) + ' · ';
  const time = element('span', 'agenda-grid__event-time', [prefix + range, provider, arrival, confirmation].filter(Boolean).join(' · '));
  button.append(title, time);
  button.addEventListener('click', () => showActions(popover, button, item, chairName, provider, dayStart, actionsFor, onAction));
  return button;
}

function renderRuler() {
  const ruler = element('div', 'agenda-grid__ruler');
  ruler.setAttribute('aria-hidden', 'true');
  ruler.append(element('div', 'agenda-grid__heading', 'UTC'));
  for (let hour = 0; hour <= 24; hour++) {
    ruler.append(element('div', 'agenda-grid__hour', String(hour).padStart(2, '0') + ':00'));
  }
  return ruler;
}

export function renderAgendaGrid(container, { appointments, operatories, providers = [], windows = [], date, actionsFor, onAction, onSlot }) {
  const oldViewport = container.querySelector('.agenda-grid__viewport');
  const keepScroll = oldViewport?.dataset.date === date;
  const scrollLeft = oldViewport?.scrollLeft ?? 0;
  const scrollTop = oldViewport?.scrollTop ?? 0;
  const dayStart = Date.parse(date + 'T00:00:00Z') / millisecondsPerMinute;
  const byChair = new Map(operatories.map(({ id }) => [id, []]));
  const providerNames = new Map(providers.map(({ id, name }) => [id, name]));
  for (const appointment of appointments) byChair.get(appointment.operatoryId)?.push(appointment);

  const viewport = element('div', 'agenda-grid__viewport');
  viewport.dataset.date = date;
  viewport.tabIndex = 0;
  viewport.setAttribute('role', 'region');
  viewport.setAttribute('aria-label', t('Agenda per poltrona, orari in UTC'));
  const canvas = element('div', 'agenda-grid__canvas');
  const popover = element('div', 'agenda-grid__popover');
  popover.popover = 'auto';
  popover.setAttribute('role', 'region');
  popover.setAttribute('aria-label', t('Azioni appuntamento'));

  canvas.append(renderRuler());
  let first = Infinity;
  for (const { id, name } of operatories) {
    const { items, width } = trackAppointments(byChair.get(id), dayStart);
    const column = element('section', 'agenda-grid__column');
    column.style.setProperty('--chair-lanes', width);
    column.setAttribute('aria-label', name);
    const heading = element('h3', 'agenda-grid__heading', name);
    const track = element('div', 'agenda-grid__track');
    if (onSlot) {
      const add = element('button', 'agenda-grid__add', '+');
      add.type = 'button';
      add.setAttribute('aria-label', t('Prenota in ') + name);
      add.title = t('Prenota in ') + name;
      add.addEventListener('click', () => onSlot({ operatoryId: id, startMinute: dayStart + 9 * 60 }));
      heading.append(add);
      track.classList.add('agenda-grid__track--bookable');
      track.addEventListener('click', event => {
        if (event.target !== track) return;
        const minute = (event.clientY - track.getBoundingClientRect().top) / pixelsPerMinute;
        if (minute < 0 || minute >= minutesPerDay) return;
        onSlot({ operatoryId: id, startMinute: dayStart + Math.floor(minute / 5) * 5 });
      });
    }
    for (const window of windows.filter(window => window.kind === 'block' && window.operatoryId === id)) {
      const top = (window.startMinute - dayStart) * pixelsPerMinute;
      const height = (window.endMinute - window.startMinute) * pixelsPerMinute;
      const informational = window.blocking === 0;
      const block = element('span', 'agenda-grid__block' + (informational ? ' agenda-grid__block--informative' : ''),
        window.reason || t(informational ? 'Fascia informativa' : 'Blocco'));
      block.title = availabilityLabel(window, providers, operatories);
      block.style.top = top + 'px';
      block.style.height = height + 'px';
      track.append(block);
      first = Math.min(first, top);
    }
    for (const item of items) {
      first = Math.min(first, item.top);
      track.append(renderCard(item, name, providerNames.get(item.appointment.providerId), dayStart, popover, actionsFor, onAction));
    }
    column.append(heading, track);
    canvas.append(column);
  }
  viewport.append(canvas, popover);
  container.replaceChildren(viewport);
  const initialHour = Number.isFinite(first) ? Math.max(0, Math.floor(first / 72) - 1) : 8;
  viewport.scrollLeft = keepScroll ? scrollLeft : 0;
  viewport.scrollTop = keepScroll ? scrollTop : initialHour * 72;
}
