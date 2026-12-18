import { locale, t, translateMarkup } from './i18n.mjs';
import { can } from './access.mjs';
import { priceInputValue } from './account.mjs';
import { fieldsLine } from './patient-fields.mjs';

const procedureLabels = { 'DEMO-VISITA': t('Visita'), 'DEMO-IGIENE': t('Igiene'), 'DEMO-RESTAURO': t('Restauro') };
const priorityLabels = { low: t('Bassa'), normal: t('Normale'), high: 'Alta' };
const acceptanceLabels = { in_person: 'Di persona', phone: 'Per telefono', written: 'Conferma scritta' };
const currency = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const limit = 30;
const templatesPath = '/api/treatment/templates';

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
      <details id="treatment-templates">
        <summary>Modelli di piano</summary>
        <button id="treatment-template-new" type="button">Nuovo modello di piano</button>
        <ul id="treatment-template-list"></ul>
      </details>
      <form id="treatment-form" class="treatment-editor" hidden>
        <fieldset id="treatment-fields">
          <legend id="treatment-editor-title">Nuova proposta</legend>
          <p id="treatment-fee-schedule" class="muted" hidden></p>
          <label for="treatment-name">Titolo del piano</label>
          <input id="treatment-name" required maxlength="120">
          <div id="treatment-draft-lines"></div>
          <div class="treatment-editor-actions">
            <button id="treatment-add" type="button">Aggiungi voce</button>
            <span id="treatment-totals">Totale proposto <output id="treatment-draft-total"></output></span>
          </div>
          <p id="treatment-form-feedback" class="feedback" role="status" hidden></p>
          <div class="treatment-editor-actions">
            <button id="treatment-save" class="primary" type="submit">Salva proposta</button>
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
      <label for="treatment-channel">Modalità di accettazione</label>
      <select id="treatment-channel" required></select>
      <details id="treatment-signature-details">
        <summary>Aggiungi firma dimostrativa</summary>
        <label for="treatment-signer">Nome del firmatario</label>
        <input id="treatment-signer" maxlength="120">
        <canvas id="treatment-signature-pad" class="treatment-signature" width="520" height="160" aria-label="Riquadro per la firma"></canvas>
        <button id="treatment-signature-clear" type="button">Cancella firma</button>
      </details>
      <p id="treatment-confirm-feedback" class="feedback" role="status" hidden></p>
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
          <label>Superfici<input name="surfaces" maxlength="5" pattern="[MODBLVPmodblvp]{0,5}" autocomplete="off" title="M, O, D, B, L, V, P"></label>
          <label>Priorità<select name="priority" required></select></label>
          <label>Fase<select name="phase"><option value="">—</option></select></label>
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
  const editorTitle = $('#treatment-editor-title');
  const editorSave = $('#treatment-save');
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
  const channel = $('#treatment-channel');
  channel.append(...Object.entries(acceptanceLabels).map(([value, label]) => new Option(t(label), value)));
  const signatureDetails = $('#treatment-signature-details');
  const signer = $('#treatment-signer');
  const signaturePad = $('#treatment-signature-pad');
  const confirmFeedback = $('#treatment-confirm-feedback');
  const templateList = $('#treatment-template-list');
  const newTemplate = $('#treatment-template-new');
  let strokes = [];
  let pointCount = 0;
  let activeStroke = null;
  let drawingPointer = null;
  let current = null;
  let generation = 0;
  let busy = false;
  let pendingPlan = null;
  let editingPlan = null;
  let alternativeSource = null;
  let templateEditor = null;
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
    newTemplate.disabled = newPlan.disabled;
    acceptButton.disabled = busy;
    cancelAcceptance.disabled = busy;
    channel.disabled = busy;
    signer.disabled = busy;
    $('#treatment-signature-clear').disabled = busy;
    allPlans.querySelectorAll('button').forEach(button => { button.disabled = busy; });
    templateList.querySelectorAll('button').forEach(button => { button.disabled = busy; });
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
      const source = plans.find(item => item.id === plan.alternativeFor);
      if (source) identity.append(node('p', t('Alternativa a {0}', source.title), 'muted'));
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
            line.tooth ? t('Dente') + ' ' + line.tooth + (line.surfaces ? ' ' + line.surfaces : '') : '',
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
        footer.append(node('p', plan.declinedBy
          ? t('Rifiutato il {0} (registrato da {1}): {2}', dates.format(new Date(plan.declinedAt)), plan.declinedBy, plan.declineReason)
          : t('Rifiutato il {0}: {1}', dates.format(new Date(plan.declinedAt)), plan.declineReason), 'muted'));
      } else if (accepted) {
        footer.append(node('p', t('Accettato il ') + dates.format(new Date(plan.acceptedAt)), 'muted'));
        if (plan.acceptanceChannel && plan.acceptedBy) {
          footer.append(node('p', t('Accettazione registrata da {0} · {1}', plan.acceptedBy,
            t(acceptanceLabels[plan.acceptanceChannel])), 'muted'));
        } else if (plan.acceptedBy) {
          footer.append(node('p', t('Accettazione registrata da {0}', plan.acceptedBy), 'muted'));
        }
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
        const edit = node('button', t('Modifica proposta'));
        edit.type = 'button';
        edit.addEventListener('click', () => openProposal(plan, { revise: true }));
        footer.append(edit);
        const accept = node('button', t('Accetta piano'));
        accept.type = 'button';
        accept.hidden = !can('treatment:accept');
        accept.setAttribute('aria-label', t('Accetta piano ') + plan.title);
        accept.addEventListener('click', () => {
          pendingPlan = plan;
          channel.value = 'in_person';
          signatureDetails.hidden = false;
          signatureDetails.open = false;
          signer.value = '';
          clearSignature();
          notify(confirmFeedback);
          $('#treatment-confirm-context').textContent = plan.title + ' · ' + currency.format(plan.totalCents / 100);
          confirm.showModal();
          cancelAcceptance.focus();
        });
        const selectedOption = plans.find(item => item.status === 'accepted'
          && (item.alternativeFor ?? item.id) === (plan.alternativeFor ?? plan.id));
        if (selectedOption) footer.append(node('p', t('Opzione accettata: {0}', selectedOption.title), 'muted'));
        else footer.append(accept);
        const decline = node('button', t('Rifiuta'));
        decline.hidden = !can('treatment:accept');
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
      copy.addEventListener('click', () => openProposal(plan));
      footer.append(copy);
      if (!plan.alternativeFor && plan.status === 'proposed') {
        const alternative = node('button', t('Crea alternativa'));
        alternative.type = 'button';
        alternative.addEventListener('click', () => openProposal(plan, { alternative: true }));
        footer.append(alternative);
      }
      card.append(header, lines, footer);
      if (!plan.alternativeFor) {
        const alternatives = plans.filter(item => item.alternativeFor === plan.id);
        if (alternatives.length) card.append(compareOptions([plan, ...alternatives]));
      }
      if (plan.version > (accepted || declined ? 2 : 1)) card.append(revisionHistory(plan));
      if (plan.hasSignature) card.append(viewSignature(plan));
      allPlans.append(card);
    }
    setBusy(busy);
  }

  function compareOptions(plans) {
    const details = node('details');
    const list = node('ul');
    for (const plan of plans) {
      const option = node('li');
      option.append(node('strong', plan.title + ' · ' + currency.format(plan.totalCents / 100)));
      const procedures = plan.lines.map(line => {
        const label = line.label ? t(line.label) : line.code;
        const location = line.tooth ? ' · ' + t('Dente') + ' ' + line.tooth + (line.surfaces ? ' ' + line.surfaces : '') : '';
        return line.quantity + ' × ' + label + location;
      });
      option.append(node('p', procedures.join(' / '), 'muted'));
      list.append(option);
    }
    details.append(node('summary', t('Confronta le opzioni del piano')), list);
    return details;
  }

  function drawSignature(canvas, paths) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#162d26';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const stroke of paths) {
      ctx.beginPath();
      stroke.forEach(([x, y], position) => {
        const coordinates = [x * canvas.width / 1000, y * canvas.height / 1000];
        if (position === 0) ctx.moveTo(...coordinates);
        else ctx.lineTo(...coordinates);
      });
      ctx.stroke();
    }
  }

  function clearSignature() {
    strokes = [];
    activeStroke = null;
    drawingPointer = null;
    pointCount = 0;
    drawSignature(signaturePad, strokes);
  }

  function recordPoint(event) {
    if (!activeStroke || event.pointerId !== drawingPointer || busy || pointCount >= 1600) return;
    const rect = signaturePad.getBoundingClientRect();
    const normalized = value => Math.round(Math.max(0, Math.min(1, value)) * 1000);
    const point = [normalized((event.clientX - rect.x) / rect.width), normalized((event.clientY - rect.y) / rect.height)];
    const previous = activeStroke.at(-1);
    if (previous && point[0] === previous[0] && point[1] === previous[1]) return;
    activeStroke.push(point);
    pointCount++;
    drawSignature(signaturePad, strokes);
  }

  function viewSignature(plan) {
    const details = node('details');
    const feedback = node('p', '', 'muted');
    const report = node('div');
    details.append(node('summary', t('Firma del piano')), feedback, report);
    let loading = false;
    details.addEventListener('toggle', async () => {
      if (!details.open || loading || report.childElementCount) return;
      loading = true;
      notify(feedback, t('Caricamento firma…'));
      try {
        const { signature } = await request(endpoint() + '?signature=' + encodeURIComponent(plan.id));
        if (!details.isConnected) return;
        const canvas = node('canvas', undefined, 'treatment-signature');
        canvas.width = signaturePad.width;
        canvas.height = signaturePad.height;
        canvas.setAttribute('aria-label', t('Firma del piano'));
        drawSignature(canvas, signature.strokes);
        report.append(node('p', signature.signer), canvas,
          node('p', t('Impronta SHA-256 del preventivo, revisione {0}', signature.quotedRevision), 'muted'),
          node('code', signature.quoteHash));
        notify(feedback);
      } catch (error) {
        notify(feedback, error.message, true);
      } finally {
        loading = false;
      }
    });
    return details;
  }

  function revisionHistory(plan) {
    const details = node('details');
    const status = node('p', '', 'muted');
    status.setAttribute('role', 'status');
    details.append(node('summary', t('Storico revisioni')), status);
    let loading = false;
    let loaded = false;
    details.addEventListener('toggle', async () => {
      if (!details.open || loading || loaded) return;
      loading = true;
      status.textContent = t('Caricamento delle revisioni…');
      try {
        const { revisions } = await request(endpoint() + '?history=' + encodeURIComponent(plan.id));
        if (!details.isConnected) return;
        const entries = node('ol');
        for (const revision of revisions) {
          const entry = node('li');
          entry.append(node('strong', t('Revisione {0} · {1}', revision.revision, revision.title)));
          entry.append(node('p', t('Sostituita il {0} da {1}', dates.format(new Date(revision.savedAt)), revision.savedBy), 'muted'));
          const list = node('ul');
          for (const line of revision.lines) {
            const fields = [line.label ? t(line.label) : line.code, line.tooth ? t('Dente') + ' ' + line.tooth + (line.surfaces ? ' ' + line.surfaces : '') : '',
              line.phase ? t('Fase {0}', line.phase) : '', t('Priorità ') + priorityLabels[line.priority].toLowerCase(),
              line.quantity + ' × ' + currency.format(line.unitCents / 100)];
            list.append(node('li', fields.filter(Boolean).join(' · ')));
          }
          entry.append(list, node('p', t('Totale ') + currency.format(revision.totalCents / 100)));
          entries.append(entry);
        }
        details.append(entries);
        status.hidden = true;
        loaded = true;
      } catch (error) {
        status.textContent = error.message;
      } finally {
        loading = false;
      }
    });
    return details;
  }

  function collect() {
    return [...draft.children].map(element => ({
      code: element.querySelector('[name="code"]').value,
      tooth: element.querySelector('[name="tooth"]').value,
      ...(element.querySelector('[name="surfaces"]').value.trim() && { surfaces: element.querySelector('[name="surfaces"]').value.trim().toUpperCase() }),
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
    price.disabled = templateEditor !== null;
    price.closest('label').hidden = price.disabled;
    const applyCatalogPrice = () => {
      const item = catalog.get(code.value);
      price.value = item && item.priceCents <= 100_000_000 ? priceInputValue(item.priceCents) : '';
      updateDraft();
    };
    code.addEventListener('change', applyCatalogPrice);
    line.querySelector('[name="tooth"]').append(...buildTeeth());
    const phase = line.querySelector('[name="phase"]');
    for (let value = 1; value <= 9; value++) phase.append(new Option(value, value));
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
      line.querySelector('[name="surfaces"]').value = values.surfaces ?? '';
      priority.value = values.priority;
      phase.value = values.phase ? String(values.phase) : '';
      line.querySelector('[name="quantity"]').value = values.quantity;
      if (code.value && values.unitCents === undefined) applyCatalogPrice();
      else price.value = code.value ? priceInputValue(values.unitCents) : '';
    }
    if (focus) code.focus();
  }

  function openProposal(plan, { revise = false, alternative = false, template = false } = {}) {
    if (busy) return;
    if (!editor.hidden) {
      notify(formFeedback, t('Completa o chiudi la proposta aperta.'), true);
      title.focus();
      return;
    }
    editor.hidden = false;
    templateEditor = template ? plan : null;
    editingPlan = revise ? plan : null;
    alternativeSource = alternative ? plan : null;
    if (template) {
      editorTitle.textContent = plan.id ? t('Modifica modello di piano') : t('Nuovo modello di piano');
      editorSave.textContent = t('Salva modello di piano');
      $('#treatment-totals').hidden = true;
    } else {
      editorTitle.textContent = alternative ? t('Crea alternativa') : revise ? t('Modifica proposta') : t('Nuova proposta');
    }
    title.value = plan.title;
    for (const values of plan.lines) addLine({ values });
    if (plan.lines.length === 0) addLine();
    updateDraft();
    if (plan.lines.some(line => !catalog.has(line.code))) {
      notify(formFeedback, t('Sostituisci le prestazioni che non sono più nel listino.'), true);
    }
    title.focus();
  }

  function clearDraft() {
    editingPlan = null;
    alternativeSource = null;
    templateEditor = null;
    editorTitle.textContent = t('Nuova proposta');
    editorSave.textContent = t('Salva proposta');
    $('#treatment-totals').hidden = false;
    editor.reset();
    draft.replaceChildren();
    editor.hidden = true;
    notify(formFeedback);
  }

  async function refresh() {
    const token = generation;
    const { plans, catalog: procedures, bookablePlanIds = [], feeSchedule, patientFields } = await request(endpoint() + '?include=catalog');
    if (token === generation) {
      catalog = new Map(procedures.map(item => [item.code, item]));
      bookablePlans = new Set(bookablePlanIds);
      render(plans);
      $('#treatment-fee-schedule').hidden = !feeSchedule;
      $('#treatment-fee-schedule').textContent = feeSchedule ? t('Listino applicato: {0}', t(feeSchedule.name))
        + (feeSchedule.discountPlan ? ' · ' + t('Piano sconto: {0}', feeSchedule.discountPlan.name) : '') : '';
      const note = $('#treatment-fee-schedule');
      let fieldsNote = document.querySelector('#treatment-patient-fields');
      if (!fieldsNote) {
        fieldsNote = document.createElement('p');
        fieldsNote.id = 'treatment-patient-fields';
        fieldsNote.className = 'muted';
        note.after(fieldsNote);
      }
      fieldsNote.textContent = fieldsLine(patientFields);
      fieldsNote.hidden = !fieldsNote.textContent;
    }
  }

  function renderTemplates(templates) {
    templateList.replaceChildren(...templates.map(template => {
      const item = node('li');
      item.append(node('strong', template.title), ' ');
      if (!template.archived) {
        const use = node('button', t('Usa modello'));
        const edit = node('button', t('Modifica'));
        use.type = edit.type = 'button';
        use.addEventListener('click', () => openProposal(template));
        edit.addEventListener('click', () => openProposal(template, { template: true }));
        item.append(use, ' ', edit, ' ');
      }
      const archive = node('button', template.archived ? t('Riattiva') : t('Archivia'));
      archive.type = 'button';
      archive.addEventListener('click', () => changeTemplate(template, { archived: !template.archived }, feedback));
      item.append(archive);
      return item;
    }));
  }

  async function changeTemplate(template, body, message) {
    if (busy) return;
    const token = generation;
    setBusy(true);
    try {
      const { templates } = template.id
        ? await request(templatesPath + '/' + encodeURIComponent(template.id), { method: 'PATCH',
          body: { ...body, version: template.version } })
        : await request(templatesPath, { method: 'POST', body });
      if (token !== generation) return;
      if (message === formFeedback) clearDraft();
      renderTemplates(templates);
      notify(feedback, t('Modello di piano aggiornato.'));
      setBusy(false);
      newTemplate.focus();
    } catch (error) {
      if (token === generation) notify(message, error.message, true);
    } finally {
      if (token === generation) setBusy(false);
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
    templateList.replaceChildren();
    subject.textContent = patient ? patient.firstName + ' ' + patient.lastName : '';
    retry.hidden = true;
    notify(feedback);
    clearDraft();
    setBusy(false);
    state.hidden = false;
    state.textContent = patient ? t('Caricamento dei piani…') : t('Seleziona un paziente per consultare i piani.');
    if (!patient) return;
    try {
      const [, { templates }] = await Promise.all([refresh(), request(templatesPath)]);
      if (token !== generation) return;
      renderTemplates(templates);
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
  newTemplate.addEventListener('click', () => openProposal({ title: '', lines: [] }, { template: true }));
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
    if (templateEditor) {
      await changeTemplate(templateEditor, body, formFeedback);
      return;
    }
    if (alternativeSource) body.alternativeFor = alternativeSource.id;
    const source = editingPlan;
    const invalid = body.lines.findIndex(line => line.unitCents === null);
    if (invalid >= 0) {
      notify(formFeedback, t('Inserisci un prezzo da 0,01 a 1.000.000,00 EUR nella voce ') + (invalid + 1) + '.', true);
      draft.children[invalid].querySelector('[name="price"]').focus();
      return;
    }
    setBusy(true);
    notify(formFeedback);
    try {
      const { plan, plans, bookablePlanIds } = source
        ? await request(endpoint() + '?include=booking', { method: 'PATCH',
          body: { ...body, action: 'revise', planId: source.id, version: source.version } })
        : await request(endpoint(), { method: 'POST', body });
      if (token !== generation) return;
      clearDraft();
      notify(feedback, source ? t('Revisione salvata.') : t('Proposta salvata.'));
      if (bookablePlanIds) bookablePlans = new Set(bookablePlanIds);
      render(plans ?? [plan, ...visiblePlans]);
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
          line.label ? t(line.label) : line.code, line.tooth ? t('Dente') + ' ' + line.tooth + (line.surfaces ? ' ' + line.surfaces : '') : '',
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
  $('#treatment-signature-clear').addEventListener('click', clearSignature);
  channel.addEventListener('change', () => { signatureDetails.hidden = channel.value !== 'in_person'; });
  signaturePad.addEventListener('pointerdown', event => {
    if (busy || !event.isPrimary || event.button !== 0 || strokes.length >= 32 || pointCount >= 1600) return;
    drawingPointer = event.pointerId;
    signaturePad.setPointerCapture(event.pointerId);
    activeStroke = [];
    strokes.push(activeStroke);
    recordPoint(event);
  });
  signaturePad.addEventListener('pointermove', recordPoint);
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    signaturePad.addEventListener(type, event => {
      if (event.pointerId === drawingPointer) {
        activeStroke = null;
        drawingPointer = null;
      }
    });
  }
  confirm.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  acceptButton.addEventListener('click', async () => {
    if (busy || !pendingPlan) return;
    const token = generation;
    const { id: planId, version } = pendingPlan;
    const body = { planId, version, channel: channel.value };
    if (channel.value === 'in_person' && signatureDetails.open && (strokes.length || signer.value.trim())) {
      body.signature = { signer: signer.value, strokes };
    }
    setBusy(true);
    notify(feedback);
    notify(confirmFeedback);
    try {
      const { plans, bookablePlanIds = [] } = await request(endpoint() + '?include=booking', {
        method: 'PATCH', body,
      });
      if (token !== generation) return;
      confirm.close();
      bookablePlans = new Set(bookablePlanIds);
      render(plans);
      notify(feedback, t('Piano accettato.'));
    } catch (error) {
      if (token !== generation) return;
      if (error.status === 400 && body.signature) {
        notify(confirmFeedback, error.message, true);
        return;
      }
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
        if (!confirm.open) newPlan.focus();
      }
    }
  });

  return { select };
}
