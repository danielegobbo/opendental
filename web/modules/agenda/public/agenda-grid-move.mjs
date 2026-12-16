import { t } from './i18n.mjs';
import { localMinuteOfDay, zonedMinute } from './studio-zone.mjs';

// Spostamento e ridimensionamento della scheda in griglia, con il mouse o con la tastiera.
// Il salvataggio passa dal chiamante (stessa PATCH del dialogo, con la versione): il server
// rifiuta sovrapposizioni, orari bloccati e posizioni fuori turno, e la scheda torna dov'era.

const minutesPerDay = 24 * 60;
const slotMinutes = 5;
const maximumSlots = 108;
const dragThreshold = 4;
const scrollEdge = 40;

const snap = minutes => Math.round(minutes / slotMinutes) * slotMinutes;
const clamp = (value, low, high) => Math.min(Math.max(value, low), high);
const clock = minute => String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');

// Nuova durata in slot da 5 minuti: i tempi dell'assistente all'inizio e alla fine restano invariati,
// cambia la parte centrale. Restituisce null se non resta almeno uno slot dell'operatore.
export function resizedPattern(pattern, slots) {
  if (!Number.isInteger(slots) || slots < 1 || slots > maximumSlots) return null;
  if (slots === pattern.length) return pattern;
  const before = pattern.match(/^\/*/)[0].length;
  const after = pattern.length === before ? 0 : pattern.match(/\/*$/)[0].length;
  const middle = pattern.slice(before, pattern.length - after);
  const size = slots - before - after;
  if (size < 1) return null;
  const resized = size > middle.length ? middle + 'X'.repeat(size - middle.length) : middle.slice(0, size);
  return resized.includes('X') ? pattern.slice(0, before) + resized + pattern.slice(pattern.length - after) : null;
}

// Solo le visite prenotate e contenute nel giorno mostrato si spostano dalla griglia.
export function canMove(appointment, day) {
  const end = appointment.startMinute + appointment.pattern.length * slotMinutes;
  return appointment.status === 'scheduled' && appointment.startMinute >= day.start && end <= day.end;
}

export function enableMoving(button, item, grid) {
  const { appointment } = item;
  const chairs = grid.chairs;
  const origin = { chair: grid.chairIndex, local: localMinuteOfDay(item.start), slots: appointment.pattern.length };
  const handle = document.createElement('span');
  handle.className = 'agenda-grid__resize';
  handle.setAttribute('aria-hidden', 'true');
  handle.title = t('Trascina per cambiare la durata');
  const label = document.createElement('span');
  label.className = 'agenda-grid__move-label';
  label.hidden = true;
  button.append(handle, label);
  button.dataset.movable = 'true';
  button.setAttribute('aria-describedby', grid.hintId);

  let target = null;
  let drag = null;
  let busy = false;
  let suppressClick = false;

  const describe = next => chairs[next.chair].name + ' · ' + clock(next.local) + '–' + clock(next.local + next.slots * slotMinutes);
  const same = next => next.chair === origin.chair && next.local === origin.local && next.slots === origin.slots;

  function preview(next) {
    target = next;
    const dx = grid.tracks[next.chair].getBoundingClientRect().left - grid.tracks[origin.chair].getBoundingClientRect().left;
    const dy = (next.local - origin.local) * grid.pixelsPerMinute;
    button.classList.add('agenda-grid__event--moving');
    button.style.translate = dx + 'px ' + dy + 'px';
    button.style.setProperty('--event-height', Math.max(next.slots * slotMinutes * grid.pixelsPerMinute, grid.minimumHeight) + 'px');
    label.hidden = false;
    label.textContent = describe(next);
    grid.announce(t('Nuova posizione: {0}', describe(next)));
  }

  function reset() {
    target = null;
    button.classList.remove('agenda-grid__event--moving');
    button.style.translate = '';
    button.style.setProperty('--event-height', item.height + 'px');
    label.hidden = true;
  }

  async function commit() {
    const next = target;
    if (!next || same(next)) {
      reset();
      return;
    }
    const pattern = resizedPattern(appointment.pattern, next.slots);
    if (pattern === null) {
      reset();
      grid.announce(t('La durata deve lasciare almeno 5 minuti all’operatore.'));
      return;
    }
    busy = true;
    button.setAttribute('aria-busy', 'true');
    let moved = false;
    try {
      moved = await grid.move(appointment, {
        operatoryId: chairs[next.chair].id, startMinute: zonedMinute(grid.date, next.local),
        ...(pattern !== appointment.pattern && { pattern }),
      });
    } finally {
      busy = false;
      button.removeAttribute('aria-busy');
    }
    // Se il salvataggio riesce la griglia viene ridisegnata; altrimenti la scheda torna dov'era.
    if (!moved && button.isConnected) {
      reset();
      button.focus();
    }
  }

  function chairAt(x) {
    const index = grid.tracks.findIndex(track => {
      const rect = track.getBoundingClientRect();
      return x >= rect.left && x < rect.right;
    });
    return index === -1 ? undefined : index;
  }

  function autoScroll(y) {
    const rect = grid.viewport.getBoundingClientRect();
    if (y < rect.top + scrollEdge) grid.viewport.scrollTop -= 12;
    else if (y > rect.bottom - scrollEdge) grid.viewport.scrollTop += 12;
  }

  button.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary || busy) return;
    const rect = button.getBoundingClientRect();
    drag = { resizing: event.target === handle, x: event.clientX, y: event.clientY, grabY: event.clientY - rect.top,
      pointer: event.pointerId, started: false };
    // Cattura subito: un movimento veloce porta il puntatore fuori dalla scheda prima della soglia.
    button.setPointerCapture(event.pointerId);
    if (drag.resizing) event.preventDefault();
  });

  button.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (!drag.started) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < dragThreshold) return;
      drag.started = true;
    }
    event.preventDefault();
    autoScroll(event.clientY);
    if (drag.resizing) {
      const top = grid.tracks[origin.chair].getBoundingClientRect().top;
      const end = clamp(snap((event.clientY - top) / grid.pixelsPerMinute), origin.local + slotMinutes, minutesPerDay);
      preview({ ...origin, slots: Math.min((end - origin.local) / slotMinutes, maximumSlots) });
      return;
    }
    const chair = chairAt(event.clientX) ?? target?.chair ?? origin.chair;
    const top = grid.tracks[chair].getBoundingClientRect().top;
    const local = clamp(snap((event.clientY - top - drag.grabY) / grid.pixelsPerMinute), 0, minutesPerDay - origin.slots * slotMinutes);
    preview({ chair, local, slots: origin.slots });
  });

  const finish = event => {
    if (!drag || event.pointerId !== drag.pointer) return;
    const { started } = drag;
    drag = null;
    if (button.hasPointerCapture(event.pointerId)) button.releasePointerCapture(event.pointerId);
    if (!started) return;
    if (event.type === 'pointercancel') {
      reset();
      return;
    }
    suppressClick = true;
    commit();
  };
  button.addEventListener('pointerup', finish);
  button.addEventListener('pointercancel', finish);

  // Il clic che chiude un trascinamento non apre le azioni.
  button.addEventListener('click', event => {
    if (!suppressClick && !target) return;
    suppressClick = false;
    event.stopImmediatePropagation();
  });

  button.addEventListener('keydown', event => {
    if (busy) return;
    if (target && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      reset();
      grid.announce(t('Spostamento annullato.'));
      return;
    }
    if (target && event.key === 'Enter') {
      event.preventDefault();
      commit();
      return;
    }
    const step = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[event.key];
    if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const current = target ?? origin;
    const [across, down] = step;
    if (event.shiftKey) {
      if (!down) return;
      const slots = clamp(current.slots + down, 1, Math.min(maximumSlots, (minutesPerDay - current.local) / slotMinutes));
      preview({ ...current, slots });
      return;
    }
    preview({
      chair: clamp(current.chair + across, 0, chairs.length - 1), slots: current.slots,
      local: clamp(current.local + down * slotMinutes, 0, minutesPerDay - current.slots * slotMinutes),
    });
  });

  button.addEventListener('blur', () => {
    if (target && !drag && !busy) reset();
  });
}
