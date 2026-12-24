import { locale, t, translateMarkup } from './i18n.mjs';
import { can } from './access.mjs';
import { zonedFormat } from './studio-zone.mjs';

const channelNames = { sms: 'SMS', email: 'E-mail' };
export const stateLabels = { pending: 'In coda', sending: 'In invio', sent: 'Inviato', failed: 'Non riuscito', cancelled: 'Annullato' };
const kindLabels = { recall: 'Campagna richiami', reply: 'Risposta', booking: 'Prenotazione online' };
export const actionLabels = {
  confirmed: 'Ha confermato il prossimo appuntamento', 'already-confirmed': 'Appuntamento già confermato',
  'no-appointment': 'Nessun appuntamento da confermare', stop: 'Ha revocato il consenso al canale',
};
const errorLabels = {
  network: 'gateway non raggiungibile', timeout: 'il gateway non ha risposto in tempo', lease: 'invio interrotto',
  'sender-missing': 'manca l’e-mail dello studio', consent: 'consenso negato', 'opt-out': 'categoria rifiutata dal paziente', deceased: 'paziente deceduto', staff: 'annullato dallo staff', address: 'recapito cambiato in anagrafica',
};
const when = value => zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(value);

export function errorText(code) {
  if (!code) return '';
  const status = /^http:(\d+)$/.exec(code);
  return status ? t('il gateway ha risposto {0}', status[1]) : t(errorLabels[code] ?? 'errore di invio');
}

function node(tag, text, className) {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  if (className) item.className = className;
  return item;
}

function button(text, click, label) {
  const item = node('button', text);
  item.type = 'button';
  if (label) item.setAttribute('aria-label', label);
  item.addEventListener('click', click);
  return item;
}

function labelled(text, control) {
  const item = node('label', text + ' ');
  item.append(control);
  return item;
}

function show(element, text = '', error = false) {
  element.textContent = text;
  element.classList.toggle('error', error);
  element.hidden = !text;
}

// Disattiva il pulsante durante la richiesta: un doppio clic non invia due volte.
async function guarded(control, feedback, task) {
  if (control.disabled) return;
  control.disabled = true;
  try {
    await task();
  } catch (error) {
    show(feedback, error.message, true);
  } finally {
    control.disabled = false;
  }
}

