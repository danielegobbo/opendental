import { today } from './studio-zone.mjs';
import { t, translateMarkup } from './i18n.mjs';
import { can } from './access.mjs';
import { mountBilling } from './account-billing.mjs';
import { mountDeposits } from './account-deposits.mjs';

const statementsPath = '/api/account/statements';
const closePath = '/api/account/daily-close';

export function mountAccountOperations(container, { request, formatAmount, parseAmount, dateLabel, methodName, printBatch, printBilling, canWrite, onPatient }) {
  container.innerHTML = translateMarkup(`
    <div id="account-billing-tools" class="billing-tools"></div>
    <details class="account-ledger" id="account-batches">
      <summary>Estratti conto in serie per paziente</summary>
      <form class="account-form-grid">
        <label>Dal <input name="from" type="date" required></label>
        <label>Al <input name="to" type="date" required></label>
        <label>Cerca paziente <input name="query" type="search" maxlength="120"></label>
        <button type="submit">Cerca conti</button>
      </form>
      <ul class="account-operation-list" data-candidates></ul>
      <div class="account-operation-actions">
        <button type="button" data-more hidden>Altri pazienti</button>
        <button type="button" data-create hidden>Salva e stampa il lotto</button>
      </div>
      <p class="feedback" role="status"></p>
      <h3>Lotti recenti</h3>
      <ul class="account-operation-list" data-batches></ul>
    </details>
    <details class="account-ledger" id="account-daily-close">
      <summary>Chiusura giornaliera e versamenti</summary>
      <form class="account-form-grid">
        <label>Data <input name="date" type="date" required></label>
        <button type="submit">Mostra incassi</button>
      </form>
      <div data-day></div>
      <p class="feedback" role="status"></p>
    </details>
    <div id="account-deposit-slips"></div>
  `);

  mountBilling(container.querySelector('#account-billing-tools'), { request, formatAmount, parseAmount, dateLabel, printBilling, canWrite, onPatient });
  mountDeposits(container.querySelector('#account-deposit-slips'), { request, formatAmount, dateLabel, methodName });

  const statements = container.querySelector('#account-batches');
  const filter = statements.querySelector('form');
  const { from, to, query } = filter.elements;
  const candidates = statements.querySelector('[data-candidates]');
  const batches = statements.querySelector('[data-batches]');
  const more = statements.querySelector('[data-more]');
  const create = statements.querySelector('[data-create]');
  const batchStatus = statements.querySelector('[role="status"]');
  const selected = new Set();
  let nextOffset = null;
  let batchQuery = 0;

  function showMessage(status, message, error = false) {
    status.textContent = message;
    status.classList.toggle('error', error);
  }

  function element(tag, value) {
    const node = document.createElement(tag);
    if (value !== undefined) node.textContent = value;
    return node;
  }

  async function loadBatches() {
    const { batches: rows } = await request(statementsPath);
    batches.replaceChildren(...rows.map(batch => {
      const item = element('li');
      const name = t('{0} – {1} · {2} pazienti', dateLabel(batch.from), dateLabel(batch.to), batch.patientCount);
      const button = element('button', t('Ristampa'));
      button.type = 'button';
      button.addEventListener('click', () => printBatch(async () => {
        const result = await request(statementsPath + '?' + new URLSearchParams({ batch: batch.id }));
        return result.batch;
      }, error => showMessage(batchStatus, error.message, true)));
      item.append(element('span', name), button);
      return item;
    }));
    if (!rows.length) batches.append(element('li', t('Nessun lotto salvato.')));
  }

  statements.addEventListener('toggle', () => {
    if (!statements.open) return;
    if (!to.value) {
      to.max = from.max = to.value = today();
      from.value = to.value.slice(0, 7) + '-01';
    }
    loadBatches().catch(error => showMessage(batchStatus, error.message, true));
  });

  function syncSelection() {
    create.hidden = !canWrite || !selected.size;
    create.textContent = t('Salva e stampa il lotto ({0})', selected.size);
  }

  function resetSearch({ keepSelection = false } = {}) {
    batchQuery++;
    nextOffset = null;
    candidates.replaceChildren();
    more.hidden = true;
    if (!keepSelection) {
      selected.clear();
      syncSelection();
    }
  }

  async function search(offset) {
    const current = ++batchQuery;
    showMessage(batchStatus, t('Caricamento…'));
    more.disabled = true;
    try {
      const { patients, nextOffset: next } = await request(statementsPath + '?' + new URLSearchParams({ to: to.value, query: query.value, offset }));
      if (current !== batchQuery) return;
      nextOffset = next;
      more.hidden = next === null;
      candidates.append(...patients.map(patient => {
        const item = element('li');
        const name = patient.lastName + ' ' + patient.firstName;
        if (!canWrite) {
          item.textContent = name;
          return item;
        }
        const label = element('label');
        const box = element('input');
        box.type = 'checkbox';
        box.checked = selected.has(patient.id);
        box.addEventListener('change', () => {
          if (!box.checked) selected.delete(patient.id);
          else if (selected.size < 50) selected.add(patient.id);
          else {
            box.checked = false;
            showMessage(batchStatus, t('Seleziona al massimo 50 pazienti per lotto.'), true);
          }
          syncSelection();
        });
        label.append(box, ' ', name);
        item.append(label);
        return item;
      }));
      showMessage(batchStatus, patients.length ? '' : t('Nessun paziente con movimenti fino alla data selezionata.'));
    } catch (error) {
      if (current === batchQuery) showMessage(batchStatus, error.message, true);
    } finally {
      if (current === batchQuery) more.disabled = false;
    }
  }

  filter.addEventListener('submit', event => {
    event.preventDefault();
    resetSearch({ keepSelection: true });
    search(0);
  });
  to.addEventListener('change', () => resetSearch());
  more.addEventListener('click', () => search(nextOffset));
  create.addEventListener('click', () => {
    if (!filter.reportValidity()) return;
    create.disabled = true;
    printBatch(async () => {
      const { batch } = await request(statementsPath, {
        method: 'POST', body: { from: from.value, to: to.value, patientIds: [...selected] },
      });
      selected.clear();
      for (const box of candidates.querySelectorAll('input:checked')) box.checked = false;
      syncSelection();
      showMessage(batchStatus, t('Lotto salvato.'));
      loadBatches().catch(error => showMessage(batchStatus, error.message, true));
      return batch;
    }, error => showMessage(batchStatus, error.message, true)).finally(() => { create.disabled = false; });
  });

  const daily = container.querySelector('#account-daily-close');
  const dateForm = daily.querySelector('form');
  const { date } = dateForm.elements;
  const contents = daily.querySelector('[data-day]');
  const dailyStatus = daily.querySelector('[role="status"]');
  let dailyQuery = 0;

  function renderDay(day) {
    contents.replaceChildren();
    if (day.totals.length) {
      const table = element('table');
      const caption = element('caption', t('Incassi e rimborsi per metodo'));
      const heading = element('tr');
      for (const name of ['Metodo', 'Incassi', 'Rimborsi e storni', 'Netto']) {
        const header = element('th', t(name));
        header.scope = 'col';
        heading.append(header);
      }
      const head = element('thead');
      head.append(heading);
      const body = element('tbody');
      for (const { method, incomingCents, outgoingCents, netCents } of day.totals) {
        const line = element('tr');
        const header = element('th', methodName(method));
        header.scope = 'row';
        line.append(header, ...[incomingCents, outgoingCents, netCents].map(value => element('td', formatAmount(value))));
        body.append(line);
      }
      table.append(caption, head, body);
      const wrapper = element('div');
      wrapper.className = 'table-wrap';
      wrapper.tabIndex = 0;
      wrapper.append(table);
      contents.append(wrapper);
    } else contents.append(element('p', t('Nessun movimento di incasso per la data selezionata.')));
    if (day.closedAt) {
      contents.append(element('p', t('Giornata chiusa da {0}.', day.actor)));
      const list = element('ul');
      for (const { method, amountCents, reference } of day.deposits) {
        list.append(element('li', [methodName(method), formatAmount(amountCents), reference].filter(Boolean).join(' · ')));
      }
      contents.append(element('h3', t('Versamenti registrati')), day.deposits.length ? list : element('p', t('Nessun versamento.')));
      return;
    }
    if (!canWrite || !can('account:close-day')) return;
    const closeForm = element('form');
    const inputs = [];
    for (const { method, netCents } of day.totals) {
      if (!method || BigInt(netCents) <= 0n) continue;
      const fields = element('div');
      fields.className = 'account-form-grid';
      const label = element('label', t('Versamento {0} (EUR)', methodName(method)));
      const amount = element('input');
      amount.inputMode = 'decimal';
      amount.maxLength = 18;
      label.append(amount);
      const referenceLabel = element('label', t('Riferimento {0}', methodName(method)));
      const reference = element('input');
      reference.maxLength = 120;
      referenceLabel.append(reference);
      fields.append(label, referenceLabel);
      closeForm.append(fields);
      inputs.push({ method, amount, reference });
    }
    const button = element('button', t('Registra versamenti e chiudi giornata'));
    button.type = 'submit';
    closeForm.append(button);
    closeForm.addEventListener('submit', async event => {
      event.preventDefault();
      const deposits = [];
      for (const { method, amount, reference } of inputs) {
        if (!amount.value.trim() && !reference.value.trim()) continue;
        const amountCents = parseAmount(amount.value);
        if (amountCents === null) {
          showMessage(dailyStatus, t('Indica metodo e importo validi per ogni versamento.'), true);
          amount.focus();
          return;
        }
        deposits.push({ method, amountCents, reference: reference.value });
      }
      const current = dailyQuery;
      button.disabled = true;
      try {
        const { day: saved } = await request(closePath, { method: 'POST', body: { date: day.date, version: day.version, deposits } });
        if (current !== dailyQuery) return;
        renderDay(saved);
        showMessage(dailyStatus, t('Chiusura registrata.'));
      } catch (error) {
        if (current === dailyQuery) showMessage(dailyStatus, error.message, true);
      } finally {
        button.disabled = false;
      }
    });
    contents.append(closeForm);
  }

  async function loadDay() {
    const current = ++dailyQuery;
    contents.replaceChildren();
    showMessage(dailyStatus, t('Caricamento…'));
    try {
      const { day } = await request(closePath + '?' + new URLSearchParams({ date: date.value }));
      if (current !== dailyQuery) return;
      renderDay(day);
      showMessage(dailyStatus, '');
    } catch (error) {
      if (current === dailyQuery) showMessage(dailyStatus, error.message, true);
    }
  }

  daily.addEventListener('toggle', () => {
    if (!daily.open || date.value) return;
    date.max = date.value = today();
    loadDay();
  });
  date.addEventListener('change', () => {
    dailyQuery++;
    contents.replaceChildren();
    showMessage(dailyStatus, '');
  });
  dateForm.addEventListener('submit', event => {
    event.preventDefault();
    loadDay();
  });
}
