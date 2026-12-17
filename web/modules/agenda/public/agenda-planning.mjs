import { locale, t, translateMarkup } from './i18n.mjs';
import { availabilityLabel } from './agenda-availability.mjs';
import { smsLabel } from './agenda-confirmations.mjs';
import { labBadgeText, labIsLate } from './agenda-lab.mjs';
import { addDays, clockMinute, dayRange, localDate, studioTimeZone, today as studioToday, zonedFormat, zonedMinute } from './studio-zone.mjs';

const minuteMs = 60_000;
const dayMs = 1440 * minuteMs;
// Le date di calendario si formattano in UTC (sono già locali); gli istanti nel fuso dello studio.
const calendarDay = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayFormat = { format: time => zonedFormat(locale, { weekday: 'short', day: 'numeric', month: 'short' }).format(time) };
const timeFormat = { format: time => zonedFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(time) };
const dateOf = time => new Date(time).toISOString().slice(0, 10);

export function weekStart(date, firstDay = 'monday') {
  const value = new Date(date + 'T00:00:00Z');
  return dateOf(value.valueOf() - ((value.getUTCDay() + (firstDay === 'sunday' ? 0 : 6)) % 7) * dayMs);
}

export function arrivalLabel(status) {
  return t(status === 'left' ? 'Uscito' : status === 'seated' ? 'Accomodato' : 'In sala d’attesa');
}

function node(tag, text) {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
}

function button(text, click) {
  const action = node('button', text);
  action.type = 'button';
  action.addEventListener('click', click);
  return action;
}

export function renderWeek(container, {
  start, appointments, providers, operatories, windows, appointmentTypes = [], providerId, operatoryId, onDay, completedColor,
}) {
  const types = new Map(appointmentTypes.map(type => [type.id, type]));
  const columns = [];
  for (let index = 0; index < 7; index++) {
    const date = addDays(start, index);
    if (date < '2000-01-01' || date > '2099-12-31') continue;
    const { start: startMinute, end: endMinute } = dayRange(date);
    const column = node('section', '');
    const heading = node('h3', '');
    heading.append(button(calendarDay.format(Date.parse(date + 'T00:00:00Z')), () => onDay(date)));
    column.append(heading);
    for (const appointment of appointments) {
      if (appointment.startMinute >= endMinute || appointment.startMinute + appointment.pattern.length * 5 <= startMinute
        || (providerId && appointment.providerId !== providerId) || (operatoryId && appointment.operatoryId !== operatoryId)) continue;
      const chair = operatories.find(item => item.id === appointment.operatoryId)?.name;
      const person = providers.find(item => item.id === appointment.providerId);
      const provider = person?.name;
      const type = types.get(appointment.typeId);
      const lab = appointment.lab ? labBadgeText(appointment.lab, appointment) : '';
      const label = [timeFormat.format(appointment.startMinute * minuteMs), appointment.patientName, type?.name, chair, provider,
        appointment.status === 'broken' ? t('Annullato') : appointment.status === 'completed' ? t('Appuntamento completato') : '',
        appointment.arrivalStatus && arrivalLabel(appointment.arrivalStatus), lab];
      const entry = node('p', label.filter(Boolean).join(' · '));
      // Stessa precedenza della griglia: colore proprio, del tipo, dell'operatore.
      const color = (appointment.status === 'completed' ? completedColor : null) ?? appointment.color ?? type?.color ?? person?.color;
      const classes = [];
      if (color) {
        classes.push('week-typed');
        entry.style.setProperty('--event-type-color', color);
      }
      if (appointment.lab) {
        classes.push('week-lab');
        if (labIsLate(appointment.lab, appointment)) {
          classes.push('week-lab--late');
          entry.dataset.late = 'true';
        }
      }
      if (classes.length) entry.className = classes.join(' ');
      column.append(entry);
    }
    for (const window of windows) {
      if (window.startMinute < startMinute || window.startMinute >= endMinute
        || (providerId && window.providerId && window.providerId !== providerId)
        || (operatoryId && window.operatoryId && window.operatoryId !== operatoryId)) continue;
      const item = node('p', availabilityLabel(window, providers, operatories));
      item.className = 'week-window';
      column.append(item);
    }
    columns.push(column);
  }
  container.replaceChildren(...columns);
}