// Scheda paziente › Messaggi: conversazione, risposta e link di prenotazione online.
export function mountPatientMessages({ request, canWrite, canBook }) {
  const box = document.querySelector('#patient-messages');
  box.insertAdjacentHTML('beforeend', translateMarkup(`
    <p class="muted" data-receiving hidden>La ricezione delle risposte non è configurata: la conversazione mostra solo i messaggi inviati.</p>
    <ol class="message-thread" aria-label="Conversazione con il paziente" tabindex="0"></ol>
    <p class="muted" data-empty hidden>Nessun messaggio.</p>
    <form class="fields" data-reply hidden>
      <label>Canale <select name="channel"></select></label>
      <label data-subject hidden>Oggetto <input name="subject" maxlength="150"></label>
      <label>Messaggio <textarea name="text" rows="3" maxlength="1000" required></textarea></label>
      <div class="patient-actions">
        <button type="submit" class="primary">Invia messaggio</button>
        <button type="button" data-refresh>Aggiorna conversazione</button>
      </div>
    </form>
    <p class="muted" data-no-gateway hidden>Nessun gateway SMS o e-mail configurato: i messaggi non si possono inviare.</p>
    <form class="patient-actions" data-booking hidden>
      <label>Link di prenotazione online <select name="channel"><option value="">Mostra il link</option><option value="sms">Invia per SMS</option><option value="email">Invia per e-mail</option></select></label>
      <button type="submit">Crea link</button>
    </form>
    <p class="message-link" data-link hidden></p>
    <p class="feedback" role="status" hidden></p>`));
  const find = selector => box.querySelector(selector);
  const title = find('summary');
  const thread = find('ol');
  const reply = find('[data-reply]');
  const booking = find('[data-booking]');
  const link = find('[data-link]');
  const feedback = find('.feedback');
  const { channel, subject, text } = reply.elements;
  let patientId = null;
  let generation = 0;

  function render({ messages, unread, channels, receiving }) {
    title.textContent = unread ? t('Messaggi ({0} non letti)', unread) : t('Messaggi');
    find('[data-receiving]').hidden = receiving;
    find('[data-empty]').hidden = messages.length > 0;
    thread.hidden = messages.length === 0;
    thread.replaceChildren(...messages.map(message => {
      const item = node('li', undefined, message.direction === 'in' ? 'message-in' : 'message-out');
      const delivery = message.deliveryState && t(stateLabels[message.deliveryState])
        + (message.deliveryError ? ': ' + errorText(message.deliveryError) : '');
      item.append(node('p', [message.direction === 'in' ? t('Paziente') : message.actor || t('Studio'), channelNames[message.channel],
        when(Date.parse(message.createdAt)), delivery].filter(Boolean).join(' · '), 'muted'));
      if (message.subject) item.append(node('strong', message.subject));
      item.append(node('p', message.body, 'message-body'));
      for (const file of message.files ?? []) {
        const link = node('a', file.name);
        link.href = '/api/mail/' + message.id + '/files/' + file.id;
        const line = node('p', t('Allegato:') + ' ');
        line.append(link);
        item.append(line);
      }
      if (message.action) item.append(node('p', t(actionLabels[message.action]), 'message-action'));
      return item;
    }));
    thread.scrollTop = thread.scrollHeight;
    const chosen = channel.value;
    channel.replaceChildren(...channels.map(code => new Option(channelNames[code], code)));
    if (channels.includes(chosen)) channel.value = chosen;
    reply.hidden = !canWrite || !can('messages:send') || channels.length === 0;
    find('[data-no-gateway]').hidden = !canWrite || channels.length > 0;
    find('[data-subject]').hidden = channel.value !== 'email';
    booking.hidden = !canBook;
  }

  async function load(options) {
    const id = patientId;
    const current = ++generation;
    const data = await request('/api/patients/' + encodeURIComponent(id) + '/messages', options);
    if (current === generation && id === patientId) render(data);
  }

  async function read() {
    if (!patientId) return;
    try {
      // Aprire la conversazione segna i messaggi come letti, se il ruolo può scrivere.
      await load(canWrite ? { method: 'PATCH', body: {} } : undefined);
    } catch (error) {
      show(feedback, error.message, true);
    }
  }

  box.addEventListener('toggle', () => { if (box.open) read(); });
  channel.addEventListener('change', () => { find('[data-subject]').hidden = channel.value !== 'email'; });
  find('[data-refresh]').addEventListener('click', read);
  reply.addEventListener('submit', event => {
    event.preventDefault();
    const id = patientId;
    guarded(reply.querySelector('[type="submit"]'), feedback, async () => {
      await load({ method: 'POST', body: { channel: channel.value, text: text.value, ...(channel.value === 'email' && { subject: subject.value }) } });
      if (id !== patientId) return;
      text.value = '';
      subject.value = '';
      show(feedback, t('Messaggio in coda: parte entro un minuto.'));
    });
  });
  booking.addEventListener('submit', event => {
    event.preventDefault();
    const id = patientId;
    guarded(booking.querySelector('button'), feedback, async () => {
      link.hidden = true;
      const chosen = booking.elements.channel.value || null;
      const { url } = await request('/api/patients/' + encodeURIComponent(id) + '/booking-link', { method: 'POST', body: { channel: chosen } });
      if (id !== patientId) return;
      show(link, url ?? '');
      show(feedback, t(url ? 'Link personale valido 14 giorni: copialo e consegnalo solo al paziente.'
        : 'Link di prenotazione in coda: parte entro un minuto.'));
      if (chosen) await load();
    });
  });

  return {
    async select(id) {
      if (id === patientId) return;
      patientId = id;
      generation++;
      box.open = false;
      box.hidden = !id;
      title.textContent = t('Messaggi');
      thread.replaceChildren();
      reply.reset();
      show(feedback);
      link.hidden = true;
      if (!id) return;
      try {
        await load();
      } catch {
        if (id === patientId) box.hidden = true;
      }
    },
  };
}

