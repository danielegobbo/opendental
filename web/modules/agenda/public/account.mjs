import { locale, t, translateMarkup } from './i18n.mjs';

const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const today = () => new Date().toISOString().slice(0, 10);
const kinds = { debit: t('Addebito'), payment: t('Pagamento simulato'), adjustment: t('Rettifica a credito'), refund: t('Rimborso') };
const methods = { cash: t('Contanti'), card: t('Carta'), transfer: t('Bonifico'), check: t('Assegno'), other: t('Altro') };
const entryKind = entry => kinds[entry.subtype ?? entry.kind];

export function formatAmount(amountCents) {
  const absolute = BigInt(Math.abs(amountCents));
  const decimal = (amountCents < 0 ? '-' : '') + absolute / 100n
    + '.' + String(absolute % 100n).padStart(2, '0');
  return euro.format(decimal);
}

export function parseAmount(value) {
  const parts = /^(\d+)(?:[,.](\d{1,2}))?$/.exec(value.trim());
  if (!parts) return null;
  const cents = BigInt(parts[1]) * 100n + BigInt((parts[2] ?? '').padEnd(2, '0'));
  return cents > 0n && cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : null;
}

export function priceInputValue(priceCents) {
  const cents = BigInt(priceCents);
  return cents / 100n + ',' + String(cents % 100n).padStart(2, '0');
}

function cell(tag, text, className) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

