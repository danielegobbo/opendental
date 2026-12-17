import { locale, t } from './i18n.mjs';
import { confirmationLabel } from './agenda-confirmations.mjs';
import { definitionColor } from './definitions.mjs';
import { availabilityLabel } from './agenda-availability.mjs';
import { arrivalLabel } from './agenda-planning.mjs';
import { labBadgeText, labIsLate, labPopoverText } from './agenda-lab.mjs';
import { customFieldEntries } from './agenda-custom-fields.mjs';
import { canMove, enableMoving } from './agenda-grid-move.mjs';
import { chairDaySummary } from './agenda-free.mjs';
import { dayRange, localMinuteOfDay, studioTimeZone, zonedFormat, zonedMinute } from './studio-zone.mjs';

const minutesPerDay = 24 * 60;
const millisecondsPerMinute = 60_000;
const defaultPixelsPerMinute = 1.2;
const minimumCardHeight = 32;
// Orari nel fuso dello studio. La griglia segue l'orologio locale: nel giorno del ritorno all'ora solare
// l'ora ripetuta occupa la stessa fascia e gli appuntamenti si affiancano.
const zonedTime = () => zonedFormat(locale, { timeStyle: 'short' });
const zonedDateTime = () => zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' });

export function wallPosition(minute, day) {
  if (minute <= day.start) return 0;
  if (minute >= day.end) return minutesPerDay;
  return localMinuteOfDay(minute);
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Corsie delle visite sovrapposte: le usa anche la stampa dell'agenda.
export function trackAppointments(appointments, day, pixelsPerMinute = defaultPixelsPerMinute) {
  const items = [];
  for (const appointment of appointments) {
    const start = appointment.startMinute;
    const end = start + appointment.pattern.length * 5;
    if (start >= day.end || end <= day.start) continue;
    const top = wallPosition(start, day) * pixelsPerMinute;
    const bottom = Math.max(wallPosition(end, day), wallPosition(start, day) + 5) * pixelsPerMinute;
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

function minuteLabel(minute, day) {
  if (minute === day.end) return '24:00';
  return minute < day.start || minute > day.end
    ? zonedDateTime().format(minute * millisecondsPerMinute)
    : zonedTime().format(minute * millisecondsPerMinute);
}

// Annullato: mancato (il paziente non si è presentato) o disdetto; senza tipo per le disdette precedenti.
export function appointmentStatusLabel(status, brokenKind) {
  if (status === 'completed') return t('Appuntamento completato');
  if (status !== 'broken') return t('Prenotato');
  return brokenKind === 'missed' ? t('Mancato') : brokenKind === 'cancelled' ? t('Disdetto') : t('Annullato');
}

// Campi della scheda: igienista, assistente, arrivo richiesto e indicatori (igiene, nuovo paziente, orario bloccato).
function cardDetails(appointment, people) {
  const hygienist = people.get(appointment.hygienistId);
  const assistant = people.get(appointment.assistantId);
  return [
    hygienist && t('Igienista: {0}', hygienist), assistant && t('Assistente: {0}', assistant),
    Number.isSafeInteger(appointment.requestedArrival) && t('Arrivo richiesto {0}', zonedTime().format(appointment.requestedArrival * millisecondsPerMinute)),
    appointment.isHygiene && t('Igiene'), appointment.isNewPatient && t('Nuovo paziente'), appointment.timeLocked && t('Orario bloccato'),
  ].filter(Boolean);
}

export function cardBadges(appointment) {
  return [appointment.isNewPatient && t('NP'), appointment.isHygiene && t('IG'), appointment.timeLocked && '🔒'].filter(Boolean).join(' ');
}

function showActions(popover, button, item, chairName, provider, day, actionsFor, onAction, people, appointmentFields) {
  const { appointment, start, end } = item;
  const heading = element('h3', 'agenda-grid__popover-name', appointment.patientName);
  const when = minuteLabel(start, day) + '–' + minuteLabel(end, day);
  const details = element('p', 'agenda-grid__popover-details', [chairName, when, provider].filter(Boolean).join(' · '));
  const status = element('p', 'agenda-grid__popover-status', [
    appointmentStatusLabel(appointment.status, appointment.brokenKind),
    ...(appointment.arrivalStatus ? [arrivalLabel(appointment.arrivalStatus)] : []),
    ...(appointment.confirmationStatus ? [confirmationLabel(appointment.confirmationStatus)] : []),
  ].join(' · '));
  const lab = appointment.lab ? [element('p', 'agenda-grid__popover-lab',
    labPopoverText(appointment.lab) + (labIsLate(appointment.lab, appointment) ? ' · ' + t('In ritardo') : ''))] : [];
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
  const note = appointment.note ? [element('p', 'agenda-grid__popover-details', t('Nota: {0}', appointment.note))] : [];
  const card = cardDetails(appointment, people);
  const extra = card.length ? [element('p', 'agenda-grid__popover-details', card.join(' · '))] : [];
  const custom = customFieldEntries(appointment, appointmentFields).map(entry => t('{0}: {1}', entry.name, entry.text));
  const customLines = custom.length ? [element('p', 'agenda-grid__popover-details', custom.join(' · '))] : [];
  popover.replaceChildren(heading, details, status, ...lab, ...extra, ...customLines, ...note, actions, close);
  popover.showPopover({ source: button });
  const initialFocus = actions.firstElementChild ?? close;
  initialFocus.focus();
}

function renderCard(item, chairName, provider, day, popover, actionsFor, onAction, type, people, mover, providerColor, appointmentFields,
  { pixelsPerMinute, cardFields, completedColor }) {
  const { appointment, start, end, top, height, lane, lanes } = item;
  const broken = appointment.status === 'broken';
  const range = (start < day.start ? '← ' : '') + zonedTime().format(Math.max(start, day.start) * millisecondsPerMinute)
    + '–' + (end >= day.end ? '24:00' : zonedTime().format(end * millisecondsPerMinute))
    + (end > day.end ? ' →' : '');
  const button = element('button', 'agenda-grid__event' + (broken ? ' agenda-grid__event--broken' : ''));
  button.type = 'button';
  button.dataset.appointmentId = appointment.id;
  if (appointment.confirmationStatus) {
    button.dataset.confirmation = appointment.confirmationStatus;
    const color = definitionColor('confirmation-status', appointment.confirmationStatus);
    if (color) button.style.setProperty('--confirmation-color', color);
  }
  button.style.setProperty('--event-top', top + 'px');
  button.style.setProperty('--event-height', height + 'px');
  button.style.setProperty('--event-lane', lane);
  button.style.setProperty('--event-lanes', lanes);
  // Il colore proprio dell'appuntamento prevale su quello del tipo, che prevale su quello dell'operatore.
  const color = (appointment.status === 'completed' ? completedColor : null) ?? appointment.color ?? type?.color ?? providerColor;
  if (color) {
    button.style.setProperty('--event-type-color', color);
    button.classList.add('agenda-grid__event--typed');
  }
  // Barra dell'operatore sul bordo sinistro, come nel desktop.
  if (providerColor) {
    button.style.setProperty('--event-provider-color', providerColor);
    button.classList.add('agenda-grid__event--provider');
  }
  if (appointment.timeLocked) button.dataset.timeLocked = 'true';
  const realRange = minuteLabel(start, day) + '–' + minuteLabel(end, day);
  const confirmation = appointment.confirmationStatus ? confirmationLabel(appointment.confirmationStatus) : '';
  const arrival = appointment.arrivalStatus && arrivalLabel(appointment.arrivalStatus);
  // Tempo dell'assistente (slot "/" del pattern): fasce tratteggiate sulla scheda e minuti nella descrizione.
  const assistantMinutes = [...appointment.pattern].filter(slot => slot === '/').length * 5;
  const assistant = assistantMinutes ? t('Assistente {0} min', assistantMinutes) : '';
  [...appointment.pattern].forEach((slot, index) => {
    if (slot !== '/') return;
    const from = start + index * 5;
    if (from >= day.end || from + 5 <= day.start) return;
    const segmentTop = wallPosition(from, day) * pixelsPerMinute - top;
    const shade = element('span', 'agenda-grid__assistant');
    shade.setAttribute('aria-hidden', 'true');
    shade.style.top = Math.max(segmentTop, 0) + 'px';
    shade.style.height = (wallPosition(from + 5, day) - wallPosition(from, day)) * pixelsPerMinute + 'px';
    button.append(shade);
  });
  const labText = appointment.lab ? labBadgeText(appointment.lab, appointment) : '';
  const labLate = appointment.lab ? labIsLate(appointment.lab, appointment) : false;
  const phone = cardFields?.includes('phone') && appointment.patientPhone && t('Tel. {0}', appointment.patientPhone);
  const description = [appointment.patientName, type?.name, chairName, provider, realRange, phone,
    appointmentStatusLabel(appointment.status, appointment.brokenKind), assistant, ...cardDetails(appointment, people),
    ...customFieldEntries(appointment, appointmentFields).map(entry => t('{0}: {1}', entry.name, entry.text)),
    arrival, confirmation, labText]
    .filter(Boolean).join(', ');
  button.setAttribute('aria-label', t('Azioni per ') + description);
  button.title = description;
  const has = field => !cardFields || cardFields.includes(field);
  const title = element('span', 'agenda-grid__event-name', has('patient') ? appointment.patientName : '');
  const prefix = appointment.status === 'scheduled' ? '' : appointmentStatusLabel(appointment.status, appointment.brokenKind) + ' · ';
  const time = element('span', 'agenda-grid__event-time', [prefix + range, has('type') && type?.name, has('provider') && provider,
    cardFields?.includes('duration') && t('{0} min', appointment.pattern.length * 5), arrival, confirmation].filter(Boolean).join(' · '));
  const badges = cardBadges(appointment);
  if (has('badges') && badges) title.append(' ', element('span', 'agenda-grid__event-badges', badges));
  if (has('badges') && appointment.insurance?.needsVerification) {
    title.append(' ', element('span', 'agenda-grid__event-badges', t('ASS?')));
  }
  if (has('badges') && labText) {
    const lab = element('span', 'agenda-grid__event-badges agenda-grid__event-lab' + (labLate ? ' agenda-grid__event-lab--late' : ''), labText);
    if (labLate) lab.dataset.late = 'true';
    title.append(' ', lab);
  }
  const extra = [cardFields?.includes('note') && appointment.note, phone].filter(Boolean);
  if (extra.length) button.prepend(element('span', 'agenda-grid__event-time', extra.join(' · ')));
  button.prepend(...(title.textContent.trim() ? [title, time] : [time]));
  // Prima del clic delle azioni: il rilascio di un trascinamento non deve aprire il fumetto.
  if (mover && canMove(appointment, day)) enableMoving(button, item, mover);
  button.addEventListener('click', () => showActions(popover, button, item, chairName, provider, day, actionsFor, onAction, people, appointmentFields));
  return button;
}

// Poltrona e ora della griglia sotto il puntatore, a passi di 5 minuti: serve a posare le voci del pinboard.
export function gridSlotAt(x, y) {
  const track = document.elementsFromPoint(x, y).find(node => node.classList?.contains('agenda-grid__track'));
  const viewport = track?.closest('.agenda-grid__viewport');
  const date = viewport?.dataset.date;
  if (!date || track.dataset.inactive) return null;
  const pixelsPerMinute = Number(viewport.dataset.pixelsPerMinute);
  const minute = Math.floor((y - track.getBoundingClientRect().top) / pixelsPerMinute / 5) * 5;
  if (minute < 0 || minute >= minutesPerDay) return null;
  const clock = String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');
  return { operatoryId: track.dataset.operatoryId, startMinute: zonedMinute(date, minute), date, label: track.dataset.name + ' · ' + clock };
}

function renderRuler() {
  const ruler = element('div', 'agenda-grid__ruler');
  ruler.setAttribute('aria-hidden', 'true');
  ruler.append(element('div', 'agenda-grid__heading', studioTimeZone().split('/').pop().replaceAll('_', ' ')));
  for (let hour = 0; hour <= 24; hour++) {
    ruler.append(element('div', 'agenda-grid__hour', String(hour).padStart(2, '0') + ':00'));
  }
  return ruler;
}

// Fasce di chiusura del giorno (minuti locali) dagli orari dello studio: lunedì = 0, domenica = 6.
function closedRanges(openingHours, date) {
  if (!Array.isArray(openingHours)) return [];
  const open = openingHours[(new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7];
  if (!open) return [[0, minutesPerDay]];
  return [[0, open.start], [open.end, minutesPerDay]].filter(([start, end]) => end > start);
}

export function renderAgendaGrid(container, {
  appointments, operatories, providers = [], windows = [], appointmentTypes = [], appointmentFields = [], date, actionsFor, onAction, onSlot, onMove, openingHours,
  showFree = true, occupancyAppointments = appointments, occupancyWindows = windows, patientNotes = [], onNote,
  minutesPerRow, cardFields, preferences = {},
}) {
  const pixelsPerMinute = minutesPerRow ? 6 / minutesPerRow : defaultPixelsPerMinute;
  const oldViewport = container.querySelector('.agenda-grid__viewport');
  const keepScroll = oldViewport?.dataset.date === date && oldViewport.dataset.scrollStart === String(preferences.scrollStart);
  const scrollLeft = oldViewport?.scrollLeft ?? 0;
  const scrollTop = oldViewport?.scrollTop ?? 0;
  const day = dayRange(date);
  const types = new Map(appointmentTypes.map(type => [type.id, type]));
  const byChair = new Map(operatories.map(({ id }) => [id, []]));
  const providerNames = new Map(providers.map(({ id, name }) => [id, name]));
  const providerColors = new Map(providers.map(({ id, color }) => [id, color]));
  for (const appointment of appointments) byChair.get(appointment.operatoryId)?.push(appointment);

  const viewport = element('div', 'agenda-grid__viewport');
  viewport.dataset.date = date;
  viewport.dataset.pixelsPerMinute = pixelsPerMinute;
  viewport.dataset.scrollStart = preferences.scrollStart;
  viewport.style.setProperty('--agenda-hour', 60 * pixelsPerMinute + 'px');
  if (minutesPerRow) viewport.style.setProperty('--agenda-row', '6px');
  viewport.tabIndex = 0;
  viewport.setAttribute('role', 'region');
  viewport.setAttribute('aria-label', t('Agenda per poltrona, fuso orario {0}', studioTimeZone()));
  const canvas = element('div', 'agenda-grid__canvas');
  const popover = element('div', 'agenda-grid__popover');
  popover.popover = 'auto';
  popover.setAttribute('role', 'region');
  popover.setAttribute('aria-label', t('Azioni appuntamento'));

  canvas.append(renderRuler());
  // Spostamento in griglia: istruzioni per la tastiera e annuncio della posizione proposta.
  const hint = element('p', 'agenda-grid__hint', t('Frecce: sposta di 5 minuti o di una poltrona. Maiusc+frecce su e giù: cambia la durata. Invio conferma, Esc annulla.'));
  hint.id = 'agenda-grid-move-hint';
  hint.hidden = true;
  const live = element('p', 'agenda-grid__live');
  live.setAttribute('aria-live', 'polite');
  const tracks = [];
  const mover = onMove ? {
    chairs: operatories, tracks, date, viewport, move: onMove, hintId: hint.id, pixelsPerMinute, minimumHeight: minimumCardHeight,
    announce(text) { live.textContent = text; },
  } : undefined;
  const closed = closedRanges(openingHours, date);
  let first = Infinity;
  for (const { id, name, inactive } of operatories) {
    const { items, width } = trackAppointments(byChair.get(id), day, pixelsPerMinute);
    const column = element('section', 'agenda-grid__column');
    column.style.setProperty('--chair-lanes', width);
    column.setAttribute('aria-label', name);
    const heading = element('h3', 'agenda-grid__heading', name);
    const track = element('div', 'agenda-grid__track');
    tracks.push(track);
    track.dataset.operatoryId = id;
    track.dataset.name = name;
    if (inactive) track.dataset.inactive = 'true';
    const chairIndex = tracks.length - 1;
    if (onSlot && !inactive) {
      const add = element('button', 'agenda-grid__add', '+');
      add.type = 'button';
      add.setAttribute('aria-label', t('Prenota in ') + name);
      add.title = t('Prenota in ') + name;
      add.addEventListener('click', () => onSlot({ operatoryId: id, startMinute: zonedMinute(date, 9 * 60) }));
      heading.append(add);
      track.classList.add('agenda-grid__track--bookable');
      track.addEventListener('click', event => {
        if (event.target !== track) return;
        const minute = (event.clientY - track.getBoundingClientRect().top) / pixelsPerMinute;
        if (minute < 0 || minute >= minutesPerDay) return;
        onSlot({ operatoryId: id, startMinute: zonedMinute(date, Math.floor(minute / 5) * 5) });
      });
    }
    for (const [start, end] of closed) {
      const top = wallPosition(zonedMinute(date, start), day) * pixelsPerMinute;
      const shade = element('span', 'agenda-grid__closed');
      shade.style.top = top + 'px';
      shade.style.height = Math.max(wallPosition(zonedMinute(date, end), day) * pixelsPerMinute - top, 0) + 'px';
      shade.title = t('Studio chiuso');
      track.append(shade);
    }
    if (showFree) {
      // Posti liberi di almeno 30 minuti dentro l'orario di apertura, con le regole condivise della vista Mese.
      // Sono aggiunti prima di blocchi e visite: restano sotto le schede e non ne intercettano il trascinamento.
      const free = chairDaySummary({
        date, operatoryId: id, appointments: occupancyAppointments, windows: occupancyWindows, openingHours, minimumFreeMinutes: 30,
      });
      for (const [start, end] of free.freeRanges) {
        const label = t('Libero · {0} min', end - start);
        const clickable = Boolean(onSlot && !inactive);
        const slot = element(clickable ? 'button' : 'span',
          'agenda-grid__free' + (clickable ? ' agenda-grid__free--action' : ''), label);
        if (clickable) {
          slot.type = 'button';
          slot.addEventListener('click', () => onSlot({ operatoryId: id, startMinute: start }));
        }
        slot.style.top = wallPosition(start, day) * pixelsPerMinute + 'px';
        slot.style.height = Math.max(wallPosition(end, day) * pixelsPerMinute - wallPosition(start, day) * pixelsPerMinute, 0) + 'px';
        track.append(slot);
      }
    }
    for (const window of windows.filter(window => window.kind === 'block' && window.operatoryId === id)) {
      const top = wallPosition(window.startMinute, day) * pixelsPerMinute;
      const height = Math.max(wallPosition(window.endMinute, day) * pixelsPerMinute - top, 0);
      const informational = window.blocking === 0;
      const block = element('span', 'agenda-grid__block' + (informational ? ' agenda-grid__block--informative' : ''),
        window.reason || t(informational ? 'Fascia informativa' : 'Blocco'));
      block.title = availabilityLabel(window, providers, operatories);
      // Colore del tipo di blocco (Definizioni › Tipi di blocco).
      const blockColor = window.blockType && definitionColor('block-type', window.blockType);
      if (blockColor) {
        block.style.setProperty('--block-color', blockColor);
        block.classList.add('agenda-grid__block--typed');
      }
      block.style.top = top + 'px';
      block.style.height = height + 'px';
      track.append(block);
      first = Math.min(first, top);
    }
    // Note del paziente: strisce gialle sul lato destro della poltrona, sopra le schede, senza occupare la poltrona.
    for (const note of patientNotes.filter(item => item.operatoryId === id)) {
      const top = wallPosition(note.startMinute, day) * pixelsPerMinute;
      const height = Math.max(wallPosition(note.startMinute + note.duration, day) * pixelsPerMinute - top, minimumCardHeight);
      const label = t('Nota del paziente {0}: {1}', note.patientName, note.text) + (note.doneAt ? ' · ' + t('Fatta') : '');
      const strip = element(onNote ? 'button' : 'span', 'agenda-grid__note' + (note.doneAt ? ' agenda-grid__note--done' : ''), note.patientName + ' · ' + note.text);
      strip.title = label;
      strip.setAttribute('aria-label', label);
      strip.dataset.noteId = note.id;
      if (onNote) {
        strip.type = 'button';
        strip.addEventListener('click', event => { event.stopPropagation(); onNote(note); });
      }
      strip.style.top = top + 'px';
      strip.style.height = height + 'px';
      track.append(strip);
      first = Math.min(first, top);
    }
    for (const item of items) {
      first = Math.min(first, item.top);
      track.append(renderCard(item, name, providerNames.get(item.appointment.providerId), day, popover, actionsFor, onAction,
        types.get(item.appointment.typeId), providerNames, mover && { ...mover, chairIndex }, providerColors.get(item.appointment.providerId), appointmentFields,
        { pixelsPerMinute, cardFields, completedColor: preferences.completedColor }));
    }
    column.append(heading, track);
    canvas.append(column);
  }
  viewport.append(canvas, popover, hint, live);
  container.replaceChildren(viewport);
  const opening = Array.isArray(openingHours) ? openingHours[(new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7] : null;
  const initialHour = Number.isFinite(first) ? Math.max(0, Math.floor(first / (60 * pixelsPerMinute)) - 1)
    : opening ? Math.floor(opening.start / 60) : 8;
  viewport.scrollLeft = keepScroll ? scrollLeft : 0;
  viewport.scrollTop = keepScroll ? scrollTop / Number(oldViewport.dataset.pixelsPerMinute) * pixelsPerMinute
    : (preferences.scrollStart ?? initialHour * 60) * pixelsPerMinute;
}