// Richiami e comunicazioni › Coda dei messaggi e Messaggi ricevuti.
export function mountMessageQueue({ container, request, canWrite, onPatient, selectedPatient }) {
  container.innerHTML = translateMarkup(`
    <details class="recall-campaign" id="message-queue">
      <summary>Coda dei messaggi</summary>
      <p class="muted" id="message-queue-counts"></p>
      <form class="recalls-filter">
        <label>Stato <select id="message-queue-state"><option value="">Tutti</option><option value="pending">In coda</option><option value="failed">Non riusciti</option><option value="sent">Inviati</option><option value="cancelled">Annullati</option></select></label>
        <button type="button" id="message-queue-refresh">Aggiorna coda</button>
      </form>
      <ul id="message-queue-list" class="recall-campaign-list"></ul>
      <p id="message-queue-empty" class="muted" hidden>Nessun messaggio in questo stato.</p>
      <p id="message-queue-feedback" class="feedback" role="status" hidden></p>
    </details>
    <details class="recall-campaign" id="message-inbox">
      <summary>Messaggi ricevuti</summary>
      <h4>Da leggere</h4>
      <ul id="message-inbox-unread" class="recall-campaign-list"></ul>
      <h4>Senza paziente abbinato</h4>
      <p class="muted">Il recapito è sconosciuto o condiviso da più schede. Seleziona il paziente in alto e abbina il messaggio.</p>
      <ul id="message-inbox-unmatched" class="recall-campaign-list"></ul>
      <p id="message-inbox-feedback" class="feedback" role="status" hidden></p>
    </details>`);
  const find = id => container.querySelector('#' + id);
  const queueFeedback = find('message-queue-feedback');
  const inboxFeedback = find('message-inbox-feedback');
  const filter = find('message-queue-state');

  function renderQueue({ messages, counts, channels }) {
    find('message-queue-counts').textContent = [
      t('Gateway configurati: {0}', channels.map(code => channelNames[code]).join(', ') || t('nessuno')),
      ...Object.keys(stateLabels).filter(state => counts[state]).map(state => t(stateLabels[state]) + ': ' + counts[state]),
    ].join(' · ');
    find('message-queue-empty').hidden = messages.length > 0;
    find('message-queue-list').replaceChildren(...messages.map(message => {
      const item = node('li');
      const name = message.firstName + ' ' + message.lastName;
      const next = message.state === 'pending' && message.attempts > 0
        ? t('nuovo tentativo dalle {0}', when(message.retryMinute * 60_000)) : '';
      item.append(node('strong', name + ' · ' + channelNames[message.channel] + ' ' + message.address),
        node('p', [t(stateLabels[message.state]), t(kindLabels[message.kind]), when(Date.parse(message.sentAt ?? message.createdAt)),
          message.attempts > 1 && t('{0} tentativi', message.attempts), errorText(message.lastError), next].filter(Boolean).join(' · '),
        message.state === 'failed' ? 'message-failed' : 'muted'));
      if (message.body) item.append(node('p', message.body, 'muted message-body'));
      const actions = node('div', undefined, 'patient-actions');
      const act = (action, label, accessible) => button(label, event => guarded(event.currentTarget, queueFeedback,
        () => loadQueue('/' + message.id, { method: 'PATCH', body: { action, version: message.version } })), accessible);
      if (canWrite && ['failed', 'cancelled'].includes(message.state) && message.lastError !== 'address') {
        actions.append(act('retry', t('Riprova'), t('Riprova il messaggio per {0}', name)));
      }
      if (canWrite && ['pending', 'failed'].includes(message.state)) {
        actions.append(act('cancel', t('Annulla invio'), t('Annulla il messaggio per {0}', name)));
      }
      if (actions.childElementCount) item.append(actions);
      return item;
    }));
  }

  async function loadQueue(suffix = '', options) {
    renderQueue(await request('/api/communications/outbox' + suffix + (filter.value ? '?state=' + filter.value : ''), options));
    show(queueFeedback);
  }
  const refreshQueue = () => loadQueue().catch(error => show(queueFeedback, error.message, true));

  function renderInbox({ unread, unmatched }) {
    const empty = text => [node('li', t(text), 'muted')];
    find('message-inbox-unread').replaceChildren(...(unread.length ? unread.map(entry => {
      const item = node('li');
      item.append(button(entry.firstName + ' ' + entry.lastName + ' · ' + t('{0} non letti', entry.total), () => onPatient(entry.patientId)),
        node('span', ' ' + when(Date.parse(entry.lastAt)), 'muted'));
      return item;
    }) : empty('Nessun messaggio da leggere.')));
    find('message-inbox-unmatched').replaceChildren(...(unmatched.length ? unmatched.map(message => {
      const item = node('li');
      item.append(node('strong', channelNames[message.channel] + ' ' + message.address + ' · ' + when(Date.parse(message.createdAt))),
        node('p', [message.subject, message.body].filter(Boolean).join('\n'), 'message-body'));
      if (canWrite) {
        const actions = node('div', undefined, 'patient-actions');
        const handle = (patientId, done) => async () => {
          renderInbox(await request('/api/communications/inbox/' + message.id, { method: 'PATCH', body: patientId ? { patientId } : {} }));
          show(inboxFeedback, t(done));
        };
        actions.append(button(t('Abbina al paziente selezionato'), event => {
          const patient = selectedPatient();
          if (patient) guarded(event.currentTarget, inboxFeedback, handle(patient.id, 'Messaggio abbinato.'));
          else show(inboxFeedback, t('Seleziona prima un paziente.'), true);
        }), button(t('Ignora'), event => guarded(event.currentTarget, inboxFeedback, handle(null, 'Messaggio archiviato.'))));
        item.append(actions);
      }
      return item;
    }) : empty('Nessun messaggio da abbinare.')));
  }

  async function refreshInbox() {
    try {
      renderInbox(await request('/api/communications/inbox'));
      show(inboxFeedback);
    } catch (error) {
      show(inboxFeedback, error.message, true);
    }
  }

  find('message-queue').addEventListener('toggle', event => { if (event.target.open) refreshQueue(); });
  find('message-inbox').addEventListener('toggle', event => { if (event.target.open) refreshInbox(); });
  find('message-queue-refresh').addEventListener('click', refreshQueue);
  filter.addEventListener('change', refreshQueue);
  return { refresh() { if (find('message-queue').open) refreshQueue(); } };
}

