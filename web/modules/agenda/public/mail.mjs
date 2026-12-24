import { can } from './access.mjs';
import { actionLabels, errorText, stateLabels } from './communications.mjs';
import { fileTypes } from './document-files.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { button, element, fullName, selection, table } from './list-tools.mjs';
import { openCompose, sizeText } from './mail-compose.mjs';
import { zonedFormat } from './studio-zone.mjs';

const path = '/api/mail';
const channelNames = { sms: 'SMS', email: 'E-mail' };
const when = value => zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
const done = {
  read: 'Messaggi segnati come letti: {0}.', unread: 'Messaggi segnati da leggere: {0}.', hide: 'Messaggi nascosti: {0}.', show: 'Messaggi di nuovo visibili: {0}.',
  assign: 'Messaggi abbinati: {0}.', unassign: 'Abbinamenti tolti: {0}.', delete: 'Messaggi eliminati: {0}.',
};

/** Posta (E-mail del desktop): arrivo, inviati, ricerca, lettura, risposta e abbinamento ai pazienti. */
export function mountMail({ request, container, onPatient, selectedPatient }) {
  const canWrite = can('messages:write');
  const canSend = canWrite && can('messages:send');
  container.innerHTML = translateMarkup(`
    <header class="schedule-head"><h2 id="mail-title">Posta</h2></header>
    <div class="mail billing-tools">
      <div class="timeclock-tabs" role="group" aria-label="Cartelle della posta"><button type="button" data-box="in">In arrivo</button><button type="button" data-box="out">Inviati</button></div>
      <div class="account-operation-actions"><button type="button" class="primary" data-new>Nuovo messaggio</button><button type="button" data-refresh>Aggiorna posta</button></div>
      <p class="muted" data-gateway hidden>Nessun gateway e-mail configurato: la posta si può consultare, ma non inviare.</p>
      <form class="account-form-grid" data-filters>
        <label>Cerca nel testo <input name="query" type="search" maxlength="200"></label>
        <label>Indirizzo o numero <input name="address" type="search" maxlength="254"></label>
        <label>Dal <input name="from" type="date"></label>
        <label>Al <input name="to" type="date"></label>
        <label>Canale <select name="channel"><option value="">Tutti</option><option value="email">E-mail</option><option value="sms">SMS</option></select></label>
        <label>Casella <select name="mailbox"><option value="">Tutte le caselle</option></select></label>
        <label data-out>Stato dell’invio <select name="state"><option value="">Tutti</option><option value="pending">In coda</option><option value="failed">Non riusciti</option><option value="sent">Inviati</option><option value="cancelled">Annullati</option></select></label>
        <fieldset><legend>Mostra solo</legend>
          <label class="billing-check"><input name="patient" type="checkbox"> Paziente selezionato</label>
          <label class="billing-check"><input name="unmatched" type="checkbox"> Senza paziente</label>
          <label class="billing-check" data-in><input name="unread" type="checkbox"> Da leggere</label>
          <label class="billing-check"><input name="files" type="checkbox"> Con allegati</label>
        </fieldset>
        <label class="billing-check"><input name="hidden" type="checkbox"> Mostra anche i nascosti</label>
        <button type="submit">Cerca messaggi</button>
      </form>
      <div class="account-operation-actions" data-actions>
        <button type="button" data-action="read" data-in>Segna come letti</button><button type="button" data-action="unread" data-in>Segna da leggere</button>
        <button type="button" data-action="assign">Abbina al paziente selezionato</button><button type="button" data-action="unassign">Togli abbinamento</button>
        <button type="button" data-action="hide">Nascondi</button><button type="button" data-action="show">Mostra di nuovo</button><button type="button" data-action="delete">Elimina</button>
      </div>
      <p class="feedback" role="status" data-status></p>
      <div data-list></div>
      <div class="account-operation-actions"><button type="button" data-previous>Più recenti</button><button type="button" data-next>Meno recenti</button></div>
      <article data-reader class="mail-reader" aria-label="Messaggio aperto" tabindex="-1" hidden></article>
      <div data-editor></div>
    </div>`);
  const $ = selector => container.querySelector(selector);
  const filters = $('[data-filters]');
  const reader = $('[data-reader]');
  const newMessage = $('[data-new]');
  const chosen = selection(count => { for (const node of container.querySelectorAll('[data-action]')) node.disabled = !count; });
  let box = 'in';
  let page = 0;
  let options;
  let opened = null;
  let generation = 0;

  function message(text = '', error = false) {
    $('[data-status]').textContent = text;
    $('[data-status]').classList.toggle('error', error);
  }
  const attempt = async operation => {
    message();
    try {
      return await operation();
    } catch (error) {
      message(error.message, true);
    }
  };
  const nameOf = row => row.patientId ? fullName(row) : t('Senza paziente');
  const deliveryText = row => row.deliveryState ? t(stateLabels[row.deliveryState]) + (row.deliveryError ? ': ' + errorText(row.deliveryError) : '') : '';

  function rowOf(entry) {
    const row = element('tr', undefined, box === 'in' && !entry.readAt ? 'mail-unread' : '');
    row.dataset.message = entry.id;
    if (canWrite) {
      const check = element('td');
      check.append(chosen.box(entry.id, t('Seleziona il messaggio di {0} del {1}', entry.address, when(entry.createdAt))));
      row.append(check);
    }
    const subject = element('td');
    subject.append(button(entry.subject || (entry.channel === 'sms' ? 'SMS' : t('(senza oggetto)')), () => open(entry.id), t('Apri il messaggio: {0}', entry.subject || entry.excerpt)));
    subject.append(element('small', entry.excerpt));
    const notes = [box === 'in' && !entry.readAt && t('da leggere'), entry.fileCount && t('allegati: {0}', entry.fileCount), entry.hiddenAt && t('nascosto'), entry.action && t(actionLabels[entry.action])].filter(Boolean).join(' · ');
    row.append(element('td', when(entry.createdAt)), element('td', entry.address), element('td', nameOf(entry)), subject, element('td', notes));
    if (box === 'out') row.append(element('td', deliveryText(entry), entry.deliveryState === 'failed' ? 'message-failed' : ''));
    return row;
  }
  async function load() {
    const current = ++generation;
    const { query, address, from, to, channel, mailbox, state, patient, unmatched, unread, files, hidden } = filters.elements;
    if (patient.checked && !selectedPatient()) throw new Error(t('Seleziona prima un paziente.'));
    const search = new URLSearchParams({ box, page, ...Object.fromEntries([query, address, from, to, channel, mailbox].filter(field => field.value.trim()).map(field => [field.name, field.value.trim()])),
      ...(box === 'out' && state.value && { state: state.value }), ...(patient.checked && { patient: selectedPatient().id }), ...(box === 'in' && unread.checked && { unread: 1 }),
      ...Object.fromEntries([unmatched, files, hidden].filter(field => field.checked).map(field => [field.name, 1])) });
    const data = await request(path + '?' + search);
    if (current !== generation) return;
    $('[data-box="in"]').textContent = data.unread ? t('In arrivo ({0} da leggere)', data.unread) : t('In arrivo');
    $('[data-box="out"]').textContent = data.failed ? t('Inviati ({0} non riusciti)', data.failed) : t('Inviati');
    const head = chosen.reset();
    $('[data-list]').replaceChildren(data.messages.length ? table([...canWrite ? [head] : [], t('Data'), t(box === 'in' ? 'Da' : 'A'), t('Paziente'), t('Oggetto'), t('Note'), ...box === 'out' ? [t('Invio')] : []],
      data.messages.map(rowOf)) : element('p', t('Nessun messaggio con questi filtri.'), 'muted'));
    chosen.sync();
    $('[data-previous]').disabled = page === 0;
    $('[data-next]').disabled = !data.more;
    markOpen();
  }
  function markOpen() {
    for (const row of container.querySelectorAll('[data-message]')) row.toggleAttribute('aria-current', row.dataset.message === opened?.id);
  }
  async function changeMany(ids, action) {
    const patient = selectedPatient();
    if (action === 'assign' && !patient) throw new Error(t('Seleziona prima un paziente.'));
    if (action === 'delete' && !window.confirm(t('Eliminare per sempre i messaggi scelti ({0})?', ids.length))) return;
    const { changed } = await request(path, { method: 'PATCH', body: { ids, action: action === 'unassign' ? 'assign' : action, ...(action === 'assign' && { patientId: patient.id }) } });
    if (opened && ids.includes(opened.id)) {
      if (action === 'delete') show(null);
      else show((await request(path + '/' + opened.id)).message);
    }
    await load();
    message(t(done[action], changed));
  }

  function show(value) {
    opened = value;
    reader.hidden = !value;
    reader.replaceChildren();
    markOpen();
    if (!value) return;
    const head = element('dl');
    const line = (label, text) => { if (text) head.append(element('dt', label), element('dd', text)); };
    line(t('Data'), when(value.createdAt));
    line(t('Canale'), channelNames[value.channel]);
    line(t('Da'), value.direction === 'in' ? value.address : [value.actor, value.sender].filter(Boolean).join(' · '));
    line(t('A'), value.recipients || (value.direction === 'out' ? value.address : ''));
    line('Cc', value.cc);
    line(t('Ccn'), value.bcc);
    line(t('Paziente'), nameOf(value));
    line(t('Invio'), deliveryText(value));
    line(t('Esito'), value.action && t(actionLabels[value.action]));
    const files = element('ul', undefined, 'mail-files');
    files.setAttribute('aria-label', t('Allegati'));
    for (const file of value.files) {
      const item = element('li');
      item.append(Object.assign(element('a', file.name), { href: `${path}/${value.id}/files/${file.id}` }), ' · ' + sizeText(file.sizeBytes) + ' ');
      if (file.documentId) item.append(element('span', t('nei documenti del paziente'), 'muted'));
      else if (value.direction === 'in' && value.patientId && fileTypes.has(file.mimeType) && canWrite && can('documents:create')) {
        item.append(button(t('Salva nei documenti'), () => attempt(async () => {
          await request(`${path}/${value.id}/files/${file.id}/document`, { method: 'POST', body: {} });
          show((await request(path + '/' + value.id)).message);
          message(t('Allegato salvato nei documenti del paziente.'));
        }), t('Salva nei documenti: {0}', file.name)));
      }
      files.append(item);
    }
    const actions = element('div', undefined, 'account-operation-actions');
    const single = action => () => attempt(() => changeMany([value.id], action));
    const write = mode => () => compose({ message: value, mode, patient: value.patientId ? { id: value.patientId, firstName: value.firstName, lastName: value.lastName } : null });
    if (canSend && options?.sending) {
      if (value.channel === 'email') actions.append(button(t('Rispondi'), write('reply')), button(t('Rispondi a tutti'), write('reply-all')));
      actions.append(button(t('Inoltra'), write('forward')));
    }
    if (value.patientId && can('patients:read')) actions.append(button(t('Apri il paziente'), () => onPatient(value.patientId)));
    if (canWrite && value.direction === 'in') actions.append(value.readAt ? button(t('Segna da leggere'), single('unread')) : button(t('Segna come letto'), single('read')));
    if (canWrite && value.queueVersion) {
      const deliver = action => () => attempt(async () => {
        show((await request(path + '/' + value.id, { method: 'PATCH', body: { action, version: value.queueVersion } })).message);
        await load();
      });
      if (canSend && ['failed', 'cancelled'].includes(value.deliveryState)) actions.append(button(t('Riprova'), deliver('retry')));
      if (['pending', 'failed'].includes(value.deliveryState)) actions.append(button(t('Annulla invio'), deliver('cancel')));
    }
    actions.append(button(t('Chiudi messaggio'), () => show(null)));
    reader.append(element('h3', value.subject || t('(senza oggetto)')), head, element('p', value.body, 'message-body'));
    if (value.files.length) reader.append(files);
    reader.append(actions);
  }
  // Aprire un messaggio lo segna come letto, se il ruolo può scrivere.
  const open = id => attempt(async () => {
    let { message: value } = await request(path + '/' + id);
    if (canWrite && value.direction === 'in' && !value.readAt) {
      await request(path, { method: 'PATCH', body: { ids: [id], action: 'read' } });
      value = { ...value, readAt: new Date().toISOString() };
      await load();
    }
    show(value);
    reader.focus({ preventScroll: true });
    reader.scrollIntoView({ block: 'nearest' });
  });
  const compose = extra => attempt(async () => {
    options = await request(path + '/options');
    if (!options.senders.length) throw new Error(t('Indica l’e-mail dello studio in Gestione › Dati dello studio.'));
    await openCompose({ request, container: $('[data-editor]'), options, selectedPatient, ...extra, onSent: async () => {
      await load();
      message(t('Messaggio in coda: parte entro un minuto.'));
    } });
  });

  newMessage.addEventListener('click', () => compose({ patient: selectedPatient() ?? null }));
  $('[data-refresh]').addEventListener('click', () => attempt(load));
  $('[data-actions]').hidden = !canWrite;
  for (const node of container.querySelectorAll('[data-action]')) node.addEventListener('click', () => attempt(() => changeMany([...chosen.keys], node.dataset.action)));
  filters.addEventListener('submit', event => { event.preventDefault(); page = 0; attempt(load); });
  $('[data-previous]').addEventListener('click', () => { page--; attempt(load); });
  $('[data-next]').addEventListener('click', () => { page++; attempt(load); });
  function select(next = box) {
    if (next !== box) page = 0;
    box = next;
    for (const node of container.querySelectorAll('[data-box]')) node.setAttribute('aria-pressed', String(node.dataset.box === box));
    for (const node of container.querySelectorAll('[data-in]')) node.hidden = box !== 'in';
    for (const node of container.querySelectorAll('[data-out]')) node.hidden = box !== 'out';
    return attempt(async () => {
      options = await request(path + '/options');
      newMessage.hidden = !canSend || !options.sending;
      $('[data-gateway]').hidden = options.sending;
      const { mailbox } = filters.elements;
      const current = mailbox.value;
      mailbox.replaceChildren(new Option(t('Tutte le caselle'), ''), ...options.senders.map(({ address }) => new Option(address, address)));
      mailbox.value = options.senders.some(({ address }) => address === current) ? current : '';
      mailbox.parentElement.hidden = options.senders.length < 2;
      await load();
    });
  }
  for (const node of container.querySelectorAll('[data-box]')) node.addEventListener('click', () => { show(null); select(node.dataset.box); });
  return { select: () => select() };
}
