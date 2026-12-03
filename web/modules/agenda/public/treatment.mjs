const procedureLabels = { 'DEMO-VISITA': 'Visita', 'DEMO-IGIENE': 'Igiene', 'DEMO-RESTAURO': 'Restauro' };
const priorityLabels = { low: 'Bassa', normal: 'Normale', high: 'Alta' };
const currency = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const dates = new Intl.DateTimeFormat('it-IT', { dateStyle: 'medium', timeZone: 'UTC' });
const limit = 30;

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function notify(element, message = '', error = false) {
  element.textContent = message;
  element.classList.toggle('error', error);
  element.hidden = !message;
}

function toCents(value) {
  const trimmed = value.trim();
  if (!/^\d{1,7}(?:[.,]\d{1,2})?$/.test(trimmed)) return null;
  const [whole, fraction = ''] = trimmed.split(/[.,]/);
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return cents > 0 && cents <= 100_000_000 ? cents : null;
}

function buildTeeth() {
  const options = [new Option('Nessun dente', '')];
  for (let quadrant = 1; quadrant <= 8; quadrant++) {
    for (let number = 1; number <= (quadrant <= 4 ? 8 : 5); number++) {
      const tooth = String(quadrant * 10 + number);
      options.push(new Option(tooth, tooth));
    }
  }
  return options;
}