// Agenda › Richieste online: approvazione o rifiuto delle richieste dei pazienti.
export function mountOnlineRequests({ dialog, opener, request, canWrite, canRegister, resources, onChanged }) {
  dialog.innerHTML = translateMarkup(`
    <h2 id="online-requests-title">Richieste online</h2>
    <p class="muted">La visita entra in agenda solo dopo l’approvazione. Finché la richiesta è in attesa, il posto non viene proposto ad altri pazienti online.</p>
    <label>Stato <select data-state><option value="pending">In attesa</option><option value="approved">Approvate</option><option value="rejected">Rifiutate</option></select></label>
    <p class="feedback" role="status" hidden></p>
    <ul class="online-requests"></ul>
    <p class="muted" data-empty hidden>Nessuna richiesta.</p>
    <div class="dialog-actions"><button type="button" data-close>Chiudi</button></div>`);
  const state = dialog.querySelector('[data-state]');
  const feedback = dialog.querySelector('.feedback');
  const list = dialog.querySelector('ul');

  function count(pending) {
    opener.textContent = pending ? t('Richieste online ({0})', pending) : t('Richieste online');
  }

  // Richiesta dal link generale: lo staff sceglie la scheda esistente oppure ne registra una nuova.
  function patientPicker(entry) {
    const box = node('div', undefined, 'fields');
    const query = document.createElement('input');
    query.type = 'search';
    query.maxLength = 120;
    query.value = entry.lastName;
    const select = document.createElement('select');
    const search = async () => {
      const { patients } = await request('/api/patients?' + new URLSearchParams({ q: query.value, include: 'registration' }));
      select.replaceChildren(new Option(t('Scegli un paziente'), ''), ...patients.map(patient =>
        new Option([patient.firstName + ' ' + patient.lastName, patient.birthDate, patient.phone].filter(Boolean).join(' · '), patient.id)));
    };
    const actions = node('div', undefined, 'patient-actions');
    actions.append(button(t('Cerca'), event => guarded(event.currentTarget, feedback, search)));
    if (canRegister) {
      actions.append(button(t('Registra come nuovo paziente'), event => guarded(event.currentTarget, feedback, async () => {
        const { firstName, lastName, phone, email, birthDate } = entry;
        const { patient } = await request('/api/patients', { method: 'POST', body: { firstName, lastName, phone, email, birthDate } });
        select.add(new Option(firstName + ' ' + lastName, patient.id));
        select.value = patient.id;
        show(feedback, t('Paziente registrato: ora approva la richiesta.'));
      })));
    }
    box.append(labelled(t('Cerca paziente'), query), actions, labelled(t('Paziente'), select));
    search().catch(error => show(feedback, error.message, true));
    return { box, value: () => select.value };
  }

  function decisionControls(entry, name) {
    const picker = entry.patientId ? null : patientPicker(entry);
    const reason = document.createElement('input');
    reason.maxLength = 200;
    const decide = (action, extra, done) => async () => {
      const data = await request('/api/agenda/online-requests/' + entry.id, { method: 'PATCH', body: { action, version: entry.version, ...extra() } });
      render(data);
      show(feedback, t(done) + ' ' + t(data.notified ? 'L’avviso al paziente è in coda.'
        : 'Avvisa il paziente: nessun messaggio automatico disponibile.'));
      onChanged();
    };
    const approve = button(t('Approva'), event => {
      if (picker && !picker.value()) show(feedback, t('Seleziona o registra il paziente prima di approvare.'), true);
      else guarded(event.currentTarget, feedback, decide('approve', () => picker ? { patientId: picker.value() } : {}, 'Appuntamento creato.'));
    }, t('Approva la richiesta di {0}', name));
    approve.className = 'primary';
    const reject = button(t('Rifiuta'), event => guarded(event.currentTarget, feedback,
      decide('reject', () => ({ reason: reason.value }), 'Richiesta rifiutata.')), t('Rifiuta la richiesta di {0}', name));
    const actions = node('div', undefined, 'patient-actions');
    actions.append(approve, labelled(t('Motivo del rifiuto (facoltativo)'), reason), reject);
    return [picker?.box, actions].filter(Boolean);
  }

  function render({ requests, pending }) {
    count(pending);
    dialog.querySelector('[data-empty]').hidden = requests.length > 0;
    const { providers, operatories } = resources();
    list.replaceChildren(...requests.map(entry => {
      const item = node('li');
      const name = entry.patientId ? entry.patientFirstName + ' ' + entry.patientLastName : entry.firstName + ' ' + entry.lastName;
      const chair = operatories.find(value => value.id === entry.operatoryId)?.name;
      const provider = providers.find(value => value.id === entry.providerId)?.name;
      item.append(node('strong', name + ' · ' + when(entry.startMinute * 60_000)),
        node('p', [entry.typeName, t('{0} min', entry.duration), chair, provider, entry.phone, entry.email, entry.birthDate,
          !entry.fromLink && t('link generale')].filter(Boolean).join(' · '), 'muted'));
      if (entry.note) item.append(node('p', entry.note));
      if (entry.state !== 'pending') {
        item.append(node('p', [entry.decidedBy, entry.decidedAt && when(Date.parse(entry.decidedAt)), entry.reason].filter(Boolean).join(' · '), 'muted'));
      } else if (canWrite) item.append(...decisionControls(entry, name));
      return item;
    }));
  }

  async function load() {
    try {
      render(await request('/api/agenda/online-requests?state=' + state.value));
      show(feedback);
    } catch (error) {
      show(feedback, error.message, true);
    }
  }

  state.addEventListener('change', load);
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  opener.addEventListener('click', () => {
    state.value = 'pending';
    list.replaceChildren();
    dialog.showModal();
    load();
  });
  request('/api/agenda/online-requests').then(data => count(data.pending)).catch(() => {});
}

