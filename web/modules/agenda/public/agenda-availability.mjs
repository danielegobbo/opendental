import { locale, t, translateMarkup } from './i18n.mjs';
import { addDays, clockMinute, localDate, localMinuteOfDay, timeOfDay, zonedMinute } from './studio-zone.mjs';
import { definitionLabel, definitionOptions } from './definitions.mjs';
import { appendConflictNotice } from './agenda-conflicts.mjs';
import { mountStaffSection } from './agenda-staff.mjs';

const endpoint = '/api/tables/agenda';

export function availabilityLabel(window, providers, operatories) {
  // Orari nel fuso dello studio; una fascia che arriva alla mezzanotte locale termina alle 24:00.
  const sameDay = localDate(window.endMinute) === localDate(window.startMinute);
  const range = timeOfDay(localMinuteOfDay(window.startMinute)) + '–' + (sameDay ? timeOfDay(localMinuteOfDay(window.endMinute)) : '24:00');
  const resources = window.providerId ? providers : operatories;
  const name = resources.find(item => item.id === (window.providerId ?? window.operatoryId))?.name;
  // Il blocco mostra il suo tipo (Definizioni › Tipi di blocco); senza definizioni caricate vale il vecchio nome.
  const fallback = t(window.kind === 'shift' ? 'Turno' : window.blocking === 0 ? 'Fascia informativa' : 'Blocco');
  const type = window.kind === 'block' && window.blockType ? definitionLabel('block-type', window.blockType, fallback) : fallback;
  return [type, name, range, window.reason].filter(Boolean).join(' · ');
}

