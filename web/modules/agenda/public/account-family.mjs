import { today as studioToday } from './studio-zone.mjs';
import { t, translateMarkup } from './i18n.mjs';
import { can } from './access.mjs';

// Contabilità › nucleo: nota finanziaria e nota urgente, comunicazioni del paziente o del nucleo,
// conto della super famiglia e trasferimento del credito tra pazienti collegati.
const channels = { phone: 'Telefono', email: 'E-mail', sms: 'SMS', 'in-person': 'Di persona', other: 'Altro' };
const outcomes = { reached: 'Raggiunto', 'no-response': 'Nessuna risposta', 'message-left': 'Messaggio lasciato', other: 'Altro', simulated: 'Simulato' };
const stamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });

function element(tag, properties = {}, children = []) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

export function mountAccountFamily({ banner, container, request, path, patient, formatAmount, parseAmount, onAccount }) {
  banner.className = 'account-urgent';
  banner.setAttribute('role', 'alert');
  banner.hidden = true;
  container.innerHTML = translateMarkup(`
    <details id="account-notes" class="account-ledger">
      <summary>Note finanziarie</summary>
      <form class="account-notes-form">
        <p class="muted" data-scope></p>
        <label>Nota finanziaria<textarea name="note" rows="3" maxlength="2000"></textarea></label>
        <label>Nota urgente (mostrata in cima al conto)<textarea name="urgentNote" rows="2" maxlength="2000"></textarea></label>
        <button type="submit">Salva note</button>
        <p class="account-meta" data-updated></p>
        <p class="feedback" role="status" hidden></p>
      </form>
    </details>
    <details id="account-communications" class="account-ledger">
      <summary>Comunicazioni</summary>
      <div class="account-form-grid">
        <label class="planning-consent"><input name="household" type="checkbox"> Comunicazioni del nucleo</label>
        <label class="planning-consent"><input name="automated" type="checkbox"> Mostra le automatiche</label>
      </div>
      <ul class="account-communications" role="list"></ul>
      <p class="account-meta" data-count></p>
    </details>
    <details id="account-super-family" class="account-ledger" hidden>
      <summary>Super famiglia</summary>
      <div data-households></div>
    </details>
    <details id="account-transfer" class="account-ledger" hidden>
      <summary>Trasferimento di incassi</summary>
      <p class="muted">Sposta il credito del paziente a un altro paziente del nucleo o della super famiglia. Non è un incasso: sono due rettifiche collegate, che si stornano insieme.</p>
      <form class="account-form-grid">
        <label>Paziente che riceve<select name="to" required></select></label>
        <label>Importo in EUR<input name="amount" inputmode="decimal" maxlength="18" required placeholder="0,00"></label>
        <label>Data<input name="date" type="date" required></label>
        <label>Motivazione<input name="note" maxlength="300" required></label>
        <button type="submit">Trasferisci</button>
      </form>
      <p class="feedback" role="status" hidden></p>
    </details>`);
  const find = id => container.querySelector('#' + id);
  const notesForm = find('account-notes').querySelector('form');
  const notesFeedback = notesForm.querySelector('[role="status"]');
  const comms = find('account-communications');
  const commList = comms.querySelector('ul');
  const superBox = find('account-super-family');
  const transferBox = find('account-transfer');
  const transferForm = transferBox.querySelector('form');
  const transferFeedback = transferBox.querySelector('[role="status"]');
  let noteVersion = 0;
  let token = 0;

  const message = (node, text = '', error = false) => {
    node.textContent = text;
    node.classList.toggle('error', error);
    node.hidden = !text;
  };

  function showNote(data) {
    noteVersion = data.version;
    notesForm.elements.note.value = data.note;
    notesForm.elements.urgentNote.value = data.urgentNote;
    notesForm.querySelector('[data-scope]').textContent = data.scope === 'household'
      ? t('Le note valgono per tutto il nucleo familiare.') : t('Il paziente non ha un nucleo: le note valgono solo per lui.');
    notesForm.querySelector('[data-updated]').textContent = data.updatedAt
      ? t('Ultima modifica: {0} · {1}', stamp.format(new Date(data.updatedAt)), data.updatedBy) : '';
    banner.textContent = data.urgentNote ? t('Nota finanziaria urgente: {0}', data.urgentNote) : '';
    banner.hidden = !data.urgentNote;
    notesForm.querySelector('button').hidden = !can('account:write');
  }

  async function loadCommunications() {
    const current = patient();
    if (!current || !comms.open) return;
    const query = new URLSearchParams({ household: comms.querySelector('[name="household"]').checked ? '1' : '0',
      automated: comms.querySelector('[name="automated"]').checked ? '1' : '0' });
    const { items, total } = await request(path(current) + '/communications?' + query);
    if (current !== patient()) return;
    commList.replaceChildren(...items.map(item => element('li', {}, [
      element('strong', { textContent: stamp.format(new Date(item.at)) + ' · ' + item.patientName }),
      ' · ' + [t(channels[item.channel] ?? item.channel), item.outcome && t(outcomes[item.outcome] ?? item.outcome),
        item.direction && t(item.direction === 'in' ? 'Ricevuto' : 'Inviato'), item.automated && t('Automatica')].filter(Boolean).join(' · '),
      item.text ? element('span', { className: 'account-entry-note', textContent: item.text }) : '',
    ])));
    comms.querySelector('[data-count]').textContent = total ? (total > items.length ? t('Ultime {0} di {1}', items.length, total) : '')
      : t('Nessuna comunicazione.');
  }

  async function load() {
    const current = patient();
    const run = ++token;
    if (!current) return;
    try {
      const [note, { superFamily }, { household }] = await Promise.all([
        request(path(current) + '/financial-note'), request(path(current) + '/super-family'),
        request(path(current) + '?view=household').catch(() => ({ household: null })),
      ]);
      if (run !== token) return;
      showNote(note);
      superBox.hidden = !superFamily;
      superBox.querySelector('[data-households]').replaceChildren(...(superFamily?.households ?? []).map(item => element('section', {}, [
        element('h4', { textContent: (item.isHead ? t('Nucleo capofila') : t('Nucleo')) + ' · ' + formatAmount(item.balanceCents) }),
        element('ul', { className: 'account-unallocated' }, item.members.map(member =>
          element('li', { textContent: member.firstName + ' ' + member.lastName + ' · ' + formatAmount(member.balanceCents) }))),
      ])));
      if (superFamily) superBox.querySelector('summary').textContent = t('Super famiglia · saldo {0}', formatAmount(superFamily.balanceCents));
      // Destinatari del trasferimento: membri della super famiglia, altrimenti del nucleo.
      const people = superFamily ? superFamily.households.flatMap(item => item.members)
        : (household?.members ?? []).map(member => ({ ...member, balanceCents: Number(member.balanceCents) }));
      const others = people.filter(person => person.id !== current.id && !person.archived);
      transferForm.elements.to.replaceChildren(...others.map(person =>
        new Option(person.firstName + ' ' + person.lastName + ' · ' + formatAmount(person.balanceCents), person.id)));
      transferBox.hidden = !can('account:adjust') || others.length === 0;
      transferForm.elements.date.max = studioToday();
      if (!transferForm.elements.date.value) transferForm.elements.date.value = studioToday();
      await loadCommunications();
    } catch (error) {
      if (run === token) message(notesFeedback, error.message, true);
    }
  }

  comms.addEventListener('toggle', () => { void loadCommunications(); });
  for (const box of comms.querySelectorAll('input')) box.addEventListener('change', () => { void loadCommunications(); });
  notesForm.addEventListener('submit', async event => {
    event.preventDefault();
    const current = patient();
    if (!current) return;
    try {
      const saved = await request(path(current) + '/financial-note', { method: 'PUT', body: {
        version: noteVersion, note: notesForm.elements.note.value, urgentNote: notesForm.elements.urgentNote.value } });
      showNote(saved);
      message(notesFeedback, t('Note salvate.'));
    } catch (error) {
      message(notesFeedback, error.message, true);
    }
  });
  transferForm.addEventListener('submit', async event => {
    event.preventDefault();
    const current = patient();
    const amountCents = parseAmount(transferForm.elements.amount.value);
    if (!current || amountCents === null) {
      message(transferFeedback, t('Inserisci un importo positivo con al massimo due decimali, ad esempio 25,50.'), true);
      return;
    }
    const button = transferForm.querySelector('button');
    button.disabled = true;
    try {
      const { account } = await request(path(current) + '/transfers', { method: 'POST', body: {
        toPatientId: transferForm.elements.to.value, amountCents, date: transferForm.elements.date.value, note: transferForm.elements.note.value } });
      transferForm.elements.amount.value = '';
      transferForm.elements.note.value = '';
      message(transferFeedback, t('Credito trasferito.'));
      onAccount(account, t('Credito trasferito.'));
      void load();
    } catch (error) {
      message(transferFeedback, error.message, true);
    } finally {
      button.disabled = false;
    }
  });

  return {
    load,
    reset() {
      token++;
      banner.hidden = true;
      banner.textContent = '';
      notesForm.reset();
      commList.replaceChildren();
      superBox.hidden = transferBox.hidden = true;
      for (const node of [notesFeedback, transferFeedback]) message(node);
    },
  };
}
