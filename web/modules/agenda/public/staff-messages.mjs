import { definitionEntries } from './definitions.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { zonedFormat } from './studio-zone.mjs';
import { personLabel } from './task-fields.mjs';

const storageKey = 'opendental-stations';
const path = '/api/staff-messages';

// Postazioni di questo computer: scelta del browser, comune a chi lo usa.
export function browserStations() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    return Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export const recipientLabel = message => message.toKind === 'all' ? t('Tutti') : message.toKind === 'station' ? t(message.toName) : message.toName;
// Il testo predefinito è tradotto; quello scritto a mano resta com'è.
export const messageText = message => [message.text.split(' · ').map(part => t(part)).join(' · '), message.extra && t(message.extra)].filter(Boolean).join(' — ');

/** Messaggi interni: invio a colleghi e postazioni, elenco con filtri e conferma di lettura. */
export function mountStaffMessages({ container, request, can, onChanged }) {
  container.innerHTML = translateMarkup(`
    <dialog aria-labelledby="staff-messages-title" class="staff-messages">
      <h2 id="staff-messages-title">Messaggi interni</h2>
      <form class="fields" data-send>
        <div class="task-grid">
          <label>A chi <select name="to" required></select></label>
          <label>Dettaglio <select name="extraId"></select></label>
        </div>
        <label>Messaggio <input name="text" maxlength="500" autocomplete="off"></label>
        <div><button type="submit" class="primary">Invia messaggio</button></div>
        <fieldset class="staff-messages__presets"><legend>Invia subito</legend><div class="task-actions" data-presets></div></fieldset>
      </form>
      <details data-station-setup>
        <summary></summary>
        <p class="muted">Gli avvisi per queste postazioni compaiono su questo computer, chiunque sia collegato.</p>
        <div class="task-days" data-stations></div>
      </details>
      <form class="agenda-tasks__filters" data-filter>
        <label>Persona <select name="person"></select></label>
        <label>Ultimi giorni <input name="days" type="number" min="1" max="366" value="1" required></label>
        <label class="task-check"><input name="acked" type="checkbox"> Mostra anche i confermati</label>
        <button type="submit">Aggiorna</button>
      </form>
      <ul class="agenda-tasks__list" data-list></ul>
      <p class="feedback" role="status" hidden></p>
      <div class="dialog-actions"><button type="button" data-close>Chiudi</button></div>
    </dialog>`);
  const dialog = container.querySelector('dialog');
  const $ = selector => container.querySelector(selector);
  const form = $('[data-send]');
  const filters = $('[data-filter]');
  const feedback = $('.feedback');
  let setup = { me: '', people: [] };
  let generation = 0;

  function message(text = '', error = false) {
    feedback.hidden = !text;
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
  }
  function button(label, action, accessibleName) {
    const node = Object.assign(document.createElement('button'), { type: 'button', textContent: label });
    if (accessibleName) node.setAttribute('aria-label', accessibleName);
    node.addEventListener('click', action);
    return node;
  }

  function paintStations() {
    const chosen = browserStations();
    const active = definitionEntries('staff-recipient').filter(entry => entry.active);
    const names = active.filter(entry => chosen.includes(entry.id)).map(entry => t(entry.name));
    $('[data-station-setup] summary').textContent = names.length ? t('Questo computer: {0}', names.join(', ')) : t('Questo computer: nessuna postazione');
    $('[data-stations]').replaceChildren(...active.map(entry => {
      const label = document.createElement('label');
      const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: chosen.includes(entry.id) });
      box.addEventListener('change', () => {
        const next = box.checked ? [...browserStations(), entry.id] : browserStations().filter(id => id !== entry.id);
        try {
          localStorage.setItem(storageKey, JSON.stringify(next));
        } catch {
          message(t('Il browser non permette di ricordare la postazione.'), true);
        }
        const index = active.indexOf(entry);
        paintStations();
        $('[data-stations]').querySelectorAll('input')[index]?.focus();
        onChanged();
      });
      label.append(box, ' ' + t(entry.name));
      return label;
    }));
  }

  function paintForm() {
    const group = (label, options) => {
      const node = document.createElement('optgroup');
      node.label = label;
      node.append(...options);
      return node;
    };
    const { value } = form.elements.to;
    const active = category => definitionEntries(category).filter(entry => entry.active);
    form.elements.to.replaceChildren(new Option(t('Scegli'), ''), new Option(t('Tutti'), 'all:'),
      group(t('Persone'), setup.people.map(person => new Option(personLabel(person, setup.me), 'user:' + person.id))),
      group(t('Postazioni'), active('staff-recipient').map(entry => new Option(t(entry.name), 'station:' + entry.id))));
    form.elements.to.value = value;
    if (form.elements.to.selectedIndex < 0) form.elements.to.value = '';
    form.elements.extraId.replaceChildren(new Option(t('Nessuno'), ''), ...active('staff-extra').map(entry => new Option(t(entry.name), entry.id)));
    $('[data-presets]').replaceChildren(...active('staff-message').map(entry => button(t(entry.name), () => send(entry.id))));
    filters.elements.person.replaceChildren(new Option(t('Tutte le persone'), ''), ...setup.people.map(person => new Option(personLabel(person, setup.me), person.id)));
    form.hidden = !can('intercom:write');
  }

  async function send(messageId) {
    if (!form.reportValidity()) return;
    message();
    const [, kind, id] = /^(\w+):(.*)$/.exec(form.elements.to.value);
    try {
      const { message: sent } = await request(path, { method: 'POST', body: { to: { kind, id }, text: form.elements.text.value, extraId: form.elements.extraId.value || null, ...(messageId && { messageId }) } });
      form.elements.text.value = '';
      form.elements.extraId.value = '';
      message(t('Messaggio inviato a {0}.', recipientLabel(sent)));
      onChanged();
      await load();
    } catch (error) {
      message(error.message, true);
    }
  }

  async function acknowledge(id) {
    try {
      await request(path + '/' + encodeURIComponent(id), { method: 'PATCH', body: {} });
    } catch (error) {
      message(error.message, true);
    }
    onChanged();
    if (dialog.open) await load();
  }

  function reply(item) {
    form.elements.to.value = 'user:' + item.senderId;
    form.elements.text.focus();
  }

  function row(item) {
    const node = document.createElement('li');
    const when = value => zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
    const text = Object.assign(document.createElement('strong'), { textContent: messageText(item) });
    const meta = Object.assign(document.createElement('p'), { className: 'muted', textContent: [
      item.sender + ' → ' + recipientLabel(item), when(item.createdAt),
      item.ackedAt ? t('Letto da {0} alle {1}', item.ackedBy, when(item.ackedAt)) : t('Non ancora letto'),
    ].join(' · ') });
    node.append(text, meta);
    if (!item.ackedAt) {
      node.classList.add('is-new');
      if (item.toKind !== 'user' || item.toId === setup.me) node.append(button(t('Letto'), () => acknowledge(item.id), t('Segna come letto: {0}', messageText(item))));
    }
    if (can('intercom:write') && item.senderId !== setup.me && setup.people.some(person => person.id === item.senderId)) {
      node.append(button(t('Rispondi'), () => reply(item), t('Rispondi a {0}', item.sender)));
    }
    return node;
  }

  async function load() {
    const token = ++generation;
    const query = new URLSearchParams({ days: filters.elements.days.value, ...(filters.elements.person.value && { person: filters.elements.person.value }),
      ...(filters.elements.acked.checked && { acked: '1' }) });
    try {
      const { messages } = await request(path + '?' + query);
      if (token !== generation) return;
      $('[data-list]').replaceChildren(...messages.length ? messages.map(row) : [Object.assign(document.createElement('li'), { textContent: t('Nessun messaggio.') })]);
    } catch (error) {
      if (token === generation) message(error.message, true);
    }
  }

  form.addEventListener('submit', event => { event.preventDefault(); send(); });
  filters.addEventListener('submit', event => { event.preventDefault(); message(); load(); });
  filters.addEventListener('change', () => { if (filters.reportValidity()) load(); });
  $('[data-close]').addEventListener('click', () => dialog.close());

  async function open(replyTo) {
    message();
    if (!dialog.open) {
      form.reset();
      filters.reset();
      dialog.showModal();
    }
    try {
      setup = await request(path + '/options');
    } catch (error) {
      return message(error.message, true);
    }
    paintForm();
    paintStations();
    if (replyTo) reply(replyTo);
    await load();
  }

  return { open, acknowledge, refresh: () => dialog.open && load() };
}