export function mountAgendaAvailability({ request, container, onChanged, onOpenConflicts }) {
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
        <label id="availability-blocking" hidden>Tipo di blocco <select name="blockType"></select></label>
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
      <form id="availability-paste" class="fields" hidden>
        <h3>Incolla blocco</h3>
        <p id="availability-clipboard" class="muted"></p>
        <div class="inline-fields">
          <label>Risorsa di destinazione <select name="target" required></select></label>
          <label>Data di destinazione <input name="pasteDate" type="date" min="2000-01-01" max="2099-12-31" required></label>
          <label>Inizio del blocco <input name="pasteStart" type="time" step="300" required></label>
        </div>
        <div class="inline-fields">
          <label>Ripetizioni <input name="count" type="number" min="1" max="52" value="1" required></label>
          <label>Ripeti ogni <select name="unit"><option value="day">Giorno</option><option value="week">Settimana</option></select></label>
        </div>
        <p class="muted">Se in una delle date c’è un appuntamento o un altro blocco della stessa risorsa, non viene incollato nulla.</p>
        <div class="procedure-table-actions">
          <button class="primary" type="submit">Incolla</button>
          <button type="button" id="availability-paste-cancel">Svuota appunti</button>
        </div>
      </form>
      <form id="availability-clear" class="fields">
        <h3>Svuota i blocchi del giorno</h3>
        <label>Blocchi da eliminare <select name="scope"></select></label>
        <div class="procedure-table-actions"><button type="submit">Svuota…</button></div>
        <div id="availability-clear-confirm" class="procedure-table-actions" hidden>
          <p class="feedback error" role="alert"></p>
          <button type="button" id="availability-clear-yes">Conferma eliminazione</button>
          <button type="button" id="availability-clear-no">Annulla</button>
        </div>
      </form>
      <p class="feedback" role="status" hidden></p>
      <ul class="availability-windows"></ul>
      <section id="availability-staff" class="fields staff-section" aria-label="Personale e modelli di turno"></section>
      <div class="dialog-actions">
        <button type="button" id="availability-reload">Aggiorna elenco</button>
        <button type="button" id="availability-close">Chiudi</button>
      </div>
    </dialog>
  `);
  const dialog = container.querySelector('dialog');
  const staffSection = mountStaffSection({ container: container.querySelector('#availability-staff'), request });
  const providerForm = container.querySelector('#availability-provider');
  const windowForm = container.querySelector('#availability-window');
  const { date, kind, resource, start, end, reason, blockType, repeatUntil } = windowForm.elements;
  const windowTitle = container.querySelector('#availability-window-title');
  const reasonLabel = container.querySelector('#availability-reason');
  const blockingLabel = container.querySelector('#availability-blocking');
  const series = container.querySelector('#availability-series');
  const cancelEdit = container.querySelector('#availability-cancel-edit');
  const reload = container.querySelector('#availability-reload');
  const windowsList = container.querySelector('ul');
  const feedback = container.querySelector('p.feedback:not(#availability-clear-confirm p)');
  const pasteForm = container.querySelector('#availability-paste');
  const clearForm = container.querySelector('#availability-clear');
  const clearConfirm = container.querySelector('#availability-clear-confirm');
  let clipboard = null;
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
    blockType.disabled = reason.disabled;
    const currentType = editing?.blockType ?? blockType.value;
    blockType.replaceChildren(...definitionOptions('block-type', currentType));
    if (!blockType.options.length) blockType.append(new Option(t('Bloccante'), 'blocking'), new Option(t('Informativo'), 'informative'));
    if ([...blockType.options].some(option => option.value === currentType)) blockType.value = currentType;
    // Destinazioni dell'incolla: operatori e poltrone. Svuota: tutto il giorno o una poltrona.
    const { target } = pasteForm.elements;
    const previousTarget = target.value;
    target.replaceChildren(...providers.map(item => new Option(item.name, 'provider:' + item.id)),
      ...operatories.map(item => new Option(item.name, 'chair:' + item.id)));
    if ([...target.options].some(option => option.value === previousTarget)) target.value = previousTarget;
    const { scope } = clearForm.elements;
    const previousScope = scope.value;
    scope.replaceChildren(new Option(t('Tutti i blocchi del giorno'), ''), ...operatories.map(item => new Option(item.name, item.id)));
    if ([...scope.options].some(option => option.value === previousScope)) scope.value = previousScope;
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
      renderResources();
      if (window.blockType) blockType.value = window.blockType;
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

  function showSaved(message, count) {
    showMessage(message);
    appendConflictNotice(feedback, count, onOpenConflicts && (() => {
      dialog.close();
      onOpenConflicts();
    }));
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
        const { conflicts } = await request(endpoint + '/windows/' + window.id + '?version=' + window.version, { method: 'DELETE' });
        if (editing?.id === window.id) showEditor();
        showSaved(t('Fascia eliminata.'), conflicts);
      }));
      controls.append(edit);
      if (window.kind === 'block') {
        // Taglia o copia negli appunti: il blocco si incolla con il modulo «Incolla blocco».
        for (const [text, cut] of [[t('Copia'), false], [t('Taglia'), true]]) {
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = text;
          button.setAttribute('aria-label', (cut ? t('Taglia blocco {0}', label) : t('Copia blocco {0}', label)));
          button.addEventListener('click', () => {
            if (busy) return;
            clipboard = { window, cut, label };
            showClipboard();
            pasteForm.elements.target.focus();
          });
          controls.append(button);
        }
      }
      controls.append(remove);
      item.append(document.createTextNode(label), controls);
      windowsList.append(item);
    }
    if (!data.windows.length) {
      const item = document.createElement('li');
      item.textContent = t('Nessuna fascia per questa data.');
      windowsList.append(item);
    }
  }

  function showClipboard() {
    pasteForm.hidden = !clipboard;
    if (!clipboard) return;
    const { window, cut, label } = clipboard;
    container.querySelector('#availability-clipboard').textContent = (cut ? t('Tagliato: {0}', label) : t('Copiato: {0}', label));
    pasteForm.elements.target.value = window.providerId ? 'provider:' + window.providerId : 'chair:' + window.operatoryId;
    pasteForm.elements.pasteDate.value = date.value;
    pasteForm.elements.pasteStart.value = timeOfDay(localMinuteOfDay(window.startMinute));
    // Un blocco tagliato si sposta una volta sola.
    pasteForm.elements.count.value = '1';
    pasteForm.elements.count.disabled = cut;
    pasteForm.elements.unit.disabled = cut;
  }

  // Blocchi che Svuota eliminerebbe nel giorno mostrato.
  function blocksToClear() {
    const scope = clearForm.elements.scope.value;
    const dayStart = zonedMinute(date.value, 0);
    const dayEnd = zonedMinute(addDays(date.value, 1), 0);
    return (data?.windows ?? []).filter(window => window.kind === 'block' && window.startMinute >= dayStart && window.startMinute < dayEnd
      && (!scope || window.operatoryId === scope));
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
  pasteForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!clipboard) return;
    const { target, pasteDate, pasteStart, count, unit } = pasteForm.elements;
    const [kindOfTarget, id] = target.value.split(':');
    const { window, cut } = clipboard;
    perform(async () => {
      try {
        const result = await request(endpoint + '/paste', { method: 'POST', body: {
          sourceId: window.id, version: window.version, cut, ...(kindOfTarget === 'provider' ? { providerId: id } : { operatoryId: id }),
          startMinute: zonedMinute(pasteDate.value, clockMinute(pasteStart.value)), count: cut ? 1 : count.valueAsNumber, unit: unit.value,
        } });
        if (cut) {
          clipboard = null;
          showClipboard();
        }
        date.value = pasteDate.value;
        showSaved(t('Blocchi incollati: {0}', result.created), result.conflicts);
      } catch (error) {
        const day = error.details?.conflictDate;
        throw new Error(day ? error.message + ' ' + t('Conflitto il {0}.', new Date(day + 'T00:00:00Z').toLocaleDateString(locale, { timeZone: 'UTC' })) : error.message);
      }
    });
  });
  container.querySelector('#availability-paste-cancel').addEventListener('click', () => {
    clipboard = null;
    showClipboard();
    showMessage(t('Appunti svuotati.'));
  });
  clearForm.addEventListener('submit', event => {
    event.preventDefault();
    if (busy) return;
    const count = blocksToClear().length;
    if (!count) {
      showMessage(t('Nessun blocco da eliminare in questo giorno.'));
      return;
    }
    clearConfirm.querySelector('p').textContent = t('Eliminare {0} blocchi? L’operazione non si può annullare; resta nel registro degli accessi.', count);
    clearConfirm.hidden = false;
    container.querySelector('#availability-clear-yes').focus();
  });
  container.querySelector('#availability-clear-no').addEventListener('click', () => {
    clearConfirm.hidden = true;
    clearForm.querySelector('button[type="submit"]').focus();
  });
  container.querySelector('#availability-clear-yes').addEventListener('click', () => {
    clearConfirm.hidden = true;
    const operatoryId = clearForm.elements.scope.value || null;
    perform(async () => {
      const { removed, conflicts } = await request(endpoint + '/clear', { method: 'POST', body: { date: date.value, operatoryId } });
      if (clipboard && removed) {
        clipboard = null;
        showClipboard();
      }
      showSaved(t('Blocchi eliminati: {0}', removed), conflicts);
    });
  });
  clearForm.elements.scope.addEventListener('change', () => { clearConfirm.hidden = true; });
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
      ...(kind.value === 'block' && { reason: reason.value, blockType: blockType.value }),
    };
    perform(async () => {
      if (editing) {
        const { conflicts } = await request(endpoint + '/windows/' + editing.id, { method: 'PATCH', body: { ...body, version: editing.version } });
        showEditor();
        showSaved(t('Fascia aggiornata.'), conflicts);
      } else {
        if (series.open) {
          body.repeatUntil = repeatUntil.value;
          body.weekdays = new FormData(windowForm).getAll('weekday').map(Number);
        }
        const result = await request(endpoint + '/windows', { method: 'POST', body });
        if (result.created === undefined) reason.value = '';
        else showEditor();
        showSaved(result.created === undefined ? t('Fascia aggiunta.') : t('Fasce aggiunte: {0}', result.created), result.conflicts);
      }
    });
  });
  repeatForm.addEventListener('submit', event => {
    event.preventDefault();
    perform(async () => {
      const { monday, count } = repeatForm.elements;
      const { created, conflicts } = await request(endpoint + '/repeat', { method: 'POST', body: {
        date: monday.value, count: count.valueAsNumber,
      } });
      showSaved(t('Turni copiati: {0}', created), conflicts);
    });
  });
  container.querySelector('#availability-close').addEventListener('click', () => { if (!busy) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  return { open(day) {
    if (busy) return;
    date.value = day;
    clipboard = null;
    showClipboard();
    clearConfirm.hidden = true;
    showEditor();
    const monday = new Date(day + 'T00:00:00Z');
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    repeatForm.elements.monday.value = monday.toISOString().slice(0, 10);
    dialog.showModal();
    perform();
    staffSection.load(day).catch(error => showMessage(error.message, true));
  } };
}