export function mountTreatment({ request, container }) {
  container.classList.add('treatment-panel');
  container.setAttribute('aria-labelledby', 'treatment-title');
  container.innerHTML = `
    <header class="schedule-head">
      <div>
        <h2 id="treatment-title">Piani di cura</h2>
        <p id="treatment-subject" class="muted"></p>
      </div>
      <button id="treatment-new" class="primary" type="button" disabled>Nuovo piano</button>
    </header>
    <p id="treatment-state" class="treatment-state" role="status">Seleziona un paziente per consultare i piani.</p>
    <p id="treatment-feedback" class="feedback" role="status" hidden></p>
    <button id="treatment-retry" type="button" hidden>Riprova</button>
    <div id="treatment-workspace" class="treatment-workspace" hidden>
      <form id="treatment-form" class="treatment-editor" hidden>
        <fieldset id="treatment-fields">
          <legend>Nuova proposta</legend>
          <label for="treatment-name">Titolo del piano</label>
          <input id="treatment-name" required maxlength="120">
          <div id="treatment-draft-lines"></div>
          <div class="treatment-editor-actions">
            <button id="treatment-add" type="button">Aggiungi voce</button>
            <span>Totale proposto <output id="treatment-draft-total"></output></span>
          </div>
          <p id="treatment-form-feedback" class="feedback" role="status" hidden></p>
          <div class="treatment-editor-actions">
            <button class="primary" type="submit">Salva proposta</button>
            <button id="treatment-abandon" type="button">Scarta bozza</button>
          </div>
        </fieldset>
      </form>
      <p id="treatment-empty">Nessun piano registrato.</p>
      <div id="treatment-plans"></div>
    </div>
    <dialog id="treatment-confirm" aria-labelledby="treatment-confirm-title">
      <h2 id="treatment-confirm-title">Accetta piano di cura</h2>
      <p id="treatment-confirm-context" class="muted"></p>
      <div class="dialog-actions">
        <button id="treatment-cancel-accept" type="button">Chiudi</button>
        <button id="treatment-accept" class="primary" type="button">Conferma accettazione</button>
      </div>
    </dialog>
    <template id="treatment-line-template">
      <fieldset class="treatment-line">
        <legend></legend>
        <div class="treatment-line-fields">
          <label>Prestazione<select name="code" required></select></label>
          <label>Dente FDI<select name="tooth"></select></label>
          <label>Priorità<select name="priority" required></select></label>
          <label>Quantità<input name="quantity" type="number" min="1" max="1000" step="1" required value="1"></label>
          <label>Prezzo unitario (EUR)<input name="price" type="text" inputmode="decimal" required maxlength="10"></label>
        </div>
        <button type="button" data-remove>Rimuovi voce</button>
      </fieldset>
    </template>`;

  const $ = (selector) => container.querySelector(selector);
  const subject = $('#treatment-subject');
  const state = $('#treatment-state');
  const feedback = $('#treatment-feedback');
  const newPlan = $('#treatment-new');
  const retry = $('#treatment-retry');
  const workspace = $('#treatment-workspace');
  const editor = $('#treatment-form');
  const editorFields = $('#treatment-fields');
  const formFeedback = $('#treatment-form-feedback');
  const title = $('#treatment-name');
  const draft = $('#treatment-draft-lines');
  const add = $('#treatment-add');
  const total = $('#treatment-draft-total');
  const allPlans = $('#treatment-plans');
  const empty = $('#treatment-empty');
  const confirm = $('#treatment-confirm');
  const acceptButton = $('#treatment-accept');
  const cancelAcceptance = $('#treatment-cancel-accept');
  let current = null;
  let generation = 0;
  let busy = false;
  let pendingPlan = null;
  let visiblePlans = [];

  function endpoint() {
    return '/api/patients/' + encodeURIComponent(current.id) + '/treatment';
  }

  function setBusy(value) {
    busy = value;
    editorFields.disabled = busy;
    newPlan.disabled = busy || workspace.hidden;
    acceptButton.disabled = busy;
    cancelAcceptance.disabled = busy;
    allPlans.querySelectorAll('button').forEach(button => { button.disabled = busy; });
  }

  function render(plans) {
    visiblePlans = plans;
    allPlans.replaceChildren();
    empty.hidden = plans.length > 0;
    for (const plan of plans) {
      const card = node('article', undefined, 'treatment-plan');
      const header = node('header', undefined, 'treatment-plan-head');
      const accepted = plan.status === 'accepted';
      const identity = node('div');
      identity.append(node('h3', plan.title), node('p', 'Proposta del ' + dates.format(new Date(plan.createdAt)), 'muted'));
      const status = node('p', accepted ? 'Accettato' : 'Proposto', 'treatment-plan-status');
      status.dataset.accepted = String(accepted);
      header.append(identity, status);
      const lines = node('ul', undefined, 'treatment-plan-lines');
      for (const line of plan.lines) {
        const item = node('li');
        const detail = node('div');
        detail.append(
          node('strong', procedureLabels[line.code] ?? line.code),
          node('span', [
            line.tooth ? 'Dente ' + line.tooth : '',
            'Priorità ' + priorityLabels[line.priority].toLowerCase(),
            line.quantity + ' × ' + currency.format(line.unitCents / 100),
          ].filter(Boolean).join(' · '), 'muted'),
        );
        item.append(detail, node('strong', currency.format(line.totalCents / 100), 'treatment-amount'));
        lines.append(item);
      }
      const footer = node('footer', undefined, 'treatment-plan-foot');
      footer.append(node('p', 'Totale ' + currency.format(plan.totalCents / 100), 'treatment-amount'));
      if (accepted) {
        footer.append(node('p', 'Accettato il ' + dates.format(new Date(plan.acceptedAt)), 'muted'));
      } else {
        const accept = node('button', 'Accetta piano');
        accept.type = 'button';
        accept.setAttribute('aria-label', 'Accetta piano ' + plan.title);
        accept.addEventListener('click', () => {
          pendingPlan = plan;
          $('#treatment-confirm-context').textContent = plan.title + ' · ' + currency.format(plan.totalCents / 100);
          confirm.showModal();
          cancelAcceptance.focus();
        });
        footer.append(accept);
      }
      card.append(header, lines, footer);
      allPlans.append(card);
    }
    setBusy(busy);
  }

  function collect() {
    return [...draft.children].map(element => ({
      code: element.querySelector('[name="code"]').value,
      tooth: element.querySelector('[name="tooth"]').value,
      priority: element.querySelector('[name="priority"]').value,
      quantity: element.querySelector('[name="quantity"]').valueAsNumber,
      unitCents: toCents(element.querySelector('[name="price"]').value),
    }));
  }

  function updateDraft() {
    const lines = [...draft.children];
    lines.forEach((element, index) => {
      element.querySelector('legend').textContent = 'Voce ' + (index + 1);
      const remove = element.querySelector('[data-remove]');
      remove.disabled = lines.length === 1;
      remove.setAttribute('aria-label', 'Rimuovi voce ' + (index + 1));
    });
    add.disabled = lines.length >= limit;
    const values = collect();
    total.textContent = values.every(line => line.unitCents && Number.isSafeInteger(line.quantity)
      && line.quantity >= 1 && line.quantity <= 1000)
      ? currency.format(values.reduce((balance, line) => balance + line.unitCents * line.quantity, 0) / 100)
      : '—';
  }

  function addLine({ focus = false } = {}) {
    if (draft.children.length >= limit) return;
    const line = $('#treatment-line-template').content.firstElementChild.cloneNode(true);
    const code = line.querySelector('[name="code"]');
    code.append(...Object.entries(procedureLabels).map(([value, name]) => new Option(name, value)));
    line.querySelector('[name="tooth"]').append(...buildTeeth());
    const priority = line.querySelector('[name="priority"]');
    priority.append(...Object.entries(priorityLabels).map(([value, name]) => new Option(name, value)));
    priority.value = 'normal';
    line.querySelector('[data-remove]').addEventListener('click', () => {
      line.remove();
      updateDraft();
      add.focus();
    });
    draft.append(line);
    updateDraft();
    if (focus) code.focus();
  }

  function clearDraft() {
    editor.reset();
    draft.replaceChildren();
    editor.hidden = true;
    notify(formFeedback);
  }

  async function refresh() {
    const token = generation;
    const { plans } = await request(endpoint());
    if (token === generation) render(plans);
  }

  async function select(patient, { force = false } = {}) {
    if (!force && patient?.id === current?.id) return;
    const token = ++generation;
    current = patient;
    pendingPlan = null;
    if (confirm.open) confirm.close();
    $('#treatment-confirm-context').textContent = '';
    workspace.hidden = true;
    visiblePlans = [];
    allPlans.replaceChildren();
    subject.textContent = patient ? patient.firstName + ' ' + patient.lastName : '';
    retry.hidden = true;
    notify(feedback);
    clearDraft();
    setBusy(false);
    state.hidden = false;
    state.textContent = patient ? 'Caricamento dei piani…' : 'Seleziona un paziente per consultare i piani.';
    if (!patient) return;
    try {
      await refresh();
      if (token !== generation) return;
      workspace.hidden = false;
      state.hidden = true;
      setBusy(false);
    } catch (error) {
      if (token !== generation) return;
      state.textContent = error.message;
      retry.hidden = false;
    }
  }

  newPlan.addEventListener('click', () => {
    if (!editor.hidden) {
      title.focus();
      return;
    }
    editor.hidden = false;
    addLine();
    title.focus();
  });
  retry.addEventListener('click', () => select(current, { force: true }));
  add.addEventListener('click', () => addLine({ focus: true }));
  editor.addEventListener('input', updateDraft);
  $('#treatment-abandon').addEventListener('click', () => {
    clearDraft();
    newPlan.focus();
  });
  editor.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const token = generation;
    const body = { title: title.value, lines: collect() };
    const invalid = body.lines.findIndex(line => line.unitCents === null);
    if (invalid >= 0) {
      notify(formFeedback, 'Inserisci un prezzo da 0,01 a 1.000.000,00 EUR nella voce ' + (invalid + 1) + '.', true);
      draft.children[invalid].querySelector('[name="price"]').focus();
      return;
    }
    setBusy(true);
    notify(formFeedback);
    try {
      const { plan } = await request(endpoint(), { method: 'POST', body });
      if (token !== generation) return;
      clearDraft();
      notify(feedback, 'Proposta salvata.');
      render([plan, ...visiblePlans]);
      setBusy(false);
      newPlan.focus();
    } catch (error) {
      if (token === generation) notify(editor.hidden ? feedback : formFeedback, error.message, true);
    } finally {
      if (token === generation) setBusy(false);
    }
  });

  cancelAcceptance.addEventListener('click', () => confirm.close());
  confirm.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  acceptButton.addEventListener('click', async () => {
    if (busy || !pendingPlan) return;
    const token = generation;
    const { id: planId, version } = pendingPlan;
    setBusy(true);
    notify(feedback);
    try {
      const { plans } = await request(endpoint(), { method: 'PATCH', body: { planId, version } });
      if (token !== generation) return;
      confirm.close();
      render(plans);
      notify(feedback, 'Piano accettato.');
    } catch (error) {
      if (token !== generation) return;
      confirm.close();
      notify(feedback, error.message, true);
      if (error.status === 409) {
        try {
          await refresh();
        } catch {
          if (token === generation) notify(feedback, 'Aggiornamento dei piani non disponibile. Riprova riaprendo la scheda.', true);
        }
      }
    } finally {
      if (token === generation) {
        setBusy(false);
        newPlan.focus();
      }
    }
  });

  return { select };
}
