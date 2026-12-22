import { bindDefinitions, definitionLabel } from './definitions.mjs';
import { acceptAll, readBase64 } from './document-files.mjs';
import { t, translateMarkup } from './i18n.mjs';
import { claimNumber, formatCents, formatDate, parseEuro } from './insurance-worklist.mjs';
import { button, element, selection, table } from './list-tools.mjs';
import { addDays, today as studioToday } from './studio-zone.mjs';

const path = '/api/insurance/payments';
const euroInput = cents => (cents / 100).toFixed(2).replace('.', ',');

/** Pagamenti ricevuti dalle compagnie, con le pratiche collegate fino a quadrare l'importo. */
export function mountCarrierPayments(container, { request, canCollect, onPatient, onChanged }) {
  container.innerHTML = translateMarkup(`
    <h3 id="insurance-payments-title">Pagamenti delle compagnie</h3>
    <form class="insurance-remittance" data-filters>
      <label>Ricevuti dal <input type="date" name="from" required></label>
      <label>Ricevuti al <input type="date" name="to" required></label>
      <label>Compagnia del pagamento <input type="search" name="carrier" maxlength="120"></label>
      <label>Gruppo <select name="groupId"><option value="">Tutti i gruppi</option></select></label>
      <label>Quadratura <select name="state"><option value="all">Tutti</option><option value="open">Da quadrare</option><option value="balanced">Quadrati</option></select></label>
      <button type="submit">Mostra pagamenti</button>
      <button type="button" class="primary" data-new>Nuovo pagamento</button>
    </form>
    <div data-list></div>
    <p class="feedback" role="status" data-status></p>
    <dialog class="ledger-editor billing-tools" aria-labelledby="carrier-payment-title">
      <h2 id="carrier-payment-title"></h2>
      <form class="account-form-grid" data-header>
        <label>Compagnia pagante <input name="carrierName" maxlength="120" list="carrier-payment-names" required></label>
        <label>Importo del pagamento (EUR) <input name="amount" inputmode="decimal" maxlength="15" required></label>
        <label>Ricevuto il <input name="receivedOn" type="date" required></label>
        <label>Tipo di pagamento <select name="method"><option value="">Non indicato</option></select></label>
        <label>Riferimento <input name="reference" maxlength="60"></label>
        <label>Gruppo del pagamento <select name="groupId"><option value="">Nessun gruppo</option></select></label>
        <label>Emesso il <input name="issuedOn" type="date"></label>
        <label>Banca di emissione <input name="bankBranch" maxlength="60"></label>
        <label class="billing-wide">Nota <textarea name="note" rows="2" maxlength="500"></textarea></label>
        <datalist id="carrier-payment-names"></datalist>
      </form>
      <p data-balance role="status"></p>
      <p class="muted" data-deposit></p>
      <section data-linked><h3>Pratiche collegate</h3><div></div>
        <div class="account-operation-actions" data-detach hidden><button type="button" data-unlink>Scollega</button><button type="button" data-reopen>Scollega e riapri</button></div></section>
      <section data-search><h3>Pratiche da collegare</h3>
        <form class="account-form-grid">
          <label>Compagnia <input name="carrier" type="search" maxlength="120"></label>
          <label>Nome del paziente <input name="name" type="search" maxlength="120"></label>
          <label>Numero pratica <input name="number" type="search" maxlength="36"></label>
          <label class="billing-check"><input name="includePaid" type="checkbox"> Anche già pagate dalla scheda</label>
          <button type="submit">Cerca pratiche</button>
        </form>
        <div data-found></div>
        <div class="account-operation-actions" data-attach hidden><label>Data dell’incasso <input type="date"></label><button type="button"></button></div></section>
      <section data-files><h3>Documenti della liquidazione</h3><ul class="account-operation-list"></ul>
        <label data-upload>Allega un documento <input type="file" accept="${acceptAll}"></label></section>
      <p class="feedback" role="alert" data-error></p>
      <div class="account-operation-actions"><button type="button" class="primary" data-save></button><button type="button" data-delete>Elimina pagamento</button><button type="button" data-close>Chiudi</button></div>
    </dialog>`);
  const $ = selector => container.querySelector(selector);
  const filters = $('[data-filters]');
  const dialog = $('dialog');
  const header = $('[data-header]');
  const search = $('[data-search] form');
  const found = $('[data-found]');
  const attach = $('[data-attach]');
  const attachDate = attach.querySelector('input');
  const attachButton = attach.querySelector('button');
  bindDefinitions(filters.elements.groupId, 'claim-payment-group', { includeInactive: true });
  const groupSelect = bindDefinitions(header.elements.groupId, 'claim-payment-group');
  const methodSelect = bindDefinitions(header.elements.method, 'payment-method');
  filters.elements.to.value = filters.elements.from.max = filters.elements.to.max = studioToday();
  filters.elements.from.value = addDays(studioToday(), -90);
  $('[data-new]').hidden = !canCollect;
  let payment = null;
  let candidates = [];
  let amounts = new Map();

  function message(text = '', error = false, node = $('[data-status]')) {
    node.textContent = text;
    node.classList.toggle('error', error);
  }
  const inDialog = async operation => {
    message('', false, $('[data-error]'));
    try {
      await operation();
    } catch (error) {
      message(error.message, true, $('[data-error]'));
    }
  };

  async function load() {
    try {
      const { payments } = await request(path + '?' + new URLSearchParams(new FormData(filters)));
      $('[data-list]').replaceChildren(payments.length ? table(['Ricevuto il', 'Compagnia', 'Gruppo', 'Tipo', 'Riferimento', 'Importo', 'Pratiche', 'Da quadrare', 'Documenti', 'Distinta', ''].map(label => label && t(label)), payments.map(item => {
        const row = element('tr');
        const actions = element('td', undefined, 'billing-actions');
        actions.append(button(t('Apri'), () => open(item.id), t('Apri il pagamento di {0}', item.carrierName)));
        row.append(element('td', formatDate(item.receivedOn)), element('td', item.carrierName), element('td', definitionLabel('claim-payment-group', item.groupId)),
          element('td', definitionLabel('payment-method', item.method)), element('td', item.reference), element('td', formatCents(item.amountCents), 'account-entry-amount'), element('td', String(item.claimCount)),
          element('td', item.differenceCents ? formatCents(item.differenceCents) : t('Quadrato'), 'account-entry-amount'), element('td', item.fileCount ? String(item.fileCount) : ''),
          element('td', item.deposit ? t('n. {0}', item.deposit.number) : ''), actions);
        return row;
      })) : element('p', t('Nessun pagamento nel periodo.'), 'muted'));
    } catch (error) {
      message(error.message, true);
    }
  }
  filters.addEventListener('submit', event => {
    event.preventDefault();
    message();
    load();
  });

  // ---- Scheda del pagamento -----------------------------------------------------------------------------------------

  const linked = selection(size => { $('[data-detach]').hidden = !size || !canCollect; });
  const chosen = selection(size => {
    attach.hidden = !payment || !size;
    attachButton.textContent = t('Collega le scelte ({0})', size);
    balance();
  });
  const chosenCents = () => candidates.filter(claim => chosen.keys.has(claim.id)).reduce((sum, claim) => sum + (claim.status === 'paid' ? claim.paidCents : parseEuro(amounts.get(claim.id).value) ?? 0), 0);
  function balance() {
    const total = parseEuro(header.elements.amount.value) ?? 0;
    const covered = (payment?.attachedCents ?? 0) + chosenCents();
    const difference = total - covered;
    const node = $('[data-balance]');
    node.textContent = t('Importo {0} · Pratiche {1} · Da quadrare {2}', formatCents(total), formatCents(covered), formatCents(difference));
    node.classList.toggle('insurance-missing', difference < 0);
  }
  header.elements.amount.addEventListener('input', balance);
  header.addEventListener('submit', event => event.preventDefault());

  function person(claim) {
    const cell = element('td');
    const name = button(claim.lastName + ' ' + claim.firstName, () => {
      dialog.close();
      onPatient?.(claim.patientId);
    });
    name.className = 'link-button';
    cell.append(name, element('small', t('n. {0}', claimNumber(claim))));
    return cell;
  }
  function render() {
    const { elements } = header;
    $('#carrier-payment-title').textContent = payment ? t('Pagamento di {0}', payment.carrierName) : t('Nuovo pagamento della compagnia');
    const values = payment ?? { carrierName: '', receivedOn: studioToday(), reference: '', issuedOn: '', bankBranch: '', note: '' };
    for (const name of ['carrierName', 'receivedOn', 'reference', 'issuedOn', 'bankBranch', 'note']) elements[name].value = values[name] ?? '';
    elements.amount.value = payment ? euroInput(payment.amountCents) : '';
    elements.receivedOn.max = elements.issuedOn.max = attachDate.max = studioToday();
    attachDate.value = values.receivedOn;
    methodSelect.set(payment?.method ?? '');
    groupSelect.set(payment?.groupId ?? '');
    for (const control of elements) control.disabled = !canCollect;
    for (const name of ['amount', 'receivedOn', 'method']) elements[name].disabled ||= Boolean(payment?.deposit);
    $('[data-deposit]').textContent = payment?.deposit ? t('Nella distinta di versamento n. {0} del {1}.', payment.deposit.number, formatDate(payment.deposit.date)) : '';
    $('[data-save]').textContent = payment ? t('Salva i dati') : t('Registra pagamento e pratiche');
    $('[data-save]').hidden = $('[data-search]').hidden = $('[data-upload]').hidden = !canCollect;
    $('[data-delete]').hidden = !canCollect || !payment || payment.claimCount > 0 || Boolean(payment.deposit);
    $('[data-linked]').hidden = $('[data-files]').hidden = !payment;
    const all = linked.reset();
    $('[data-linked] > div').replaceChildren(payment?.claims.length ? table([all, ...['Paziente', 'Assicurazione', 'Prestazioni del', 'Totale', 'Pagato'].map(label => t(label))], payment.claims.map(claim => {
      const row = element('tr');
      const check = element('td');
      check.append(linked.box(claim.id, t('Seleziona la pratica di {0}', claim.firstName + ' ' + claim.lastName)));
      const paid = element('td', formatCents(claim.paidCents), 'account-entry-amount');
      if (claim.reversed) paid.append(element('small', t('incasso stornato nel conto'), 'insurance-missing'));
      row.append(check, person(claim), element('td', claim.insurer), element('td', formatDate(claim.serviceDate)), element('td', formatCents(claim.feeCents), 'account-entry-amount'), paid);
      return row;
    })) : element('p', t('Nessuna pratica collegata.'), 'muted'));
    linked.sync();
    $('[data-files] ul').replaceChildren(...(payment?.files ?? []).map(file => {
      const item = element('li');
      const link = Object.assign(element('a', file.name), { href: path + '/' + payment.id + '/files/' + file.id, download: file.name });
      item.append(link);
      if (canCollect) item.append(button(t('Elimina'), () => window.confirm(t('Eliminare l’allegato «{0}»?', file.name)) && inDialog(async () => {
        ({ payment } = await request(path + '/' + payment.id + '/files/' + file.id, { method: 'DELETE' }));
        render();
        load();
      }), t('Elimina {0}', file.name)));
      return item;
    }));
    balance();
  }
  function clearCandidates() {
    candidates = [];
    amounts = new Map();
    chosen.reset();
    found.replaceChildren();
    chosen.sync();
  }
  async function find() {
    const { carrier, name, number, includePaid } = search.elements;
    const data = await request(path + '/candidates?' + new URLSearchParams({ carrier: carrier.value, name: name.value, number: number.value, includePaid: includePaid.checked ? '1' : '' }));
    clearCandidates();
    candidates = data.claims;
    const all = chosen.reset();
    if (!candidates.length) found.replaceChildren(element('p', t('Nessuna pratica da collegare.'), 'muted'));
    else found.replaceChildren(table([all, ...['Paziente', 'Assicurazione', 'Prestazioni del', 'Totale', 'Stima', 'Pagato (EUR)'].map(label => t(label))], candidates.map(claim => {
      const row = element('tr');
      const check = element('td');
      const label = claim.firstName + ' ' + claim.lastName;
      const box = chosen.box(claim.id, t('Collega la pratica di {0}', label));
      check.append(box);
      const paid = element('td', claim.status === 'paid' ? formatCents(claim.paidCents) : undefined);
      if (claim.status !== 'paid') {
        const input = Object.assign(element('input'), { inputMode: 'decimal', maxLength: 15, value: euroInput(claim.estimateCents) });
        input.setAttribute('aria-label', t('Importo pagato per {0}', label));
        // Scrivere un importo sceglie la pratica.
        input.addEventListener('input', () => {
          if (!box.checked) box.click();
          else balance();
        });
        amounts.set(claim.id, input);
        paid.append(input);
      }
      row.append(check, person(claim), element('td', claim.insurer), element('td', formatDate(claim.serviceDate)), element('td', formatCents(claim.feeCents), 'account-entry-amount'),
        element('td', formatCents(claim.estimateCents), 'account-entry-amount'), paid);
      return row;
    })), ...(data.truncated ? [element('p', t('Sono mostrate le prime {0} pratiche: restringi la ricerca.', candidates.length), 'muted')] : []));
    chosen.sync();
  }
  search.addEventListener('submit', event => {
    event.preventDefault();
    inDialog(find);
  });
  const claimsToLink = () => candidates.filter(claim => chosen.keys.has(claim.id)).map(claim => {
    if (claim.status === 'paid') return { claimId: claim.id, version: claim.version };
    const input = amounts.get(claim.id);
    const paidCents = parseEuro(input.value);
    if (paidCents === null) {
      input.focus();
      throw new Error(t('Inserisci un importo valido, ad esempio 25,50.'));
    }
    return { claimId: claim.id, version: claim.version, paidCents };
  });

  async function open(id) {
    message();
    message('', false, $('[data-error]'));
    try {
      payment = id ? (await request(path + '/' + id)).payment : null;
      clearCandidates();
      search.reset();
      search.elements.carrier.value = payment?.carrierName ?? '';
      render();
      if (!dialog.open) dialog.showModal();
      const { carriers } = await request('/api/insurance/carriers');
      $('#carrier-payment-names').replaceChildren(...carriers.map(({ name }) => new Option(name)));
    } catch (error) {
      message(error.message, true, dialog.open ? $('[data-error]') : undefined);
    }
  }
  const changed = text => {
    clearCandidates();
    render();
    load();
    onChanged?.();
    message(text, false, $('[data-error]'));
  };
  header.elements.carrierName.addEventListener('change', () => { if (!payment) search.elements.carrier.value = header.elements.carrierName.value; });
  header.elements.receivedOn.addEventListener('change', () => { attachDate.value = header.elements.receivedOn.value; });
  $('[data-new]').addEventListener('click', () => open());
  $('[data-close]').addEventListener('click', () => dialog.close());
  $('[data-save]').addEventListener('click', () => header.reportValidity() && inDialog(async () => {
    const { elements } = header;
    const amountCents = parseEuro(elements.amount.value);
    if (!amountCents) {
      elements.amount.focus();
      throw new Error(t('Inserisci un importo valido, ad esempio 25,50.'));
    }
    const body = { amountCents, ...Object.fromEntries(['carrierName', 'receivedOn', 'method', 'reference', 'groupId', 'issuedOn', 'bankBranch', 'note'].map(name => [name, elements[name].value])) };
    if (payment) {
      ({ payment } = await request(path + '/' + payment.id, { method: 'PATCH', body: { ...body, version: payment.version } }));
      render();
      load();
      message(t('Dati del pagamento salvati.'), false, $('[data-error]'));
    } else {
      ({ payment } = await request(path, { method: 'POST', body: { ...body, claims: claimsToLink() } }));
      changed(t('Pagamento registrato.'));
    }
  }));
  attachButton.addEventListener('click', () => inDialog(async () => {
    ({ payment } = await request(path + '/' + payment.id + '/attach', { method: 'POST', body: { version: payment.version, date: attachDate.value, claims: claimsToLink() } }));
    changed(t('Pratiche collegate.'));
  }));
  const detach = reopen => inDialog(async () => {
    const claims = payment.claims.filter(claim => linked.keys.has(claim.id)).map(claim => ({ claimId: claim.id, version: claim.version }));
    if (!window.confirm(reopen ? t('Scollegare le pratiche scelte, stornare gli incassi e riportarle a «Inviata»?') : t('Scollegare le pratiche scelte? Restano pagate.'))) return;
    ({ payment } = await request(path + '/' + payment.id + '/detach', { method: 'POST', body: { version: payment.version, reopen, claims } }));
    changed(t('Pratiche scollegate.'));
  });
  $('[data-unlink]').addEventListener('click', () => detach(false));
  $('[data-reopen]').addEventListener('click', () => detach(true));
  $('[data-delete]').addEventListener('click', () => window.confirm(t('Eliminare il pagamento della compagnia?')) && inDialog(async () => {
    await request(path + '/' + payment.id + '?version=' + payment.version, { method: 'DELETE' });
    dialog.close();
    await load();
    message(t('Pagamento eliminato.'));
  }));
  $('[data-upload] input').addEventListener('change', event => inDialog(async () => {
    const [file] = event.target.files;
    if (!file) return;
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error(t('Il documento della liquidazione può pesare al massimo 10 MiB.'));
      ({ payment } = await request(path + '/' + payment.id + '/files', { method: 'POST', body: { name: file.name, contentBase64: await readBase64(file) } }));
    } finally {
      event.target.value = '';
    }
    render();
    load();
    message(t('Allegato aggiunto.'), false, $('[data-error]'));
  }));
  load();
  return { load };
}
