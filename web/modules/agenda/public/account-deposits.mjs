import { can } from './access.mjs';
import { definitionEntries } from './definitions.mjs';
import { t, translateMarkup } from './i18n.mjs';
import { button, element, printWindow, selection, table } from './list-tools.mjs';
import { addDays, today } from './studio-zone.mjs';

const path = '/api/account/deposits';
const originLabels = { claim: 'pratica assicurativa', carrier: 'compagnia', refund: 'rimborso' };

/** Distinte di versamento (Deposits): incassi scelti uno per uno, anche di più giorni e delle compagnie. */
export function mountDeposits(container, { request, formatAmount, dateLabel, methodName }) {
  const canEdit = can('account:write') && can('account:deposit');
  container.innerHTML = translateMarkup(`
    <details class="account-ledger billing-tools" id="account-deposits">
      <summary>Distinte di versamento</summary>
      <form class="account-form-grid" data-period>
        <label>Distinte dal <input name="from" type="date" required></label>
        <label>Distinte al <input name="to" type="date" required></label>
        <button type="submit">Mostra distinte</button>
        <button type="button" class="primary" data-new>Nuova distinta</button>
      </form>
      <div data-slips></div>
      <div data-closures></div>
      <p class="feedback" role="status" data-status></p>
      <dialog class="ledger-editor billing-tools" aria-labelledby="deposit-title">
        <h2 id="deposit-title"></h2>
        <form class="account-form-grid" data-header>
          <label>Data del versamento <input name="date" type="date" required></label>
          <label>Numero del lotto <input name="batch" maxlength="25"></label>
          <label class="billing-wide">Conto bancario <input name="bankAccount" maxlength="200" list="deposit-accounts"></label>
          <label class="billing-wide">Nota <textarea name="note" rows="2" maxlength="500"></textarea></label>
          <datalist id="deposit-accounts"></datalist>
        </form>
        <form class="account-form-grid" data-filters>
          <label>Incassi dal <input name="from" type="date" required></label>
          <label>Incassi al <input name="to" type="date" required></label>
          <label>Provenienza <select name="origin"><option value="">Pazienti e compagnie</option><option value="patients">Solo pazienti</option><option value="insurance">Solo compagnie</option></select></label>
          <label>Cerca nome o riferimento <input name="query" type="search" maxlength="120"></label>
          <fieldset><legend>Metodi da includere</legend></fieldset>
          <button type="submit">Cerca incassi</button>
        </form>
        <p data-total role="status"></p>
        <div data-items></div>
        <p class="feedback" role="alert" data-error></p>
        <form class="account-form-grid" data-email><label>Invia per e-mail a <input name="address" type="email" maxlength="160" required></label><button type="submit">Invia distinta</button></form>
        <ul data-emails></ul>
        <div class="account-operation-actions"><button type="button" class="primary" data-save>Salva distinta</button><button type="button" data-print>Stampa</button><a data-pdf download>Scarica PDF</a>
          <button type="button" data-delete>Elimina distinta</button><button type="button" data-close>Chiudi</button></div>
      </dialog>
    </details>`);
  const $ = selector => container.querySelector(selector);
  const section = $('#account-deposits');
  const period = $('[data-period]');
  const dialog = $('dialog');
  const header = $('[data-header]');
  const filters = $('[data-filters]');
  $('[data-new]').hidden = !canEdit;
  let slip = null;
  let setup = { nextNumber: 1, bankAccounts: [] };
  // Incassi noti per chiave: quelli scelti restano in elenco anche se i filtri cambiano.
  let known = new Map();

  function message(text = '', error = false, node = $('[data-status]')) {
    node.textContent = text;
    node.classList.toggle('error', error);
  }
  const attempt = async (operation, node = $('[data-error]')) => {
    message('', false, node);
    try {
      await operation();
    } catch (error) {
      message(error.message, true, node);
    }
  };
  const amount = cents => element('td', formatAmount(cents), 'account-entry-amount');

  async function load() {
    const data = await request(path + '?' + new URLSearchParams(new FormData(period)));
    setup = data;
    $('[data-slips]').replaceChildren(data.slips.length ? table(['N.', 'Data', 'Conto bancario', 'Lotto', 'Incassi', 'Totale', ''].map(label => label && t(label)), data.slips.map(item => {
      const row = element('tr');
      const actions = element('td', undefined, 'billing-actions');
      actions.append(button(t('Apri'), () => attempt(() => open(item.id), $('[data-status]')), t('Apri la distinta {0}', item.number)));
      row.append(element('td', String(item.number)), element('td', dateLabel(item.date)), element('td', item.bankAccount), element('td', item.batch), element('td', String(item.itemCount)), amount(item.totalCents), actions);
      return row;
    })) : element('p', t('Nessuna distinta nel periodo.'), 'muted'));
    $('[data-closures]').replaceChildren(...(data.closures.length ? [table(['Data', 'Metodo', 'Riferimento', 'Importo'].map(label => t(label)), data.closures.flatMap(({ date, deposits }) => deposits.map(deposit => {
      const row = element('tr');
      row.append(element('td', dateLabel(date)), element('td', methodName(deposit.method)), element('td', deposit.reference), amount(deposit.amountCents));
      return row;
    })), t('Versamenti registrati nella chiusura giornaliera'))] : []));
  }
  section.addEventListener('toggle', () => {
    if (!section.open || period.elements.to.value) return;
    period.elements.to.value = today();
    period.elements.from.value = addDays(today(), -90);
    attempt(load, $('[data-status]'));
  });
  period.addEventListener('submit', event => {
    event.preventDefault();
    attempt(load, $('[data-status]'));
  });

  // ---- Scheda della distinta ----------------------------------------------------------------------------------------

  const chosen = selection(() => {
    const items = [...chosen.keys].map(key => known.get(key));
    const totals = new Map();
    for (const item of items) totals.set(item.method, (totals.get(item.method) ?? 0) + item.amountCents);
    $('[data-total]').textContent = [t('Incassi scelti: {0}', items.length), t('Totale {0}', formatAmount(items.reduce((sum, item) => sum + item.amountCents, 0))),
      ...totals.size > 1 ? [...totals].map(([method, cents]) => methodName(method) + ' ' + formatAmount(cents)) : []].join(' · ');
    $('[data-save]').disabled = !items.length;
  });
  function renderItems(shown) {
    const keys = [...chosen.keys];
    const all = chosen.reset(keys);
    const rows = [...new Set([...keys, ...shown])].map(key => known.get(key)).sort((first, second) => first.date.localeCompare(second.date));
    $('[data-items]').replaceChildren(rows.length ? table([...canEdit ? [all] : [], ...['Data', 'Nome', 'Metodo', 'Riferimento', 'Importo'].map(label => t(label))], rows.map(item => {
      const row = element('tr');
      if (canEdit) {
        const check = element('td');
        check.append(chosen.box(item.id, t('Includi {0} del {1}', item.name, dateLabel(item.date))));
        row.append(check);
      }
      const name = element('td', item.name);
      const notes = [originLabels[item.origin] && t(originLabels[item.origin]), item.reversed && t('stornato dopo il versamento'), item.closed && t('versamento già registrato nella chiusura del giorno')].filter(Boolean);
      if (notes.length) name.append(element('small', notes.join(' · ')));
      row.append(element('td', dateLabel(item.date)), name, element('td', methodName(item.method)), element('td', item.reference), amount(item.amountCents));
      return row;
    })) : element('p', t('Nessun incasso da versare con questi filtri.'), 'muted'));
    chosen.sync();
  }
  async function find() {
    const query = new URLSearchParams({ from: filters.elements.from.value, to: filters.elements.to.value, origin: filters.elements.origin.value, query: filters.elements.query.value, deposit: slip?.id ?? '' });
    const methods = [...filters.querySelectorAll('fieldset input')];
    if (!methods.every(box => box.checked)) for (const box of methods) if (box.checked) query.append('method', box.value);
    if (methods.every(box => !box.checked)) throw new Error(t('Scegli almeno un metodo di pagamento.'));
    const { items, truncated } = await request(path + '/candidates?' + query);
    for (const item of items) if (!known.has(item.id)) known.set(item.id, item);
    renderItems(items.map(item => item.id));
    if (truncated) message(t('Sono mostrati i primi {0} incassi: restringi il periodo.', items.length), false, $('[data-error]'));
  }
  filters.addEventListener('submit', event => {
    event.preventDefault();
    attempt(find);
  });
  function show(current) {
    slip = current;
    known = new Map((slip?.items ?? []).map(item => [item.id, item]));
    $('#deposit-title').textContent = slip ? t('Distinta di versamento {0}', slip.number) : t('Nuova distinta di versamento {0}', setup.nextNumber);
    const { elements } = header;
    elements.date.value = slip?.date ?? today();
    elements.date.max = filters.elements.from.max = filters.elements.to.max = today();
    elements.bankAccount.value = slip ? slip.bankAccount : setup.bankAccounts[0] ?? '';
    for (const name of ['batch', 'note']) elements[name].value = slip?.[name] ?? '';
    for (const control of elements) control.disabled = !canEdit;
    $('#deposit-accounts').replaceChildren(...setup.bankAccounts.map(name => new Option(name)));
    filters.hidden = $('[data-save]').hidden = !canEdit;
    $('[data-delete]').hidden = !canEdit || !slip;
    $('[data-print]').hidden = $('[data-pdf]').hidden = !slip;
    $('[data-email]').hidden = !slip || !can('messages:send');
    if (slip) $('[data-pdf]').href = path + '/' + slip.id + '.pdf';
    $('[data-emails]').replaceChildren(...(slip?.emails ?? []).map(({ address, sentAt }) => element('li', t('Inviata a {0} il {1}', address, dateLabel(today(undefined, Date.parse(sentAt)))))));
    chosen.reset([...known.keys()]);
    renderItems([]);
  }
  async function open(id) {
    message('', false, $('[data-error]'));
    if (!id) setup = { ...setup, ...await request(path + '?' + new URLSearchParams(new FormData(period))) };
    const current = id ? (await request(path + '/' + id)).slip : null;
    const fieldset = filters.querySelector('fieldset');
    const legend = fieldset.querySelector('legend');
    fieldset.replaceChildren(legend, ...[...definitionEntries('payment-method').map(({ id: method }) => [method, methodName(method)]), ['', t('Non indicato')]].map(([value, name]) => {
      const label = element('label', undefined, 'billing-check');
      label.append(Object.assign(element('input'), { type: 'checkbox', value, checked: true }), ' ' + name);
      return label;
    }));
    filters.elements.to.value = today();
    filters.elements.from.value = addDays(today(), -30);
    filters.elements.origin.value = filters.elements.query.value = '';
    show(current);
    if (!dialog.open) dialog.showModal();
    if (!current) await attempt(find);
  }
  $('[data-new]').addEventListener('click', () => attempt(() => open(), $('[data-status]')));
  $('[data-close]').addEventListener('click', () => dialog.close());
  header.addEventListener('submit', event => event.preventDefault());
  $('[data-save]').addEventListener('click', () => header.reportValidity() && attempt(async () => {
    const { date, batch, bankAccount, note } = header.elements;
    const body = { date: date.value, batch: batch.value, bankAccount: bankAccount.value, note: note.value, items: [...chosen.keys].map(id => ({ id, source: known.get(id).source })) };
    const saved = await request(path + (slip ? '/' + slip.id : ''), { method: slip ? 'PATCH' : 'POST', body: { ...body, ...(slip && { version: slip.version }) } });
    show(saved.slip);
    await load();
    message(t('Distinta salvata.'), false, $('[data-error]'));
  }));
  $('[data-delete]').addEventListener('click', () => window.confirm(t('Eliminare la distinta {0}? Gli incassi tornano da versare.', slip.number)) && attempt(async () => {
    await request(path + '/' + slip.id + '?version=' + slip.version, { method: 'DELETE' });
    dialog.close();
    await load();
    message(t('Distinta eliminata.'));
  }));
  $('[data-email]').addEventListener('submit', event => {
    event.preventDefault();
    const { address } = event.target.elements;
    attempt(async () => {
      show((await request(path + '/' + slip.id + '/email', { method: 'POST', body: { address: address.value } })).slip);
      message(t('Distinta inviata a {0}.', address.value), false, $('[data-error]'));
      address.value = '';
    });
  });
  // Si stampa la distinta salvata, non le modifiche ancora aperte.
  $('[data-print]').addEventListener('click', () => {
    const page = printWindow(t('Distinta di versamento {0}', slip.number));
    if (!page) return message(t('Consenti l’apertura della finestra di stampa.'), true, $('[data-error]'));
    page.add('h1', t('Distinta di versamento {0}', slip.number));
    for (const [label, value] of [['Data: {0}', dateLabel(slip.date)], ['Conto bancario: {0}', slip.bankAccount], ['Numero del lotto: {0}', slip.batch], ['Nota: {0}', slip.note]]) if (value) page.add('p', t(label, value));
    page.addTable({ heading: ['Data', 'Nome', 'Metodo', 'Riferimento', 'Importo'].map(label => t(label)), numericFrom: 4,
      rows: slip.items.map(item => [dateLabel(item.date), item.name, methodName(item.method), item.reference, formatAmount(item.amountCents)]),
      footer: ['', '', '', t('Totale'), formatAmount(slip.totalCents)] });
    page.add('p', t('Documento dimostrativo con dati fittizi.'));
    page.view.print();
  });
}
