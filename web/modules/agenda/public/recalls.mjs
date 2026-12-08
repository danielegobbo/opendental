import { locale, t, translateMarkup } from './i18n.mjs';

const statuses = { pending: t('Da fare'), completed: t('Completato'), cancelled: t('Annullato') };
const channels = { phone: t('Telefono'), email: 'E-mail', sms: 'SMS', 'in-person': t('Di persona'), other: t('Altro') };
const outcomes = { reached: t('Raggiunto'), 'no-response': t('Nessuna risposta'), 'message-left': t('Messaggio lasciato'), other: t('Altro') };
const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const timestampFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const todayUtc = () => new Date().toISOString().slice(0, 10);
const formatDate = value => dateFormat.format(new Date(value + 'T00:00:00Z'));

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function notify(node, message = '', error = false) {
  node.textContent = message;
  node.classList.toggle('error', error);
  node.hidden = !message;
}

function action(text, label, onClick) {
  const button = element('button', text);
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.addEventListener('click', onClick);
  return button;
}

export function mountRecalls({ request, container, onPatient }) {
  container.classList.add('recalls-panel');
  container.setAttribute('aria-labelledby', 'recalls-title');
  container.innerHTML = translateMarkup(`
    <header class="schedule-head"><h2 id="recalls-title">Richiami e comunicazioni</h2></header>
    <div class="recalls-workspace">
      <section class="recalls-card" aria-labelledby="recall-queue-title">
        <div class="recalls-card-head">
          <h3 id="recall-queue-title">Richiami in scadenza</h3>
          <form id="recall-filter" class="recalls-filter">
            <label for="recall-through">Scadenza fino al</label>
            <input id="recall-through" type="date" min="2000-01-01" max="2099-12-31" required>
            <button type="submit">Filtra richiami</button>
          </form>
        </div>
        <p id="recall-queue-state" class="muted" role="status">Caricamento dei richiami…</p>
        <ul id="recall-queue" class="recalls-list" role="list" hidden></ul>
        <form id="recall-bulk" class="recall-bulk" hidden>
          <fieldset class="recall-fields">
            <legend>Contatto per i richiami selezionati</legend>
            <label for="recall-bulk-channel">Canale <select id="recall-bulk-channel" required></select></label>
            <label for="recall-bulk-outcome">Esito <select id="recall-bulk-outcome" required></select></label>
            <label for="recall-bulk-note">Nota <input id="recall-bulk-note" maxlength="1000"></label>
            <button class="primary" type="submit" id="recall-bulk-submit" disabled>Registra contatto</button>
          </fieldset>
          <p id="recall-bulk-feedback" class="feedback" role="status" hidden></p>
        </form>
      </section>
      <section aria-labelledby="recall-patient-title">
        <header class="recalls-patient-head">
          <h3 id="recall-patient-title">Registro del paziente</h3>
          <p id="recall-patient-name" class="muted"></p>
        </header>
        <p id="recall-patient-state" class="muted" role="status">Seleziona un paziente per consultare i richiami e i contatti.</p>
        <button id="recall-patient-retry" type="button" hidden>Riprova</button>
        <div id="recall-patient-content" class="recall-patient-content" hidden>
          <section class="recalls-card" aria-labelledby="recall-items-title">
            <h4 id="recall-items-title">Richiami del paziente</h4>
            <form id="recall-form">
              <fieldset class="recall-fields">
                <label for="recall-name">Titolo del richiamo
                  <input id="recall-name" maxlength="120" required>
                </label>
                <label for="recall-due-date">Data del richiamo
                  <input id="recall-due-date" type="date" min="2000-01-01" max="2099-12-31" required>
                </label>
                <label for="recall-interval">Ripeti ogni (mesi)
                  <select id="recall-interval">
                    <option value="">Nessuna ripetizione</option>
                    <option value="3">3</option><option value="4">4</option><option value="6">6</option>
                    <option value="12">12</option><option value="24">24</option>
                  </select>
                </label>
                <button class="primary" type="submit">Registra richiamo</button>
              </fieldset>
            </form>
            <p id="recall-item-feedback" class="feedback" role="status" hidden></p>
            <p id="recall-items-empty" class="muted recalls-empty">Nessun richiamo registrato.</p>
            <ul id="recall-items" class="recalls-list" role="list" hidden></ul>
          </section>
          <section class="recalls-card" aria-labelledby="communication-title">
            <h4 id="communication-title">Comunicazioni</h4>
            <p class="muted">Registro manuale dei contatti.</p>
            <form id="communication-form">
              <fieldset class="recall-fields">
                <div class="recalls-choice">
                  <label for="communication-channel">Canale
                    <select id="communication-channel" required></select>
                  </label>
                  <label for="communication-outcome">Esito
                    <select id="communication-outcome" required></select>
                  </label>
                </div>
                <label for="communication-recall">Richiamo associato
                  <select id="communication-recall"></select>
                </label>
                <label for="communication-note">Nota del contatto
                  <textarea id="communication-note" rows="3" maxlength="1000"></textarea>
                </label>
                <button class="primary" type="submit">Registra contatto</button>
              </fieldset>
            </form>
            <p id="communication-feedback" class="feedback" role="status" hidden></p>
            <p id="communications-empty" class="muted recalls-empty">Nessun contatto registrato.</p>
            <ol id="communications-list" class="recalls-list" role="list" hidden></ol>
          </section>
        </div>
      </section>
    </div>`);

  const $ = (selector) => container.querySelector(selector);
  const formFilter = $('#recall-filter');
  const through = $('#recall-through');
  const queueState = $('#recall-queue-state');
  const queue = $('#recall-queue');
  const patientName = $('#recall-patient-name');
  const patientState = $('#recall-patient-state');
  const retry = $('#recall-patient-retry');
  const content = $('#recall-patient-content');
  const recallForm = $('#recall-form');
  const recallTitle = $('#recall-name');
  const dueDate = $('#recall-due-date');
  const recallFeedback = $('#recall-item-feedback');
  const recallItems = $('#recall-items');
  const communicationForm = $('#communication-form');
  const channel = $('#communication-channel');
  const outcome = $('#communication-outcome');
  const associatedRecall = $('#communication-recall');
  const note = $('#communication-note');
  const communicationFeedback = $('#communication-feedback');
  const communications = $('#communications-list');
  let selected = null;
  let generation = 0;
  let queueGeneration = 0;
  let queueStarted = false;
  let queueThrough = todayUtc();
  let busy = false;

  through.value = queueThrough;
  channel.replaceChildren(...Object.entries(channels).map(([code, label]) => new Option(label, code)));
  outcome.replaceChildren(...Object.entries(outcomes).map(([code, label]) => new Option(label, code)));
  const bulk = $('#recall-bulk');
  const bulkSubmit = $('#recall-bulk-submit');
  const bulkFeedback = $('#recall-bulk-feedback');
  const interval = $('#recall-interval');
  $('#recall-bulk-channel').replaceChildren(...Object.entries(channels).map(([code, label]) => new Option(label, code)));
  $('#recall-bulk-outcome').replaceChildren(...Object.entries(outcomes).map(([code, label]) => new Option(label, code)));

  function setBusy(value) {
    busy = value;
    recallForm.querySelector('fieldset').disabled = value;
    communicationForm.querySelector('fieldset').disabled = value;
    recallItems.querySelectorAll('button').forEach(button => { button.disabled = value; });
  }

  function patientEndpoint(patient = selected) {
    return '/api/patients/' + encodeURIComponent(patient.id);
  }

  async function loadQueue(until = queueThrough) {
    queueStarted = true;
    queueThrough = until;
    const token = ++queueGeneration;
    queueState.hidden = false;
    queueState.textContent = t('Caricamento dei richiami…');
    queue.hidden = true;
    try {
      const result = await request('/api/recalls?' + new URLSearchParams({ through: until, details: '1' }));
      if (token !== queueGeneration) return;
      const today = todayUtc();
      const rows = result.recalls.map(recall => {
        const row = element('li');
        const info = element('div', undefined, 'recall-info');
        const name = recall.firstName + ' ' + recall.lastName;
        const due = t('Scadenza ') + formatDate(recall.dueDate);
        const pick = element('input');
        pick.type = 'checkbox';
        pick.className = 'recall-pick';
        pick.value = recall.id;
        pick.dataset.patient = recall.patientId;
        pick.setAttribute('aria-label', t('Seleziona il richiamo di ') + name);
        pick.addEventListener('change', updateBulk);
        const title = element('strong', recall.title);
        if (recall.dueDate < today) title.append(' ', element('span', t('Scaduto'), 'recall-overdue'));
        const lines = [name + ' · ' + due];
        if (recall.lastContactAt) {
          lines.push(t('Ultimo contatto ') + formatDate(recall.lastContactAt.slice(0, 10)) + ' · '
            + (outcomes[recall.lastOutcome] ?? recall.lastOutcome) + ' (' + recall.contacts + ')');
        } else lines.push(t('Mai contattato'));
        if (recall.nextAppointmentAt) lines.push(t('Appuntamento il ') + formatDate(recall.nextAppointmentAt.slice(0, 10)));
        info.append(title, ...lines.map(line => element('p', line, 'muted')));
        const message = action(t('Copia messaggio'), t('Copia il messaggio per ') + name, async () => {
          const text = t('Gentile {0}, le ricordiamo che è il momento del richiamo «{1}» (scadenza {2}). Ci contatti per fissare l’appuntamento.',
            recall.firstName, recall.title, formatDate(recall.dueDate));
          try {
            await navigator.clipboard.writeText(text);
            notify(bulkFeedback, t('Messaggio copiato negli appunti.'));
          } catch {
            notify(bulkFeedback, text);
          }
        });
        const buttons = element('div', undefined, 'recall-actions');
        buttons.append(message, action(t('Apri paziente'), t('Apri scheda di ') + name, () => onPatient(recall.patientId)));
        row.append(pick, info, buttons);
        return row;
      });
      queue.replaceChildren(...rows);
      bulk.hidden = rows.length === 0;
      updateBulk();
      queue.hidden = rows.length === 0;
      queueState.textContent = rows.length === 0
        ? t('Nessun richiamo in scadenza fino al ') + formatDate(result.through) + '.'
        : (rows.length === 1 ? t('1 richiamo') : rows.length + t(' richiami')) + t(' fino al ') + formatDate(result.through) + '.';
    } catch (error) {
      if (token === queueGeneration) queueState.textContent = error.message;
    }
  }

  function renderPatient({ recalls, communications: entries }) {
    const mappedRecalls = new Map(recalls.map(recall => [recall.id, recall.title]));
    const linked = associatedRecall.value;
    associatedRecall.replaceChildren(new Option(t('Nessun richiamo'), ''), ...recalls.map(recall => (
      new Option(recall.title + ' · ' + formatDate(recall.dueDate), recall.id)
    )));
    associatedRecall.value = mappedRecalls.has(linked) ? linked : '';
    recallItems.replaceChildren(...recalls.map(recall => {
      const row = element('li');
      const info = element('div', undefined, 'recall-info');
      info.append(element('strong', recall.title), element('p', t('Scadenza ') + formatDate(recall.dueDate)
        + (recall.intervalMonths ? ' · ' + t('ogni {0} mesi', recall.intervalMonths) : ''), 'muted'));
      const actions = element('div', undefined, 'recall-actions');
      const status = element('span', statuses[recall.status] ?? recall.status, 'recall-status');
      status.dataset.status = recall.status;
      actions.append(status);
      if (recall.status === 'pending') {
        const postpone = element('form', undefined, 'recall-actions');
        postpone.hidden = true;
        const label = element('label', t('Nuova scadenza'));
        const date = element('input');
        date.type = 'date';
        date.required = true;
        date.min = '2000-01-01';
        date.max = '2099-12-31';
        date.value = recall.dueDate;
        label.append(date);
        const save = element('button', t('Salva'));
        save.type = 'submit';
        postpone.append(label, save);
        postpone.addEventListener('submit', event => {
          event.preventDefault();
          mutate({ suffix: '/recalls/' + encodeURIComponent(recall.id), method: 'PATCH',
            body: { dueDate: date.value, version: recall.version },
            feedback: recallFeedback, message: t('Scadenza aggiornata.'), changeQueue: true });
        });
        actions.append(
          action(t('Sposta scadenza'), t('Sposta scadenza') + ' · ' + recall.title, () => {
            postpone.hidden = !postpone.hidden;
            if (!postpone.hidden) date.focus();
          }),
          action(t('Completa'), t('Completa richiamo ') + recall.title, () => closeRecall(recall, 'completed')),
          action(t('Annulla'), t('Annulla richiamo ') + recall.title, () => closeRecall(recall, 'cancelled')),
        );
        info.append(postpone);
      }
      row.append(info, actions);
      return row;
    }));
    recallItems.hidden = recalls.length === 0;
    $('#recall-items-empty').hidden = recalls.length > 0;
    communications.replaceChildren(...entries.map(entry => {
      const row = element('li');
      const info = element('div', undefined, 'recall-info');
      info.append(
        element('strong', (channels[entry.channel] ?? entry.channel) + ' · ' + (outcomes[entry.outcome] ?? entry.outcome)),
        element('p', timestampFormat.format(new Date(entry.createdAt)) + ' UTC', 'muted'),
      );
      if (mappedRecalls.has(entry.recallId)) info.append(element('p', t('Richiamo · ') + mappedRecalls.get(entry.recallId), 'muted'));
      if (entry.note) info.append(element('p', entry.note, 'recall-note'));
      row.append(info);
      return row;
    }));
    communications.hidden = entries.length === 0;
    $('#communications-empty').hidden = entries.length > 0;
    setBusy(busy);
  }

  async function select(patient, { force = false } = {}) {
    if (!queueStarted) void loadQueue();
    if (!force && patient?.id === selected?.id) return;
    const token = ++generation;
    selected = patient;
    retry.hidden = true;
    content.hidden = true;
    patientName.textContent = patient ? patient.firstName + ' ' + patient.lastName : '';
    patientState.hidden = false;
    patientState.textContent = patient ? t('Caricamento del registro…') : t('Seleziona un paziente per consultare i richiami e i contatti.');
    recallItems.replaceChildren();
    communications.replaceChildren();
    associatedRecall.replaceChildren(new Option(t('Nessun richiamo'), ''));
    recallForm.reset();
    communicationForm.reset();
    dueDate.value = todayUtc();
    notify(recallFeedback);
    notify(communicationFeedback);
    setBusy(false);
    if (!patient) return;
    try {
      const result = await request(patientEndpoint(patient) + '/recalls');
      if (token !== generation) return;
      renderPatient(result);
      content.hidden = false;
      patientState.hidden = true;
    } catch (error) {
      if (token !== generation) return;
      patientState.textContent = error.message;
      retry.hidden = false;
    }
  }

  async function mutate({ suffix, method = 'POST', body, feedback, message, reset, changeQueue = false }) {
    if (!selected || busy) return;
    const token = generation;
    const path = patientEndpoint();
    setBusy(true);
    notify(feedback);
    try {
      const result = await request(path + suffix, { method, body });
      if (changeQueue) void loadQueue();
      if (token !== generation) return;
      reset?.();
      renderPatient(result);
      notify(feedback, message);
    } catch (error) {
      if (token !== generation) return;
      notify(feedback, error.message, true);
      if (error.status === 409) {
        try {
          const latest = await request(path + '/recalls');
          if (token === generation) renderPatient(latest);
          if (changeQueue) void loadQueue();
        } catch {
          if (token === generation) notify(feedback, error.message + t(' Aggiornamento del registro non disponibile.'), true);
        }
      }
    } finally {
      if (token === generation) setBusy(false);
    }
  }

  function updateBulk() {
    const count = queue.querySelectorAll('.recall-pick:checked').length;
    bulkSubmit.disabled = count === 0;
    bulkSubmit.textContent = count ? t('Registra contatto') + ' (' + count + ')' : t('Registra contatto');
  }

  function closeRecall(recall, status) {
    mutate({
      suffix: '/recalls/' + encodeURIComponent(recall.id),
      method: 'PATCH',
      body: { status, version: recall.version },
      feedback: recallFeedback,
      message: status === 'completed' ? t('Richiamo completato.') : t('Richiamo annullato.'),
      changeQueue: true,
    });
  }

  formFilter.addEventListener('submit', event => {
    event.preventDefault();
    loadQueue(through.value);
  });
  retry.addEventListener('click', () => select(selected, { force: true }));
  recallForm.addEventListener('submit', event => {
    event.preventDefault();
    mutate({
      suffix: '/recalls',
      body: { title: recallTitle.value, dueDate: dueDate.value,
        ...(interval.value && { intervalMonths: Number(interval.value) }) },
      feedback: recallFeedback,
      message: t('Richiamo registrato.'),
      reset() { recallForm.reset(); dueDate.value = todayUtc(); },
      changeQueue: true,
    });
  });
  communicationForm.addEventListener('submit', event => {
    event.preventDefault();
    mutate({
      suffix: '/communications',
      body: { channel: channel.value, outcome: outcome.value, note: note.value, recallId: associatedRecall.value || null },
      feedback: communicationFeedback,
      message: t('Contatto registrato.'),
      reset() { communicationForm.reset(); associatedRecall.value = ''; },
    });
  });

  bulk.addEventListener('submit', async event => {
    event.preventDefault();
    const entries = [...queue.querySelectorAll('.recall-pick:checked')]
      .map(pick => ({ patientId: pick.dataset.patient, recallId: pick.value }));
    bulkSubmit.disabled = true;
    try {
      const { saved } = await request('/api/recalls/communications', { method: 'POST', body: {
        entries, channel: $('#recall-bulk-channel').value, outcome: $('#recall-bulk-outcome').value, note: $('#recall-bulk-note').value,
      } });
      $('#recall-bulk-note').value = '';
      await loadQueue(queueThrough);
      notify(bulkFeedback, saved === 1 ? t('1 contatto registrato.') : saved + t(' contatti registrati.'));
    } catch (error) {
      notify(bulkFeedback, error.message, true);
      updateBulk();
    }
  });

  return { select };
}
