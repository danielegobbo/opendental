import { today as studioToday, zonedFormat } from './studio-zone.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { priceInputValue } from './account.mjs';
import { mountInsurancePlans } from './insurance-plans.mjs';
import { claimNumber, eventLabels, mountWorklist, renderClaim, statusLabels } from './insurance-worklist.mjs';
import { printWindow } from './list-tools.mjs';
import { errorLabel, formatTime, stateLabel, submissionSummary, submissionWarnings } from './submissions.mjs';

const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 });
const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const formatMoment = value => zonedFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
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
        <p id="insurance-eligibility-feedback" class="feedback" role="status" hidden></p>
        <details id="insurance-eligibility" class="insurance-followups">
          <summary>Verifiche della copertura</summary>
          <p class="muted">Esito della verifica presso l’intermediario per le compagnie con identificativo elettronico. Viene inviato solo il minimo: identificativo della compagnia, polizza, nome e data di nascita dell’assicurato.</p>
          <p id="insurance-eligibility-empty" class="muted">Nessuna verifica registrata.</p>
          <ul id="insurance-eligibility-list" class="insurance-followup-history"></ul>
        </details>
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
    <details id="insurance-submissions" class="insurance-card insurance-followups">
      <summary>Invii elettronici delle pratiche</summary>
      <p id="insurance-submissions-state" class="muted"></p>
      <div id="insurance-submissions-warnings"></div>
      <div class="insurance-remittance">
        <label>Stato
          <select id="insurance-submissions-filter">
            <option value="open">Da seguire</option><option value="">Tutti</option><option value="accepted">Accettate</option>
            <option value="rejected">Respinte</option><option value="cancelled">Annullati</option>
          </select>
        </label>
        <button type="button" id="insurance-submissions-run">Verifica ora</button>
      </div>
      <p id="insurance-submissions-feedback" class="feedback" role="status" hidden></p>
      <ul id="insurance-submissions-list" class="insurance-followup-history"></ul>
    </details>
    <div id="insurance-lists"></div>`);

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

  function render(data) {
    lastCoverages = data;
    const { coverages: available, plans, procedures: catalog = procedures } = data;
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
      const verify = element('button', t('Verifica copertura'));
      verify.type = 'button';
      verify.setAttribute('aria-label', t('Verifica copertura {0}', coverage.insurer));
      verify.addEventListener('click', () => checkEligibility(coverage));
      row.append(' ', verify);
      const [last] = eligibilityChecks.filter(check => check.coverageId === coverage.id);
      if (last) row.append(element('p', eligibilityText(last), 'muted'));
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
  // Invio elettronico della pratica: stato, nuovo tentativo, annullamento o motivo per cui non è disponibile.
  function electronicActions(claim, row, button) {
    const electronic = claim.electronic ?? {};
    const submission = electronic.submission;
    if (submission) {
      row.append(element('p', t('Invio elettronico: {0}', submissionSummary(submission, 'claim')), 'muted insurance-electronic'));
      const path = '/claims/' + encodeURIComponent(claim.id) + '/submission';
      const change = (action, message) => submit(path, { action, submissionId: submission.id, version: submission.version }, claimFeedback, data => {
        acceptClaims({ ...claimData, claims: data.claims });
        notify(claimFeedback, message);
        refreshSubmissions();
      });
      if (submission.state === 'submitted' && submission.lastError) button('Riprendi verifica', () => change('check', t('Verifica eseguita: controlla lo stato dell’invio.')));
      if (submission.state === 'failed') button('Ritenta invio', () => change('retry', t('Invio rimesso in coda.')));
      if (['pending', 'failed'].includes(submission.state)) button('Annulla invio elettronico', () => change('cancel', t('Invio elettronico annullato.')));
    }
    const active = submission && ['pending', 'sending', 'submitted', 'failed', 'accepted'].includes(submission.state);
    if (claim.status !== 'draft' || active) return;
    if (electronic.blocked || !electronic.payerId) {
      row.append(element('p', t('Invio elettronico non disponibile: {0}', t(electronic.blocked ?? 'Intermediario delle pratiche non configurato.')), 'muted'));
      return;
    }
    button('Invia elettronicamente', () => submit('/claims/' + encodeURIComponent(claim.id) + '/submission', { version: claim.version }, claimFeedback, data => {
      acceptClaims({ ...claimData, claims: data.claims });
      notify(claimFeedback, t('Pratica in coda per l’invio elettronico a {0}.', electronic.payerId));
      refreshSubmissions();
    }));
  }

  function claimRow(claim) {
    const row = element('li', undefined, 'insurance-claim');
    row.dataset.claim = claim.id;
    row.tabIndex = -1;
    const head = element('p');
    head.append(element('strong', claim.insurer), ' · ' + t(statusLabels[claim.status]) + ' · ' + formatDate(claim.serviceDate) + ' · ' + t('n. {0}', claimNumber(claim)));
    const amounts = [
      t('Totale {0}', formatCents(claim.feeCents)),
      t('Stima {0}', formatCents(claim.estimateCents)),
      claim.deductibleCents > 0 && t('Franchigia {0}', formatCents(claim.deductibleCents)),
      claim.paidCents !== undefined && t('Pagato {0}', formatCents(claim.paidCents)),
    ].filter(Boolean).join(' · ');
    const lines = element('p', claim.lines.map(line => line.label + ' ' + formatCents(line.feeCents)).join(', '), 'muted');
    row.append(head, element('p', amounts, 'muted'), lines);
    if (claim.waiting) row.append(element('p', t('In attesa delle prestazioni in più visite: {0}', claim.waiting.join(', '))));
    if (claim.missing?.length) row.append(element('p', t('Dati da completare: {0}', claim.missing.map(label => t(label)).join(', ')), 'insurance-missing'));
    const actions = element('div', undefined, 'insurance-claim-actions');
    const button = (text, handler) => {
      const node = element('button', t(text));
      node.type = 'button';
      node.addEventListener('click', handler);
      actions.append(node);
      return node;
    };
    // Con un invio elettronico in corso lo stato cambia solo con l'esito; dopo l'accettazione l'invio non si annulla.
    const electronicState = claim.electronic?.submission?.state;
    const awaiting = ['pending', 'sending', 'submitted', 'failed'].includes(electronicState);
    if (claim.status === 'draft' && !awaiting) {
      if (!claim.waiting) button('Segna come inviata', () => claimAction(claim, 'send'));
      button('Annulla bozza', () => claimAction(claim, 'cancel'));
    }
    electronicActions(claim, row, button);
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
      if (!awaiting && electronicState !== 'accepted') {
        button('Annulla l’invio', () => window.confirm(t('Riportare la pratica in bozza? L’invio resta nello storico.')) && claimAction(claim, 'undo-send'));
      }
      if (awaiting) reason.remove();
      else button('Segna come respinta', () => claimAction(claim, 'deny', reason.value.trim() ? { reason: reason.value.trim() } : {}));
    }
    if (claim.denialReason) row.append(element('p', t('Motivo del rifiuto: {0}', claim.denialReason), 'muted'));
    if (claim.status === 'denied' && !claim.resubmittedAs) button('Ripresenta', () => claimAction(claim, 'resubmit'));
    if (claim.resubmittedAs) row.append(element('p', t('Ripresentata come nuova bozza.'), 'muted'));
    button('Stampa modulo', () => printClaim(claim));
    if (actions.children.length) row.append(actions);
    if (claim.status === 'sent' || claim.followups?.length) row.append(claimFollowups(claim));
    if (claim.history?.length) {
      const history = element('details', undefined, 'insurance-followups');
      const events = element('ul', undefined, 'insurance-followup-history');
      for (const { action, at, actor, note } of claim.history) events.append(element('li', [formatMoment(at), t(eventLabels[action] ?? action), actor, note].filter(Boolean).join(' · ')));
      history.append(element('summary', t('Storico della pratica')), events);
      row.append(history);
    }
    return row;
  }

  function printClaim(claim) {
    const page = printWindow(t('Modulo pratica assicurativa'));
    if (!page) return;
    renderClaim(page, page.add('section'), { ...claim, ...(selected && { firstName: selected.firstName, lastName: selected.lastName }) });
    page.view.print();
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

  // Verifiche della copertura: storico del paziente ed esito dell'ultima verifica accanto a ogni copertura.
  const eligibilityList = $('#insurance-eligibility-list');
  const eligibilityFeedback = $('#insurance-eligibility-feedback');
  const eligibilityLabels = { pending: 'In corso', active: 'Copertura attiva', inactive: 'Copertura non attiva', unknown: 'Esito non determinato',
    error: 'Verifica non riuscita' };
  let eligibilityChecks = [];
  let lastCoverages = null;
  function eligibilityText(check) {
    return [t(eligibilityLabels[check.state]), formatTime(check.completedAt ?? check.requestedAt),
      check.coveredUntil && t('valida fino al {0}', formatDate(check.coveredUntil)),
      check.state === 'error' ? errorLabel(check.message) : check.message].filter(Boolean).join(' · ');
  }
  function renderEligibility() {
    $('#insurance-eligibility-empty').hidden = eligibilityChecks.length > 0;
    eligibilityList.replaceChildren(...eligibilityChecks.map(check => {
      const item = element('li');
      item.append(element('p', check.insurer + (check.policy ? ' · ' + t('Polizza ') + check.policy : '') + ' · ' + t('alla data {0}', formatDate(check.serviceDate))),
        element('p', eligibilityText(check) + ' · ' + check.requestedBy, 'muted'));
      return item;
    }));
  }
  async function loadEligibility(token) {
    try {
      const { checks } = await request(endpoint() + '/eligibility');
      if (token !== generation) return;
      eligibilityChecks = checks;
      renderEligibility();
    } catch {
      // Ruolo senza permesso di lettura o servizio non disponibile: lo storico resta vuoto.
    }
  }
  function checkEligibility(coverage) {
    if (busy) return;
    notify(eligibilityFeedback, t('Verifica della copertura in corso…'));
    submit('/eligibility', { coverageId: coverage.id }, eligibilityFeedback, data => {
      eligibilityChecks = data.checks;
      renderEligibility();
      const [latest] = data.checks;
      notify(eligibilityFeedback, t('{0}: {1}', coverage.insurer, eligibilityText(latest)), latest.state === 'error');
      if (lastCoverages) render(lastCoverages);
    });
  }

  // Coda degli invii elettronici di tutte le pratiche.
  const submissionsPanel = $('#insurance-submissions');
  const submissionsFilter = $('#insurance-submissions-filter');
  const submissionsFeedback = $('#insurance-submissions-feedback');
  async function loadSubmissions(method, body) {
    if (!submissionsPanel.open && !method) return;
    try {
      const data = await request('/api/insurance/submissions?state=' + submissionsFilter.value, method ? { method, body } : undefined);
      $('#insurance-submissions-state').textContent = data.configured
        ? t('Intermediario configurato. Gli invii partono e gli esiti si aggiornano ogni 30 secondi.')
        : t('Intermediario delle pratiche non configurato: imposta OPENDENTAL_CLAIMS_ENDPOINT e OPENDENTAL_CLAIMS_KEY_FILE.');
      $('#insurance-submissions-warnings').replaceChildren(...submissionWarnings(data, {
        onRelease: since => loadSubmissions('PATCH', { action: 'release', since }),
      }));
      $('#insurance-submissions-run').hidden = !data.configured;
      $('#insurance-submissions-list').replaceChildren(...data.submissions.map(row => {
        const item = element('li');
        item.append(element('p', row.firstName + ' ' + row.lastName + ' · ' + stateLabel(row, 'claim')),
          element('p', submissionSummary(row, 'claim'), 'muted'));
        return item;
      }));
      if (!data.submissions.length) $('#insurance-submissions-list').append(element('li', t('Nessun invio in questo stato.'), 'muted'));
      notify(submissionsFeedback, method ? t('Invii ed esiti aggiornati.') : '');
      if (method) {
        if (selected) loadClaims(generation);
        loadWorklist({ preserveAmounts: true });
      }
    } catch (error) {
      notify(submissionsFeedback, error.message, true);
    }
  }
  // Dopo un'azione sulla pratica cambiano anche la versione e lo stato nell'elenco di tutti i pazienti.
  function refreshSubmissions() {
    loadSubmissions();
    loadWorklist({ preserveAmounts: true });
  }
  submissionsPanel.addEventListener('toggle', () => loadSubmissions());
  submissionsFilter.addEventListener('change', () => loadSubmissions());
  $('#insurance-submissions-run').addEventListener('click', () => loadSubmissions('POST'));

  const refreshSelected = () => selected && select(selected, { force: true });
  const worklist = mountWorklist($('#insurance-lists'), { request, onPatient, onChanged: refreshSelected });
  const loadWorklist = worklist.load;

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
    eligibilityChecks = [];
    lastCoverages = null;
    eligibilityList.replaceChildren();
    notify(eligibilityFeedback);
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
      // Le verifiche arrivano insieme alle coperture: un nuovo disegno a pratiche mostrate toglierebbe il focus.
      const [data] = await Promise.all([request(endpoint() + '?include=edit'), loadEligibility(token)]);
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

  return { select, refreshClaims: () => loadWorklist({ preserveAmounts: true }), focusClaim(id) { pendingClaim = /^[0-9a-f-]{36}$/.test(id) ? id : null; } };
}
