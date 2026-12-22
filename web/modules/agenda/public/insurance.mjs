import { today as studioToday } from './studio-zone.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { priceInputValue } from './account.mjs';
import { mountInsurancePlans } from './insurance-plans.mjs';

const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 });
const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const formatDate = value => day.format(new Date(value + 'T00:00:00Z'));

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function formatCents(amount) {
  const cents = BigInt(amount);
  const fraction = String(cents % 100n).padStart(2, '0');
  return euro.formatToParts(cents / 100n).map(part => part.type === 'fraction' ? fraction : part.value).join('');
}

function twoDecimals(value) {
  const normalized = value.trim();
  const parts = /^(\d+)(?:[,.](\d{1,2}))?$/.exec(normalized);
  if (!parts) return null;
  const amount = BigInt(parts[1]) * 100n + BigInt((parts[2] ?? '').padEnd(2, '0'));
  return amount <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(amount) : null;
}

function notify(node, message = '', error = false) {
  node.textContent = message;
  node.classList.toggle('error', error);
  node.hidden = !message;
}

export function mountInsurance({ request, container, onPatient }) {
  container.classList.add('insurance-panel');
  container.setAttribute('aria-labelledby', 'insurance-title');
  container.innerHTML = translateMarkup(`
    <header class="schedule-head">
      <div>
        <h2 id="insurance-title">Assicurazioni</h2>
        <p id="insurance-patient" class="muted"></p>
      </div>
    </header>
    <p id="insurance-state" class="insurance-state" role="status">Seleziona un paziente per consultare le coperture.</p>
    <button id="insurance-retry" type="button" hidden>Riprova</button>
    <details id="insurance-configuration" class="insurance-card"></details>
    <div id="insurance-workspace" class="insurance-workspace" hidden>
      <section class="insurance-card" aria-labelledby="insurance-coverages-title">
        <h3 id="insurance-coverages-title">Coperture del paziente</h3>
        <p class="muted">Registra soltanto coperture fittizie.</p>
        <form id="insurance-coverage-form">
          <fieldset class="insurance-fields">
            <label for="insurance-shared-plan">Piano assicurativo condiviso
              <select id="insurance-shared-plan"></select>
            </label>
            <label for="insurance-provider">Assicuratore
              <input id="insurance-provider" maxlength="100" list="insurance-carriers" autocomplete="off" required>
              <datalist id="insurance-carriers"></datalist>
            </label>
            <label for="insurance-policy">Numero polizza
              <input id="insurance-policy" maxlength="80">
            </label>
            <div class="insurance-row">
              <label for="insurance-rate">Percentuale di copertura
                <input id="insurance-rate" type="text" inputmode="decimal" maxlength="6" placeholder="0–100" required>
              </label>
              <label for="insurance-limit">Massimale (EUR)
                <input id="insurance-limit" type="text" inputmode="decimal" maxlength="18" placeholder="Nessun massimale">
              </label>
            </div>
            <div class="insurance-row">
              <label for="insurance-ordinal">Priorità
                <select id="insurance-ordinal">
                  <option value="1">Primaria</option>
                  <option value="2">Secondaria</option>
                </select>
              </label>
              <label for="insurance-deductible">Franchigia annua (EUR)
                <input id="insurance-deductible" type="text" inputmode="decimal" maxlength="18" placeholder="Nessuna franchigia">
              </label>
            </div>
            <label for="insurance-annual">Massimale annuo (EUR)
              <input id="insurance-annual" type="text" inputmode="decimal" maxlength="18" placeholder="Nessun massimale annuo">
            </label>
            <fieldset class="insurance-rules">
              <legend>Percentuali per prestazione</legend>
              <ul id="insurance-rules" class="insurance-rule-list" role="list"></ul>
              <button type="button" id="insurance-add-rule">Aggiungi percentuale</button>
            </fieldset>
            <div class="insurance-row">
              <label for="insurance-start">Valida dal
                <input id="insurance-start" type="date" min="2000-01-01" max="2099-12-31" required>
              </label>
              <label for="insurance-end">Valida fino al
                <input id="insurance-end" type="date" min="2000-01-01" max="2099-12-31">
              </label>
            </div>
            <button type="submit" class="primary">Registra copertura</button>
            <button type="button" id="insurance-cancel-edit" hidden>Annulla modifica</button>
          </fieldset>
        </form>
        <p id="insurance-coverage-feedback" class="feedback" role="status" hidden></p>
        <p id="insurance-empty" class="muted insurance-empty">Nessuna copertura registrata.</p>
        <ul id="insurance-coverages" class="insurance-coverages" role="list" hidden></ul>
      </section>
      <section class="insurance-card" aria-labelledby="insurance-estimate-title">
        <h3 id="insurance-estimate-title">Stima della copertura</h3>
        <p class="muted">Simulazione con dati fittizi. Scegli «Tutte le coperture» per applicare franchigia, percentuali per prestazione, massimale annuo residuo e coordinamento tra primaria e secondaria.</p>
        <p id="insurance-estimate-empty" class="insurance-empty muted" hidden></p>
        <form id="insurance-estimate-form" hidden>
          <fieldset class="insurance-fields">
            <label for="insurance-coverage">Copertura
              <select id="insurance-coverage" required></select>
            </label>
            <label for="insurance-plan">Piano di cura
              <select id="insurance-plan" required></select>
            </label>
            <label for="insurance-estimate-date">Data della stima
              <input id="insurance-estimate-date" type="date" min="2000-01-01" max="2099-12-31" required>
            </label>
            <button type="submit" class="primary">Calcola stima</button>
          </fieldset>
        </form>
        <p id="insurance-estimate-feedback" class="feedback" role="status" hidden></p>
        <div id="insurance-result" class="insurance-result" aria-live="polite" hidden>
          <dl>
            <div><dt>Totale piano</dt><dd id="insurance-total"></dd></div>
            <div><dt>Quota assicurazione</dt><dd id="insurance-share"></dd></div>
            <div><dt>Quota paziente</dt><dd id="insurance-patient-share"></dd></div>
          </dl>
          <ul id="insurance-breakdown" class="insurance-breakdown" role="list" hidden></ul>
        </div>
      </section>
      <section class="insurance-card insurance-claims" aria-labelledby="insurance-claims-title">
        <h3 id="insurance-claims-title">Pratiche assicurative</h3>
        <p class="muted">Crea una pratica dagli addebiti in Contabilità, poi registra invio, pagamento o rifiuto. Il pagamento diventa un incasso del paziente.</p>
        <p id="insurance-claims-empty" class="insurance-empty muted" hidden></p>
        <form id="insurance-claim-form" hidden>
          <fieldset class="insurance-fields">
            <label for="insurance-claim-coverage">Copertura
              <select id="insurance-claim-coverage" required></select>
            </label>
            <fieldset class="insurance-charges">
              <legend>Addebiti da includere</legend>
              <ul id="insurance-claim-charges" role="list"></ul>
            </fieldset>
            <button type="submit" class="primary">Crea pratica</button>
          </fieldset>
        </form>
        <p id="insurance-claim-feedback" class="feedback" role="status" hidden></p>
        <ul id="insurance-claim-list" class="insurance-claim-list" role="list"></ul>
      </section>
    </div>
    <section class="insurance-card insurance-worklist" aria-labelledby="insurance-worklist-title">
      <div class="insurance-worklist-head">
        <h3 id="insurance-worklist-title">Pratiche di tutti i pazienti</h3>
      </div>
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
        <button type="submit" id="insurance-worklist-refresh">Aggiorna elenco</button>
        <a id="insurance-worklist-link">Link ai filtri</a>
      </form>
      <p id="insurance-worklist-empty" class="muted" hidden>Nessuna pratica corrisponde ai filtri.</p>
      <div class="table-wrap"><table>
        <thead><tr><th scope="col">Paziente</th><th scope="col">Assicurazione</th><th scope="col">Stato</th><th scope="col">Prestazioni del</th>
          <th scope="col">Giorni</th><th scope="col">Stima</th><th scope="col">Scadenza sollecito</th><th scope="col">Importo ricevuto (EUR)</th></tr></thead>
        <tbody id="insurance-worklist-rows"></tbody>
      </table></div>
      <form id="insurance-remittance" class="insurance-remittance">
        <label>Data della rimessa <input type="date" name="date" required></label>
        <button type="submit" class="primary">Registra pagamenti</button>
      </form>
      <p id="insurance-worklist-feedback" class="feedback" role="status" hidden></p>
    </section>`);

  const $ = (selector) => container.querySelector(selector);
  const patientName = $('#insurance-patient');
  const state = $('#insurance-state');
  const retry = $('#insurance-retry');
  const workspace = $('#insurance-workspace');
  const coverageForm = $('#insurance-coverage-form');
  const coverageSave = coverageForm.querySelector('[type="submit"]');
  const cancelEdit = $('#insurance-cancel-edit');
  const insurer = $('#insurance-provider');
  const sharedPlan = $('#insurance-shared-plan');
  const policy = $('#insurance-policy');
  const rate = $('#insurance-rate');
  // Suggerimenti dall'anagrafica delle compagnie: la percentuale predefinita compila il campo se è vuoto.
  let carrierList = [];
  let sharedPlans = [];
  insurer.addEventListener('change', () => {
    const carrier = carrierList.find(item => item.name.toLowerCase() === insurer.value.trim().toLowerCase());
    if (carrier?.defaultCoverageBps !== undefined && !rate.value) rate.value = priceInputValue(carrier.defaultCoverageBps);
  });
  const cap = $('#insurance-limit');
  const validityStart = $('#insurance-start');
  const ordinal = $('#insurance-ordinal');
  const deductible = $('#insurance-deductible');
  const annualMax = $('#insurance-annual');
  const ruleList = $('#insurance-rules');
  const addRule = $('#insurance-add-rule');
  const breakdown = $('#insurance-breakdown');
  const claimForm = $('#insurance-claim-form');
  const claimCoverage = $('#insurance-claim-coverage');
  const claimCharges = $('#insurance-claim-charges');
  const claimFeedback = $('#insurance-claim-feedback');
  const claimList = $('#insurance-claim-list');
  const claimsEmpty = $('#insurance-claims-empty');
  let procedures = [];
  let claimData = { claims: [], charges: [] };
  const validityEnd = $('#insurance-end');
  const coverageFeedback = $('#insurance-coverage-feedback');
  const coverages = $('#insurance-coverages');
  const coverageEmpty = $('#insurance-empty');
  const estimateForm = $('#insurance-estimate-form');
  const estimateEmpty = $('#insurance-estimate-empty');
  const estimateCoverage = $('#insurance-coverage');
  const estimatePlan = $('#insurance-plan');
  const estimateDate = $('#insurance-estimate-date');
  const estimateFeedback = $('#insurance-estimate-feedback');
  const result = $('#insurance-result');
  let selected = null;
  let generation = 0;
  let busy = false;
  let editing;

  function endpoint() {
    return '/api/patients/' + encodeURIComponent(selected.id) + '/insurance';
  }

  function setBusy(value) {
    busy = value;
    coverageForm.querySelector('fieldset').disabled = value;
    estimateForm.querySelector('fieldset').disabled = value;
    claimForm.querySelector('fieldset').disabled = value;
    for (const button of claimList.querySelectorAll('button, input, textarea')) button.disabled = value;
  }

  function ruleRow(rule = { code: procedures[0]?.code ?? '', coverageBps: null }) {
    const row = element('li', undefined, 'insurance-rule');
    const code = element('select');
    code.setAttribute('aria-label', t('Prestazione'));
    code.append(...procedures.map(procedure => new Option(procedure.code + ' · ' + procedure.label, procedure.code)));
    if (!procedures.some(procedure => procedure.code === rule.code)) code.append(new Option(rule.code, rule.code));
    code.value = rule.code;
    const rate = element('input');
    rate.inputMode = 'decimal';
    rate.maxLength = 6;
    rate.placeholder = '0–100';
    rate.setAttribute('aria-label', t('Percentuale per la prestazione'));
    if (rule.coverageBps !== null) rate.value = priceInputValue(rule.coverageBps);
    const remove = element('button', t('Rimuovi'));
    remove.type = 'button';
    remove.addEventListener('click', () => row.remove());
    row.append(code, rate, remove);
    return row;
  }

  function readRules() {
    const rules = [];
    for (const row of ruleList.children) {
      const [code, rate] = row.querySelectorAll('select, input');
      const coverageBps = twoDecimals(rate.value);
      if (coverageBps === null || coverageBps > 10_000) {
        rate.focus();
        return null;
      }
      rules.push({ code: code.value, coverageBps });
    }
    return rules;
  }

  function optionalCents(input) {
    if (input.value.trim() === '') return { value: null };
    const value = twoDecimals(input.value);
    return value === null ? { error: true } : { value };
  }

  function showPlanOptions(value = sharedPlan.value) {
    const selectable = sharedPlans.filter(plan => (!plan.archived && !plan.carrierArchived) || plan.id === editing?.sharedPlanId);
    sharedPlan.replaceChildren(new Option(t('Copertura manuale'), ''), ...selectable.map(plan =>
      new Option(plan.insurer + ' · ' + plan.name, plan.id)));
    if (value && !selectable.some(plan => plan.id === value)) {
      sharedPlan.append(new Option(editing?.sharedPlanName ?? value, value));
    }
    sharedPlan.value = value;
  }

  function applySharedPlan({ updateFields = false } = {}) {
    const plan = sharedPlans.find(item => item.id === sharedPlan.value);
    for (const field of [insurer, rate, cap, deductible, annualMax]) field.disabled = Boolean(sharedPlan.value);
    if (!plan || !updateFields) return;
    insurer.value = plan.insurer;
    rate.value = priceInputValue(plan.coverageBps);
    cap.value = plan.limitCents === null ? '' : priceInputValue(plan.limitCents);
    deductible.value = plan.deductibleCents ? priceInputValue(plan.deductibleCents) : '';
    annualMax.value = plan.annualMaxCents === null ? '' : priceInputValue(plan.annualMaxCents);
  }

  function resetCoverage() {
    editing = undefined;
    coverageForm.reset();
    showPlanOptions('');
    applySharedPlan();
    ruleList.replaceChildren();
    validityStart.value = studioToday();
    coverageSave.textContent = t('Registra copertura');
    cancelEdit.hidden = true;
  }

  function editCoverage(coverage) {
    if (busy) return;
    editing = coverage;
    insurer.value = coverage.insurer;
    policy.value = coverage.policy;
    rate.value = priceInputValue(coverage.coverageBps);
    cap.value = coverage.limitCents === null ? '' : priceInputValue(coverage.limitCents);
    validityStart.value = coverage.validFrom;
    validityEnd.value = coverage.validTo ?? '';
    ordinal.value = String(coverage.ordinal ?? 1);
    deductible.value = coverage.deductibleCents ? priceInputValue(coverage.deductibleCents) : '';
    annualMax.value = coverage.annualMaxCents === undefined ? '' : priceInputValue(coverage.annualMaxCents);
    showPlanOptions(coverage.sharedPlanId ?? '');
    applySharedPlan();
    ruleList.replaceChildren(...(coverage.codeRules ?? []).map(rule => ruleRow(rule)));
    coverageSave.textContent = t('Salva modifica');
    cancelEdit.hidden = false;
    notify(coverageFeedback);
    insurer.focus();
  }

  function clearEstimate() {
    result.hidden = true;
    breakdown.replaceChildren();
    breakdown.hidden = true;
    for (const cell of result.querySelectorAll('dd')) cell.textContent = '';
    notify(estimateFeedback);
  }

  function render({ coverages: available, plans, procedures: catalog = procedures }) {
    procedures = catalog;
    const rows = available.map(coverage => {
      const row = element('li');
      const heading = element('strong', coverage.insurer);
      const details = [
        coverage.sharedPlanName,
        t(coverage.ordinal === 2 ? 'Secondaria' : 'Primaria'),
        coverage.policy && t('Polizza ') + coverage.policy,
        percent.format(coverage.coverageBps / 10_000),
        coverage.limitCents === null ? t('Senza massimale') : t('Massimale ') + formatCents(coverage.limitCents),
        coverage.deductibleCents && t('Franchigia annua {0}', formatCents(coverage.deductibleCents)),
        coverage.annualMaxCents !== undefined && t('Massimale annuo {0}', formatCents(coverage.annualMaxCents)),
        coverage.codeRules && coverage.codeRules.map(rule => rule.code + ' ' + percent.format(rule.coverageBps / 10_000)).join(', '),
      ].filter(Boolean).join(' · ');
      const validity = t('Dal ') + formatDate(coverage.validFrom) + (coverage.validTo ? t(' al ') + formatDate(coverage.validTo) : '');
      const edit = element('button', t('Modifica'));
      edit.type = 'button';
      edit.setAttribute('aria-label', t('Modifica copertura {0}', coverage.insurer));
      edit.addEventListener('click', () => editCoverage(coverage));
      row.append(heading, element('p', details, 'muted'), element('p', validity, 'muted'), edit);
      return row;
    });
    coverages.replaceChildren(...rows);
    coverages.hidden = rows.length === 0;
    coverageEmpty.hidden = rows.length > 0;
    const previousCoverage = estimateCoverage.value;
    const previousPlan = estimatePlan.value;
    estimateCoverage.replaceChildren(new Option(t('Tutte le coperture (stima coordinata)'), 'coordinated'), ...available.map(coverage => new Option(
      [coverage.insurer, coverage.policy, percent.format(coverage.coverageBps / 10_000)].filter(Boolean).join(' · '),
      coverage.id,
    )));
    estimatePlan.replaceChildren(...plans.map(plan => new Option(
      plan.title + ' · ' + formatCents(plan.totalCents) + (plan.status === 'accepted' ? t(' · Accettato') : ' · Proposto'),
      plan.id,
    )));
    if (previousCoverage === 'coordinated' || available.some(coverage => coverage.id === previousCoverage)) estimateCoverage.value = previousCoverage;
    const previousClaimCoverage = claimCoverage.value;
    claimCoverage.replaceChildren(...[...available].sort((a, b) => (a.ordinal ?? 1) - (b.ordinal ?? 1)).map(coverage => new Option(
      [coverage.insurer, t(coverage.ordinal === 2 ? 'Secondaria' : 'Primaria')].join(' · '), coverage.id)));
    if (available.some(coverage => coverage.id === previousClaimCoverage)) claimCoverage.value = previousClaimCoverage;
    renderClaims();
    if (plans.some(plan => plan.id === previousPlan)) estimatePlan.value = previousPlan;
    estimateForm.hidden = available.length === 0 || plans.length === 0;
    estimateEmpty.hidden = !estimateForm.hidden;
    if (estimateForm.hidden) {
      estimateEmpty.textContent = available.length === 0
        ? t('Registra una copertura per calcolare la stima.')
        : t('Aggiungi un piano di cura per calcolare la stima.');
    }
  }

  const statusLabels = { draft: 'Bozza', sent: 'Inviata', paid: 'Pagata', denied: 'Respinta', cancelled: 'Annullata' };

  function renderCharges() {
    const coverageId = claimCoverage.value;
    const open = claimData.charges.filter(charge => !charge.claimedBy.includes(coverageId));
    claimCharges.replaceChildren(...open.map(charge => {
      const item = element('li');
      const label = element('label');
      const box = element('input');
      box.type = 'checkbox';
      box.value = charge.id;
      label.append(box, ' ' + formatDate(charge.date) + ' · ' + charge.label + ' · ' + formatCents(charge.amountCents));
      item.append(label);
      return item;
    }));
    if (open.length === 0) claimCharges.append(element('li', t('Nessun addebito disponibile per questa copertura.'), 'muted'));
    claimForm.querySelector('[type="submit"]').disabled = open.length === 0;
  }

  function claimAction(claim, action, extra = {}) {
    if (busy) return;
    submit('/claims/' + encodeURIComponent(claim.id), { action, version: claim.version, ...extra }, claimFeedback, data => {
      acceptClaims(data);
      notify(claimFeedback, t('Pratica aggiornata.'));
      loadWorklist({ preserveAmounts: true });
    }, 'PATCH');
  }

  function claimFollowups(claim) {
    const history = claim.followups ?? [];
    const pending = history.find(item => !item.closedAt);
    const details = element('details', undefined, 'insurance-followups');
    details.append(element('summary', pending
      ? t('Sollecito aperto entro il {0}', formatDate(pending.dueDate)) : t('Solleciti della pratica')));
    if (history.length) {
      const entries = element('ul', undefined, 'insurance-followup-history');
      for (const entry of history) {
        const row = element('li');
        row.append(element('p', t('Scadenza {0} · {1}', formatDate(entry.dueDate), entry.note)));
        if (entry.closedAt) {
          const date = formatDate(entry.closedAt.slice(0, 10));
          row.append(element('p', entry.outcome ? t('Concluso il {0} · {1}', date, entry.outcome)
            : t('Chiuso con la pratica il {0}', date), 'muted'));
        }
        entries.append(row);
      }
      details.append(entries);
    }
    if (claim.status !== 'sent') return details;
    const form = element('form', undefined, 'insurance-fields');
    const dueLabel = element('label', t('Scadenza sollecito'));
    const dueDate = element('input');
    dueDate.type = 'date';
    dueDate.value = studioToday();
    dueDate.min = studioToday();
    dueDate.required = true;
    dueLabel.append(dueDate);
    if (!pending) form.append(dueLabel);
    const noteLabel = element('label', t(pending ? 'Esito del sollecito' : 'Nota del sollecito'));
    const note = element('textarea');
    note.maxLength = 300;
    note.rows = 2;
    note.required = true;
    noteLabel.append(note);
    const save = element('button', t(pending ? 'Concludi sollecito' : 'Programma sollecito'));
    save.type = 'submit';
    form.append(noteLabel, save);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (busy) return;
      claimAction(claim, pending ? 'complete-followup' : 'schedule-followup',
        { note: note.value.trim(), ...(!pending && { dueDate: dueDate.value }) });
    });
    details.append(form);
    return details;
  }

  let pendingClaim = null;
  function claimRow(claim) {
    const row = element('li', undefined, 'insurance-claim');
    row.dataset.claim = claim.id;
    row.tabIndex = -1;
    const head = element('p');
    head.append(element('strong', claim.insurer), ' · ' + t(statusLabels[claim.status]) + ' · ' + formatDate(claim.serviceDate));
    const amounts = [
      t('Totale {0}', formatCents(claim.feeCents)),
      t('Stima {0}', formatCents(claim.estimateCents)),
      claim.deductibleCents > 0 && t('Franchigia {0}', formatCents(claim.deductibleCents)),
      claim.paidCents !== undefined && t('Pagato {0}', formatCents(claim.paidCents)),
    ].filter(Boolean).join(' · ');
    const lines = element('p', claim.lines.map(line => line.label + ' ' + formatCents(line.feeCents)).join(', '), 'muted');
    row.append(head, element('p', amounts, 'muted'), lines);
    if (claim.waiting) row.append(element('p', t('In attesa delle prestazioni in più visite: {0}', claim.waiting.join(', '))));
    const actions = element('div', undefined, 'insurance-claim-actions');
    const button = (text, handler) => {
      const node = element('button', t(text));
      node.type = 'button';
      node.addEventListener('click', handler);
      actions.append(node);
      return node;
    };
    if (claim.status === 'draft') {
      if (!claim.waiting) button('Segna come inviata', () => claimAction(claim, 'send'));
      button('Annulla bozza', () => claimAction(claim, 'cancel'));
    }
    if (claim.status === 'sent') {
      const amount = element('input');
      amount.inputMode = 'decimal';
      amount.maxLength = 18;
      amount.value = priceInputValue(claim.estimateCents);
      amount.setAttribute('aria-label', t('Importo pagato (EUR)'));
      const date = element('input');
      date.type = 'date';
      date.value = studioToday();
      date.max = studioToday();
      date.setAttribute('aria-label', t('Data del pagamento'));
      actions.append(amount, date);
      button('Registra pagamento', () => {
        const paidCents = twoDecimals(amount.value);
        if (paidCents === null) {
          notify(claimFeedback, t('Inserisci un importo in EUR con al massimo due decimali.'), true);
          amount.focus();
          return;
        }
        claimAction(claim, 'pay', { paidCents, date: date.value });
      });
      const reason = element('input');
      reason.maxLength = 300;
      reason.placeholder = t('Motivo del rifiuto');
      reason.setAttribute('aria-label', t('Motivo del rifiuto'));
      actions.append(reason);
      button('Segna come respinta', () => claimAction(claim, 'deny', reason.value.trim() ? { reason: reason.value.trim() } : {}));
    }
    if (claim.denialReason) row.append(element('p', t('Motivo del rifiuto: {0}', claim.denialReason), 'muted'));
    if (claim.status === 'denied' && !claim.resubmittedAs) button('Ripresenta', () => claimAction(claim, 'resubmit'));
    if (claim.resubmittedAs) row.append(element('p', t('Ripresentata come nuova bozza.'), 'muted'));
    button('Stampa modulo', () => printClaim(claim));
    if (actions.children.length) row.append(actions);
    if (claim.status === 'sent' || claim.followups?.length) row.append(claimFollowups(claim));
    return row;
  }

  function printClaim(claim) {
    const view = window.open('', '_blank', 'width=780,height=720');
    if (!view) return;
    const doc = view.document;
    doc.title = t('Modulo pratica assicurativa');
    doc.body.style.fontFamily = 'system-ui, sans-serif';
    doc.body.style.margin = '2rem';
    const add = (tag, text, parent = doc.body) => {
      const node = doc.createElement(tag);
      if (text !== undefined) node.textContent = text;
      parent.append(node);
      return node;
    };
    add('h1', t('Modulo pratica assicurativa'));
    add('p', t('Assicurazione: {0}', claim.insurer) + (claim.policy ? ' · ' + t('Polizza: {0}', claim.policy) : ''));
    add('p', t('Paziente: {0}', selected ? selected.firstName + ' ' + selected.lastName : ''));
    add('p', t('Stato: {0}', t(statusLabels[claim.status])) + ' · ' + t('Riferimento: {0}', claim.id.slice(0, 8)));
    const table = add('table');
    table.style.width = '100%';
    table.style.borderCollapse = 'collapse';
    const row = (cells, tag = 'td') => {
      const tr = add('tr', undefined, table);
      cells.forEach((text, index) => {
        const cell = add(tag, text, tr);
        cell.style.borderBottom = '1px solid #ccc';
        cell.style.padding = '.3rem';
        if (index >= 3) cell.style.textAlign = 'right';
      });
    };
    row([t('Data'), t('Codice'), t('Prestazione'), t('Importo'), t('Stima assicurazione')], 'th');
    for (const line of claim.lines) row([formatDate(line.date), line.code ?? '', line.label, formatCents(line.feeCents), formatCents(line.estimateCents)]);
    row(['', '', t('Totale'), formatCents(claim.feeCents), formatCents(claim.estimateCents)], 'th');
    add('p', t('Documento dimostrativo con dati fittizi.'));
    view.print();
  }

  function renderClaims() {
    const hasCoverage = claimCoverage.options.length > 0;
    claimForm.hidden = !hasCoverage || !claimData.charges;
    claimsEmpty.hidden = !claimForm.hidden;
    claimsEmpty.textContent = hasCoverage ? t('Il tuo ruolo non consente di leggere gli addebiti.') : t('Registra una copertura per creare una pratica.');
    if (!claimForm.hidden) renderCharges();
    claimList.replaceChildren(...claimData.claims.map(claimRow));
    // Pratica aperta da un report: evidenziata e messa a fuoco appena l'elenco è pronto.
    const target = pendingClaim && claimList.querySelector(`[data-claim="${pendingClaim}"]`);
    if (target) {
      pendingClaim = null;
      target.classList.add('insurance-claim-focus');
      requestAnimationFrame(() => {
        target.scrollIntoView({ block: 'center' });
        target.focus();
      });
    }
  }

  function acceptClaims(data) {
    claimData = data;
    renderClaims();
  }

  async function loadClaims(token) {
    const data = await request(endpoint() + '/claims');
    if (token === generation) acceptClaims(data);
  }

  const worklistRows = $('#insurance-worklist-rows');
  const worklistFilters = $('#insurance-worklist-filters');
  const worklistLink = $('#insurance-worklist-link');
  const remittance = $('#insurance-remittance');
  const worklistFeedback = $('#insurance-worklist-feedback');
  const savedFilters = new URLSearchParams(location.search);
  const filterNames = { status: 'insuranceStatus', followup: 'insuranceFollowup', minAgeDays: 'insuranceMinAgeDays' };
  for (const key of ['status', 'followup']) {
    const control = worklistFilters.elements[key];
    if ([...control.options].some(option => option.value === savedFilters.get(filterNames[key]))) {
      control.value = savedFilters.get(filterNames[key]);
    }
  }
  const age = savedFilters.get(filterNames.minAgeDays);
  if (/^\d{1,5}$/.test(age ?? '') && Number(age) <= 36_500) worklistFilters.elements.minAgeDays.value = age;
  remittance.elements.date.value = studioToday();
  let worklistGeneration = 0;

  async function loadWorklist({ preserveAmounts = false } = {}) {
    if (!worklistFilters.checkValidity()) return;
    const token = ++worklistGeneration;
    const filters = new URLSearchParams(new FormData(worklistFilters));
    const link = new URL('/', location.origin);
    for (const [name, value] of filters) link.searchParams.set(filterNames[name], value);
    worklistLink.href = link.pathname + link.search;
    const values = preserveAmounts ? new Map([...worklistRows.querySelectorAll('input[data-claim]')]
      .map(input => [input.dataset.claim + ':' + input.dataset.version, input.value])) : new Map();
    try {
      const { claims } = await request('/api/insurance/claims?' + filters);
      if (token !== worklistGeneration) return;
      worklistRows.replaceChildren(...claims.map(claim => {
        const row = element('tr');
        const name = element('button', claim.firstName + ' ' + claim.lastName, 'link-button');
        name.type = 'button';
        name.addEventListener('click', () => onPatient?.(claim.patientId));
        const first = element('td');
        first.append(name);
        const paid = element('td');
        if (claim.status === 'sent') {
          const input = element('input');
          input.inputMode = 'decimal';
          input.maxLength = 12;
          input.placeholder = '0,00';
          input.dataset.claim = claim.id;
          input.dataset.patient = claim.patientId;
          input.dataset.version = String(claim.version);
          input.value = values.get(claim.id + ':' + claim.version) ?? '';
          input.setAttribute('aria-label', t('Importo ricevuto per {0}', claim.firstName + ' ' + claim.lastName));
          paid.append(input);
        }
        row.append(first, element('td', claim.insurer + (claim.ordinal === 2 ? ' · ' + t('secondaria') : '')),
          element('td', t(statusLabels[claim.status])), element('td', formatDate(claim.serviceDate)),
          element('td', String(claim.ageDays)), element('td', formatCents(claim.estimateCents)),
          element('td', claim.followupDueDate ? formatDate(claim.followupDueDate) : '—'), paid);
        return row;
      }));
      $('#insurance-worklist-empty').hidden = claims.length > 0;
      worklistRows.closest('.table-wrap').hidden = claims.length === 0;
      remittance.hidden = !claims.some(claim => claim.status === 'sent');
    } catch (error) {
      if (token === worklistGeneration) notify(worklistFeedback, error.message, true);
    }
  }

  worklistFilters.addEventListener('submit', event => {
    event.preventDefault();
    notify(worklistFeedback);
    loadWorklist();
  });
  remittance.addEventListener('submit', async event => {
    event.preventDefault();
    const payments = [];
    for (const input of worklistRows.querySelectorAll('input[data-claim]')) {
      if (!input.value.trim()) continue;
      const paidCents = /^0+(?:[,.]0{1,2})?$/.test(input.value.trim()) ? 0 : twoDecimals(input.value);
      if (paidCents === null) {
        notify(worklistFeedback, t('Inserisci un importo valido, ad esempio 25,50.'), true);
        input.focus();
        return;
      }
      payments.push({ claimId: input.dataset.claim, patientId: input.dataset.patient, version: Number(input.dataset.version),
        paidCents, date: remittance.elements.date.value });
    }
    if (!payments.length) {
      notify(worklistFeedback, t('Indica almeno un importo ricevuto.'), true);
      return;
    }
    try {
      const { paid, totalCents } = await request('/api/insurance/remittance', { method: 'POST', body: { payments } });
      notify(worklistFeedback, t('Pagamenti registrati: {0} · {1}', paid, formatCents(totalCents)));
      await loadWorklist();
      if (selected) await select(selected, { force: true });
    } catch (error) {
      notify(worklistFeedback, error.message, true);
    }
  });
  loadWorklist();

  async function select(patient, { force = false } = {}) {
    if (patient?.id === selected?.id) {
      if (!force || !patient || busy) return;
      if (!workspace.hidden) {
        const token = ++generation;
        setBusy(true);
        try {
          const data = await request(endpoint() + '?include=edit');
          if (token === generation) render(data);
          await loadClaims(token);
        } catch (error) {
          if (token === generation) notify(estimateFeedback, error.message, true);
        } finally {
          if (token === generation) setBusy(false);
        }
        return;
      }
    }
    const token = ++generation;
    selected = patient;
    workspace.hidden = true;
    retry.hidden = true;
    state.hidden = false;
    state.textContent = patient ? t('Caricamento delle coperture…') : t('Seleziona un paziente per consultare le coperture.');
    patientName.textContent = patient ? patient.firstName + ' ' + patient.lastName : '';
    coverages.replaceChildren();
    claimData = { claims: [], charges: [] };
    claimList.replaceChildren();
    claimCoverage.replaceChildren();
    estimateCoverage.replaceChildren();
    estimatePlan.replaceChildren();
    resetCoverage();
    estimateDate.value = studioToday();
    clearEstimate();
    notify(coverageFeedback);
    setBusy(false);
    if (!patient) return;
    try {
      const data = await request(endpoint() + '?include=edit');
      if (token !== generation) return;
      render(data);
      await loadClaims(token);
      if (token !== generation) return;
      state.hidden = true;
      workspace.hidden = false;
    } catch (error) {
      if (token !== generation) return;
      state.textContent = error.message;
      retry.hidden = false;
    }
  }

  async function submit(suffix, body, feedback, accept, method = 'POST') {
    const token = generation;
    setBusy(true);
    notify(feedback);
    try {
      const data = await request(endpoint() + suffix, { method, body });
      if (token === generation) accept(data);
    } catch (error) {
      if (token === generation) notify(feedback, error.message, true);
    } finally {
      if (token === generation) setBusy(false);
    }
  }

  retry.addEventListener('click', () => select(selected, { force: true }));
  sharedPlan.addEventListener('change', () => applySharedPlan({ updateFields: true }));
  cancelEdit.addEventListener('click', () => { resetCoverage(); notify(coverageFeedback); });
  coverageForm.addEventListener('submit', event => {
    event.preventDefault();
    if (busy || !selected) return;
    const coverageBps = twoDecimals(rate.value);
    const capEntered = cap.value.trim() !== '';
    const limitCents = capEntered ? twoDecimals(cap.value) : null;
    if (coverageBps === null || coverageBps > 10_000) {
      notify(coverageFeedback, t('Inserisci una percentuale da 0 a 100 con al massimo due decimali.'), true);
      rate.focus();
      return;
    }
    if (capEntered && limitCents === null) {
      notify(coverageFeedback, t('Inserisci un massimale in EUR con al massimo due decimali.'), true);
      cap.focus();
      return;
    }
    const deductibleInput = optionalCents(deductible);
    const annualInput = optionalCents(annualMax);
    if (deductibleInput.error || annualInput.error) {
      notify(coverageFeedback, t('Inserisci franchigia e massimale annuo in EUR con al massimo due decimali.'), true);
      (deductibleInput.error ? deductible : annualMax).focus();
      return;
    }
    const codeRules = readRules();
    if (!codeRules) {
      notify(coverageFeedback, t('Inserisci una percentuale da 0 a 100 con al massimo due decimali.'), true);
      return;
    }
    const body = {
      insurer: insurer.value.trim(), policy: policy.value.trim(), coverageBps, limitCents,
      validFrom: validityStart.value, validTo: validityEnd.value || null,
      ordinal: Number(ordinal.value), deductibleCents: deductibleInput.value ?? 0, annualMaxCents: annualInput.value, codeRules,
      sharedPlanId: sharedPlan.value || null,
    };
    if (body.validTo && body.validTo < body.validFrom) {
      notify(coverageFeedback, t('La fine della validità deve coincidere o seguire la data di inizio.'), true);
      validityEnd.focus();
      return;
    }
    const coverage = editing;
    if (coverage) body.version = coverage.version;
    const suffix = (coverage ? '/' + encodeURIComponent(coverage.id) : '') + '?include=edit';
    submit(suffix, body, coverageFeedback, data => {
      resetCoverage();
      render(data);
      clearEstimate();
      notify(coverageFeedback, t(coverage ? 'Copertura aggiornata.' : 'Copertura registrata.'));
      loadClaims(generation).catch(error => notify(claimFeedback, error.message, true));
    }, coverage ? 'PATCH' : 'POST');
  });
  estimateForm.addEventListener('change', clearEstimate);
  const restrictionText = {
    birthDate: 'Data di nascita necessaria per verificare la copertura di {0}.',
    age: '{0} fuori dai limiti di età.',
    frequency: '{0}: copertura per {1} prestazioni su {2} per il limite annuo.',
  };
  estimateForm.addEventListener('submit', event => {
    event.preventDefault();
    if (busy || !selected) return;
    clearEstimate();
    const coordinated = estimateCoverage.value === 'coordinated';
    const body = { planId: estimatePlan.value, date: estimateDate.value, ...(!coordinated && { coverageId: estimateCoverage.value }) };
    submit(coordinated ? '/coordinated-estimate' : '/estimate', body, estimateFeedback, data => {
      $('#insurance-total').textContent = formatCents(data.totalCents);
      $('#insurance-share').textContent = formatCents(data.insuranceCents);
      $('#insurance-patient-share').textContent = formatCents(data.patientCents);
      const restrictionRows = restrictions => (restrictions ?? []).map(({ code, reason, coveredQuantity, quantity }) =>
        element('li', t(restrictionText[reason], code, coveredQuantity, quantity)));
      const details = (data.coverages ?? []).flatMap(item => [element('li', [
        item.insurer + ' (' + t(item.ordinal === 2 ? 'Secondaria' : 'Primaria') + ')',
        formatCents(item.insuranceCents),
        item.deductibleCents > 0 && t('franchigia {0}', formatCents(item.deductibleCents)),
        item.annualRemainingCents !== null && t('massimale annuo residuo {0}', formatCents(item.annualRemainingCents)),
      ].filter(Boolean).join(' · ')), ...restrictionRows(item.restrictions)]);
      breakdown.replaceChildren(...details, ...restrictionRows(data.restrictions));
      breakdown.hidden = breakdown.childElementCount === 0;
      result.hidden = false;
    });
  });

  addRule.addEventListener('click', () => {
    if (procedures.length === 0) return;
    const row = ruleRow();
    ruleList.append(row);
    row.querySelector('input').focus();
  });
  claimCoverage.addEventListener('change', renderCharges);
  claimForm.addEventListener('submit', event => {
    event.preventDefault();
    if (busy || !selected) return;
    const entryIds = [...claimCharges.querySelectorAll('input:checked')].map(box => box.value);
    if (entryIds.length === 0) {
      notify(claimFeedback, t('Seleziona almeno un addebito.'), true);
      return;
    }
    submit('/claims', { coverageId: claimCoverage.value, entryIds }, claimFeedback, data => {
      acceptClaims(data);
      notify(claimFeedback, t('Pratica creata.'));
      loadWorklist({ preserveAmounts: true });
    });
  });

  mountInsurancePlans({
    request, container: $('#insurance-configuration'), formatCents, twoDecimals,
    onChange({ carriers, plans }) {
      carrierList = carriers;
      sharedPlans = plans;
      $('#insurance-carriers').replaceChildren(...carriers.map(carrier => new Option(carrier.name)));
      showPlanOptions();
      applySharedPlan({ updateFields: true });
    },
  });

  return { select, focusClaim(id) { pendingClaim = /^[0-9a-f-]{36}$/.test(id) ? id : null; } };
}