// Gestione › Promemoria automatici e Prenotazione online: una sola risorsa con controllo di versione.
export function mountCommunicationSettings({ container, request }) {
  container.innerHTML = translateMarkup(`
    <details class="price-tools" id="automatic-reminders">
      <summary>Promemoria automatici</summary>
      <p class="muted">La regola programma un promemoria per ogni visita futura dei pazienti con consenso esplicito al canale in anagrafica. In agenda il comando Promemoria permette di cambiarlo o disattivarlo per una singola visita. Chi preferisce telefono o visita non riceve messaggi automatici.</p>
      <p class="muted" data-gateways></p>
      <form class="agenda-views">
        <label><input name="reminderEnabled" type="checkbox"> Attiva i promemoria automatici</label>
        <label>Canale del promemoria <select name="reminderChannel"><option value="preferred">Canale preferito del paziente</option><option value="sms">SMS</option><option value="email">E-mail</option></select></label>
        <label>Ore di anticipo <input name="reminderLeadHours" type="number" min="1" max="168" required></label>
        <label>Secondo promemoria, ore prima (facoltativo) <input name="reminderSecondHours" type="number" min="1" max="167"></label>
        <button type="submit" disabled>Salva regola</button>
      </form>
      <p class="feedback" role="status" hidden></p>
    </details>
    <details class="price-tools" id="online-booking">
      <summary>Prenotazione online</summary>
      <p class="muted">Il paziente sceglie un posto libero negli orari di apertura. La richiesta compare in Agenda, in Richieste online, e diventa una visita solo dopo l’approvazione. Il link personale si crea da Messaggi nella scheda del paziente.</p>
      <form class="agenda-views">
        <label><input name="bookingEnabled" type="checkbox"> Attiva la prenotazione online</label>
        <label><input name="bookingGeneral" type="checkbox"> Accetta richieste dal link generale</label>
        <label>Giorni prenotabili <input name="bookingDaysAhead" type="number" min="1" max="90" required></label>
        <fieldset data-types><legend>Tipi di appuntamento prenotabili</legend></fieldset>
        <button type="submit" disabled>Salva prenotazione online</button>
      </form>
      <p class="muted" data-url></p>
      <p class="feedback" role="status" hidden></p>
    </details>`);
  const reminders = container.querySelector('#automatic-reminders');
  const booking = container.querySelector('#online-booking');
  const reminderForm = reminders.querySelector('form');
  const bookingForm = booking.querySelector('form');
  let settings;

  function render(data) {
    settings = data.settings;
    const { elements } = reminderForm;
    elements.reminderEnabled.checked = settings.reminderEnabled;
    elements.reminderChannel.value = settings.reminderChannel;
    elements.reminderLeadHours.value = settings.reminderLeadHours;
    elements.reminderSecondHours.value = settings.reminderSecondHours ?? '';
    const configured = value => t(value ? 'configurato' : 'non configurato');
    reminders.querySelector('[data-gateways]').textContent = [
      t('Gateway SMS: {0}', configured(data.gateways.sms)), t('Gateway e-mail: {0}', configured(data.gateways.email)),
      t('Ricezione delle risposte: {0}', configured(data.gateways.webhook)),
      t(data.gateways.publicOrigin ? 'I messaggi contengono il link di conferma.' : 'Senza origine pubblica i messaggi partono senza link di conferma.'),
    ].join(' · ');
    bookingForm.elements.bookingEnabled.checked = settings.bookingEnabled;
    bookingForm.elements.bookingGeneral.checked = settings.bookingGeneral;
    bookingForm.elements.bookingGeneral.disabled = !data.gateways.publicOrigin;
    bookingForm.elements.bookingDaysAhead.value = settings.bookingDaysAhead;
    const types = booking.querySelector('[data-types]');
    types.replaceChildren(types.querySelector('legend'), ...data.appointmentTypes.map(type => {
      const label = node('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = type.id;
      box.checked = settings.bookingTypeIds.includes(type.id);
      label.append(box, ' ' + type.name + ' · ' + t('{0} min', type.minutes));
      return label;
    }));
    if (!data.appointmentTypes.length) types.append(node('p', t('Crea prima un tipo di appuntamento.'), 'muted'));
    booking.querySelector('[data-url]').textContent = data.bookingUrl ? t('Link generale: {0}', data.bookingUrl)
      : t('Il link generale e l’invio del link ai pazienti richiedono l’origine pubblica del server.');
    for (const form of [reminderForm, bookingForm]) form.querySelector('[type="submit"]').disabled = false;
  }

  for (const [section, form, read, done] of [
    [reminders, reminderForm, ({ reminderEnabled, reminderChannel, reminderLeadHours, reminderSecondHours }) => ({
      reminderEnabled: reminderEnabled.checked, reminderChannel: reminderChannel.value, reminderLeadHours: reminderLeadHours.valueAsNumber,
      reminderSecondHours: reminderSecondHours.value ? reminderSecondHours.valueAsNumber : null,
    }), 'Regola dei promemoria salvata.'],
    [booking, bookingForm, ({ bookingEnabled, bookingGeneral, bookingDaysAhead }) => ({
      bookingEnabled: bookingEnabled.checked, bookingGeneral: bookingGeneral.checked, bookingDaysAhead: bookingDaysAhead.valueAsNumber,
      bookingTypeIds: [...booking.querySelectorAll('[data-types] input:checked')].map(box => box.value),
    }), 'Prenotazione online salvata.'],
  ]) {
    const feedback = section.querySelector('.feedback');
    section.addEventListener('toggle', async () => {
      if (!section.open) return;
      try {
        render(await request('/api/tables/communications'));
        show(feedback);
      } catch (error) {
        show(feedback, error.message, true);
      }
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      guarded(form.querySelector('[type="submit"]'), feedback, async () => {
        render(await request('/api/tables/communications', { method: 'PUT', body: { ...read(form.elements), version: settings.version } }));
        show(feedback, t(done));
      });
    });
  }
}
