import { can } from './access.mjs';
import { printSheet, renderLabel } from './agenda-print.mjs';
import { definitionEntries, definitionLabel } from './definitions.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { mountCarrierPayments } from './insurance-payments.mjs';
import { button, element, printWindow, selection } from './list-tools.mjs';
import { today as studioToday } from './studio-zone.mjs';

export const statusLabels = { draft: 'Bozza', sent: 'Inviata', paid: 'Pagata', denied: 'Respinta', cancelled: 'Annullata' };
export const eventLabels = { send: 'Inviata', 'undo-send': 'Invio annullato', pay: 'Pagata', reopen: 'Pagamento scollegato e pratica riaperta', deny: 'Respinta',
  cancel: 'Annullata', resubmit: 'Ripresentata', 'e-queue': 'In coda per l’invio elettronico',
  'e-send': 'Consegnata all’intermediario', 'e-accept': 'Accettata dall’intermediario', 'e-reject': 'Respinta dall’intermediario',
  'e-fail': 'Invio elettronico non riuscito', 'e-cancel': 'Invio elettronico annullato' };
export const claimNumber = claim => claim.id.slice(0, 8).toUpperCase();
const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
export const formatDate = value => day.format(new Date(value + 'T00:00:00Z'));
export const formatCents = cents => euro.format(cents / 100);
// Importo in euro con al massimo due decimali; null se non è valido.
export function parseEuro(value) {
  const parts = /^(\d{1,12})(?:[,.](\d{1,2}))?$/.exec(value.trim());
  return parts ? Number(parts[1]) * 100 + Number((parts[2] ?? '').padEnd(2, '0')) : null;
}

/** Modulo di una pratica nella finestra di stampa. */
export function renderClaim(page, section, claim) {
  const add = (tag, text) => page.add(tag, text, section);
  add('h1', t('Modulo pratica assicurativa'));
  add('p', t('Assicurazione: {0}', claim.insurer) + (claim.policy ? ' · ' + t('Polizza: {0}', claim.policy) : ''));
  if (claim.carrierAddress) add('p', claim.carrierAddress);
  add('p', t('Paziente: {0}', [claim.firstName, claim.lastName].filter(Boolean).join(' ')) + (claim.birthDate ? ' · ' + t('Nascita: {0}', formatDate(claim.birthDate)) : ''));
  add('p', t('Stato: {0}', t(statusLabels[claim.status])) + ' · ' + t('Riferimento: {0}', claim.id.slice(0, 8)));
  page.addTable({ heading: [t('Data'), t('Codice'), t('Prestazione'), t('Importo'), t('Stima assicurazione')], numericFrom: 3,
    rows: claim.lines.map(line => [formatDate(line.date), line.code ?? '', line.label, formatCents(line.feeCents), formatCents(line.estimateCents)]),
    footer: ['', '', t('Totale'), formatCents(claim.feeCents), formatCents(claim.estimateCents)] }, section);
  add('p', t('Documento dimostrativo con dati fittizi.'));
}

