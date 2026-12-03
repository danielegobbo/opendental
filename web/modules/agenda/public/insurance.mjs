const euro = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const percent = new Intl.NumberFormat('it-IT', { style: 'percent', maximumFractionDigits: 2 });
const day = new Intl.DateTimeFormat('it-IT', { dateStyle: 'medium', timeZone: 'UTC' });
const todayUtc = () => new Date().toISOString().slice(0, 10);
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

export function mountInsurance({ request, container }) {
  container.classList.add('insurance-panel');
  container.setAttribute('aria-labelledby', 'insurance-title');
  container.innerHTML = `
    <header class="schedule-head">
      <div>
        <h2 id="insurance-title">Assicurazioni</h2>
        <p id="insurance-patient" class="muted"></p>
      </div>
    </header>
    <p id="insurance-state" class="insurance-state" role="status">Seleziona un paziente per consultare le coperture.</p>
    <button id="insurance-retry" type="button" hidden>Riprova</button>
    <div id="insurance-workspace" class="insurance-workspace" hidden>
      <section class="insurance-card" aria-labelledby="insurance-coverages-title">
        <h3 id="insurance-coverages-title">Coperture del paziente</h3>
        <p class="muted">Registra soltanto coperture fittizie.</p>
        <form id="insurance-coverage-form">
          <fieldset class="insurance-fields">
            <label for="insurance-provider">Assicuratore
              <input id="insurance-provider" maxlength="100" required>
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
              <label for="insurance-start">Valida dal
                <input id="insurance-start" type="date" min="2000-01-01" max="2099-12-31" required>
              </label>
              <label for="insurance-end">Valida fino al
                <input id="insurance-end" type="date" min="2000-01-01" max="2099-12-31">
              </label>
            </div>
            <button type="submit" class="primary">Registra copertura</button>
          </fieldset>
        </form>
        <p id="insurance-coverage-feedback" class="feedback" role="status" hidden></p>
        <p id="insurance-empty" class="muted insurance-empty">Nessuna copertura registrata.</p>
        <ul id="insurance-coverages" class="insurance-coverages" role="list" hidden></ul>
      </section>
      <section class="insurance-card" aria-labelledby="insurance-estimate-title">
        <h3 id="insurance-estimate-title">Stima della copertura</h3>
        <p class="muted">Simulazione con dati fittizi. La stima applica percentuale e massimale al totale del piano di cura.</p>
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
        </div>
      </section>
    </div>`;

  const $ = (selector) => container.querySelector(selector);
  const patientName = $('#insurance-patient');
  const state = $('#insurance-state');
  const retry = $('#insurance-retry');
  const workspace = $('#insurance-workspace');
  const coverageForm = $('#insurance-coverage-form');
  const insurer = $('#insurance-provider');
  const policy = $('#insurance-policy');
  const rate = $('#insurance-rate');
  const cap = $('#insurance-limit');
  const validityStart = $('#insurance-start');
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

  function endpoint() {
    return '/api/patients/' + encodeURIComponent(selected.id) + '/insurance';
  }

  function setBusy(value) {
    busy = value;
    coverageForm.querySelector('fieldset').disabled = value;
    estimateForm.querySelector('fieldset').disabled = value;
  }

  function resetCoverage() {
    coverageForm.reset();
    validityStart.value = todayUtc();
  }

  function clearEstimate() {
    result.hidden = true;
    for (const cell of result.querySelectorAll('dd')) cell.textContent = '';
    notify(estimateFeedback);
  }

  function render({ coverages: available, plans }) {
    const rows = available.map(coverage => {
      const row = element('li');
      const heading = element('strong', coverage.insurer);
      const details = [
        coverage.policy && 'Polizza ' + coverage.policy,
        percent.format(coverage.coverageBps / 10_000),
        coverage.limitCents === null ? 'Senza massimale' : 'Massimale ' + formatCents(coverage.limitCents),
      ].filter(Boolean).join(' · ');
      const validity = 'Dal ' + formatDate(coverage.validFrom) + (coverage.validTo ? ' al ' + formatDate(coverage.validTo) : '');
      row.append(heading, element('p', details, 'muted'), element('p', validity, 'muted'));
      return row;
    });
    coverages.replaceChildren(...rows);
    coverages.hidden = rows.length === 0;
    coverageEmpty.hidden = rows.length > 0;
    const previousCoverage = estimateCoverage.value;
    const previousPlan = estimatePlan.value;
    estimateCoverage.replaceChildren(...available.map(coverage => new Option(
      [coverage.insurer, coverage.policy, percent.format(coverage.coverageBps / 10_000)].filter(Boolean).join(' · '),
      coverage.id,
    )));
    estimatePlan.replaceChildren(...plans.map(plan => new Option(
      plan.title + ' · ' + formatCents(plan.totalCents) + (plan.status === 'accepted' ? ' · Accettato' : ' · Proposto'),
      plan.id,
    )));
    if (available.some(coverage => coverage.id === previousCoverage)) estimateCoverage.value = previousCoverage;
    if (plans.some(plan => plan.id === previousPlan)) estimatePlan.value = previousPlan;
    estimateForm.hidden = available.length === 0 || plans.length === 0;
    estimateEmpty.hidden = !estimateForm.hidden;
    if (estimateForm.hidden) {
      estimateEmpty.textContent = available.length === 0
        ? 'Registra una copertura per calcolare la stima.'
        : 'Aggiungi un piano di cura per calcolare la stima.';
    }
  }

  async function select(patient, { force = false } = {}) {
    if (patient?.id === selected?.id) {
      if (!force || !patient || busy) return;
      if (!workspace.hidden) {
        const token = ++generation;
        setBusy(true);
        try {
          const data = await request(endpoint());
          if (token === generation) render(data);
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
    state.textContent = patient ? 'Caricamento delle coperture…' : 'Seleziona un paziente per consultare le coperture.';
    patientName.textContent = patient ? patient.firstName + ' ' + patient.lastName : '';
    coverages.replaceChildren();
    estimateCoverage.replaceChildren();
    estimatePlan.replaceChildren();
    resetCoverage();
    estimateDate.value = todayUtc();
    clearEstimate();
    notify(coverageFeedback);
    setBusy(false);
    if (!patient) return;
    try {
      const data = await request(endpoint());
      if (token !== generation) return;
      render(data);
      state.hidden = true;
      workspace.hidden = false;
    } catch (error) {
      if (token !== generation) return;
      state.textContent = error.message;
      retry.hidden = false;
    }
  }

  async function submit(suffix, body, feedback, accept) {
    const token = generation;
    setBusy(true);
    notify(feedback);
    try {
      const data = await request(endpoint() + suffix, { method: 'POST', body });
      if (token === generation) accept(data);
    } catch (error) {
      if (token === generation) notify(feedback, error.message, true);
    } finally {
      if (token === generation) setBusy(false);
    }
  }

  retry.addEventListener('click', () => select(selected, { force: true }));
  coverageForm.addEventListener('submit', event => {
    event.preventDefault();
    if (busy || !selected) return;
    const coverageBps = twoDecimals(rate.value);
    const capEntered = cap.value.trim() !== '';
    const limitCents = capEntered ? twoDecimals(cap.value) : null;
    if (coverageBps === null || coverageBps > 10_000) {
      notify(coverageFeedback, 'Inserisci una percentuale da 0 a 100 con al massimo due decimali.', true);
      rate.focus();
      return;
    }
    if (capEntered && limitCents === null) {
      notify(coverageFeedback, 'Inserisci un massimale in EUR con al massimo due decimali.', true);
      cap.focus();
      return;
    }
    const body = {
      insurer: insurer.value.trim(), policy: policy.value.trim(), coverageBps, limitCents,
      validFrom: validityStart.value, validTo: validityEnd.value || null,
    };
    if (body.validTo && body.validTo < body.validFrom) {
      notify(coverageFeedback, 'La fine della validità deve coincidere o seguire la data di inizio.', true);
      validityEnd.focus();
      return;
    }
    submit('', body, coverageFeedback, data => {
      resetCoverage();
      render(data);
      notify(coverageFeedback, 'Copertura registrata.');
    });
  });
  estimateForm.addEventListener('change', clearEstimate);
  estimateForm.addEventListener('submit', event => {
    event.preventDefault();
    if (busy || !selected) return;
    clearEstimate();
    const body = { coverageId: estimateCoverage.value, planId: estimatePlan.value, date: estimateDate.value };
    submit('/estimate', body, estimateFeedback, data => {
      $('#insurance-total').textContent = formatCents(data.totalCents);
      $('#insurance-share').textContent = formatCents(data.insuranceCents);
      $('#insurance-patient-share').textContent = formatCents(data.patientCents);
      result.hidden = false;
    });
  });

  return { select };
}
