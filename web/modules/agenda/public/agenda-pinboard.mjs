import { t } from './i18n.mjs';
import { clockMinute, zonedMinute } from './studio-zone.mjs';

// Pinboard dell'Agenda: appuntamenti da posare, temporanei come nel desktop. Il contenuto resta nella scheda
// del browser (sessionStorage) ed è separato per utente; si svuota chiudendo la scheda.
// Tre tipi di voce: «copy», copia della struttura di un appuntamento (nuova visita), «reschedule»,
// visita disdetta da riprogrammare, e «planned», visita pianificata senza orario. Si posano scegliendo poltrona, data e ora o trascinandole sulla griglia.

const maximumItems = 20;
const dragThreshold = 4;

export function pinboardItem(kind, appointment) {
  return {
    key: kind + ':' + appointment.id, kind, appointmentId: appointment.id, version: appointment.version,
    patientName: appointment.patientName, minutes: appointment.pattern.length * 5,
    ...(kind === 'reschedule' && { pattern: appointment.pattern }),
  };
}

// Aggiunge una voce in cima; la stessa visita non compare due volte con lo stesso tipo. Restituisce null se pieno.
export function addPinboardItem(items, item) {
  const rest = items.filter(existing => existing.key !== item.key);
  return rest.length >= maximumItems ? null : [item, ...rest];
}

export function createPinboard({ section, storageKey, chairs, currentDate, slotAt, onPlace }) {
  const list = section.querySelector('.pinboard__list');
  const message = section.querySelector('.pinboard__feedback');
  let items = read();

  function read() {
    try {
      const stored = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]');
      return Array.isArray(stored) ? stored.filter(item => item && typeof item.key === 'string') : [];
    } catch {
      return [];
    }
  }

  function save() {
    sessionStorage.setItem(storageKey, JSON.stringify(items));
    render();
  }

  function say(text, error = false) {
    message.textContent = text;
    message.classList.toggle('error', error);
    message.hidden = !text;
  }

  function describe(item) {
    const kind = { copy: 'Copia', reschedule: 'Da riprogrammare', planned: 'Pianificata' }[item.kind];
    return t(kind) + ' · ' + t('{0} min', item.minutes);
  }

  async function place(item, slot, focusAfter) {
    say('');
    const placed = await onPlace(item, slot);
    if (!placed) {
      focusAfter?.focus();
      return;
    }
    items = items.filter(existing => existing.key !== item.key);
    save();
  }

  function placeForm(item, row, opener) {
    const form = document.createElement('form');
    form.className = 'pinboard__place';
    const field = (label, control) => {
      const wrap = document.createElement('label');
      wrap.append(label, control);
      return wrap;
    };
    const chair = document.createElement('select');
    chair.required = true;
    for (const { id, name, inactive } of chairs()) if (!inactive) chair.append(new Option(name, id));
    const day = document.createElement('input');
    day.type = 'date';
    day.required = true;
    day.value = currentDate();
    const time = document.createElement('input');
    time.type = 'time';
    time.step = 300;
    time.required = true;
    time.value = '09:00';
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.textContent = t('Posa in agenda');
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = t('Chiudi');
    cancel.addEventListener('click', () => {
      form.remove();
      opener.focus();
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      submit.disabled = true;
      await place(item, { operatoryId: chair.value, startMinute: zonedMinute(day.value, clockMinute(time.value)), date: day.value }, chair);
      submit.disabled = false;
    });
    form.append(field(t('Poltrona'), chair), field(t('Data'), day), field(t('Ora'), time), submit, cancel);
    row.append(form);
    chair.focus();
  }

  // Trascinamento sulla griglia: una sagoma segue il puntatore e indica poltrona e ora sotto di esso.
  function enableDrag(row, item) {
    let drag = null;
    row.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary || event.target.closest('button, input, select, form')) return;
      drag = { x: event.clientX, y: event.clientY, pointer: event.pointerId, ghost: null };
      row.setPointerCapture(event.pointerId);
    });
    row.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.pointer) return;
      if (!drag.ghost) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < dragThreshold) return;
        drag.ghost = document.createElement('div');
        drag.ghost.className = 'pinboard__ghost';
        drag.ghost.setAttribute('aria-hidden', 'true');
        document.body.append(drag.ghost);
        row.classList.add('pinboard__item--dragging');
      }
      event.preventDefault();
      const slot = slotAt(event.clientX, event.clientY);
      drag.ghost.textContent = item.patientName + (slot ? ' · ' + slot.label : '');
      drag.ghost.classList.toggle('pinboard__ghost--target', Boolean(slot));
      drag.ghost.style.translate = (event.clientX + 12) + 'px ' + (event.clientY + 12) + 'px';
    });
    const finish = event => {
      if (!drag || event.pointerId !== drag.pointer) return;
      const { ghost } = drag;
      drag = null;
      if (row.hasPointerCapture(event.pointerId)) row.releasePointerCapture(event.pointerId);
      if (!ghost) return;
      ghost.remove();
      row.classList.remove('pinboard__item--dragging');
      if (event.type === 'pointercancel') return;
      const slot = slotAt(event.clientX, event.clientY);
      if (slot) place(item, slot, row.querySelector('button'));
    };
    row.addEventListener('pointerup', finish);
    row.addEventListener('pointercancel', finish);
  }

  function render() {
    section.hidden = items.length === 0;
    list.replaceChildren(...items.map(item => {
      const row = document.createElement('li');
      row.className = 'pinboard__item';
      row.dataset.pinboardKey = item.key;
      row.title = t('Trascina sulla griglia per posarlo');
      const name = document.createElement('strong');
      name.textContent = item.patientName;
      const detail = document.createElement('span');
      detail.className = 'pinboard__detail';
      detail.textContent = describe(item);
      const placeButton = document.createElement('button');
      placeButton.type = 'button';
      placeButton.textContent = t('Posa…');
      placeButton.setAttribute('aria-label', t('Posa in agenda {0}', item.patientName));
      placeButton.addEventListener('click', () => {
        row.querySelector('form')?.remove();
        placeForm(item, row, placeButton);
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = t('Togli');
      remove.setAttribute('aria-label', t('Togli dal pinboard {0}', item.patientName));
      remove.addEventListener('click', () => {
        items = items.filter(existing => existing.key !== item.key);
        save();
        say(t('Voce tolta dal pinboard.'));
        section.querySelector('h3')?.focus();
      });
      row.append(name, detail, placeButton, remove);
      enableDrag(row, item);
      return row;
    }));
  }

  render();
  return {
    add(kind, appointment) {
      const next = addPinboardItem(items, pinboardItem(kind, appointment));
      if (!next) return false;
      items = next;
      save();
      say('');
      return true;
    },
    items: () => items.slice(),
  };
}
