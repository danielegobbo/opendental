import { t, translateMarkup } from './i18n.mjs';
import { addDays, clockMinute, localDate, localMinuteOfDay, timeOfDay, zonedMinute } from './studio-zone.mjs';

const endpoint = '/api/tables/agenda';

export function availabilityLabel(window, providers, operatories) {
  // Orari nel fuso dello studio; una fascia che arriva alla mezzanotte locale termina alle 24:00.
  const sameDay = localDate(window.endMinute) === localDate(window.startMinute);
  const range = timeOfDay(localMinuteOfDay(window.startMinute)) + '–' + (sameDay ? timeOfDay(localMinuteOfDay(window.endMinute)) : '24:00');
  const resources = window.providerId ? providers : operatories;
  const name = resources.find(item => item.id === (window.providerId ?? window.operatoryId))?.name;
  const type = window.kind === 'shift' ? 'Turno' : window.blocking === 0 ? 'Fascia informativa' : 'Blocco';
  return [t(type), name, range, window.reason].filter(Boolean).join(' · ');
}

export function mountAgendaAvailability({ request, container, onChanged }) {
  container.innerHTML = translateMarkup(`
    <dialog aria-labelledby="availability-title">
      <h2 id="availability-title">Disponibilità agenda</h2>
      <form id="availability-provider" class="fields">
        <label>Nome operatore <input name="name" maxlength="80" required></label>
        <div><button type="submit">Aggiungi operatore</button></div>
      </form>
      <form id="availability-window" class="fields">
        <h3 id="availability-window-title">Nuova fascia</h3>
        <label>Data <input name="date" type="date" min="2000-01-01" max="2099-12-31" required></label>
        <div class="inline-fields">
          <label>Tipo <select name="kind"><option value="shift">Turno</option><option value="block">Blocco</option></select></label>
          <label>Risorsa <select name="resource" required></select></label>
        </div>
        <div class="inline-fields">
          <label>Inizio <input name="start" type="time" value="09:00" required></label>
          <label>Fine <input name="end" type="time" value="17:00" required></label>
        </div>
        <label id="availability-reason" hidden>Motivo del blocco <input name="reason" maxlength="120"></label>
        <label id="availability-blocking" class="planning-consent" hidden><input name="blocking" type="checkbox" checked> Impedisci le prenotazioni</label>
        <p class="muted">Usa 00:00 come fine per arrivare a mezzanotte.</p>
        <details id="availability-series">
          <summary>Ripeti per giorni della settimana</summary>
          <label>Ripeti fino al <input name="repeatUntil" type="date" min="2000-01-01" max="2099-12-31"></label>
          <fieldset class="availability-weekdays">
            <legend>Giorni della settimana</legend>
            <label><input type="checkbox" name="weekday" value="1"> Lun</label>
            <label><input type="checkbox" name="weekday" value="2"> Mar</label>
            <label><input type="checkbox" name="weekday" value="3"> Mer</label>
            <label><input type="checkbox" name="weekday" value="4"> Gio</label>
            <label><input type="checkbox" name="weekday" value="5"> Ven</label>
            <label><input type="checkbox" name="weekday" value="6"> Sab</label>
            <label><input type="checkbox" name="weekday" value="0"> Dom</label>
          </fieldset>
        </details>
        <div class="procedure-table-actions">
          <button class="primary" type="submit">Aggiungi fascia</button>
          <button type="button" id="availability-cancel-edit" hidden>Annulla modifica</button>
        </div>
      </form>
      <form id="availability-repeat" class="fields">
        <h3>Copia i turni della settimana</h3>
        <div class="inline-fields">
          <label>Lunedì di origine <input name="monday" type="date" min="2000-01-01" max="2099-12-31" required></label>
          <label>Settimane successive <input name="count" type="number" min="1" max="12" value="4" required></label>
        </div>
        <div><button type="submit">Copia turni</button></div>
      </form>
      <p class="feedback" role="status" hidden></p>
      <ul class="availability-windows"></ul>
      <div class="dialog-actions">
        <button type="button" id="availability-reload">Aggiorna elenco</button>
        <button type="button" id="availability-close">Chiudi</button>
      </div>
    </dialog>
  `);
  const dialog = container.querySelector('dialog');
  const providerForm = container.querySelector('#availability-provider');
  const windowForm = container.querySelector('#availability-window');
  const { date, kind, resource, start, end, reason, blocking, repeatUntil } = windowForm.elements;
  const windowTitle = container.querySelector('#availability-window-title');
  const reasonLabel = container.querySelector('#availability-reason');
  const blockingLabel = container.querySelector('#availability-blocking');
  const series = container.querySelector('#availability-series');
  const cancelEdit = container.querySelector('#availability-cancel-edit');
  const reload = container.querySelector('#availability-reload');
  const windowsList = container.querySelector('ul');
  const feedback = container.querySelector('.feedback');
  const addWindow = windowForm.querySelector('button');
  const addProvider = providerForm.querySelector('button');
  const repeatForm = container.querySelector('#availability-repeat');
  const repeatButton = repeatForm.querySelector('button');
  let data;
  let editing;
  let busy = false;

  function renderResources() {
    const previous = resource.value;
    const providers = data?.providers ?? [];
    const operatories = data?.operatories ?? [];
    resource.replaceChildren(new Option(t('Seleziona risorsa'), ''),
      ...providers.map(item => new Option(item.name, 'provider:' + item.id)),
      ...(kind.value === 'block' ? operatories.map(item => new Option(item.name, 'chair:' + item.id)) : []));
    if ([...resource.options].some(option => option.value === previous)) resource.value = previous;
    reasonLabel.hidden = kind.value !== 'block';
    reason.disabled = reasonLabel.hidden;
    blockingLabel.hidden = reasonLabel.hidden;
    blocking.disabled = reason.disabled;
    addWindow.disabled = busy || !data || resource.options.length === 1;
  }

  function showEditor(window) {
    editing = window;
    windowTitle.textContent = t(window ? 'Modifica fascia' : 'Nuova fascia');
    addWindow.textContent = t(window ? 'Salva modifica' : 'Aggiungi fascia');
    cancelEdit.hidden = !window;
    series.hidden = Boolean(window);
    series.open = false;
    if (window) {
      date.value = localDate(window.startMinute);
      kind.value = window.kind;
      start.value = timeOfDay(localMinuteOfDay(window.startMinute));
      end.value = timeOfDay(localMinuteOfDay(window.endMinute));
      reason.value = window.reason;
      blocking.checked = window.blocking !== 0;
      renderResources();
      resource.value = window.providerId ? 'provider:' + window.providerId : 'chair:' + window.operatoryId;
    } else {
      const currentDay = date.value;
      windowForm.reset();
      date.value = currentDay;
      renderResources();
    }
  }

  function showMessage(message = '', error = false) {
    feedback.textContent = message;
    feedback.hidden = !message;
    feedback.classList.toggle('error', error);
  }

  async function load() {
    data = undefined;
    windowsList.replaceChildren();
    renderResources();
    if (!date.value || !date.validity.valid) return;
    data = await request(endpoint + '?' + new URLSearchParams({ date: date.value }));
    renderResources();
    for (const window of data.windows) {
      const item = document.createElement('li');
      const controls = document.createElement('div');
      controls.className = 'procedure-table-actions';
      const edit = document.createElement('button');
      const remove = document.createElement('button');
      const label = availabilityLabel(window, data.providers, data.operatories);
      edit.type = 'button';
      edit.textContent = t('Modifica');
      edit.setAttribute('aria-label', t('Modifica fascia {0}', label));
      edit.addEventListener('click', () => {
        if (busy) return;
        showMessage();
        showEditor(window);
        date.focus();
      });
      remove.type = 'button';
      remove.textContent = t('Elimina');
      remove.setAttribute('aria-label', t('Elimina fascia {0}', label));
      remove.addEventListener('click', () => perform(async () => {
        await request(endpoint + '/windows/' + window.id + '?version=' + window.version, { method: 'DELETE' });
        if (editing?.id === window.id) showEditor();
      }));
      controls.append(edit, remove);
      item.append(document.createTextNode(label), controls);
      windowsList.append(item);
    }
    if (!data.windows.length) {
      const item = document.createElement('li');
      item.textContent = t('Nessuna fascia per questa data.');
      windowsList.append(item);
    }
  }

  async function perform(change) {
    if (busy) return;
    busy = true;
    date.disabled = true;
    addProvider.disabled = true;
    repeatButton.disabled = true;
    addWindow.disabled = true;
    reload.disabled = true;
    showMessage();
    try {
      if (change) {
        await change();
        onChanged();
      }
      await load();
    } catch (error) {
      showMessage(error.message, true);
    } finally {
      busy = false;
      date.disabled = false;
      addProvider.disabled = false;
      repeatButton.disabled = false;
      reload.disabled = false;
      renderResources();
    }
  }

  date.addEventListener('change', () => { if (!editing) perform(); });
  reload.addEventListener('click', () => {
    showEditor();
    perform();
  });
  cancelEdit.addEventListener('click', () => {
    if (busy) return;
    if (editing) date.value = localDate(editing.startMinute);
    showEditor();
    perform();
  });
  kind.addEventListener('change', renderResources);
  providerForm.addEventListener('submit', event => {
    event.preventDefault();
    perform(async () => {
      await request(endpoint + '/providers', { method: 'POST', body: { name: providerForm.elements.name.value } });
      providerForm.reset();
    });
  });
  windowForm.addEventListener('submit', event => {
    event.preventDefault();
    const [target, id] = resource.value.split(':');
    const startMinute = zonedMinute(date.value, clockMinute(start.value));
    const endMinute = end.value === '00:00' ? zonedMinute(addDays(date.value, 1), 0) : zonedMinute(date.value, clockMinute(end.value));
    const body = {
      kind: kind.value, startMinute, endMinute, ...(target === 'provider' ? { providerId: id } : { operatoryId: id }),
      ...(kind.value === 'block' && { reason: reason.value, blocking: blocking.checked }),
    };
    perform(async () => {
      if (editing) {
        await request(endpoint + '/windows/' + editing.id, { method: 'PATCH', body: { ...body, version: editing.version } });
        showEditor();
        showMessage(t('Fascia aggiornata.'));
      } else {
        if (series.open) {
          body.repeatUntil = repeatUntil.value;
          body.weekdays = new FormData(windowForm).getAll('weekday').map(Number);
        }
        const result = await request(endpoint + '/windows', { method: 'POST', body });
        if (result.created === undefined) reason.value = '';
        else showEditor();
        showMessage(result.created === undefined ? t('Fascia aggiunta.') : t('Fasce aggiunte: {0}', result.created));
      }
    });
  });
  repeatForm.addEventListener('submit', event => {
    event.preventDefault();
    perform(async () => {
      const { monday, count } = repeatForm.elements;
      const { created } = await request(endpoint + '/repeat', { method: 'POST', body: {
        date: monday.value, count: count.valueAsNumber,
      } });
      showMessage(t('Turni copiati: {0}', created));
    });
  });
  container.querySelector('#availability-close').addEventListener('click', () => { if (!busy) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  return { open(day) {
    if (busy) return;
    date.value = day;
    showEditor();
    const monday = new Date(day + 'T00:00:00Z');
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    repeatForm.elements.monday.value = monday.toISOString().slice(0, 10);
    dialog.showModal();
    perform();
  } };
}