export function mountAccount({ request, container }) {
  container.classList.add('account-panel');
  container.setAttribute('aria-labelledby', 'account-title');
  container.innerHTML = translateMarkup(`
    <header class="schedule-head">
      <div>
        <h2 id="account-title">Conto paziente</h2>
        <p id="account-patient" class="account-meta" hidden></p>
      </div>
      <button id="account-refresh" type="button" hidden>Aggiorna conto</button>
    </header>
    <p id="account-state" class="account-state" role="status">Seleziona un paziente per consultare i movimenti.</p>
    <div id="account-content" class="account-content" hidden>
      <div class="account-overview">
        <section class="account-balance" aria-labelledby="account-balance-title">
          <h3 id="account-balance-title">Saldo</h3>
          <output id="account-balance-value" aria-labelledby="account-balance-title"></output>
          <p id="account-balance-context"></p>
        </section>
        <section class="account-form-card" aria-labelledby="account-form-title">
          <h3 id="account-form-title">Nuovo movimento</h3>
          <p class="account-meta">Registra soltanto importi fittizi.</p>
          <form id="account-form">
            <fieldset>
              <div class="account-form-grid">
                <label for="account-kind">Tipo
                  <select id="account-kind" required>
                    <option value="debit">Addebito</option>
                    <option value="payment">Pagamento simulato</option>
                    <option value="adjustment">Rettifica a credito</option>
                    <option value="refund">Rimborso</option>
                  </select>
                </label>
                <label for="account-method" id="account-method-field" hidden>Metodo
                  <select id="account-method">
                    <option value="">Non indicato</option>
                    <option value="cash">Contanti</option>
                    <option value="card">Carta</option>
                    <option value="transfer">Bonifico</option>
                    <option value="check">Assegno</option>
                    <option value="other">Altro</option>
                  </select>
                </label>
                <label for="account-note" id="account-note-field" hidden>Motivazione
                  <input id="account-note" type="text" maxlength="300" disabled>
                </label>
                <label for="account-amount">Importo in EUR
                  <input id="account-amount" type="text" inputmode="decimal" maxlength="18" placeholder="0,00" required>
                </label>
                <label for="account-date">Data
                  <input id="account-date" type="date" required>
                </label>
                <div class="account-label">
                  <label for="account-procedure" id="account-procedure-field">Descrizione
                    <select id="account-procedure" required></select>
                  </label>
                  <label for="account-label" id="account-manual-field" hidden>
                    <span id="account-manual-title">Descrizione</span>
                    <input id="account-label" type="text" maxlength="120" required disabled>
                  </label>
                </div>
                <button class="primary" type="submit">Registra movimento</button>
              </div>
            </fieldset>
            <p id="account-feedback" class="feedback" role="status" hidden></p>
          </form>
        </section>
      </div>
      <section id="account-pending-section" class="account-ledger" aria-labelledby="account-pending-title" hidden>
        <h3 id="account-pending-title">Prestazioni da addebitare</h3>
        <ul id="account-pending" class="account-pending"></ul>
      </section>
      <p id="account-charge-feedback" class="feedback" role="status" hidden></p>
      <section id="account-allocations" class="account-ledger" hidden>
        <h3>Imputazione pagamenti</h3>
        <form class="account-form-grid">
          <label>Pagamento<select name="payment" required></select></label>
          <label>Addebito<select name="debit" required></select></label>
          <label>Importo imputato<input name="amount" inputmode="decimal" maxlength="18" required></label>
          <button type="submit">Salva imputazione</button>
        </form>
        <p class="feedback" role="status" hidden></p>
      </section>
      <section class="account-ledger" aria-labelledby="account-statement-title">
        <h3 id="account-statement-title">Estratto conto</h3>
        <form id="account-statement" class="account-form-grid">
          <label for="account-statement-from">Dal<input id="account-statement-from" type="date" required></label>
          <label for="account-statement-to">Al<input id="account-statement-to" type="date" required></label>
          <button type="submit">Stampa estratto conto</button>
        </form>
        <p id="account-statement-feedback" class="feedback" role="status" hidden></p>
      </section>
      <section class="account-ledger" aria-labelledby="account-plans-title">
        <h3 id="account-plans-title">Piani di rateizzazione</h3>
        <form id="account-plan-form" class="account-form-grid">
          <label for="account-plan-total">Importo (EUR)<input id="account-plan-total" inputmode="decimal" maxlength="18" required></label>
          <label for="account-plan-count">Rate<input id="account-plan-count" type="number" min="2" max="60" value="6" required></label>
          <label for="account-plan-first">Prima scadenza<input id="account-plan-first" type="date" required></label>
          <label for="account-plan-note">Nota<input id="account-plan-note" maxlength="300"></label>
          <button type="submit">Crea piano</button>
        </form>
        <p id="account-plan-feedback" class="feedback" role="status" hidden></p>
        <div id="account-plans"></div>
      </section>
      <section class="account-ledger" aria-labelledby="account-ledger-title">
        <h3 id="account-ledger-title">Movimenti</h3>
        <p id="account-empty" class="account-meta">Nessun movimento registrato.</p>
        <div id="account-table-wrap" class="table-wrap" role="region" aria-labelledby="account-ledger-title" tabindex="0" hidden>
          <table aria-labelledby="account-ledger-title">
            <thead>
              <tr><th scope="col">Data</th><th scope="col">Descrizione</th><th scope="col">Tipo</th><th scope="col">Importo</th><th scope="col">Residuo</th><th scope="col"><span class="visually-hidden">Azioni</span></th></tr>
            </thead>
            <tbody id="account-entries"></tbody>
          </table>
        </div>
      </section>
    </div>`);

  const find = id => container.querySelector('#' + id);
  const patientName = find('account-patient');
  const state = find('account-state');
  const content = find('account-content');
  const refresh = find('account-refresh');
  const form = find('account-form');
  const fields = form.querySelector('fieldset');
  const kindInput = find('account-kind');
  const amountInput = find('account-amount');
  const dateInput = find('account-date');
  const procedureInput = find('account-procedure');
  const labelInput = find('account-label');
  const methodInput = find('account-method');
  const noteInput = find('account-note');
  const statementForm = find('account-statement');
  const statementFeedback = find('account-statement-feedback');
  const feedback = find('account-feedback');
  const chargeFeedback = find('account-charge-feedback');
  const pendingList = find('account-pending');
  const entries = find('account-entries');
  const allocation = find('account-allocations');
  const allocationForm = allocation.querySelector('form');
  const allocationButton = allocationForm.querySelector('button');
  const allocationFeedback = allocation.querySelector('[role="status"]');
  const { payment, debit, amount: allocationAmount } = allocationForm.elements;
  const pending = new Map();
  let procedures = new Map();
  let selectedPatient = null;
  let generation = 0;
  let blockedByUncertainSave = false;
  let applied = [];

  function currentAllocation() {
    return applied.find(item => item.paymentId === payment.value && item.debitId === debit.value)?.amountCents ?? 0;
  }

  function syncAllocation() {
    allocationAmount.value = priceInputValue(currentAllocation());
  }

  function allocationMessage(message = '', error = false) {
    allocationFeedback.textContent = message;
    allocationFeedback.hidden = !message;
    allocationFeedback.classList.toggle('error', error);
  }

  function path(patient) {
    return '/api/patients/' + encodeURIComponent(patient.id) + '/account';
  }

  function updateFeedback(message = '', error = false) {
    feedback.textContent = message;
    feedback.classList.toggle('error', error);
    feedback.hidden = !message;
  }

  function resetForm() {
    form.reset();
    dateInput.max = today();
    dateInput.value = dateInput.max;
    find('account-statement-to').value = dateInput.max;
    find('account-statement-from').value = dateInput.max.slice(0, 8) + '01';
    syncDescription();
  }

  function syncDescription() {
    const isDebit = kindInput.value === 'debit';
    const withMethod = kindInput.value === 'payment' || kindInput.value === 'refund';
    const withNote = kindInput.value === 'adjustment' || kindInput.value === 'refund';
    find('account-method-field').hidden = !withMethod;
    methodInput.disabled = !withMethod;
    find('account-note-field').hidden = !withNote;
    noteInput.disabled = !withNote;
    noteInput.required = withNote;
    const procedure = isDebit ? procedures.get(procedureInput.value) : undefined;
    const manual = !isDebit || procedureInput.value === 'manual';
    find('account-procedure-field').hidden = !isDebit;
    procedureInput.disabled = !isDebit;
    find('account-manual-field').hidden = !manual;
    find('account-manual-title').textContent = isDebit ? t('Descrizione personalizzata') : t('Descrizione');
    labelInput.disabled = !manual;
    if (procedure) amountInput.value = priceInputValue(procedure.priceCents);
    else if (amountInput.readOnly) amountInput.value = '';
    amountInput.readOnly = Boolean(procedure);
  }

  function renderProcedures(catalog) {
    procedures = new Map(catalog.map(procedure => ['procedure:' + procedure.code, procedure]));
    procedureInput.replaceChildren(
      new Option(t('Seleziona una prestazione'), ''),
      ...[...procedures].map(([value, { label, priceCents }]) =>
        new Option(t(label) + ' · ' + formatAmount(priceCents), value)),
      new Option(t('Altra descrizione'), 'manual', catalog.length === 0, catalog.length === 0),
    );
    syncDescription();
  }

  function render(account) {
    applied = account.allocations ?? [];
    const assigned = new Map();
    for (const { paymentId, debitId, amountCents } of applied) {
      for (const id of [paymentId, debitId]) assigned.set(id, (assigned.get(id) ?? 0) + amountCents);
    }
    const residual = entry => entry.amountCents - (assigned.get(entry.id) ?? 0);
    for (const [select, kind, placeholder] of [[payment, 'payment', 'Seleziona un pagamento'], [debit, 'debit', 'Seleziona un addebito']]) {
      const previous = select.value;
      select.replaceChildren(new Option(t(placeholder), ''), ...account.entries.filter(entry => entry.kind === kind).map(entry =>
        new Option((entry.procedureCode ? t(entry.label) : entry.label) + ' · ' + formatAmount(residual(entry)), entry.id)));
      if ([...select.options].some(option => option.value === previous)) select.value = previous;
    }
    allocation.hidden = payment.options.length < 2 || debit.options.length < 2;
    syncAllocation();
    find('account-balance-value').textContent = formatAmount(account.balanceCents);
    find('account-plan-total').value = account.balanceCents > 0 ? priceInputValue(account.balanceCents) : '';
    if (!find('account-plan-first').value) find('account-plan-first').value = today();
    planRequest();
    find('account-balance-context').textContent = account.balanceCents < 0 ? t('Credito del paziente')
      : account.balanceCents > 0 ? t('Addebiti residui') : t('Saldo in pari');
    const rows = document.createDocumentFragment();
    for (const entry of account.entries) {
      const row = document.createElement('tr');
      const amount = entry.kind === 'payment' ? -entry.amountCents : entry.amountCents;
      row.append(
        cell('td', day.format(new Date(entry.date + 'T00:00:00Z')), 'account-entry-date'),
        cell('th', entry.procedureCode ? t(entry.label) : entry.label, 'account-entry-label'),
        cell('td', [entryKind(entry), entry.method && methods[entry.method], entry.receiptNumber].filter(Boolean).join(' · ')),
        cell('td', formatAmount(amount), 'account-entry-amount'),
        cell('td', formatAmount(residual(entry)), 'account-entry-amount'),
        entryActions(entry),
      );
      if (entry.reversedBy) row.classList.add('account-reversed');
      if (entry.note) row.querySelector('th').append(cell('small', entry.note, 'account-entry-note'));
      row.querySelector('th').scope = 'row';
      rows.append(row);
    }
    entries.replaceChildren(rows);
    find('account-empty').hidden = account.entries.length > 0;
    find('account-table-wrap').hidden = account.entries.length === 0;
  }

  function entryActions(entry) {
    const actions = cell('td', '', 'account-entry-actions');
    if (entry.receiptNumber) {
      const receipt = cell('button', t('Ricevuta'));
      receipt.type = 'button';
      receipt.addEventListener('click', () => printReceipt(entry));
      actions.append(receipt);
    }
    if (!entry.reversesId && !entry.reversedBy) {
      const reverse = cell('button', t('Storna'));
      reverse.type = 'button';
      reverse.addEventListener('click', () => {
        actions.replaceChildren();
        const reason = document.createElement('input');
        reason.maxLength = 300;
        reason.required = true;
        reason.setAttribute('aria-label', t('Motivazione dello storno'));
        reason.placeholder = t('Motivazione dello storno');
        const confirm = cell('button', t('Conferma storno'));
        confirm.type = 'button';
        confirm.addEventListener('click', () => reverseEntry(entry, reason));
        actions.append(reason, confirm);
        reason.focus();
      });
      actions.append(reverse);
    } else if (entry.reversedBy) actions.append(cell('span', t('Stornato'), 'account-meta'));
    return actions;
  }

  async function reverseEntry(entry, reason) {
    if (!reason.value.trim()) {
      reason.reportValidity();
      return;
    }
    const patient = selectedPatient;
    const token = generation;
    try {
      const { account } = await request(path(patient) + '/entries/' + encodeURIComponent(entry.id) + '/reverse',
        { method: 'POST', body: { note: reason.value } });
      if (token !== generation) return;
      render(account);
      updateFeedback(t('Movimento stornato.'));
    } catch (error) {
      if (token === generation) updateFeedback(error.message, true);
    }
  }

  const planFeedback = find('account-plan-feedback');
  const planStatus = { paid: t('Pagata'), partial: t('Parziale'), overdue: t('Scaduta'), due: t('Da pagare') };
  function showPlanMessage(message = '', error = false) {
    planFeedback.textContent = message;
    planFeedback.classList.toggle('error', error);
    planFeedback.hidden = !message;
  }
  function renderPlans(plans) {
    find('account-plan-form').hidden = plans.some(plan => plan.status === 'active');
    find('account-plans').replaceChildren(...plans.map(plan => {
      const box = document.createElement('div');
      box.className = 'account-plan';
      box.append(cell('p', t('{0} in {1} rate · pagato {2} · residuo {3}', formatAmount(plan.totalCents), plan.installments,
        formatAmount(plan.paidCents), formatAmount(plan.remainingCents)) + (plan.status === 'closed' ? ' · ' + t('Chiuso') : '')
        + (plan.note ? ' · ' + plan.note : ''), 'account-meta'));
      const table = document.createElement('table');
      for (const item of plan.schedule) {
        const row = document.createElement('tr');
        row.dataset.status = item.status;
        row.append(cell('td', String(item.number)), cell('td', day.format(new Date(item.dueDate + 'T00:00:00Z'))),
          cell('td', formatAmount(item.amountCents), 'account-entry-amount'), cell('td', formatAmount(item.paidCents), 'account-entry-amount'),
          cell('td', planStatus[item.status]));
        table.append(row);
      }
      box.append(table);
      if (plan.status === 'active') {
        const close = cell('button', t('Chiudi piano'));
        close.type = 'button';
        close.addEventListener('click', () => planRequest('/' + plan.id, { method: 'PATCH', body: { version: plan.version } }, t('Piano chiuso.')));
        box.append(close);
      }
      return box;
    }));
  }
  async function planRequest(suffix = '', options, message) {
    const patient = selectedPatient;
    if (!patient) return;
    try {
      const { plans } = await request(path(patient) + '/payment-plans' + suffix, options);
      if (patient !== selectedPatient) return;
      renderPlans(plans);
      showPlanMessage(message ?? '');
    } catch (error) {
      showPlanMessage(error.message, true);
    }
  }
  find('account-plan-form').addEventListener('submit', event => {
    event.preventDefault();
    const totalCents = parseAmount(find('account-plan-total').value);
    if (totalCents === null) {
      showPlanMessage(t('Inserisci un importo positivo con al massimo due decimali, ad esempio 25,50.'), true);
      return;
    }
    planRequest('', { method: 'POST', body: { totalCents, installments: Number(find('account-plan-count').value),
      firstDue: find('account-plan-first').value, note: find('account-plan-note').value } }, t('Piano di rateizzazione creato.'));
  });

  function printWindow(title) {
    const view = window.open('', '_blank', 'width=760,height=680');
    if (!view) return null;
    const doc = view.document;
    doc.title = title;
    doc.body.style.fontFamily = 'system-ui, sans-serif';
    doc.body.style.margin = '2rem';
    const add = (tag, text, parent = doc.body) => {
      const node = doc.createElement(tag);
      if (text !== undefined) node.textContent = text;
      parent.append(node);
      return node;
    };
    return { view, add };
  }

  function printReceipt(entry) {
    const page = printWindow(t('Ricevuta {0}', entry.receiptNumber));
    if (!page) return;
    page.add('h1', t('Ricevuta {0}', entry.receiptNumber));
    page.add('p', t('Paziente: {0}', patientName.textContent));
    page.add('p', t('Data: {0}', day.format(new Date(entry.date + 'T00:00:00Z'))));
    page.add('p', t('Descrizione: {0}', entry.label));
    page.add('p', t('Importo ricevuto: {0}', formatAmount(entry.amountCents)));
    if (entry.method) page.add('p', t('Metodo: {0}', methods[entry.method]));
    page.add('p', t('Documento dimostrativo con dati fittizi, senza valore fiscale.'));
    page.view.print();
  }

  statementForm.addEventListener('submit', async event => {
    event.preventDefault();
    const patient = selectedPatient;
    if (!patient) return;
    const from = find('account-statement-from').value;
    const to = find('account-statement-to').value;
    statementFeedback.hidden = true;
    let statement;
    try {
      statement = await request(path(patient) + '/statement?' + new URLSearchParams({ from, to }));
    } catch (error) {
      statementFeedback.textContent = error.message;
      statementFeedback.classList.add('error');
      statementFeedback.hidden = false;
      return;
    }
    const range = day.format(new Date(from + 'T00:00:00Z')) + ' – ' + day.format(new Date(to + 'T00:00:00Z'));
    const page = printWindow(t('Estratto conto'));
    if (!page) return;
    page.add('h1', t('Estratto conto'));
    page.add('p', t('Paziente: {0}', patientName.textContent));
    page.add('p', t('Periodo: {0}', range));
    const table = page.add('table');
    table.style.borderCollapse = 'collapse';
    table.style.width = '100%';
    const row = (cells, tag = 'td') => {
      const tr = page.add('tr', undefined, table);
      cells.forEach((text, index) => {
        const td = page.add(tag, text, tr);
        td.style.borderBottom = '1px solid #ccc';
        td.style.padding = '.3rem';
        if (index >= 3) td.style.textAlign = 'right';
      });
    };
    row([t('Data'), t('Descrizione'), t('Tipo'), t('Importo'), t('Saldo')], 'th');
    row(['', t('Saldo iniziale'), '', '', formatAmount(statement.openingCents)]);
    for (const entry of statement.entries) {
      row([day.format(new Date(entry.date + 'T00:00:00Z')), entry.label,
        [entryKind(entry), entry.receiptNumber].filter(Boolean).join(' · '),
        formatAmount(entry.kind === 'payment' ? -entry.amountCents : entry.amountCents), formatAmount(entry.balanceCents)]);
    }
    page.add('p', t('Addebiti {0} · Accrediti {1} · Saldo finale {2}', formatAmount(statement.chargesCents),
      formatAmount(statement.creditsCents), formatAmount(statement.closingCents)));
    page.add('p', t('Documento dimostrativo con dati fittizi, senza valore fiscale.'));
    page.view.print();
  });

  function showChargeFeedback(message = '', error = false) {
    chargeFeedback.textContent = message;
    chargeFeedback.classList.toggle('error', error);
    chargeFeedback.hidden = !message;
  }

  function renderPending(items) {
    pendingList.replaceChildren(...items.map(item => {
      const row = cell('li', '');
      const description = t(item.label) + ' · ' + item.quantity + ' × ' + formatAmount(item.unitCents);
      const button = cell('button', t('Addebita {0}', formatAmount(item.quantity * item.unitCents)));
      button.type = 'button';
      button.addEventListener('click', () => charge(item.id));
      row.append(cell('span', description), button);
      return row;
    }));
    find('account-pending-section').hidden = items.length === 0;
  }

  async function charge(id) {
    const patient = selectedPatient;
    if (!patient || fields.disabled) return;
    const token = generation;
    fields.disabled = true;
    refresh.disabled = true;
    pendingList.querySelectorAll('button').forEach(button => { button.disabled = true; });
    showChargeFeedback(t('Registrazione in corso…'));
    const saving = request(path(patient) + '/charge-completed?include=allocations', { method: 'POST', body: { id } });
    pending.set(patient.id, saving);
    try {
      const account = await saving;
      if (token !== generation) return;
      render(account);
      renderPending(account.pendingCharges);
      showChargeFeedback(t('Movimento registrato.'));
    } catch (error) {
      if (token === generation) showChargeFeedback(error.message, true);
    } finally {
      pending.delete(patient.id);
      if (token === generation) {
        fields.disabled = false;
        refresh.disabled = false;
        pendingList.querySelectorAll('button').forEach(button => { button.disabled = false; });
      }
    }
  }

  async function select(patient, { force = false } = {}) {
    if (!force && patient?.id === selectedPatient?.id) return;
    const token = ++generation;
    selectedPatient = patient;
    blockedByUncertainSave = false;
    content.hidden = true;
    state.hidden = false;
    fields.disabled = true;
    refresh.disabled = true;
    refresh.hidden = !patient;
    patientName.hidden = !patient;
    patientName.textContent = patient ? patient.firstName + ' ' + patient.lastName : '';
    entries.replaceChildren();
    resetForm();
    updateFeedback();
    showChargeFeedback();
    allocationMessage();
    allocationButton.disabled = false;
    state.textContent = patient ? t('Caricamento conto…') : t('Seleziona un paziente per consultare i movimenti.');
    if (!patient) return;
    try {
      // When returning to a patient, load after an in-flight save for that same patient.
      const previousWrite = pending.get(patient.id);
      if (previousWrite) await previousWrite.catch(() => {});
      if (token !== generation) return;
      const account = await request(path(patient) + '?include=procedures,allocations');
      if (token !== generation) return;
      renderProcedures(account.procedures ?? []);
      renderPending(account.pendingCharges ?? []);
      render(account);
      content.hidden = false;
      state.hidden = true;
      fields.disabled = false;
    } catch (error) {
      if (token === generation) state.textContent = error.message;
    } finally {
      if (token === generation) refresh.disabled = false;
    }
  }

  refresh.addEventListener('click', () => select(selectedPatient, { force: true }));
  kindInput.addEventListener('change', () => {
    procedureInput.value = '';
    syncDescription();
  });
  procedureInput.addEventListener('change', syncDescription);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const patient = selectedPatient;
    if (!patient || fields.disabled) return;
    const kind = kindInput.value;
    const procedure = kind === 'debit' ? procedures.get(procedureInput.value) : undefined;
    const amountCents = procedure?.priceCents ?? parseAmount(amountInput.value);
    if (amountCents === null) {
      updateFeedback(t('Inserisci un importo positivo con al massimo due decimali, ad esempio 25,50.'), true);
      amountInput.focus();
      return;
    }
    if (!procedure && !labelInput.value.trim()) {
      updateFeedback(t('Inserisci una descrizione del movimento.'), true);
      labelInput.focus();
      return;
    }

    const token = generation;
    fields.disabled = true;
    refresh.disabled = true;
    updateFeedback(t('Registrazione in corso…'));
    const body = { kind, amountCents, date: dateInput.value,
      ...(procedure ? { procedureCode: procedure.code } : { label: labelInput.value }),
      ...(!methodInput.disabled && methodInput.value && { method: methodInput.value }),
      ...(!noteInput.disabled && { note: noteInput.value }) };
    const saving = request(path(patient) + '?include=allocations', { method: 'POST', body });
    pending.set(patient.id, saving);
    try {
      const account = await saving;
      if (token !== generation) return;
      render(account);
      resetForm();
      updateFeedback(t('Movimento registrato.'));
    } catch (error) {
      if (token !== generation) return;
      blockedByUncertainSave = !error.status || error.status < 400 || error.status >= 500;
      updateFeedback(blockedByUncertainSave
        ? t('Aggiorna il conto e verifica se il movimento è presente prima di riprovare.')
        : error.message, true);
    } finally {
      pending.delete(patient.id);
      if (token === generation) {
        fields.disabled = blockedByUncertainSave;
        refresh.disabled = false;
      }
    }
  });

  payment.addEventListener('change', syncAllocation);
  debit.addEventListener('change', syncAllocation);
  allocationForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!selectedPatient || fields.disabled) return;
    const patient = selectedPatient;
    const amountCents = /^0(?:[,.]0{1,2})?$/.test(allocationAmount.value.trim()) ? 0 : parseAmount(allocationAmount.value);
    if (amountCents === null) {
      allocationMessage(t('Indica un pagamento, un addebito e un importo validi.'), true);
      return;
    }
    const token = generation;
    const body = { paymentId: payment.value, debitId: debit.value, amountCents, expectedCents: currentAllocation() };
    fields.disabled = allocationButton.disabled = true;
    allocationMessage(t('Registrazione in corso…'));
    const saving = request(path(patient) + '/allocations', { method: 'PUT', body });
    pending.set(patient.id, saving);
    try {
      const account = await saving;
      if (token !== generation) return;
      render(account);
      allocationMessage(t('Imputazione aggiornata.'));
    } catch (error) {
      if (token === generation) allocationMessage(error.message, true);
    } finally {
      pending.delete(patient.id);
      if (token === generation) fields.disabled = allocationButton.disabled = false;
    }
  });

  return { select };
}