/** Pratiche di tutti i pazienti (Send Claims) e pagamenti delle compagnie (Insurance Payments). */
export function mountWorklist(container, { request, onPatient, onChanged }) {
  container.innerHTML = translateMarkup(`
    <section class="insurance-card insurance-worklist billing-tools" aria-labelledby="insurance-worklist-title">
      <h3 id="insurance-worklist-title">Pratiche di tutti i pazienti</h3>
      <form id="insurance-worklist-filters" class="insurance-remittance">
        <label>Stato
          <select name="status"><option value="open">Aperte</option><option value="draft">Bozza</option>
            <option value="sent">Inviata</option><option value="paid">Pagata</option><option value="denied">Respinta</option>
            <option value="cancelled">Annullata</option><option value="all">Tutti gli stati</option></select>
        </label>
        <label>Sollecito
          <select name="followup"><option value="any">Tutti</option><option value="due">In scadenza o scaduto</option>
            <option value="scheduled">Sollecito in programma</option><option value="none">Senza sollecito aperto</option></select>
        </label>
        <label>Giorni minimi <input type="number" name="minAgeDays" min="0" max="36500" step="1" value="0" required></label>
        <label>Compagnia della pratica <input type="search" name="carrier" maxlength="120"></label>
        <label>Nome nella pratica <input type="search" name="name" maxlength="120"></label>
        <label>Numero della pratica <input type="search" name="number" maxlength="36"></label>
        <label>Inviate dal <input type="date" name="sentFrom"></label>
        <label>Inviate al <input type="date" name="sentTo"></label>
        <button type="submit" id="insurance-worklist-refresh">Aggiorna elenco</button>
        <a id="insurance-worklist-link">Link ai filtri</a>
      </form>
      <p id="insurance-worklist-empty" class="muted" hidden>Nessuna pratica corrisponde ai filtri.</p>
      <div class="table-wrap" tabindex="0"><table>
        <thead><tr><th scope="col" data-all></th><th scope="col">Paziente</th><th scope="col">Assicurazione</th><th scope="col">Stato</th><th scope="col">Prestazioni del</th>
          <th scope="col">Giorni</th><th scope="col">Stima</th><th scope="col">Scadenza sollecito</th><th scope="col">Importo ricevuto (EUR)</th></tr></thead>
        <tbody id="insurance-worklist-rows"></tbody>
      </table></div>
      <div class="insurance-remittance" id="insurance-worklist-actions" hidden>
        <label data-write>Cambio di stato
          <select data-status><option value="send">Segna come inviate</option><option value="undo-send">Annulla l’invio</option>
            <option value="deny">Segna come respinte</option><option value="cancel">Annulla le bozze</option></select></label>
        <label class="billing-check" data-write data-force><input type="checkbox"> Anche con dati da completare</label>
        <button type="button" data-write data-apply></button>
        <button type="button" data-print>Stampa pratiche</button>
        <button type="button" data-labels>Etichette compagnie</button>
      </div>
      <div class="insurance-remittance" data-work hidden>
        <label>Assegnatario <select data-assignee></select></label>
        <label>Stato di lavorazione <select data-work-status></select></label>
        <button type="button" data-work-apply>Aggiorna lavorazione</button>
      </div>
      <form id="insurance-remittance" class="insurance-remittance">
        <label>Data della rimessa <input type="date" name="date" required></label>
        <button type="submit" class="primary">Registra pagamenti</button>
      </form>
      <button type="button" id="insurance-worklist-print">Stampa elenco</button>
      <p id="insurance-worklist-feedback" class="feedback" role="status" hidden></p>
      <ul id="insurance-worklist-failed"></ul>
    </section>
    <section class="insurance-card insurance-worklist billing-tools" id="insurance-payments" aria-labelledby="insurance-payments-title"></section>`);
  const $ = selector => container.querySelector(selector);
  const rows = $('#insurance-worklist-rows');
  const filters = $('#insurance-worklist-filters');
  const link = $('#insurance-worklist-link');
  const remittance = $('#insurance-remittance');
  const feedback = $('#insurance-worklist-feedback');
  const failedList = $('#insurance-worklist-failed');
  const actions = $('#insurance-worklist-actions');
  const statusSelect = actions.querySelector('[data-status]');
  const force = actions.querySelector('[data-force] input');
  const apply = actions.querySelector('[data-apply]');
  const canWrite = can('insurance:write');
  const canCollect = canWrite && can('insurance:collect') && can('account:write');
  const work = $('[data-work]');
  const assignee = $('[data-assignee]');
  const workStatus = $('[data-work-status]');
  const workApply = $('[data-work-apply]');
  const canWork = claim => ['draft', 'sent', 'denied'].includes(claim.status) && !claim.resubmittedAs;
  const workOptions = (empty, entries) => [new Option(t('Lascia invariato'), ''), new Option(t(empty), 'none'),
    ...entries.map(({ id, name }) => new Option(name, id))];
  let updatingWork = false;
  const enableWork = () => { workApply.disabled = updatingWork || (!assignee.value && !workStatus.value); };
  assignee.addEventListener('change', enableWork);
  workStatus.addEventListener('change', enableWork);
  for (const node of actions.querySelectorAll('[data-write]')) node.hidden = !canWrite;

  const saved = new URLSearchParams(location.search);
  const filterNames = { status: 'insuranceStatus', followup: 'insuranceFollowup', minAgeDays: 'insuranceMinAgeDays', carrier: 'insuranceCarrier', name: 'insuranceName',
    number: 'insuranceNumber', sentFrom: 'insuranceSentFrom', sentTo: 'insuranceSentTo' };
  for (const [key, name] of Object.entries(filterNames)) {
    const control = filters.elements[key];
    const value = saved.get(name);
    if (value === null) continue;
    const previous = control.value;
    control.value = value;
    if (control.options ? control.selectedIndex < 0 : !control.checkValidity()) control.value = previous;
  }
  remittance.elements.date.value = studioToday();

  let claims = [];
  let generation = 0;
  function notify(message = '', error = false) {
    feedback.textContent = message;
    feedback.classList.toggle('error', error);
    feedback.hidden = !message;
    failedList.replaceChildren();
  }
  const attempt = async operation => {
    notify();
    try {
      await operation();
    } catch (error) {
      notify(error.message, true);
    }
  };
  const selected = selection(size => {
    actions.hidden = !size;
    apply.textContent = t('Applica alle selezionate ({0})', size);
    work.hidden = !canWrite || !size || !chosen().every(canWork);
  });
  const chosen = () => claims.filter(claim => selected.keys.has(claim.id));
  statusSelect.addEventListener('change', () => { actions.querySelector('[data-force]').hidden = !canWrite || statusSelect.value !== 'send'; });

  async function load({ preserveAmounts = false } = {}) {
    if (!filters.checkValidity()) return;
    const token = ++generation;
    const query = new URLSearchParams([...new FormData(filters)].filter(([, value]) => value !== ''));
    const target = new URL('/', location.origin);
    for (const [name, value] of query) target.searchParams.set(filterNames[name], value);
    link.href = target.pathname + target.search;
    const amounts = preserveAmounts ? new Map([...rows.querySelectorAll('input[data-claim]')]
      .map(input => [input.dataset.claim + ':' + input.dataset.version, input.value])) : new Map();
    try {
      const data = await request('/api/insurance/claims?' + query);
      if (token !== generation) return;
      claims = data.claims;
      const users = new Map((data.workUsers ?? []).map(({ id, name }) => [id, name]));
      assignee.replaceChildren(...workOptions('Senza assegnatario', data.workUsers ?? []));
      workStatus.replaceChildren(...workOptions('Senza stato di lavorazione', definitionEntries('claim-work-status')
        .filter(item => item.active).map(item => ({ ...item, name: t(item.name) }))));
      enableWork();
      $('[data-all]').replaceChildren(selected.reset());
      rows.replaceChildren(...claims.map(claim => {
        const person = claim.firstName + ' ' + claim.lastName;
        const row = element('tr');
        const check = element('td');
        check.append(selected.box(claim.id, t('Seleziona la pratica di {0}', person)));
        const name = button(person, () => onPatient?.(claim.patientId));
        name.className = 'link-button';
        const first = element('td');
        first.append(name, element('small', t('n. {0}', claimNumber(claim))));
        const status = element('td', t(statusLabels[claim.status]));
        const workNames = [definitionLabel('claim-work-status', claim.workStatusId, claim.workStatusId ?? ''), users.get(claim.assigneeId)].filter(Boolean);
        if (workNames.length) status.append(element('small', workNames.join(' · ')));
        if (claim.missing?.length) status.append(element('small', t('Dati da completare: {0}', claim.missing.map(label => t(label)).join(', ')), 'insurance-missing'));
        const paid = element('td');
        if (claim.status === 'sent' && canCollect) {
          const input = element('input');
          input.inputMode = 'decimal';
          input.maxLength = 12;
          input.placeholder = '0,00';
          Object.assign(input.dataset, { claim: claim.id, patient: claim.patientId, version: String(claim.version) });
          input.value = amounts.get(claim.id + ':' + claim.version) ?? '';
          input.setAttribute('aria-label', t('Importo ricevuto per {0}', person));
          paid.append(input);
        }
        row.append(check, first, element('td', claim.insurer + (claim.ordinal === 2 ? ' · ' + t('secondaria') : '')), status, element('td', formatDate(claim.serviceDate)),
          element('td', String(claim.ageDays)), element('td', formatCents(claim.estimateCents)),
          element('td', claim.followupDueDate ? formatDate(claim.followupDueDate) : '—'), paid);
        return row;
      }));
      selected.sync();
      $('#insurance-worklist-empty').hidden = claims.length > 0;
      rows.closest('.table-wrap').hidden = claims.length === 0;
      $('#insurance-worklist-print').hidden = claims.length === 0;
      remittance.hidden = !canCollect || !claims.some(claim => claim.status === 'sent');
    } catch (error) {
      if (token === generation) notify(error.message, true);
    }
  }
  filters.addEventListener('submit', event => {
    event.preventDefault();
    notify();
    load();
  });

  apply.addEventListener('click', () => attempt(async () => {
    const action = statusSelect.value;
    const items = chosen().map(({ id, version }) => ({ id, version }));
    if (action !== 'send' && !window.confirm(t('Cambiare lo stato di {0} pratiche?', items.length))) return;
    const { changed, failed } = await request('/api/insurance/claims/status', { method: 'POST', body: { action, items, force: force.checked } });
    await load({ preserveAmounts: true });
    notify(t('Pratiche aggiornate: {0}. Non cambiate: {1}.', changed.length, failed.length), !changed.length);
    failedList.replaceChildren(...failed.map(item => element('li', item.name + ': ' + item.error + (item.missing ? ' ' + item.missing.map(label => t(label)).join(', ') : ''))));
    onChanged?.();
  }));
  workApply.addEventListener('click', () => attempt(async () => {
    if (updatingWork) return;
    const body = { items: chosen().map(({ id, version }) => ({ id, version })) };
    if (assignee.value) body.assigneeId = assignee.value === 'none' ? null : assignee.value;
    if (workStatus.value) body.statusId = workStatus.value === 'none' ? null : workStatus.value;
    updatingWork = true;
    enableWork();
    try {
      const { changed } = await request('/api/insurance/claims/work', { method: 'PUT', body });
      await load({ preserveAmounts: true });
      notify(t('Pratiche aggiornate: {0}', changed.length));
      onChanged?.();
    } finally {
      updatingWork = false;
      enableWork();
    }
  }));
  const post = path => request('/api/insurance/claims/' + path, { method: 'POST', body: { ids: [...selected.keys] } });
  function openPrint(title) {
    const page = printWindow(title);
    if (!page) notify(t('Consenti l’apertura della finestra di stampa.'), true);
    return page;
  }
  actions.querySelector('[data-print]').addEventListener('click', async () => {
    const page = openPrint(t('Pratiche assicurative'));
    if (!page) return;
    try {
      const { claims: printable } = await post('print');
      printable.forEach((claim, index) => {
        const section = page.add('section');
        if (index) section.style.breakBefore = 'page';
        renderClaim(page, section, claim);
      });
      page.view.print();
    } catch (error) {
      page.view.close();
      notify(error.message, true);
    }
  });
  actions.querySelector('[data-labels]').addEventListener('click', () => attempt(async () => {
    const { labels, without } = await post('labels');
    if (without.length) notify(t('Senza indirizzo in Gestione › Compagnie: {0}.', without.join(', ')), true);
    if (labels.length) printSheet('label', root => { for (const { name, address } of labels) renderLabel(root, [name, ...address.split(/\s*,\s*/)]); });
  }));
  $('#insurance-worklist-print').addEventListener('click', () => {
    const page = openPrint(t('Elenco delle pratiche'));
    if (!page) return;
    // Con una selezione si stampano le righe scelte, altrimenti tutto l'elenco.
    const listed = selected.keys.size ? chosen() : claims;
    page.add('h1', t('Elenco delle pratiche'));
    page.add('p', t('Pratiche: {0}', listed.length) + ' · ' + formatDate(studioToday()));
    page.addTable({ heading: [t('Numero'), t('Paziente'), t('Assicurazione'), t('Stato'), t('Prestazioni del'), t('Totale'), t('Stima')], numericFrom: 5,
      rows: listed.map(claim => [claimNumber(claim), claim.lastName + ' ' + claim.firstName, claim.insurer, t(statusLabels[claim.status]), formatDate(claim.serviceDate),
        formatCents(claim.feeCents), formatCents(claim.estimateCents)]),
      footer: ['', '', '', '', t('Totale'), ...['feeCents', 'estimateCents'].map(key => formatCents(listed.reduce((sum, claim) => sum + claim[key], 0)))] });
    page.view.print();
  });

  remittance.addEventListener('submit', event => {
    event.preventDefault();
    attempt(async () => {
      const payments = [];
      for (const input of rows.querySelectorAll('input[data-claim]')) {
        if (!input.value.trim()) continue;
        const paidCents = parseEuro(input.value);
        if (paidCents === null) {
          input.focus();
          throw new Error(t('Inserisci un importo valido, ad esempio 25,50.'));
        }
        payments.push({ claimId: input.dataset.claim, patientId: input.dataset.patient, version: Number(input.dataset.version), paidCents, date: remittance.elements.date.value });
      }
      if (!payments.length) throw new Error(t('Indica almeno un importo ricevuto.'));
      const { paid, totalCents } = await request('/api/insurance/remittance', { method: 'POST', body: { payments } });
      await load();
      notify(t('Pagamenti registrati: {0} · {1}', paid, formatCents(totalCents)));
      await onChanged?.();
    });
  });

  const payments = mountCarrierPayments($('#insurance-payments'), { request, onPatient, canCollect, onChanged() {
    load({ preserveAmounts: true });
    onChanged?.();
  } });
  load();
  return { load, refreshPayments: payments.load };
}
