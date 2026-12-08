import { locale, t, translateMarkup } from './i18n.mjs';
import { priceInputValue } from './account.mjs';

const procedureLabels = { 'DEMO-VISITA': t('Visita'), 'DEMO-IGIENE': t('Igiene'), 'DEMO-RESTAURO': t('Restauro') };
const priorityLabels = { low: t('Bassa'), normal: t('Normale'), high: 'Alta' };
const currency = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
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
  const options = [new Option(t('Nessun dente'), '')];
  for (let quadrant = 1; quadrant <= 8; quadrant++) {
    for (let number = 1; number <= (quadrant <= 4 ? 8 : 5); number++) {
      const tooth = String(quadrant * 10 + number);
      options.push(new Option(tooth, tooth));
    }
  }
  return options;
}

export function mountTreatment({ request, container, onBook }) {
  container.classList.add('treatment-panel');
  container.setAttribute('aria-labelledby', 'treatment-title');
  container.innerHTML = translateMarkup(`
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
          <label>Fase<select name="phase"><option value="">—</option><option>1</option><option>2</option><option>3</option><option>4</option><option>5</option></select></label>
          <label>Quantità<input name="quantity" type="number" min="1" max="1000" step="1" required value="1"></label>
          <label>Prezzo unitario (EUR)<input name="price" type="text" inputmode="decimal" required maxlength="10"></label>
        </div>
        <button type="button" data-remove>Rimuovi voce</button>
      </fieldset>
    </template>`);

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
  let catalog = new Map();
  let bookablePlans = new Set();

  function endpoint() {
    return '/api/patients/' + encodeURIComponent(current.id) + '/treatment';
  }

  function setBusy(value) {
    busy = value;
    editorFields.disabled = busy;
    newPlan.disabled = busy || workspace.hidden || catalog.size === 0;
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
      const declined = plan.status === 'declined';
      const identity = node('div');
      identity.append(node('h3', plan.title), node('p', t('Proposta del ') + dates.format(new Date(plan.createdAt)), 'muted'));
      const status = node('p', accepted ? t('Accettato') : declined ? t('Rifiutato') : t('Proposto'), 'treatment-plan-status');
      status.dataset.accepted = String(accepted);
      if (declined) status.dataset.declined = 'true';
      header.append(identity, status);
      const lines = node('ul', undefined, 'treatment-plan-lines');
      for (const line of plan.lines) {
        const item = node('li');
        const detail = node('div');
        detail.append(
          node('strong', line.label ? t(line.label) : procedureLabels[line.code] ?? line.code),
          node('span', [
            line.phase ? t('Fase {0}', line.phase) : '',
            line.completed ? t('Eseguita') : '',
            line.tooth ? 'Dente ' + line.tooth : '',
            t('Priorità ') + priorityLabels[line.priority].toLowerCase(),
            line.quantity + ' × ' + currency.format(line.unitCents / 100),
          ].filter(Boolean).join(' · '), 'muted'),
        );
        if (line.completed) item.classList.add('treatment-line-done');
        item.append(detail, node('strong', currency.format(line.totalCents / 100), 'treatment-amount'));
        lines.append(item);
      }
      const footer = node('footer', undefined, 'treatment-plan-foot');
      footer.append(node('p', t('Totale ') + currency.format(plan.totalCents / 100), 'treatment-amount'));
      if (plan.completedCents) {
        const done = plan.lines.filter(line => line.completed).length;
        const progress = node('p', t('Eseguite {0} di {1} voci · {2}', done, plan.lines.length, currency.format(plan.completedCents / 100)), 'muted');
        footer.append(progress);
      }
      if (declined) {
        footer.append(node('p', t('Rifiutato il {0}: {1}', dates.format(new Date(plan.declinedAt)), plan.declineReason), 'muted'));
      } else if (accepted) {
        footer.append(node('p', t('Accettato il ') + dates.format(new Date(plan.acceptedAt)), 'muted'));
        if (onBook && bookablePlans.has(plan.id)) {
          const book = node('button', t('Prenota appuntamento'));
          book.type = 'button';
          book.setAttribute('aria-label', t('Prenota appuntamento per {0}', plan.title));
          book.addEventListener('click', async () => {
            const token = generation;
            book.disabled = true;
            notify(feedback);
            try {
              await onBook(plan);
            } catch (error) {
              if (token === generation) notify(feedback, error.message, true);
            } finally {
              book.disabled = false;
            }
          });
          footer.append(book);
        }
      } else {
        const accept = node('button', t('Accetta piano'));
        accept.type = 'button';
        accept.setAttribute('aria-label', t('Accetta piano ') + plan.title);
        accept.addEventListener('click', () => {
          pendingPlan = plan;
          $('#treatment-confirm-context').textContent = plan.title + ' · ' + currency.format(plan.totalCents / 100);
          confirm.showModal();
          cancelAcceptance.focus();
        });
        footer.append(accept);
        const decline = node('button', t('Rifiuta'));
        decline.type = 'button';
        decline.setAttribute('aria-label', t('Rifiuta piano ') + plan.title);
        decline.addEventListener('click', () => {
          const reason = node('input');
          reason.maxLength = 300;
          reason.placeholder = t('Motivo del rifiuto');
          reason.setAttribute('aria-label', t('Motivo del rifiuto'));
          const confirmDecline = node('button', t('Conferma rifiuto'));
          confirmDecline.type = 'button';
          confirmDecline.addEventListener('click', () => declinePlan(plan, reason));
          decline.replaceWith(reason, confirmDecline);
          reason.focus();
        });
        footer.append(decline);
      }
      const print = node('button', t('Stampa preventivo'));
      print.type = 'button';
      print.addEventListener('click', () => printQuote(plan));
      footer.append(print);
      const copy = node('button', t('Copia come proposta'));
      copy.type = 'button';
      copy.addEventListener('click', () => copyProposal(plan));
      footer.append(copy);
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
      ...(element.querySelector('[name="phase"]').value && { phase: Number(element.querySelector('[name="phase"]').value) }),
      quantity: element.querySelector('[name="quantity"]').valueAsNumber,
      unitCents: toCents(element.querySelector('[name="price"]').value),
    }));
  }

  function updateDraft() {
    const lines = [...draft.children];
    lines.forEach((element, index) => {
      element.querySelector('legend').textContent = t('Voce ') + (index + 1);
      const remove = element.querySelector('[data-remove]');
      remove.disabled = lines.length === 1;
      remove.setAttribute('aria-label', t('Rimuovi voce ') + (index + 1));
    });
    add.disabled = lines.length >= limit;
    const values = collect();
    total.textContent = values.every(line => line.unitCents && Number.isSafeInteger(line.quantity)
      && line.quantity >= 1 && line.quantity <= 1000)
      ? currency.format(values.reduce((balance, line) => balance + line.unitCents * line.quantity, 0) / 100)
      : '—';
  }

  function addLine({ focus = false, values } = {}) {
    if (draft.children.length >= limit) return;
    const line = $('#treatment-line-template').content.firstElementChild.cloneNode(true);
    const code = line.querySelector('[name="code"]');
    code.append(...[...catalog.values()].map(item => new Option(t(item.label), item.code)));
    const price = line.querySelector('[name="price"]');
    const applyCatalogPrice = () => {
      const item = catalog.get(code.value);
      price.value = item && item.priceCents <= 100_000_000 ? priceInputValue(item.priceCents) : '';
      updateDraft();
    };
    code.addEventListener('change', applyCatalogPrice);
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
    applyCatalogPrice();
    if (values) {
      code.value = catalog.has(values.code) ? values.code : '';
      line.querySelector('[name="tooth"]').value = values.tooth;
      priority.value = values.priority;
      line.querySelector('[name="phase"]').value = values.phase ? String(values.phase) : '';
      line.querySelector('[name="quantity"]').value = values.quantity;
      price.value = code.value ? priceInputValue(values.unitCents) : '';
    }
    if (focus) code.focus();
  }

  function copyProposal(plan) {
    if (busy) return;
    if (!editor.hidden) {
      notify(formFeedback, t('Completa o chiudi la proposta aperta prima di copiarne un’altra.'), true);
      title.focus();
      return;
    }
    editor.hidden = false;
    title.value = plan.title;
    for (const values of plan.lines) addLine({ values });
    updateDraft();
    if (plan.lines.some(line => !catalog.has(line.code))) {
      notify(formFeedback, t('Sostituisci le prestazioni che non sono più nel listino.'), true);
    }
    title.focus();
  }

  function clearDraft() {
    editor.reset();
    draft.replaceChildren();
    editor.hidden = true;
    notify(formFeedback);
  }

  async function refresh() {
    const token = generation;
    const { plans, catalog: procedures, bookablePlanIds = [] } = await request(endpoint() + '?include=catalog');
    if (token === generation) {
      catalog = new Map(procedures.map(item => [item.code, item]));
      bookablePlans = new Set(bookablePlanIds);
      render(plans);
    }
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
    state.textContent = patient ? t('Caricamento dei piani…') : t('Seleziona un paziente per consultare i piani.');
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
      notify(formFeedback, t('Inserisci un prezzo da 0,01 a 1.000.000,00 EUR nella voce ') + (invalid + 1) + '.', true);
      draft.children[invalid].querySelector('[name="price"]').focus();
      return;
    }
    setBusy(true);
    notify(formFeedback);
    try {
      const { plan } = await request(endpoint(), { method: 'POST', body });
      if (token !== generation) return;
      clearDraft();
      notify(feedback, t('Proposta salvata.'));
      render([plan, ...visiblePlans]);
      setBusy(false);
      newPlan.focus();
    } catch (error) {
      if (token === generation) notify(editor.hidden ? feedback : formFeedback, error.message, true);
    } finally {
      if (token === generation) setBusy(false);
    }
  });

  async function declinePlan(plan, reason) {
    if (busy) return;
    if (!reason.value.trim()) {
      reason.focus();
      notify(feedback, t('Indica il motivo del rifiuto, massimo 300 caratteri.'), true);
      return;
    }
    const token = generation;
    setBusy(true);
    try {
      const { plans } = await request(endpoint(), { method: 'PATCH', body: { action: 'decline', planId: plan.id, version: plan.version, reason: reason.value } });
      if (token !== generation) return;
      render(plans);
      notify(feedback, t('Piano rifiutato.'));
    } catch (error) {
      if (token === generation) notify(feedback, error.message, true);
    } finally {
      if (token === generation) setBusy(false);
    }
  }

  // Preventivo stampabile, raggruppato per fase con subtotali e spazio per la firma.
  function printQuote(plan) {
    const view = window.open('', '_blank', 'width=780,height=720');
    if (!view) return;
    const doc = view.document;
    doc.title = t('Preventivo');
    doc.body.style.fontFamily = 'system-ui, sans-serif';
    doc.body.style.margin = '2rem';
    const add = (tag, text, parent = doc.body) => {
      const element = doc.createElement(tag);
      if (text !== undefined) element.textContent = text;
      parent.append(element);
      return element;
    };
    add('h1', t('Preventivo') + ' · ' + plan.title);
    add('p', subject.textContent);
    add('p', t('Proposta del ') + dates.format(new Date(plan.createdAt)));
    const phases = new Map();
    for (const line of plan.lines) {
      const key = line.phase ?? 0;
      if (!phases.has(key)) phases.set(key, []);
      phases.get(key).push(line);
    }
    for (const [phase, lines] of [...phases].sort((a, b) => (a[0] || 99) - (b[0] || 99))) {
      if (phases.size > 1 || phase) add('h2', phase ? t('Fase {0}', phase) : t('Senza fase'));
      const table = add('table');
      table.style.width = '100%';
      table.style.borderCollapse = 'collapse';
      for (const line of lines) {
        const row = add('tr', undefined, table);
        for (const [index, text] of [
          line.label ? t(line.label) : line.code, line.tooth ? t('Dente') + ' ' + line.tooth : '',
          line.quantity + ' × ' + currency.format(line.unitCents / 100), currency.format(line.totalCents / 100),
        ].entries()) {
          const cell = add('td', text, row);
          cell.style.padding = '.3rem';
          cell.style.borderBottom = '1px solid #ccc';
          if (index >= 2) cell.style.textAlign = 'right';
        }
      }
      if (phases.size > 1) add('p', t('Subtotale') + ' ' + currency.format(lines.reduce((sum, line) => sum + line.totalCents, 0) / 100)).style.textAlign = 'right';
    }
    add('h2', t('Totale ') + currency.format(plan.totalCents / 100)).style.textAlign = 'right';
    add('p', t('Firma del paziente per accettazione') + ': ______________________________   ' + t('Data') + ': ____________');
    add('p', t('Documento dimostrativo con dati fittizi.'));
    view.print();
  }

  cancelAcceptance.addEventListener('click', () => confirm.close());
  confirm.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  acceptButton.addEventListener('click', async () => {
    if (busy || !pendingPlan) return;
    const token = generation;
    const { id: planId, version } = pendingPlan;
    setBusy(true);
    notify(feedback);
    try {
      const { plans, bookablePlanIds = [] } = await request(endpoint() + '?include=booking', {
        method: 'PATCH', body: { planId, version },
      });
      if (token !== generation) return;
      confirm.close();
      bookablePlans = new Set(bookablePlanIds);
      render(plans);
      notify(feedback, t('Piano accettato.'));
    } catch (error) {
      if (token !== generation) return;
      confirm.close();
      notify(feedback, error.message, true);
      if (error.status === 409) {
        try {
          await refresh();
        } catch {
          if (token === generation) notify(feedback, t('Aggiornamento dei piani non disponibile. Riprova riaprendo la scheda.'), true);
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
