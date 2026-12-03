const euro = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const day = new Intl.DateTimeFormat('it-IT', { dateStyle: 'medium', timeZone: 'UTC' });
const today = () => new Date().toISOString().slice(0, 10);
const kinds = { debit: 'Addebito', payment: 'Pagamento simulato' };

function formatAmount(amountCents) {
  const absolute = BigInt(Math.abs(amountCents));
  const decimal = (amountCents < 0 ? '-' : '') + absolute / 100n
    + '.' + String(absolute % 100n).padStart(2, '0');
  return euro.format(decimal);
}

function parseAmount(value) {
  const parts = /^(\d+)(?:[,.](\d{1,2}))?$/.exec(value.trim());
  if (!parts) return null;
  const cents = BigInt(parts[1]) * 100n + BigInt((parts[2] ?? '').padEnd(2, '0'));
  return cents > 0n && cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : null;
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
  container.innerHTML = `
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
                  </select>
                </label>
                <label for="account-amount">Importo in EUR
                  <input id="account-amount" type="text" inputmode="decimal" maxlength="18" placeholder="0,00" required>
                </label>
                <label for="account-date">Data
                  <input id="account-date" type="date" required>
                </label>
                <label for="account-label" class="account-label">Descrizione
                  <input id="account-label" type="text" maxlength="120" required>
                </label>
                <button class="primary" type="submit">Registra movimento</button>
              </div>
            </fieldset>
            <p id="account-feedback" class="feedback" role="status" hidden></p>
          </form>
        </section>
      </div>
      <section class="account-ledger" aria-labelledby="account-ledger-title">
        <h3 id="account-ledger-title">Movimenti</h3>
        <p id="account-empty" class="account-meta">Nessun movimento registrato.</p>
        <div id="account-table-wrap" class="table-wrap" role="region" aria-labelledby="account-ledger-title" tabindex="0" hidden>
          <table aria-labelledby="account-ledger-title">
            <thead>
              <tr><th scope="col">Data</th><th scope="col">Descrizione</th><th scope="col">Tipo</th><th scope="col">Importo</th></tr>
            </thead>
            <tbody id="account-entries"></tbody>
          </table>
        </div>
      </section>
    </div>`;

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
  const labelInput = find('account-label');
  const feedback = find('account-feedback');
  const entries = find('account-entries');
  const pending = new Map();
  let selectedPatient = null;
  let generation = 0;
  let blockedByUncertainSave = false;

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
  }

  function render(account) {
    find('account-balance-value').textContent = formatAmount(account.balanceCents);
    find('account-balance-context').textContent = account.balanceCents < 0 ? 'Credito del paziente'
      : account.balanceCents > 0 ? 'Addebiti residui' : 'Saldo in pari';
    const rows = document.createDocumentFragment();
    for (const entry of account.entries) {
      const row = document.createElement('tr');
      const amount = entry.kind === 'payment' ? -entry.amountCents : entry.amountCents;
      row.append(
        cell('td', day.format(new Date(entry.date + 'T00:00:00Z')), 'account-entry-date'),
        cell('th', entry.label, 'account-entry-label'),
        cell('td', kinds[entry.kind]),
        cell('td', formatAmount(amount), 'account-entry-amount'),
      );
      row.querySelector('th').scope = 'row';
      rows.append(row);
    }
    entries.replaceChildren(rows);
    find('account-empty').hidden = account.entries.length > 0;
    find('account-table-wrap').hidden = account.entries.length === 0;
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
    state.textContent = patient ? 'Caricamento conto…' : 'Seleziona un paziente per consultare i movimenti.';
    if (!patient) return;
    try {
      // When returning to a patient, load after an in-flight save for that same patient.
      const previousWrite = pending.get(patient.id);
      if (previousWrite) await previousWrite.catch(() => {});
      if (token !== generation) return;
      const account = await request(path(patient));
      if (token !== generation) return;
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
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const patient = selectedPatient;
    if (!patient || fields.disabled) return;
    const amountCents = parseAmount(amountInput.value);
    if (amountCents === null) {
      updateFeedback('Inserisci un importo positivo con al massimo due decimali, ad esempio 25,50.', true);
      amountInput.focus();
      return;
    }
    if (!labelInput.value.trim()) {
      updateFeedback('Inserisci una descrizione del movimento.', true);
      labelInput.focus();
      return;
    }

    const token = generation;
    fields.disabled = true;
    refresh.disabled = true;
    updateFeedback('Registrazione in corso…');
    const body = { kind: kindInput.value, amountCents, date: dateInput.value, label: labelInput.value };
    const saving = request(path(patient), { method: 'POST', body });
    pending.set(patient.id, saving);
    try {
      const account = await saving;
      if (token !== generation) return;
      render(account);
      resetForm();
      updateFeedback('Movimento registrato.');
    } catch (error) {
      if (token !== generation) return;
      blockedByUncertainSave = !error.status || error.status < 400 || error.status >= 500;
      updateFeedback(blockedByUncertainSave
        ? 'Aggiorna il conto e verifica se il movimento è presente prima di riprovare.'
        : error.message, true);
    } finally {
      pending.delete(patient.id);
      if (token === generation) {
        fields.disabled = blockedByUncertainSave;
        refresh.disabled = false;
      }
    }
  });

  return { select };
}
