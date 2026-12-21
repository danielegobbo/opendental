import { today as studioToday } from './studio-zone.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { can } from './access.mjs';
import { mountAccountOperations } from './account-operations.mjs';
import { fieldsLine } from './patient-fields.mjs';
import { mountEntryTools, isChargeAdjustment, isOpenDebit } from './account-entry-tools.mjs';

const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const kinds = { debit: t('Addebito'), payment: t('Pagamento simulato'), adjustment: t('Rettifica a credito'), refund: t('Rimborso'),
  'adjustment-charge': t('Rettifica in aumento') };
// Etichette predefinite; le voci configurate in Tabelle le sostituiscono al caricamento.
const methods = { cash: t('Contanti'), card: t('Carta'), transfer: t('Bonifico'), check: t('Assegno'), other: t('Altro') };
const adjustmentTypes = {};
// Voci delle definizioni con stato e direzione, per i menu dei movimenti e la finestra di modifica.
const names = { providers: {}, methods: {}, adjustmentTypes: {} };
const entryKind = entry => kinds[isChargeAdjustment(entry) ? 'adjustment-charge' : entry.subtype ?? entry.kind];
const dateLabel = date => day.format(new Date(date + 'T00:00:00Z'));

export function formatAmount(amountCents) {
  const cents = BigInt(amountCents);
  const absolute = cents < 0n ? -cents : cents;
  const decimal = (cents < 0n ? '-' : '') + absolute / 100n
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

export function mountAccount({ request, container, onPatient, canWrite }) {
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
    <div id="account-operations" class="account-operations"></div>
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
                    <option value="adjustment-charge">Rettifica in aumento</option>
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
                <label for="account-adjustment-type" id="account-adjustment-type-field" hidden>Tipo di rettifica
                  <select id="account-adjustment-type">
                    <option value="">Non indicato</option>
                  </select>
                </label>
                <label for="account-related" id="account-related-field" hidden>Riferita all’addebito
                  <select id="account-related"><option value="">Nessuno</option></select>
                </label>
                <label for="account-provider">Operatore
                  <select id="account-provider"><option value="">Non indicato</option></select>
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
                <p id="account-fee-schedule" class="muted" hidden></p>
              </div>
            </fieldset>
            <p id="account-feedback" class="feedback" role="status" hidden></p>
          </form>
        </section>
      </div>
      <details id="account-household" class="account-ledger">
        <summary>Riepilogo contabile del nucleo</summary>
        <p id="account-household-state" class="account-meta" role="status"></p>
        <div id="account-household-balances"></div>
        <form id="account-household-statement" class="account-form-grid" hidden>
          <label>Dal <input name="from" type="date" required></label>
          <label>Al <input name="to" type="date" required></label>
          <button type="submit">Stampa estratto del nucleo</button>
        </form>
        <form id="account-household-payment" class="account-household-payment" hidden>
          <fieldset>
            <legend>Pagamento del nucleo ripartito</legend>
            <div class="account-form-grid">
              <label>Pagante <select name="payer" required></select></label>
              <label>Data <input name="date" type="date" required></label>
              <label>Metodo <select name="method" required></select></label>
            </div>
            <div id="account-household-shares" class="account-form-grid"></div>
            <p id="account-household-total" class="account-meta" aria-live="polite"></p>
            <button type="submit">Registra pagamento del nucleo</button>
          </fieldset>
        </form>
        <section id="account-household-history" hidden>
          <h4>Pagamenti del nucleo</h4>
          <ul id="account-household-payments" class="account-household-payments" role="list"></ul>
        </section>
        <p id="account-household-feedback" class="feedback" role="status" hidden></p>
      </details>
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
      <section class="account-ledger" aria-labelledby="account-invoices-title">
        <h3 id="account-invoices-title">Fatture</h3>
        <p class="muted">Seleziona gli addebiti non ancora fatturati. La numerazione è progressiva per anno; un addebito compare in una sola fattura valida. Per l’XML FatturaPA servono codice fiscale e indirizzo completo del destinatario; se l’intestatario non è il paziente, indica il suo indirizzo. I dati dello studio si configurano sul server.</p>
        <form id="account-invoice-form">
          <ul id="account-invoiceable" class="account-invoiceable" role="list"></ul>
          <div class="account-form-grid">
            <label for="account-invoice-date">Data fattura<input id="account-invoice-date" type="date" required></label>
            <label for="account-invoice-holder">Intestatario<input id="account-invoice-holder" maxlength="120" placeholder="Paziente"></label>
            <label for="account-invoice-tax">Codice fiscale<input id="account-invoice-tax" maxlength="20"></label>
            <label for="account-invoice-street">Indirizzo dell’intestatario<input id="account-invoice-street" maxlength="120" placeholder="Come nella scheda del paziente"></label>
            <label for="account-invoice-postal">CAP<input id="account-invoice-postal" maxlength="10"></label>
            <label for="account-invoice-city">Comune<input id="account-invoice-city" maxlength="80"></label>
            <label for="account-invoice-country">Nazione<input id="account-invoice-country" maxlength="2" pattern="[A-Za-z]{2}" placeholder="IT"></label>
            <label for="account-invoice-note">Nota<input id="account-invoice-note" maxlength="300"></label>
            <button type="submit">Emetti fattura</button>
          </div>
        </form>
        <p id="account-invoice-feedback" class="feedback" role="status" hidden></p>
        <ul id="account-invoices" class="account-invoices" role="list"></ul>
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
      <div id="account-entry-tools"></div>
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
  mountAccountOperations(find('account-operations'), {
    request, canWrite, formatAmount, parseAmount, dateLabel, printBatch,
    methodName: method => methods[method] ?? (method || t('Non indicato')),
  });
  const patientName = find('account-patient');
  const state = find('account-state');
  const content = find('account-content');
  const refresh = find('account-refresh');
  const form = find('account-form');
  const fields = form.querySelector('fieldset');
  const kindInput = find('account-kind');
  // Rettifiche e rimborsi richiedono un permesso proprio.
  if (!can('account:adjust')) {
    for (const option of kindInput.querySelectorAll('option[value="adjustment"], option[value="adjustment-charge"], option[value="refund"]')) option.remove();
  }
  const providerInput = find('account-provider');
  const relatedInput = find('account-related');
  const amountInput = find('account-amount');
  const dateInput = find('account-date');
  const procedureInput = find('account-procedure');
  const labelInput = find('account-label');
  const methodInput = find('account-method');
  const adjustmentTypeInput = find('account-adjustment-type');
  // Metodi di pagamento e tipi di rettifica attivi dalle definizioni dello studio.
  request('/api/account/definitions').then(({ paymentMethods, adjustmentTypes: types, providers = [] }) => {
    for (const entry of paymentMethods) methods[entry.id] = entry.name;
    for (const entry of types) adjustmentTypes[entry.id] = entry.name;
    for (const [target, list] of [[names.methods, paymentMethods], [names.adjustmentTypes, types], [names.providers, providers]]) {
      for (const { id, name, active, direction } of list) target[id] = { name, active, ...(direction && { direction }) };
    }
    const options = (list, empty) => [new Option(t(empty), ''), ...list.filter(entry => entry.active).map(entry => new Option(entry.name, entry.id))];
    methodInput.replaceChildren(...options(paymentMethods, 'Non indicato'));
    providerInput.replaceChildren(...options(providers, 'Non indicato'));
    syncAdjustmentTypes();
  }).catch(() => {});
  // Tipi di rettifica coerenti con la direzione scelta (a credito o in aumento).
  function syncAdjustmentTypes() {
    const direction = kindInput.value === 'adjustment-charge' ? 'charge' : 'credit';
    const previous = adjustmentTypeInput.value;
    adjustmentTypeInput.replaceChildren(new Option(t('Non indicato'), ''), ...Object.entries(names.adjustmentTypes)
      .filter(([, type]) => type.active && (type.direction ?? 'credit') === direction).map(([id, type]) => new Option(type.name, id)));
    if ([...adjustmentTypeInput.options].some(option => option.value === previous)) adjustmentTypeInput.value = previous;
  }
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
  let lastEntries = new Map();
  const entryLabel = entry => entry.procedureCode ? t(entry.label) : entry.label;
  const entryTools = mountEntryTools({
    container: find('account-entry-tools'), request, path: patient => path(patient), patient: () => selectedPatient, names,
    formatAmount, parseAmount, entryLabel,
    onAccount(account, message) {
      render(account);
      updateFeedback(message);
    },
  });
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

  const householdDetails = find('account-household');
  const householdState = find('account-household-state');
  const householdBalances = find('account-household-balances');
  const householdForm = find('account-household-statement');
  const householdFeedback = find('account-household-feedback');
  householdForm.elements.from.value = studioToday().slice(0, 7) + '-01';
  householdForm.elements.to.value = studioToday();
  for (const field of ['from', 'to']) {
    householdForm.elements[field].min = '2000-01-01';
    householdForm.elements[field].max = studioToday();
  }
  // Pagamento unico del nucleo ripartito tra i membri: ogni quota diventa un pagamento nel conto del membro.
  const householdPayment = find('account-household-payment');
  const householdShares = find('account-household-shares');
  const householdTotal = find('account-household-total');
  const householdHistory = find('account-household-history');
  const householdPayments = find('account-household-payments');
  let householdVersion = null;
  let householdRequestId = crypto.randomUUID();
  function householdMessage(message = '', error = false) {
    householdFeedback.textContent = message;
    householdFeedback.classList.toggle('error', error);
    householdFeedback.hidden = !message;
  }
  function householdShareValues() {
    return [...householdShares.querySelectorAll('input')].filter(input => input.value.trim())
      .map(input => ({ patientId: input.dataset.patient, amountCents: parseAmount(input.value) }));
  }
  function updateHouseholdTotal() {
    const shares = householdShareValues();
    householdTotal.textContent = shares.some(share => share.amountCents === null)
      ? t('Correggi gli importi delle quote.')
      : t('Totale del pagamento {0}', formatAmount(shares.reduce((sum, share) => sum + share.amountCents, 0)));
  }
  householdShares.addEventListener('input', updateHouseholdTotal);
  function renderHouseholdPayments(patient, payments) {
    householdHistory.hidden = payments.length === 0;
    householdPayments.replaceChildren(...payments.map(payment => {
      const row = cell('li', [payment.number, t('Pagante {0}', payment.payerName), dateLabel(payment.date),
        methods[payment.method] ?? payment.method, formatAmount(payment.amountCents)].join(' · '));
      row.append(cell('p', t('Quote: {0}', payment.shares.map(share => share.patientName + ' ' + formatAmount(share.amountCents)).join(', ')), 'account-meta'));
      if (payment.reversedAt) {
        row.append(cell('p', t('Stornato il {0}: {1}', dateLabel(payment.reverseDate), payment.reverseReason), 'account-meta'));
      } else if (canWrite && can('account:void-payment')) {
        const reason = document.createElement('input');
        reason.maxLength = 300;
        reason.setAttribute('aria-label', t('Motivo dello storno di {0}', payment.number));
        reason.placeholder = t('Motivo dello storno');
        const reverse = cell('button', t('Storna'));
        reverse.type = 'button';
        reverse.setAttribute('aria-label', t('Storna pagamento {0}', payment.number));
        reverse.addEventListener('click', () => householdWrite(patient, '/' + payment.id + '/reverse',
          { note: reason.value }, t('Pagamento del nucleo stornato.')));
        row.append(reason, ' ', reverse);
      }
      return row;
    }));
  }
  async function householdWrite(patient, suffix, body, message) {
    householdMessage();
    householdPayment.querySelector('fieldset').disabled = true;
    try {
      await request(path(patient) + '/household-payments' + suffix, { method: 'POST', body });
      if (patient !== selectedPatient) return;
      if (!suffix) householdRequestId = crypto.randomUUID();
      await select(patient, { force: true });
      householdDetails.open = true;
      householdMessage(message);
    } catch (error) {
      if (patient === selectedPatient) householdMessage(error.message, true);
    } finally {
      householdPayment.querySelector('fieldset').disabled = false;
    }
  }
  householdPayment.addEventListener('submit', event => {
    event.preventDefault();
    const shares = householdShareValues();
    if (shares.length < 2 || shares.some(share => share.amountCents === null)) {
      householdMessage(t('Indica un importo valido per almeno due membri.'), true);
      return;
    }
    const { payer, date, method } = householdPayment.elements;
    householdWrite(selectedPatient, '', {
      requestId: householdRequestId, householdVersion, payerId: payer.value, date: date.value, method: method.value,
      amountCents: shares.reduce((sum, share) => sum + share.amountCents, 0), shares,
    }, t('Pagamento del nucleo registrato.'));
  });
  async function loadHouseholdPayments(patient, members) {
    const { householdVersion: version, payments } = await request(path(patient) + '/household-payments');
    if (patient !== selectedPatient) return;
    householdVersion = version;
    renderHouseholdPayments(patient, payments);
    const active = members.filter(member => !member.archived);
    householdPayment.hidden = !canWrite || version === null || active.length < 2;
    if (householdPayment.hidden) return;
    const { payer, date, method } = householdPayment.elements;
    const label = member => member.firstName + ' ' + member.lastName;
    payer.replaceChildren(...active.map(member => new Option(label(member), member.id)));
    payer.value = (active.find(member => member.isContact) ?? active.find(member => member.id === patient.id)).id;
    date.value = studioToday();
    date.max = studioToday();
    method.replaceChildren(...[...methodInput.options].filter(option => option.value).map(option => new Option(option.text, option.value)));
    householdShares.replaceChildren(...active.map(member => {
      const field = cell('label', t('Quota di {0}', label(member)) + ' ');
      const input = document.createElement('input');
      input.inputMode = 'decimal';
      input.dataset.patient = member.id;
      input.placeholder = '0,00';
      field.append(input);
      return field;
    }));
    updateHouseholdTotal();
  }

  let householdRequest = 0;
  async function loadHousehold() {
    if (!selectedPatient || !householdDetails.open) return;
    const token = ++householdRequest;
    const patient = selectedPatient;
    householdBalances.replaceChildren();
    householdForm.hidden = true;
    householdPayment.hidden = true;
    householdHistory.hidden = true;
    householdState.textContent = t('Caricamento dei saldi del nucleo…');
    try {
      const { household } = await request(path(patient) + '?view=household');
      if (token !== householdRequest || patient !== selectedPatient) return;
      householdState.textContent = household
        ? t('Addebiti residui {0} · Crediti {1} · Saldo netto {2}', formatAmount(household.debitCents),
          formatAmount(household.creditCents), formatAmount(household.netCents))
        : t('Il paziente non appartiene a un nucleo familiare.');
      if (!household) return;
      householdForm.hidden = false;
      const list = document.createElement('ul');
      for (const member of household.members) {
        const label = [member.firstName + ' ' + member.lastName, member.isContact ? t('Referente') : '', member.isGuarantor ? t('Garante') : '',
          member.archived ? t('Archiviato') : '', formatAmount(member.balanceCents)].filter(Boolean).join(' · ');
        const row = cell('li', label);
        if (member.id !== patient.id && onPatient) {
          const open = cell('button', t('Apri conto'));
          open.type = 'button';
          open.setAttribute('aria-label', t('Apri conto di {0}', member.firstName + ' ' + member.lastName));
          open.addEventListener('click', () => onPatient(member.id));
          row.append(' ', open);
        }
        list.append(row);
      }
      householdBalances.append(list);
      await loadHouseholdPayments(patient, household.members);
    } catch (error) {
      if (token === householdRequest && patient === selectedPatient) householdState.textContent = error.message;
    }
  }
  householdDetails.addEventListener('toggle', loadHousehold);

  function updateFeedback(message = '', error = false) {
    feedback.textContent = message;
    feedback.classList.toggle('error', error);
    feedback.hidden = !message;
  }

  function resetForm() {
    form.reset();
    dateInput.max = studioToday();
    dateInput.value = dateInput.max;
    find('account-statement-to').value = dateInput.max;
    find('account-statement-from').value = dateInput.max.slice(0, 8) + '01';
    syncDescription();
  }

  function syncDescription() {
    const isDebit = kindInput.value === 'debit';
    const isAdjustment = kindInput.value === 'adjustment' || kindInput.value === 'adjustment-charge';
    const withMethod = kindInput.value === 'payment' || kindInput.value === 'refund';
    const withNote = isAdjustment || kindInput.value === 'refund';
    find('account-method-field').hidden = !withMethod;
    methodInput.disabled = !withMethod;
    find('account-note-field').hidden = !withNote;
    find('account-adjustment-type-field').hidden = !isAdjustment;
    adjustmentTypeInput.disabled = !isAdjustment;
    if (isAdjustment) syncAdjustmentTypes();
    find('account-related-field').hidden = !withNote;
    relatedInput.disabled = !withNote;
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
    void loadHousehold();
    lastEntries = new Map(account.entries.map(entry => [entry.id, entry]));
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
    const previousRelated = relatedInput.value;
    relatedInput.replaceChildren(new Option(t('Nessuno'), ''), ...account.entries.filter(isOpenDebit).map(entry =>
      new Option(entryLabel(entry) + ' · ' + t('residuo {0}', formatAmount(residual(entry))), entry.id)));
    if ([...relatedInput.options].some(option => option.value === previousRelated)) relatedInput.value = previousRelated;
    entryTools.render(account.entries, residual);
    find('account-balance-value').textContent = formatAmount(account.balanceCents);
    find('account-plan-total').value = account.balanceCents > 0 ? priceInputValue(account.balanceCents) : '';
    if (!find('account-plan-first').value) find('account-plan-first').value = studioToday();
    planRequest();
    if (!find('account-invoice-date').value) find('account-invoice-date').value = studioToday();
    invoiceRequest();
    find('account-balance-context').textContent = account.balanceCents < 0 ? t('Credito del paziente')
      : account.balanceCents > 0 ? t('Addebiti residui') : t('Saldo in pari');
    const rows = document.createDocumentFragment();
    for (const entry of account.entries) {
      const row = document.createElement('tr');
      const amount = entry.kind === 'payment' ? -entry.amountCents : entry.amountCents;
      row.append(
        cell('td', day.format(new Date(entry.date + 'T00:00:00Z')), 'account-entry-date'),
        cell('th', entry.procedureCode ? t(entry.label) : entry.label, 'account-entry-label'),
        cell('td', [entryKind(entry), entry.method && (methods[entry.method] ?? entry.method),
          entry.adjustmentType && (adjustmentTypes[entry.adjustmentType] ?? entry.adjustmentType), entry.receiptNumber,
          entry.providerId && (names.providers[entry.providerId]?.name ?? '')].filter(Boolean).join(' · ')),
        cell('td', formatAmount(amount), 'account-entry-amount'),
        cell('td', formatAmount(residual(entry)), 'account-entry-amount'),
        entryActions(entry),
      );
      if (entry.reversedBy) row.classList.add('account-reversed');
      if (entry.note) row.querySelector('th').append(cell('small', entry.note, 'account-entry-note'));
      const related = entry.relatedEntryId && account.entries.find(item => item.id === entry.relatedEntryId);
      if (related) row.querySelector('th').append(cell('small', t('Riferita a: {0}', entryLabel(related)), 'account-entry-note'));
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
    if (!entry.reversesId && can('account:write')) {
      const edit = cell('button', t('Modifica'));
      edit.type = 'button';
      edit.addEventListener('click', () => entryTools.openEditor(entry));
      actions.append(edit);
    }
    // Prestazione non eseguita: storno dell'addebito e rimborso di quanto vi era pagato.
    if (isOpenDebit(entry) && can('account:adjust') && can('account:void-entry')) {
      const skip = cell('button', t('Non eseguita'));
      skip.type = 'button';
      skip.addEventListener('click', () => {
        const paid = applied.filter(item => item.debitId === entry.id && lastEntries.get(item.paymentId)?.subtype == null)
          .reduce((total, item) => total + item.amountCents, 0);
        entryTools.notPerformedForm(entry, paid, actions, message => updateFeedback(message, true));
      });
      actions.append(skip);
    }
    // Annullare un pagamento e stornare gli altri movimenti sono permessi distinti.
    const reversible = can(entry.kind === 'payment' && !entry.subtype ? 'account:void-payment' : 'account:void-entry');
    if (!entry.reversesId && !entry.reversedBy && reversible) {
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
    find('account-plan-form').hidden = !can('account:payment-plan') || plans.some(plan => plan.status === 'active');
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
      if (plan.status === 'active' && can('account:payment-plan')) {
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

  const invoiceFeedback = find('account-invoice-feedback');
  function showInvoiceMessage(message = '', error = false) {
    invoiceFeedback.textContent = message;
    invoiceFeedback.classList.toggle('error', error);
    invoiceFeedback.hidden = !message;
  }
  function printInvoice(invoice) {
    const page = printWindow(t('Fattura {0}', invoice.number));
    if (!page) return;
    page.add('h1', t('Fattura {0}', invoice.number) + (invoice.voidedAt ? ' · ' + t('ANNULLATA') : ''));
    page.add('p', t('Data: {0}', day.format(new Date(invoice.date + 'T00:00:00Z'))));
    page.add('p', t('Intestatario: {0}', invoice.holderName) + (invoice.holderTaxCode ? ' · ' + t('Codice fiscale: {0}', invoice.holderTaxCode) : ''));
    if (invoice.holderAddress) page.add('p', invoice.holderAddress);
    const table = page.add('table');
    table.style.width = '100%';
    table.style.borderCollapse = 'collapse';
    for (const line of invoice.lines) {
      const row = page.add('tr', undefined, table);
      page.add('td', day.format(new Date(line.date + 'T00:00:00Z')), row);
      page.add('td', line.label, row);
      page.add('td', formatAmount(line.amountCents), row).style.textAlign = 'right';
    }
    const total = page.add('tr', undefined, table);
    page.add('th', '', total);
    page.add('th', t('Totale'), total).style.textAlign = 'left';
    page.add('th', formatAmount(invoice.totalCents), total).style.textAlign = 'right';
    page.add('p', t('Prestazioni sanitarie: operazione esente IVA (testo dimostrativo).'));
    if (invoice.note) page.add('p', invoice.note);
    if (invoice.voidedAt) page.add('p', t('Annullata: {0}', invoice.voidReason));
    page.add('p', t('Documento dimostrativo con dati fittizi, senza valore fiscale.'));
    page.view.print();
  }
  // Scarica l'XML FatturaPA (o la nota di credito di una fattura annullata) mostrando gli eventuali dati mancanti.
  async function downloadFatturaPa(invoice) {
    const patient = selectedPatient;
    if (!patient) return;
    const url = path(patient) + '/invoices/' + encodeURIComponent(invoice.id)
      + '/fatturapa.xml' + (invoice.voidedAt ? '?nota=credito' : '');
    try {
      const response = await fetch(url, { credentials: 'same-origin' });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error ?? t('Download non riuscito.'));
      }
      const name = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') ?? '')?.[1] ?? 'fattura.xml';
      const link = document.createElement('a');
      link.href = URL.createObjectURL(await response.blob());
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      showInvoiceMessage(t('File {0} scaricato.', name));
    } catch (error) {
      showInvoiceMessage(error.message, true);
    }
  }
  function renderInvoices({ invoices, invoiceable }) {
    find('account-invoiceable').replaceChildren(...invoiceable.map(entry => {
      const item = document.createElement('li');
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = entry.id;
      label.append(box, ' ' + day.format(new Date(entry.date + 'T00:00:00Z')) + ' · ' + entry.label + ' · ' + formatAmount(entry.amountCents));
      item.append(label);
      return item;
    }));
    find('account-invoice-form').hidden = !can('account:invoice') || invoiceable.length === 0;
    find('account-invoices').replaceChildren(...invoices.map(invoice => {
      const item = document.createElement('li');
      if (invoice.voidedAt) item.classList.add('account-invoice-void');
      item.append(cell('span', invoice.number + ' · ' + day.format(new Date(invoice.date + 'T00:00:00Z')) + ' · ' + invoice.holderName
        + ' · ' + formatAmount(invoice.totalCents) + (invoice.voidedAt ? ' · ' + t('Annullata: {0}', invoice.voidReason) : '')
        + (invoice.creditNumber ? ' · ' + t('Nota di credito {0}', invoice.creditNumber) : '')));
      const print = cell('button', t('Stampa'));
      print.type = 'button';
      print.addEventListener('click', () => printInvoice(invoice));
      const xml = cell('button', invoice.voidedAt ? t('Nota di credito XML') : t('FatturaPA XML'));
      xml.type = 'button';
      xml.addEventListener('click', () => downloadFatturaPa(invoice));
      item.append(print, xml);
      if (!invoice.voidedAt && can('account:void-invoice')) {
        const reason = cell('input');
        reason.maxLength = 300;
        reason.placeholder = t('Motivo dell’annullamento');
        reason.setAttribute('aria-label', t('Motivo dell’annullamento'));
        const cancel = cell('button', t('Annulla fattura'));
        cancel.type = 'button';
        cancel.addEventListener('click', () => invoiceRequest('/' + invoice.id, { method: 'PATCH', body: { version: invoice.version, reason: reason.value } },
          t('Fattura annullata.')));
        item.append(reason, cancel);
      }
      return item;
    }));
  }
  async function invoiceRequest(suffix = '', options, message) {
    const patient = selectedPatient;
    if (!patient) return false;
    try {
      const data = await request(path(patient) + '/invoices' + suffix, options);
      if (patient !== selectedPatient) return false;
      renderInvoices(data);
      showInvoiceMessage(message ?? '');
      return true;
    } catch (error) {
      showInvoiceMessage(error.message, true);
      return false;
    }
  }
  find('account-invoice-form').addEventListener('submit', async event => {
    event.preventDefault();
    const entryIds = [...find('account-invoiceable').querySelectorAll('input:checked')].map(box => box.value);
    if (!entryIds.length) {
      showInvoiceMessage(t('Seleziona almeno un addebito da fatturare.'), true);
      return;
    }
    const done = await invoiceRequest('', { method: 'POST', body: { entryIds, date: find('account-invoice-date').value,
      holderName: find('account-invoice-holder').value, holderTaxCode: find('account-invoice-tax').value, note: find('account-invoice-note').value,
      holderStreet: find('account-invoice-street').value, holderPostalCode: find('account-invoice-postal').value,
      holderCity: find('account-invoice-city').value, holderCountry: find('account-invoice-country').value } },
    t('Fattura emessa.'));
    if (done) ['account-invoice-holder', 'account-invoice-tax', 'account-invoice-note', 'account-invoice-street', 'account-invoice-postal',
      'account-invoice-city', 'account-invoice-country'].forEach(name => { find(name).value = ''; });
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
    if (entry.method) page.add('p', t('Metodo: {0}', methods[entry.method] ?? entry.method));
    page.add('p', t('Documento dimostrativo con dati fittizi, senza valore fiscale.'));
    page.view.print();
  }

  async function printBatch(load, onError) {
    const page = printWindow(t('Estratti conto in serie'));
    if (!page) {
      onError(new Error(t('Consenti l’apertura della finestra di stampa.')));
      return;
    }
    try {
      const { statements } = await load();
      statements.forEach(({ patient, recipient, statement }, index) => {
        const section = page.add('section');
        if (index > 0) section.style.breakBefore = 'page';
        printStatement(page, section, patient.firstName + ' ' + patient.lastName, { ...statement, recipient });
      });
      page.view.print();
    } catch (error) {
      page.view.close();
      onError(error);
    }
  }

  householdForm.addEventListener('submit', async event => {
    event.preventDefault();
    const patient = selectedPatient;
    if (!patient) return;
    const { from, to } = Object.fromEntries(new FormData(householdForm));
    const title = t('Estratto conto del nucleo');
    const page = printWindow(title);
    if (!page) return;
    householdFeedback.hidden = true;
    try {
      const { household } = await request(path(patient) + '?' + new URLSearchParams({ view: 'household', from, to }));
      if (!household || selectedPatient !== patient) {
        page.view.close();
        return;
      }
      const range = [from, to].map(date => day.format(new Date(date + 'T00:00:00Z'))).join(' – ');
      page.add('h1', title);
      printRecipient(page, undefined, household.guarantor && { ...household.guarantor, role: 'guarantor' });
      page.add('p', t('Periodo: {0}', range));
      const table = page.add('table');
      table.style.width = '100%';
      const heading = page.add('tr', undefined, page.add('thead', undefined, table));
      for (const field of ['Paziente', 'Saldo iniziale', 'Addebiti', 'Accrediti', 'Saldo finale']) page.add('th', t(field), heading);
      const body = page.add('tbody', undefined, table);
      for (const member of household.members) {
        const row = page.add('tr', undefined, body);
        page.add('th', member.firstName + ' ' + member.lastName, row).scope = 'row';
        for (const field of ['openingCents', 'debitsCents', 'creditsCents', 'balanceCents']) {
          page.add('td', formatAmount(member[field]), row);
        }
      }
      page.add('p', t('Addebiti {0} · Accrediti {1} · Saldo finale {2}', formatAmount(household.debitsCents),
        formatAmount(household.creditsCents), formatAmount(household.netCents)));
      page.add('p', t('Documento dimostrativo con dati fittizi, senza valore fiscale.'));
      page.view.print();
    } catch (error) {
      page.view.close();
      if (selectedPatient !== patient) return;
      householdFeedback.textContent = error.message;
      householdFeedback.classList.add('error');
      householdFeedback.hidden = false;
    }
  });

  statementForm.addEventListener('submit', async event => {
    event.preventDefault();
    const patient = selectedPatient;
    if (!patient) return;
    const from = find('account-statement-from').value;
    const to = find('account-statement-to').value;
    statementFeedback.hidden = true;
    const page = printWindow(t('Estratto conto'));
    if (!page) return;
    try {
      const statement = await request(path(patient) + '/statement?' + new URLSearchParams({ from, to }));
      if (patient !== selectedPatient) {
        page.view.close();
        return;
      }
      printStatement(page, page.add('section'), patient.firstName + ' ' + patient.lastName, statement);
      page.view.print();
    } catch (error) {
      page.view.close();
      if (patient !== selectedPatient) return;
      statementFeedback.textContent = error.message;
      statementFeedback.classList.add('error');
      statementFeedback.hidden = false;
      return;
    }
  });

  // Intestazione al garante del nucleo (se diverso dal paziente), con l'indirizzo registrato in anagrafica.
  function printRecipient(page, section, recipient) {
    if (!recipient) return;
    const name = recipient.firstName + ' ' + recipient.lastName;
    page.add('p', recipient.role === 'guarantor' ? t('Destinatario: {0} (garante del nucleo)', name) : t('Destinatario: {0}', name), section);
    const address = [recipient.address, [recipient.postalCode, recipient.city].filter(Boolean).join(' '), recipient.country].filter(Boolean).join(', ');
    if (address) page.add('p', address, section);
  }

  function printStatement(page, section, name, statement) {
    const range = dateLabel(statement.from) + ' – ' + dateLabel(statement.to);
    page.add('h1', t('Estratto conto'), section);
    printRecipient(page, section, statement.recipient);
    page.add('p', t('Paziente: {0}', name), section);
    page.add('p', t('Periodo: {0}', range), section);
    const table = page.add('table', undefined, section);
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
      row([dateLabel(entry.date), entry.label,
        [entryKind(entry), entry.receiptNumber].filter(Boolean).join(' · '),
        formatAmount(entry.kind === 'payment' ? -entry.amountCents : entry.amountCents), formatAmount(entry.balanceCents)]);
    }
    page.add('p', t('Addebiti {0} · Accrediti {1} · Saldo finale {2}', formatAmount(statement.chargesCents),
      formatAmount(statement.creditsCents), formatAmount(statement.closingCents)), section);
    page.add('p', t('Documento dimostrativo con dati fittizi, senza valore fiscale.'), section);
  }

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
    householdRequest++;
    householdDetails.open = false;
    householdBalances.replaceChildren();
    householdState.textContent = '';
    householdFeedback.hidden = true;
    blockedByUncertainSave = false;
    content.hidden = true;
    state.hidden = false;
    fields.disabled = true;
    refresh.disabled = true;
    refresh.hidden = !patient;
    patientName.hidden = !patient;
    patientName.textContent = patient ? patient.firstName + ' ' + patient.lastName : '';
    entries.replaceChildren();
    entryTools.reset();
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
      const feeSchedule = find('account-fee-schedule');
      feeSchedule.hidden = !account.feeSchedule;
      feeSchedule.textContent = account.feeSchedule ? t('Listino applicato: {0}', t(account.feeSchedule.name))
        + (account.feeSchedule.discountPlan ? ' · ' + t('Piano sconto: {0}', account.feeSchedule.discountPlan.name) : '') : '';
      let fieldsNote = find('account-patient-fields');
      if (!fieldsNote) {
        fieldsNote = document.createElement('p');
        fieldsNote.id = 'account-patient-fields';
        fieldsNote.className = 'muted';
        feeSchedule.after(fieldsNote);
      }
      fieldsNote.textContent = fieldsLine(account.patientFields);
      fieldsNote.hidden = !fieldsNote.textContent;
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
    const body = { kind: kind === 'adjustment-charge' ? 'adjustment' : kind, amountCents, date: dateInput.value,
      ...((kind === 'adjustment' || kind === 'adjustment-charge') && { direction: kind === 'adjustment-charge' ? 'charge' : 'credit' }),
      ...(!relatedInput.disabled && relatedInput.value && { relatedEntryId: relatedInput.value }),
      ...(providerInput.value && { providerId: providerInput.value }),
      ...(procedure ? { procedureCode: procedure.code } : { label: labelInput.value }),
      ...(!methodInput.disabled && methodInput.value && { method: methodInput.value }),
      ...(!adjustmentTypeInput.disabled && adjustmentTypeInput.value && { adjustmentType: adjustmentTypeInput.value }),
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