export function mountAgendaPlanning({ container, request, resources, onSlot, onArrivalChanged, canOffer = () => false,
  canSendOffer = () => false, canReadOffers = () => false, canWrite = () => true }) {
  container.innerHTML = translateMarkup(`
    <dialog aria-labelledby="planning-title">
      <h2 id="planning-title"></h2>
      <form class="fields" data-panel="openings">
        <div class="inline-fields">
          <label>Da <input name="from" type="date" required></label>
          <label>A <input name="to" type="date" required></label>
        </div>
        <div class="inline-fields">
          <label>Inizio <input name="start" type="time" value="08:00" required></label>
          <label>Fine <input name="end" type="time" value="18:00" required></label>
        </div>
        <div class="inline-fields">
          <label>Operatore <select name="providerId"></select></label>
          <label>Poltrona <select name="operatoryId"></select></label>
        </div>
        <div class="inline-fields">
          <label>Tipo di appuntamento <select name="typeId"></select></label>
          <label>Durata (minuti) <input name="duration" type="number" min="5" max="540" step="5" value="30" required></label>
        </div>
        <div><button class="primary" type="submit">Cerca orari</button></div>
      </form>
      <form class="fields" data-panel="wait-add">
        <p data-patient></p>
        <div class="inline-fields">
          <label>Da <input name="from" type="date" required></label>
          <label>A <input name="to" type="date" required></label>
        </div>
        <div><button class="primary" type="submit">Aggiungi alla lista</button></div>
      </form>
      <form class="fields" data-panel="reminder">
        <p data-patient></p>
        <label>Canale <select name="channel"><option value="sms">SMS</option><option value="email">E-mail</option></select></label>
        <div class="inline-fields">
          <label>Ore di anticipo <input name="leadHours" type="number" min="1" max="168" value="24" required></label>
          <label>Secondo promemoria, ore prima (facoltativo) <input name="secondLeadHours" type="number" min="1" max="167"></label>
        </div>
        <label class="planning-consent"><input name="consent" type="checkbox" required> Il paziente acconsente a ricevere il promemoria su questo canale.</label>
        <label class="planning-consent"><input name="keepOnMove" type="checkbox"> Riprogramma il promemoria se cambia l’orario</label>
        <div class="dialog-actions">
          <button type="button" data-disable>Disattiva</button>
          <button type="submit" class="primary">Programma promemoria</button>
        </div>
      </form>
      <form class="fields" data-panel="offer">
        <p>Il primo paziente che accetta ottiene la fascia. Il link scade alla data della fascia o alla scadenza indicata.</p>
        <label>Poltrona <select name="offerOperatoryId" required></select></label>
        <div class="inline-fields">
          <label>Data <input name="offerDate" type="date" required></label>
          <label>Ora <input name="offerTime" type="time" value="09:00" required></label>
          <label>Durata (minuti) <input name="offerDuration" type="number" min="5" max="540" step="5" value="30" required></label>
          <label>Scadenza (ore) <input name="offerExpiryHours" type="number" min="1" max="720" value="24" required></label>
        </div>
        <div><button class="primary" type="submit">Offri ai pazienti in attesa</button></div>
      </form>
      <div data-panel="offers"></div>
      <p class="feedback" role="status" hidden></p>
      <ul class="availability-windows"></ul>
      <div class="dialog-actions"><button type="button" data-close>Chiudi</button></div>
    </dialog>
  `);
  const dialog = container.querySelector('dialog');
  const title = container.querySelector('h2');
  const openingForm = container.querySelector('[data-panel="openings"]');
  const waitForm = container.querySelector('[data-panel="wait-add"]');
  const reminderForm = container.querySelector('[data-panel="reminder"]');
  const offerForm = container.querySelector('[data-panel="offer"]');
  const offersPanel = container.querySelector('[data-panel="offers"]');
  const reminderSubmit = reminderForm.querySelector('button[type="submit"]');
  const disableReminder = container.querySelector('[data-disable]');
  const feedback = container.querySelector('.feedback');
  const list = container.querySelector('ul');
  let appointment;
  let entry;
  let moving;
  let busy = false;

  function message(text = '', error = false) {
    feedback.hidden = !text;
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
  }

  function show(label, form) {
    title.textContent = t(label);
    for (const panel of [openingForm, waitForm, reminderForm, offerForm, offersPanel]) panel.hidden = panel !== form;
    list.replaceChildren();
    message();
    if (!dialog.open) dialog.showModal();
  }

  async function perform(task) {
    if (busy) return;
    busy = true;
    dialog.setAttribute('aria-busy', 'true');
    message();
    try { await task(); } catch (error) { message(error.message, true); } finally {
      busy = false;
      dialog.removeAttribute('aria-busy');
    }
  }

  function addResult(text, ...actions) {
    const row = node('li', text);
    row.append(...actions);
    list.append(row);
  }

  function openSearch(date, waiting, visit) {
    entry = waiting;
    moving = visit;
    openingForm.reset();
    const { from, to, providerId, operatoryId, duration, typeId } = openingForm.elements;
    const available = resources();
    // Il tipo esclude i blocchi che non lo ammettono; per spostamento e lista d'attesa vale il tipo della visita.
    const types = (available.appointmentTypes ?? []).filter(type => type.active !== false);
    typeId.replaceChildren(new Option(t('Nessun tipo'), ''), ...types.map(type => new Option(type.name + ' · ' + t('{0} min', type.minutes), type.id)));
    typeId.value = types.some(type => type.id === visit?.typeId) ? visit.typeId : '';
    typeId.disabled = Boolean(waiting || visit);
    providerId.replaceChildren(new Option(t('Nessun operatore assegnato'), ''),
      new Option(t('Qualsiasi operatore disponibile'), '*'), ...available.providers.map(item => new Option(item.name, item.id)));
    operatoryId.replaceChildren(new Option(t('Qualsiasi poltrona'), ''), ...available.operatories.map(item => new Option(item.name, item.id)));
    const today = studioToday();
    const waitingFrom = waiting && localDate(waiting.fromMinute);
    from.value = waiting ? (waitingFrom > today ? waitingFrom : today) : (date < today ? today : date);
    to.value = waiting ? localDate(waiting.toMinute - 1) : addDays(from.value, 6);
    from.min = to.min = waiting ? from.value : today;
    from.max = to.max = waiting ? to.value : '2099-12-31';
    providerId.value = waiting?.providerId ?? visit?.providerId ?? '';
    providerId.disabled = Boolean(waiting?.providerId);
    duration.value = waiting?.duration ?? (visit ? visit.pattern.length * 5 : 30);
    duration.readOnly = Boolean(waiting);
    show('Cerca primo posto libero', openingForm);
  }

  // Il tipo propone la sua durata, come nel dialogo della prenotazione.
  openingForm.elements.typeId.addEventListener('change', () => {
    const type = (resources().appointmentTypes ?? []).find(item => item.id === openingForm.elements.typeId.value);
    if (type && !openingForm.elements.duration.readOnly) openingForm.elements.duration.value = type.minutes;
  });

  openingForm.addEventListener('submit', event => {
    event.preventDefault();
    perform(async () => {
      list.replaceChildren();
      const { from, to, start, end, providerId, operatoryId, duration, typeId } = openingForm.elements;
      const params = new URLSearchParams({
        from: from.value, to: to.value, operatoryId: operatoryId.value,
        duration: duration.value, dailyStart: clockMinute(start.value), dailyEnd: end.value === '00:00' ? 1440 : clockMinute(end.value),
      });
      if (providerId.value === '*') params.set('providerMode', 'any');
      else if (providerId.value) params.set('providerId', providerId.value);
      if (entry) params.set('before', entry.toMinute);
      if (moving) params.set('appointmentId', moving.id);
      else if (typeId.value && !entry) params.set('typeId', typeId.value);
      const chosenType = typeId.value || undefined;
      const { slots } = await request('/api/agenda/openings?' + params);
      if (!slots.length) message(t('Nessun orario disponibile.'));
      const { operatories, providers } = resources();
      for (const slot of slots) {
        const time = slot.startMinute * minuteMs;
        const chair = operatories.find(item => item.id === slot.operatoryId)?.name;
        const provider = providers.find(item => item.id === slot.providerId)?.name;
        addResult([dayFormat.format(time), timeFormat.format(time), chair, provider].filter(Boolean).join(' · '),
          button(t('Usa orario'), () => { dialog.close(); onSlot({ ...slot, typeId: chosenType }, entry, moving); }));
      }
    });
  });

  const offerStatusLabels = { open: 'Aperta', assigned: 'Assegnata', expired: 'Scaduta', cancelled: 'Annullata' };
  const offerSendLabels = { pending: 'In coda', sending: 'In invio', sent: 'Inviata', failed: 'Non riuscita', cancelled: 'Annullata', skipped: 'Saltata' };
  const offerChannelLabels = { sms: 'SMS', email: 'E-mail' };
  const offerSlotText = offer => {
    const chair = resources().operatories.find(item => item.id === offer.operatoryId)?.name;
    return [dayFormat.format(offer.startMinute * minuteMs), timeFormat.format(offer.startMinute * minuteMs),
      t('{0} min', offer.duration), chair].filter(Boolean).join(' · ');
  };

  async function sendOffer(slot, expiresInMinutes, disable) {
    const { sent, skipped } = await request('/api/agenda/asap-offers', { method: 'POST', body: {
      operatoryId: slot.operatoryId, startMinute: Number(slot.startMinute), duration: Number(slot.duration),
      expiresInMinutes,
    } });
    if (disable) disable.disabled = true;
    message([sent.length ? t('Offerta inviata a: {0}.', sent.join(', ')) : t('Nessuna offerta inviata.'),
      ...skipped.map(item => t('{0}: {1}', item.name, t(item.reason)))].join(' '), !sent.length);
  }

  async function loadOffers() {
    list.replaceChildren();
    const { offers } = await request('/api/agenda/asap-offers');
    if (!offers.length) message(t('Nessuna offerta inviata.'));
    for (const offer of offers) {
      const row = node('li', '');
      row.append(node('p', [offerSlotText(offer), t(offerStatusLabels[offer.status] ?? offer.status)].filter(Boolean).join(' · ')));
      row.append(node('p', t('Scade il {0}', zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' })
        .format(offer.expiresMinute * minuteMs))));
      const recipients = node('ul', '');
      for (const recipient of offer.recipients) {
        const parts = [recipient.patientName, offerChannelLabels[recipient.channel] ? t(offerChannelLabels[recipient.channel]) : t('Nessun recapito'),
          t(offerSendLabels[recipient.state] ?? recipient.state), recipient.opened ? t('Link aperto') : t('Link non aperto'),
          recipient.response === 'accepted' ? t('Accettata') : t('Nessuna risposta')];
        if (recipient.state === 'skipped' && recipient.reason) parts.push(t(recipient.reason));
        recipients.append(node('li', parts.filter(Boolean).join(' · ')));
      }
      row.append(recipients);
      if (offer.status === 'open' && canSendOffer()) {
        row.append(button(t('Annulla offerta'), () => perform(async () => {
          await request('/api/agenda/asap-offers/' + offer.id, { method: 'PATCH', body: { version: offer.version } });
          await loadOffers();
          message(t('Offerta annullata.'));
        })));
      }
      list.append(row);
    }
  }

  async function loadWaitlist() {
    list.replaceChildren();
    const { entries } = await request('/api/agenda/waitlist');
    if (!entries.length) message(t('Lista d’attesa vuota.'));
    for (const waiting of entries) {
      const label = [waiting.firstName + ' ' + waiting.lastName, dayFormat.format(waiting.startMinute * minuteMs)].join(' · ');
      addResult(label, ...(canWrite() ? [
        button(t('Cerca anticipo'), () => openSearch('', waiting)),
        button(t('Rimuovi'), () => perform(async () => {
          await request('/api/agenda/waitlist/' + waiting.id, { method: 'DELETE' });
          await loadWaitlist();
        })),
      ] : []));
    }
    if (canReadOffers()) addResult('', button(t('Offerte inviate'), () => openOffersPanel()));
    if (canSendOffer()) addResult(t('Scegli una fascia libera per inviare un’offerta con link personale ai pazienti compatibili.'),
      button(t('Offri una fascia libera'), () => openOfferForm()));
  }

  function openOfferForm() {
    offerForm.reset();
    const active = resources().operatories.filter(item => item.active !== false);
    offerForm.elements.offerOperatoryId.replaceChildren(...active.map(item => new Option(item.name, item.id)));
    const today = studioToday();
    offerForm.elements.offerDate.value = today;
    offerForm.elements.offerDate.min = today;
    offerForm.elements.offerTime.value = '09:00';
    offerForm.elements.offerDuration.value = '30';
    offerForm.elements.offerExpiryHours.value = '24';
    show('Offri una fascia libera', offerForm);
  }

  function openOffersPanel() {
    show('Offerte inviate', offersPanel);
    perform(loadOffers);
  }

  offerForm.addEventListener('submit', event => {
    event.preventDefault();
    perform(async () => {
      const { offerOperatoryId, offerDate, offerTime, offerDuration, offerExpiryHours } = offerForm.elements;
      const startMinute = zonedMinute(offerDate.value, clockMinute(offerTime.value));
      const expiresInMinutes = Math.round(offerExpiryHours.valueAsNumber * 60);
      await sendOffer({ operatoryId: offerOperatoryId.value, startMinute, duration: offerDuration.valueAsNumber }, expiresInMinutes);
    });
  });

  async function loadArrivals(date, canEdit) {
    list.replaceChildren();
    const { entries, operatories } = await request('/api/agenda/arrivals?' + new URLSearchParams({ date }));
    if (!entries.length) message(t('Nessun paziente in sala d’attesa o accomodato.'));
    for (const visit of entries) {
      const chair = operatories.find(item => item.id === visit.operatoryId)?.name;
      const elapsed = Math.max(0, Math.floor((Date.now() - Date.parse(visit.arrivedAt)) / minuteMs));
      const status = visit.arrivalStatus === 'seated' ? arrivalLabel(visit.arrivalStatus)
        : t('In attesa da {0} min', elapsed);
      const mutate = state => perform(async () => {
        await request('/api/agenda/' + visit.id + '/arrival', {
          method: 'PATCH', body: { version: visit.version, status: state },
        });
        onArrivalChanged();
        await loadArrivals(date, canEdit);
      });
      addResult([visit.patientName, chair, status].filter(Boolean).join(' · '), ...(canEdit ? [
        ...(visit.arrivalStatus === 'arrived' ? [button(t('Fai accomodare'), () => mutate('seated'))]
          : [button(t('Registra uscita'), () => mutate('left')), button(t('Riporta in attesa'), () => mutate('arrived'))]),
        button(t('Annulla arrivo'), () => mutate('expected')),
      ] : []));
    }
    if (entries.length) addResult('', button(t('Aggiorna elenco'), () => perform(() => loadArrivals(date, canEdit))));
  }

  waitForm.addEventListener('submit', event => {
    event.preventDefault();
    perform(async () => {
      const { from, to } = waitForm.elements;
      await request('/api/agenda/waitlist', { method: 'POST', body: { appointmentId: appointment.id, from: from.value, to: to.value } });
      show('Lista d’attesa');
      await loadWaitlist();
    });
  });

  function showReminder(state) {
    reminderSubmit.disabled = !state.enabled || ['sending', 'sent', 'confirmed', 'expired', 'suppressed'].includes(state.state);
    // Anche senza promemoria si può escludere la visita dalla regola automatica dello studio.
    disableReminder.disabled = Boolean(state.disabled);
    reminderForm.elements.leadHours.value = state.leadMinutes ? state.leadMinutes / 60 : 24;
    reminderForm.elements.keepOnMove.checked = Boolean(state.keepOnMove);
    reminderForm.elements.secondLeadHours.value = state.secondLeadMinutes ? state.secondLeadMinutes / 60 : '';
    for (const option of reminderForm.elements.channel.options) option.disabled = !state.channels?.includes(option.value);
    reminderForm.elements.channel.value = state.channel ?? state.channels?.[0] ?? 'sms';
    const label = !state.enabled ? t('Nessun gateway SMS o e-mail configurato.') : [
      state.disabled ? t('Promemoria escluso per questa visita, anche dalla regola automatica.') : smsLabel(state.state),
      state.source === 'rule' && t('Dalla regola automatica dello studio.'), state.firstSent && t('Primo promemoria già inviato.'),
    ].filter(Boolean).join(' ');
    const schedule = state.enabled && state.state === 'pending' && Number.isSafeInteger(state.dueMinute)
      ? ' ' + t('Invio previsto dal {0} ({1}).', zonedFormat(locale, {
        dateStyle: 'short', timeStyle: 'short',
      }).format(Math.max(Date.now(), state.dueMinute * minuteMs)), studioTimeZone()) : '';
    message(label + schedule);
  }

  function setReminder(leadHours, details) {
    perform(async () => {
      const state = await request('/api/agenda/' + appointment.id + '/reminder', {
        method: 'PUT', body: { leadHours, ...details },
      });
      showReminder(state);
    });
  }

  reminderForm.addEventListener('submit', event => {
    event.preventDefault();
    const { leadHours, consent, keepOnMove, channel, secondLeadHours } = reminderForm.elements;
    setReminder(leadHours.valueAsNumber, {
      consent: consent.checked, keepOnMove: keepOnMove.checked, channel: channel.value,
      secondLeadHours: secondLeadHours.value ? secondLeadHours.valueAsNumber : null,
    });
  });
  disableReminder.addEventListener('click', () => setReminder(null));
  container.querySelector('[data-close]').addEventListener('click', () => { if (!busy) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  return {
    openSearch,
    openWaitlist() { show('Lista d’attesa'); perform(loadWaitlist); },
    openOffers: openOffersPanel,
    openArrivals(date, canEdit) { show('Sala d’attesa'); perform(() => loadArrivals(date, canEdit)); },
    openMatches(slot) {
      show('Pazienti compatibili con la fascia');
      perform(async () => {
        const { entries } = await request('/api/agenda/waitlist-matches?' + new URLSearchParams(slot));
        if (!entries.length) message(t('Nessun paziente in lista è compatibile con questa fascia.'));
        for (const waiting of entries) {
          addResult(t('{0} · {1} · {2} minuti', waiting.firstName + ' ' + waiting.lastName,
            timeFormat.format(waiting.slotStartMinute * minuteMs), waiting.duration),
            button(t('Anticipa visita'), () => {
              dialog.close();
              onSlot({ ...slot, startMinute: waiting.slotStartMinute, duration: waiting.duration, providerId: waiting.providerId }, waiting);
            }));
        }
        // SMS ai pazienti compatibili: la risposta arriva nei Messaggi del paziente, la prenotazione resta allo staff.
        if (entries.length && canOffer()) {
          const send = button(t('Invia SMS ai pazienti compatibili'), () => perform(async () => {
            const { sent, skipped } = await request('/api/agenda/waitlist-offers', { method: 'POST', body: {
              operatoryId: slot.operatoryId, startMinute: Number(slot.startMinute), duration: Number(slot.duration),
              entryIds: entries.map(waiting => waiting.id),
            } });
            send.disabled = true;
            message([sent.length ? t('SMS in coda per: {0}.', sent.join(', ')) : t('Nessun SMS inviato.'),
              ...skipped.map(item => t('{0}: {1}', item.name, item.reason))].join(' '), !sent.length);
          }));
          addResult(t('Avvisa via SMS i pazienti in elenco: la prima risposta utile si prenota con Anticipa visita.'), send);
        }
        // Offerta ASAP: link personale, il primo che accetta ottiene la fascia.
        if (entries.length && canSendOffer()) {
          const label = node('label', t('Scadenza offerta (ore)'));
          const hours = node('input', '');
          hours.type = 'number';
          hours.min = '1';
          hours.max = '720';
          hours.step = '1';
          hours.value = '24';
          label.append(hours);
          const send = button(t('Offri ai pazienti in attesa'), () => perform(async () => {
            await sendOffer(slot, Math.round(hours.valueAsNumber * 60), send);
          }));
          const row = node('li', t('Invia un link personale ai pazienti compatibili: il primo che accetta ottiene la fascia.'));
          row.append(label, send);
          list.append(row);
        }
      });
    },
    addWaitlist(visit) {
      appointment = visit;
      waitForm.querySelector('[data-patient]').textContent = visit.patientName;
      waitForm.elements.from.value = studioToday();
      waitForm.elements.to.value = localDate(visit.startMinute);
      show('Aggiungi alla lista d’attesa', waitForm);
    },
    openReminder(visit) {
      appointment = visit;
      reminderForm.reset();
      reminderSubmit.disabled = true;
      disableReminder.disabled = true;
      reminderForm.querySelector('[data-patient]').textContent = visit.patientName;
      show('Promemoria dell’appuntamento', reminderForm);
      perform(async () => showReminder(await request('/api/agenda/' + visit.id + '/reminder')));
    },
  };
}
