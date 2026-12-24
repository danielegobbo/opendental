import { locale, t, translateMarkup } from './i18n.mjs';
import { can } from './access.mjs';
import { priceInputValue } from './account.mjs';
import { fieldsLine } from './patient-fields.mjs';
import { today as studioToday } from './studio-zone.mjs';

const procedureLabels = { 'DEMO-VISITA': t('Visita'), 'DEMO-IGIENE': t('Igiene'), 'DEMO-RESTAURO': t('Restauro') };
const priorityLabels = { low: t('Bassa'), normal: t('Normale'), high: 'Alta' };
const acceptanceLabels = { in_person: 'Di persona', phone: 'Per telefono', written: 'Conferma scritta' };
const preauthStates = { draft: 'Da inviare', sent: 'Inviata', received: 'Risposta ricevuta', denied: 'Rifiutata', cancelled: 'Annullata' };
const labStates = { draft: 'Da inviare', sent: 'Inviato al laboratorio', received: 'Ricevuto', completed: 'Consegnato', cancelled: 'Annullato' };
const currency = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const limit = 30;
const templatesPath = '/api/treatment/templates';
const showKey = 'odw-treatment-show';
const sortKey = 'odw-treatment-sort';
const showDefaults = { fees: true, discounts: true, estimates: true, subtotals: true, totals: true, remaining: true };
const restrictionLabels = {
  age: 'Fuori dai limiti di età della copertura',
  frequency: 'Limite annuo di frequenza raggiunto',
  birthDate: 'Data di nascita necessaria per la copertura',
};

// Ordine delle voci: quello di inserimento o per dente FDI; le voci senza dente restano in fondo.
function orderLines(lines, mode) {
  const indexed = lines.map((line, index) => ({ line, index }));
  if (mode !== 'tooth') return indexed;
  return indexed.sort((a, b) => (Number(a.line.tooth) || 99) - (Number(b.line.tooth) || 99) || a.index - b.index);
}

// Raggruppa le voci per fase (le voci senza fase in fondo) quando il piano ne usa più d'una.
function phaseGroups(entries) {
  const groups = new Map();
  for (const entry of entries) {
    const key = entry.line.phase ?? 0;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  return [...groups].sort((a, b) => (a[0] || 99) - (b[0] || 99));
}

// Sconto in punti base da un testo percentuale (fino a 99,99); vuoto vale 0, null se non valido.
function toBps(value) {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return 0;
  if (!/^\d{1,2}(?:[.,]\d{1,2})?$/.test(trimmed)) return null;
  return Math.round(Number(trimmed.replace(',', '.')) * 100);
}

function bpsText(bps) {
  return bps ? new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(bps / 100) : '';
}

function discounted(feeCents, bps) {
  return Math.max(1, feeCents - Math.round(feeCents * bps / 10000));
}

function readPreference(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : JSON.parse(value);
  } catch {
    return fallback;
  }
}

function savePreference(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* preferenza non salvata */ }
}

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

// Importo in EUR che può valere anche zero (importo autorizzato dalla compagnia).
function toAmount(value) {
  const trimmed = value.trim();
  if (!/^\d{1,7}(?:[.,]\d{1,2})?$/.test(trimmed)) return null;
  const [whole, fraction = ''] = trimmed.split(/[.,]/);
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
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
      <div id="treatment-view" class="treatment-view">
        <label id="treatment-estimate-field" hidden>Stime alla data<input id="treatment-estimate-date" type="date" required></label>
        <label>Ordina le voci<select id="treatment-sort">
          <option value="entered">Ordine di inserimento</option>
          <option value="tooth">Per dente</option>
        </select></label>
        <details id="treatment-show">
          <summary>Mostra</summary>
          <label><input type="checkbox" name="fees"><span>Onorari</span></label>
          <label><input type="checkbox" name="discounts"><span>Sconti</span></label>
          <label data-insurance><input type="checkbox" name="estimates"><span>Stime assicurative</span></label>
          <label><input type="checkbox" name="subtotals"><span>Subtotali per fase</span></label>
          <label><input type="checkbox" name="totals"><span>Totali</span></label>
          <label data-insurance><input type="checkbox" name="remaining"><span>Residuo assicurativo</span></label>
        </details>
      </div>
      <p id="treatment-empty">Nessun piano registrato.</p>
      <section id="treatment-active" class="treatment-active" aria-labelledby="treatment-active-title" hidden>
        <h3 id="treatment-active-title">Piano attivo</h3>
        <p class="muted">Prestazioni ancora da eseguire dei piani accettati e della Cartella.</p>
        <ul id="treatment-active-lines"></ul>
        <p id="treatment-active-total" class="treatment-amount"></p>
      </section>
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
    <dialog id="treatment-line-dialog" aria-labelledby="treatment-line-dialog-title">
      <form id="treatment-line-form" method="dialog">
        <h2 id="treatment-line-dialog-title">Modifica voce</h2>
        <p id="treatment-line-context" class="muted"></p>
        <div id="treatment-line-fields"></div>
        <p id="treatment-line-feedback" class="feedback" role="status" hidden></p>
        <div class="dialog-actions">
          <button id="treatment-line-cancel" type="button">Chiudi</button>
          <button id="treatment-line-save" class="primary" type="submit">Salva voce</button>
        </div>
      </form>
    </dialog>
    <dialog id="treatment-header-dialog" aria-labelledby="treatment-header-title">
      <form id="treatment-header-form" method="dialog">
        <h2 id="treatment-header-title">Intestazione del piano</h2>
        <p id="treatment-header-context" class="muted"></p>
        <label for="treatment-note">Nota del piano</label>
        <textarea id="treatment-note" maxlength="2000" rows="4"></textarea>
        <label for="treatment-presenter">Presentato da</label>
        <select id="treatment-presenter"></select>
        <label for="treatment-presented">Data di presentazione</label>
        <input id="treatment-presented" type="date">
        <p id="treatment-header-feedback" class="feedback" role="status" hidden></p>
        <div class="dialog-actions">
          <button id="treatment-header-cancel" type="button">Chiudi</button>
          <button class="primary" type="submit">Salva intestazione</button>
        </div>
      </form>
    </dialog>
    <dialog id="treatment-consent-dialog" aria-labelledby="treatment-consent-title">
      <form id="treatment-consent-form" method="dialog">
        <h2 id="treatment-consent-title">Consenso dal piano</h2>
        <p id="treatment-consent-context" class="muted"></p>
        <label for="treatment-consent-template">Modello di consenso</label>
        <select id="treatment-consent-template" required></select>
        <label for="treatment-consent-signer">Nome del firmatario</label>
        <input id="treatment-consent-signer" maxlength="120" required>
        <button id="treatment-consent-prepare" type="button">Prepara il testo</button>
        <div id="treatment-consent-signing" hidden>
          <pre id="treatment-consent-text" class="treatment-consent-text"></pre>
          <canvas id="treatment-consent-pad" class="treatment-signature" width="600" height="180" aria-label="Riquadro per la firma"></canvas>
          <button id="treatment-consent-clear" type="button">Cancella firma</button>
        </div>
        <p id="treatment-consent-feedback" class="feedback" role="status" hidden></p>
        <div class="dialog-actions">
          <button id="treatment-consent-cancel" type="button">Chiudi</button>
          <button id="treatment-consent-save" class="primary" type="submit" disabled>Salva consenso firmato</button>
        </div>
      </form>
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
          <label data-line-detail>Sconto (%)<input name="discount" type="text" inputmode="decimal" maxlength="5" autocomplete="off"></label>
          <label data-line-detail>Operatore<select name="providerId"></select></label>
          <label data-line-detail>Prognosi<select name="prognosis"></select></label>
          <label data-line-detail>Diagnosi<select name="diagnosis"></select></label>
          <label data-line-detail>Data della voce<input name="date" type="date"></label>
        </div>
        <button type="button" data-remove>Rimuovi voce</button>
      </fieldset>
    </template>`);

  const $ = (selector) => container.querySelector(selector);
  const subject = $('#treatment-subject');
  const state = $('#treatment-state');
  const feedback = $('#treatment-feedback');
  const newPlan = $('#treatment-new');
  // Il pulsante sta nella colonna delle azioni: se è chiusa, la tastiera riparte dal titolo del modulo.
  const focusNewPlan = () => {
    const target = newPlan.checkVisibility() ? newPlan : $('#treatment-title');
    if (target !== newPlan) target.tabIndex = -1;
    target.focus();
  };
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
  let lineOptions = { providers: [], prognoses: [], diagnoses: [] };
  let editedLine = null;
  let chartPlanned = [];
  let labCases = [];
  let preauths = [];
  let headerPlan = null;
  let consentPlan = null;
  let preparedConsent = null;
  let consentInk = false;
  const headerDialog = $('#treatment-header-dialog');
  const headerFeedback = $('#treatment-header-feedback');
  const consentDialog = $('#treatment-consent-dialog');
  const consentFeedback = $('#treatment-consent-feedback');
  const consentPad = $('#treatment-consent-pad');
  const lineDialog = $('#treatment-line-dialog');
  const lineFields = $('#treatment-line-fields');
  const lineFeedback = $('#treatment-line-feedback');
  const optionName = (list, id) => list.find(item => item.id === id)?.name ?? id;

  // Scelte di operatore, prognosi e diagnosi: solo le voci attive, più quella già assegnata.
  function fillChoices(select, list, value = '') {
    select.replaceChildren(new Option('—', ''),
      ...list.filter(item => item.active || item.id === value).map(item => new Option(t(item.name), item.id)));
    select.value = value;
  }

  function setDetails(element, values = {}) {
    fillChoices(element.querySelector('[name="providerId"]'), lineOptions.providers, values.providerId ?? '');
    fillChoices(element.querySelector('[name="prognosis"]'), lineOptions.prognoses, values.prognosis ?? '');
    fillChoices(element.querySelector('[name="diagnosis"]'), lineOptions.diagnoses, values.diagnosis ?? '');
    element.querySelector('[name="date"]').value = values.date ?? '';
    element.querySelector('[name="discount"]').value = bpsText(values.discountBps ?? 0);
  }

  function readDetails(element) {
    const value = name => element.querySelector(`[name="${name}"]`).value;
    return { providerId: value('providerId') || null, prognosis: value('prognosis') || null, diagnosis: value('diagnosis') || null,
      date: value('date') || null, discountBps: toBps(value('discount')) };
  }

  function detailText(line) {
    return [
      line.providerId ? t('Operatore {0}', optionName(lineOptions.providers, line.providerId)) : '',
      line.prognosis ? t('Prognosi {0}', t(optionName(lineOptions.prognoses, line.prognosis)).toLowerCase()) : '',
      line.diagnosis ? t('Diagnosi {0}', t(optionName(lineOptions.diagnoses, line.diagnosis)).toLowerCase()) : '',
      line.date ? t('Data {0}', dates.format(new Date(line.date))) : '',
    ].filter(Boolean).join(' · ');
  }

  function presenterText(plan) {
    const name = plan.presenterId ? optionName(lineOptions.providers, plan.presenterId) : '';
    const date = plan.presentedOn ? dates.format(new Date(plan.presentedOn)) : '';
    if (name && date) return t('Presentato da {0} il {1}', name, date);
    if (name) return t('Presentato da {0}', name);
    return date ? t('Presentato il {0}', date) : '';
  }

  async function changePlan(plan, body, message, onError = feedback) {
    if (busy) return false;
    const token = generation;
    setBusy(true);
    notify(onError);
    try {
      const { plans, bookablePlanIds } = await request(endpoint() + '?include=booking', { method: 'PATCH',
        body: { ...body, planId: plan.id, version: plan.version } });
      if (token !== generation) return false;
      if (bookablePlanIds) bookablePlans = new Set(bookablePlanIds);
      render(plans);
      notify(feedback, message);
      return true;
    } catch (error) {
      if (token === generation) notify(onError, error.message, true);
      return false;
    } finally {
      if (token === generation) setBusy(false);
    }
  }

  function openLineEditor(plan, position) {
    if (busy) return;
    const line = plan.lines[position];
    editedLine = { plan, position };
    const element = $('#treatment-line-template').content.firstElementChild.cloneNode(true);
    element.querySelector('[data-remove]').remove();
    element.querySelector('legend').textContent = line.label ? t(line.label) : procedureLabels[line.code] ?? line.code;
    const code = element.querySelector('[name="code"]');
    code.append(new Option(line.label ? t(line.label) : procedureLabels[line.code] ?? line.code, line.code));
    code.disabled = true;
    element.querySelector('[name="tooth"]').append(...buildTeeth());
    element.querySelector('[name="tooth"]').value = line.tooth;
    element.querySelector('[name="surfaces"]').value = line.surfaces ?? '';
    const priority = element.querySelector('[name="priority"]');
    priority.append(...Object.entries(priorityLabels).map(([value, name]) => new Option(name, value)));
    priority.value = line.priority;
    const phase = element.querySelector('[name="phase"]');
    for (let value = 1; value <= 9; value++) phase.append(new Option(value, value));
    phase.value = line.phase ? String(line.phase) : '';
    element.querySelector('[name="quantity"]').value = line.quantity;
    element.querySelector('[name="price"]').value = priceInputValue(line.feeCents ?? line.unitCents);
    setDetails(element, line);
    lineFields.replaceChildren(element);
    $('#treatment-line-context').textContent = plan.title + ' · ' + t('Voce ') + (position + 1);
    notify(lineFeedback);
    lineDialog.showModal();
    element.querySelector('[name="tooth"]').focus();
  }
  let bookablePlans = new Set();
  // Stime per piano alla data scelta, valide finché la versione del piano non cambia.
  let estimates = new Map();
  let estimateToken = 0;
  let estimateFailed = false;
  const insuranceAllowed = can('insurance:read');
  const estimateField = $('#treatment-estimate-field');
  const estimateDate = $('#treatment-estimate-date');
  const sortSelect = $('#treatment-sort');
  const showPanel = $('#treatment-show');
  const show = { ...showDefaults, ...readPreference(showKey, {}) };
  sortSelect.value = readPreference(sortKey, 'entered') === 'tooth' ? 'tooth' : 'entered';
  estimateField.hidden = !insuranceAllowed;
  showPanel.querySelectorAll('[data-insurance]').forEach(label => { label.hidden = !insuranceAllowed; });
  for (const box of showPanel.querySelectorAll('input')) box.checked = show[box.name] !== false;

  function endpoint() {
    return '/api/patients/' + encodeURIComponent(current.id) + '/treatment';
  }

  function estimatesQuery() {
    return insuranceAllowed && estimateDate.value ? 'estimates=' + encodeURIComponent(estimateDate.value) : '';
  }

  function keepEstimates(plans, received) {
    if (!received) return;
    for (const plan of plans) {
      if (received[plan.id]) estimates.set(plan.id, { version: plan.version, data: received[plan.id] });
    }
  }

  // Dopo un salvataggio i piani arrivano senza stime: le ricarica una volta per la data scelta.
  async function loadEstimates() {
    const query = estimatesQuery();
    if (!query || !current || estimateFailed) return;
    const token = ++estimateToken;
    const patient = current;
    try {
      const { plans, estimates: received } = await request(endpoint() + '?' + query);
      if (token !== estimateToken || patient !== current) return;
      if (!received) estimateFailed = true;
      keepEstimates(plans, received);
      render(plans);
    } catch (error) {
      if (token !== estimateToken || patient !== current) return;
      estimateFailed = true;
      notify(feedback, error.message, true);
    }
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
      const presented = presenterText(plan);
      if (presented) identity.append(node('p', presented, 'muted treatment-presenter'));
      if (plan.note) identity.append(node('p', plan.note, 'treatment-note'));
      const status = node('p', accepted ? t('Accettato') : declined ? t('Rifiutato') : t('Proposto'), 'treatment-plan-status');
      status.dataset.accepted = String(accepted);
      if (declined) status.dataset.declined = 'true';
      header.append(identity, status);
      const lines = node('ul', undefined, 'treatment-plan-lines');
      const estimate = estimateFor(plan);
      const estimated = show.estimates && estimate;
      const secondary = estimate?.coverages.some(coverage => coverage.ordinal === 2);
      const lineValues = (line, index) => ({ feeCents: line.totalCents, discountCents: line.discountCents ?? 0, ...estimate?.lines[index] });
      const sumValues = entries => entries.reduce((sum, { line, index }) => {
        const values = lineValues(line, index);
        for (const key of Object.keys(sum)) sum[key] += values[key] ?? 0;
        return sum;
      }, { feeCents: 0, discountCents: 0, primaryCents: 0, secondaryCents: 0, patientCents: 0 });
      const amounts = (values, strong) => {
        const box = node('div', undefined, 'treatment-amounts');
        if (show.fees) box.append(node(strong ? 'strong' : 'span', currency.format(values.feeCents / 100), 'treatment-amount'));
        if (show.discounts && values.discountCents) {
          box.append(node('span', (values.discountBps ? t('Sconto {0}%', bpsText(values.discountBps)) + ' ' : t('Sconto') + ' ')
            + '−' + currency.format(values.discountCents / 100), 'treatment-discount'));
        }
        if (estimated) {
          const parts = [['primary', t('Primaria'), values.primaryCents]];
          if (secondary) parts.push(['secondary', t('Secondaria'), values.secondaryCents]);
          parts.push(['patient', t('Paziente'), values.patientCents]);
          for (const [kind, label, cents] of parts) {
            const part = node('span', label + ' ' + currency.format((cents ?? 0) / 100), 'treatment-estimate');
            part.dataset.estimate = kind;
            box.append(part);
          }
        }
        return box;
      };
      const groups = phaseGroups(orderLines(plan.lines, sortSelect.value));
      const grouped = show.subtotals && groups.length > 1;
      for (const [phase, entries] of grouped ? groups : [[0, orderLines(plan.lines, sortSelect.value)]]) {
        for (const { line, index } of entries) {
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
          const restriction = estimated && estimate.lines[index]?.restriction;
          if (restriction) detail.append(node('span', t(restrictionLabels[restriction]), 'treatment-restriction'));
          if (line.completed) item.classList.add('treatment-line-done');
          const extra = detailText(line);
          if (extra) detail.append(node('span', extra, 'muted treatment-line-details'));
          const authorized = preauths.find(item => item.planId === plan.id && item.status === 'received'
            && item.lines.some(entry => entry.position === index))?.lines.find(entry => entry.position === index);
          if (authorized) detail.append(node('span', t('Autorizzato {0}', currency.format(authorized.authorizedCents / 100)), 'muted treatment-preauth-line'));
          const open = !declined && !line.completed && can('treatment:write');
          if (open) {
            const change = node('button', t('Modifica voce'), 'treatment-line-edit');
            change.type = 'button';
            change.setAttribute('aria-label', t('Modifica voce {0}', index + 1));
            change.addEventListener('click', () => openLineEditor(plan, index));
            detail.append(change);
          }
          item.append(detail, amounts({ ...lineValues(line, index), discountBps: line.discountBps }, true));
          lines.append(item);
        }
        if (grouped) {
          const subtotal = node('li', undefined, 'treatment-subtotal');
          subtotal.append(node('span', phase ? t('Subtotale fase {0}', phase) : t('Subtotale senza fase')), amounts(sumValues(entries)));
          lines.append(subtotal);
        }
      }
      const footer = node('footer', undefined, 'treatment-plan-foot');
      if (show.totals) {
        footer.append(node('p', t('Totale ') + currency.format(plan.totalCents / 100), 'treatment-amount'));
        if (show.discounts && plan.discountCents) {
          footer.append(node('p', t('Sconti applicati {0}', currency.format(plan.discountCents / 100)), 'muted treatment-discount'));
        }
        if (estimated) {
          const { primaryCents, secondaryCents, patientCents } = estimate.totals;
          const total = node('p', [
            t('Assicurazione primaria {0}', currency.format(primaryCents / 100)),
            secondary ? t('Assicurazione secondaria {0}', currency.format(secondaryCents / 100)) : '',
            t('Quota paziente {0}', currency.format(patientCents / 100)),
          ].filter(Boolean).join(' · '), 'muted treatment-estimate-total');
          footer.append(total);
        }
      }
      if (show.remaining && estimate) {
        for (const coverage of estimate.coverages) {
          footer.append(node('p', t('Residuo {0} ({1}): massimale annuo {2} · franchigia {3}', coverage.insurer,
            coverage.ordinal === 1 ? t('primaria') : t('secondaria'),
            coverage.annualRemainingCents === undefined ? t('senza limite') : currency.format(coverage.annualRemainingCents / 100),
            currency.format(coverage.deductibleRemainingCents / 100)), 'muted treatment-remaining'));
        }
      }
      if ((estimated || show.remaining) && estimate && !estimate.coverages.length) {
        footer.append(node('p', t('Nessuna copertura valida al {0}.', dates.format(new Date(estimate.date))), 'muted treatment-remaining'));
      }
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
      const openLines = plan.lines.map((line, index) => ({ line, index })).filter(({ line }) => !line.completed);
      if (!declined && openLines.length && can('treatment:write')) {
        const fees = node('button', t('Aggiorna onorari'));
        fees.type = 'button';
        fees.setAttribute('aria-label', t('Aggiorna onorari di {0}', plan.title));
        fees.addEventListener('click', () => changePlan(plan, { action: 'update-fees' }, t('Onorari aggiornati dal listino.')));
        footer.append(fees);
        const discountPanel = node('details', undefined, 'treatment-discount-panel');
        discountPanel.append(node('summary', t('Sconto sulle voci')));
        const choices = node('fieldset');
        choices.append(node('legend', t('Voci da scontare')));
        for (const { line, index } of openLines) {
          const label = node('label');
          const box = node('input');
          box.type = 'checkbox';
          box.value = String(index);
          box.checked = true;
          label.append(box, node('span', (line.label ? t(line.label) : procedureLabels[line.code] ?? line.code)
            + (line.tooth ? ' · ' + t('Dente') + ' ' + line.tooth : '')));
          choices.append(label);
        }
        const percent = node('input');
        percent.inputMode = 'decimal';
        percent.maxLength = 5;
        percent.setAttribute('aria-label', t('Sconto (%)'));
        percent.placeholder = t('Sconto (%)');
        const apply = node('button', t('Applica sconto'));
        apply.type = 'button';
        apply.addEventListener('click', () => {
          const positions = [...choices.querySelectorAll('input:checked')].map(box => Number(box.value));
          const bps = toBps(percent.value);
          if (!positions.length || bps === null) {
            notify(feedback, t('Scegli le voci e uno sconto da 0 a 99,99%.'), true);
            percent.focus();
            return;
          }
          changePlan(plan, { action: 'discount', positions, discountBps: bps }, bps ? t('Sconto applicato.') : t('Sconto rimosso.'));
        });
        discountPanel.append(choices, percent, apply);
        footer.append(discountPanel);
      }
      for (const item of labCases.filter(item => item.planId === plan.id)) {
        footer.append(node('p', t('Laboratorio: {0} · {1} · {2}', item.lab, item.work, t(labStates[item.status] ?? item.status)), 'muted treatment-lab'));
      }
      const command = (label, aria, action) => {
        const button = node('button', label);
        button.type = 'button';
        button.setAttribute('aria-label', aria);
        button.addEventListener('click', action);
        footer.append(button);
        return button;
      };
      if (!declined && can('treatment:write')) {
        command(t('Intestazione'), t('Intestazione di {0}', plan.title), () => openHeader(plan));
      }
      if (can('treatment:write')) {
        command(t('Salva piano'), t('Salva una copia datata di {0}', plan.title),
          () => changePlan(plan, { action: 'snapshot' }, t('Piano salvato: la copia resta invariata.')));
      }
      if (!declined && can('messages:send')) {
        command(t('Invia per e-mail'), t('Invia {0} per e-mail', plan.title),
          () => changePlan(plan, { action: 'email' }, t('Preventivo accodato per l’invio per e-mail.')));
      }
      if (!declined && can('documents:sign')) {
        command(t('Consenso'), t('Consenso dal piano {0}', plan.title), () => openConsent(plan));
      }
      if (!declined && can('clinical:write')) footer.append(labPanel(plan));
      if (can('insurance:read')) {
        for (const item of preauths.filter(entry => entry.planId === plan.id)) footer.append(preauthView(item));
      }
      if (!declined && openLines.length && can('insurance:write')) footer.append(preauthPanel(plan, openLines));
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
      if (plan.snapshotCount) card.append(savedPlans(plan));
      if (plan.hasSignature) card.append(viewSignature(plan));
      allPlans.append(card);
    }
    renderActive(plans);
    setBusy(busy);
    if ((show.estimates || show.remaining) && plans.some(plan => !estimateFor(plan))) loadEstimates();
  }

  // Piano attivo (Active Treatment Plan): voci non eseguite dei piani accettati e prestazioni da eseguire della Cartella.
  function renderActive(plans) {
    const list = $('#treatment-active-lines');
    const entries = plans.filter(plan => plan.status === 'accepted')
      .flatMap(plan => plan.lines.filter(line => !line.completed).map(line => ({ plan, line })));
    list.replaceChildren(...entries.map(({ plan, line }) => {
      const item = node('li');
      item.append(node('span', [line.label ? t(line.label) : procedureLabels[line.code] ?? line.code,
        line.tooth ? t('Dente') + ' ' + line.tooth + (line.surfaces ? ' ' + line.surfaces : '') : '',
        line.phase ? t('Fase {0}', line.phase) : '', plan.title].filter(Boolean).join(' · ')),
      node('span', currency.format(line.totalCents / 100), 'treatment-amount'));
      return item;
    }), ...chartPlanned.map(procedure => node('li', [procedure.label ? t(procedure.label) : procedure.code,
      procedure.tooth ? t('Dente') + ' ' + procedure.tooth + (procedure.surfaces ? ' ' + procedure.surfaces : '') : '',
      t('Da Cartella, senza piano')].filter(Boolean).join(' · '), 'muted')));
    $('#treatment-active').hidden = !list.childElementCount;
    $('#treatment-active-total').textContent = entries.length
      ? t('Da eseguire {0}', currency.format(entries.reduce((sum, { line }) => sum + line.totalCents, 0) / 100)) : '';
  }

  function openHeader(plan) {
    if (busy) return;
    headerPlan = plan;
    $('#treatment-header-context').textContent = plan.title;
    $('#treatment-note').value = plan.note ?? '';
    fillChoices($('#treatment-presenter'), lineOptions.providers, plan.presenterId ?? '');
    $('#treatment-presented').value = plan.presentedOn ?? '';
    notify(headerFeedback);
    headerDialog.showModal();
    $('#treatment-note').focus();
  }

  // Piani salvati: copie datate e immutabili, ristampabili come presentate.
  function savedPlans(plan) {
    const details = node('details');
    const status = node('p', '', 'muted');
    status.setAttribute('role', 'status');
    details.append(node('summary', t('Piani salvati ({0})', plan.snapshotCount)), status);
    let loading = false;
    details.addEventListener('toggle', async () => {
      if (!details.open || loading || details.querySelector('ol')) return;
      loading = true;
      status.textContent = t('Caricamento dei piani salvati…');
      try {
        const { snapshots } = await request(endpoint() + '?snapshots=' + encodeURIComponent(plan.id));
        if (!details.isConnected) return;
        const entries = node('ol');
        for (const snapshot of snapshots) {
          const entry = node('li');
          entry.append(node('span', t('Salvato il {0} da {1} · revisione {2} · {3}', dates.format(new Date(snapshot.savedAt)),
            snapshot.savedBy, snapshot.revision, currency.format(snapshot.totalCents / 100)) + ' '));
          const reprint = node('button', t('Stampa'));
          reprint.type = 'button';
          reprint.setAttribute('aria-label', t('Stampa il piano salvato il {0}', dates.format(new Date(snapshot.savedAt))));
          reprint.addEventListener('click', () => printQuote({ ...snapshot, createdAt: plan.createdAt }, { savedAt: snapshot.savedAt }));
          entry.append(reprint);
          entries.append(entry);
        }
        details.append(entries);
        status.hidden = true;
      } catch (error) {
        status.textContent = error.message;
      } finally {
        loading = false;
      }
    });
    return details;
  }

  // Caso di laboratorio dal piano (LabCase): lavorazione proposta dalle voci non eseguite.
  function labPanel(plan) {
    const panel = node('details', undefined, 'treatment-lab-panel');
    panel.append(node('summary', t('Caso di laboratorio')));
    const field = (label, input) => {
      const wrapper = node('label', label);
      wrapper.append(input);
      panel.append(wrapper);
      return input;
    };
    const lab = field(t('Laboratorio'), node('input'));
    lab.maxLength = 100;
    const work = field(t('Lavorazione'), node('input'));
    work.maxLength = 300;
    work.value = plan.lines.filter(line => !line.completed).map(line => (line.label ? t(line.label) : line.code)
      + (line.tooth ? ' ' + line.tooth : '')).join(', ').slice(0, 300);
    const due = field(t('Scadenza'), node('input'));
    due.type = 'date';
    const save = node('button', t('Crea caso di laboratorio'));
    save.type = 'button';
    save.addEventListener('click', async () => {
      if (busy) return;
      if (!lab.value.trim() || !work.value.trim()) {
        notify(feedback, t('Indica laboratorio e lavorazione.'), true);
        (lab.value.trim() ? work : lab).focus();
        return;
      }
      const token = generation;
      setBusy(true);
      notify(feedback);
      try {
        const { cases } = await request('/api/patients/' + encodeURIComponent(current.id) + '/clinical/laboratory', { method: 'POST',
          body: { lab: lab.value, work: work.value, ...(due.value && { dueDate: due.value }), planId: plan.id } });
        if (token !== generation) return;
        labCases = cases.filter(item => item.planId);
        render(visiblePlans);
        notify(feedback, t('Caso di laboratorio creato.'));
      } catch (error) {
        if (token === generation) notify(feedback, error.message, true);
      } finally {
        if (token === generation) setBusy(false);
      }
    });
    panel.append(save);
    return panel;
  }

  async function preauthRequest(path, method, body, message) {
    if (busy) return false;
    const token = generation;
    setBusy(true);
    notify(feedback);
    try {
      const result = await request('/api/patients/' + encodeURIComponent(current.id) + '/insurance/preauths' + path, { method, body });
      if (token !== generation) return false;
      preauths = result.preauths;
      render(visiblePlans);
      notify(feedback, message);
      return true;
    } catch (error) {
      if (token === generation) notify(feedback, error.message, true);
      return false;
    } finally {
      if (token === generation) setBusy(false);
    }
  }

  // Preautorizzazione (PreAuth): richiesta alla compagnia per le voci scelte, con la stima della copertura.
  function preauthPanel(plan, openLines) {
    const panel = node('details', undefined, 'treatment-preauth-panel');
    panel.append(node('summary', t('Preautorizzazione')));
    const choices = node('fieldset');
    choices.append(node('legend', t('Voci da preautorizzare')));
    for (const { line, index } of openLines) {
      const label = node('label');
      const box = node('input');
      box.type = 'checkbox';
      box.value = String(index);
      box.checked = true;
      label.append(box, node('span', (line.label ? t(line.label) : procedureLabels[line.code] ?? line.code)
        + (line.tooth ? ' · ' + t('Dente') + ' ' + line.tooth : '') + ' · ' + currency.format(line.totalCents / 100)));
      choices.append(label);
    }
    const dateLabel = node('label', t('Data della stima'));
    const date = node('input');
    date.type = 'date';
    date.value = studioToday();
    dateLabel.append(date);
    const create = node('button', t('Crea preautorizzazione'));
    create.type = 'button';
    create.addEventListener('click', () => {
      const positions = [...choices.querySelectorAll('input:checked')].map(box => Number(box.value));
      if (!positions.length || !date.value) {
        notify(feedback, t('Scegli le voci e la data della stima.'), true);
        return;
      }
      preauthRequest('', 'POST', { planId: plan.id, positions, date: date.value }, t('Preautorizzazione creata.'));
    });
    panel.append(choices, dateLabel, create);
    return panel;
  }

  function preauthView(item) {
    const box = node('div', undefined, 'treatment-preauth');
    box.append(node('p', [t('Preautorizzazione {0}', item.insurer), t(preauthStates[item.status]),
      t('richiesto {0}', currency.format(item.feeCents / 100)), t('stima {0}', currency.format(item.estimateCents / 100)),
      item.authorizedCents !== undefined ? t('autorizzato {0}', currency.format(item.authorizedCents / 100)) : '',
    ].filter(Boolean).join(' · '), 'treatment-preauth-summary'));
    const dates = [item.sentOn ? t('Inviata il {0}', dateText(item.sentOn)) : '',
      item.answeredOn ? t('Risposta del {0}', dateText(item.answeredOn)) : '', item.note].filter(Boolean).join(' · ');
    if (dates) box.append(node('p', dates, 'muted'));
    if (!can('insurance:write') || !['draft', 'sent'].includes(item.status)) return box;
    const actions = node('details');
    actions.append(node('summary', t('Aggiorna la preautorizzazione')));
    const field = (label, input) => {
      const wrapper = node('label', label);
      wrapper.append(input);
      actions.append(wrapper);
      return input;
    };
    const date = field(t('Data'), node('input'));
    date.type = 'date';
    date.value = studioToday();
    const action = (label, body, message) => {
      const button = node('button', label);
      button.type = 'button';
      button.addEventListener('click', () => {
        const values = body();
        if (values) preauthRequest('/' + encodeURIComponent(item.id), 'PATCH', { version: item.version, ...values }, message);
      });
      actions.append(button);
    };
    if (item.status === 'draft') {
      action(t('Registra invio'), () => ({ action: 'send', date: date.value }), t('Invio della preautorizzazione registrato.'));
    } else {
      const amounts = item.lines.map(line => {
        const input = field(t('Autorizzato per {0}', (line.label ? t(line.label) : line.code) + (line.tooth ? ' ' + line.tooth : '')), node('input'));
        input.inputMode = 'decimal';
        input.maxLength = 10;
        input.value = priceInputValue(line.estimateCents);
        return { line, input };
      });
      const note = field(t('Nota o motivo del rifiuto'), node('input'));
      note.maxLength = 300;
      action(t('Registra risposta'), () => {
        const authorized = amounts.map(({ line, input }) => ({ position: line.position, cents: toAmount(input.value) }));
        if (authorized.some(entry => entry.cents === null)) {
          notify(feedback, t('L’importo autorizzato va da 0 all’onorario della voce.'), true);
          return null;
        }
        return { action: 'receive', date: date.value, authorized, ...(note.value.trim() && { note: note.value }) };
      }, t('Risposta della compagnia registrata.'));
      action(t('Rifiutata'), () => ({ action: 'deny', date: date.value, note: note.value }), t('Rifiuto della preautorizzazione registrato.'));
    }
    action(t('Annulla preautorizzazione'), () => ({ action: 'cancel' }), t('Preautorizzazione annullata.'));
    box.append(actions);
    return box;
  }

  function dateText(value) {
    return dates.format(new Date(value));
  }

  async function openConsent(plan) {
    if (busy) return;
    consentPlan = plan;
    resetConsent();
    $('#treatment-consent-context').textContent = plan.title + ' · ' + t('revisione {0}', plan.version);
    $('#treatment-consent-signer').value = subject.textContent;
    notify(consentFeedback);
    consentDialog.showModal();
    const select = $('#treatment-consent-template');
    if (!select.options.length) {
      try {
        const { templates } = await request('/api/patients/' + encodeURIComponent(current.id) + '/documents/consents');
        select.replaceChildren(...templates.map(template => new Option(t(template.title), template.id)));
        select.value = templates.some(template => template.id === 'trattamento') ? 'trattamento' : select.value;
      } catch (error) {
        notify(consentFeedback, error.message, true);
      }
    }
  }

  function resetConsent() {
    preparedConsent = null;
    consentInk = false;
    $('#treatment-consent-signing').hidden = true;
    $('#treatment-consent-save').disabled = true;
    consentPad.getContext('2d').clearRect(0, 0, consentPad.width, consentPad.height);
  }

  function estimateFor(plan) {
    const saved = estimates.get(plan.id);
    return saved?.version === plan.version ? saved.data : null;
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
              line.quantity + ' × ' + currency.format(line.unitCents / 100),
              line.discountBps ? t('Sconto {0}%', bpsText(line.discountBps)) : '', detailText(line)];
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
      ...templateEditor === null && Object.fromEntries(Object.entries(readDetails(element))
        .filter(([key, value]) => value !== null && !(key === 'discountBps' && value === 0))),
      ...templateEditor === null && toBps(element.querySelector('[name="discount"]').value) === null && { discountBps: null },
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
      && values.every(line => line.discountBps !== null)
      ? currency.format(values.reduce((balance, line) => balance + discounted(line.unitCents, line.discountBps ?? 0) * line.quantity, 0) / 100)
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
    for (const label of line.querySelectorAll('[data-line-detail]')) label.hidden = price.disabled;
    setDetails(line);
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
      else price.value = code.value ? priceInputValue(values.feeCents ?? values.unitCents) : '';
      setDetails(line, values);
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
    const query = estimatesQuery();
    const { plans, catalog: procedures, bookablePlanIds = [], feeSchedule, patientFields, estimates: received, lineOptions: options,
      chartPlanned: planned = [], labCases: cases = [], preauths: requested = [] } = await request(endpoint() + '?include=catalog' + (query ? '&' + query : ''));
    if (token === generation) {
      chartPlanned = planned;
      labCases = cases;
      preauths = requested;
      ++estimateToken;
      keepEstimates(plans, received);
      if (options) lineOptions = options;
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
    chartPlanned = [];
    labCases = [];
    preauths = [];
    if (headerDialog.open) headerDialog.close();
    if (consentDialog.open) consentDialog.close();
    $('#treatment-consent-template').replaceChildren();
    estimates = new Map();
    estimateFailed = false;
    ++estimateToken;
    if (!estimateDate.value) estimateDate.value = studioToday();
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
  estimateDate.addEventListener('change', () => {
    if (!estimateDate.value) return;
    estimates = new Map();
    estimateFailed = false;
    notify(feedback);
    if (current && !workspace.hidden) loadEstimates();
  });
  sortSelect.addEventListener('change', () => {
    savePreference(sortKey, sortSelect.value);
    render(visiblePlans);
  });
  showPanel.addEventListener('change', event => {
    if (!event.target.name) return;
    show[event.target.name] = event.target.checked;
    savePreference(showKey, show);
    render(visiblePlans);
  });
  retry.addEventListener('click', () => select(current, { force: true }));
  add.addEventListener('click', () => addLine({ focus: true }));
  editor.addEventListener('input', updateDraft);
  $('#treatment-abandon').addEventListener('click', () => {
    clearDraft();
    focusNewPlan();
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
    const badDiscount = body.lines.findIndex(line => line.discountBps === null);
    if (badDiscount >= 0) {
      notify(formFeedback, t('Inserisci uno sconto da 0 a 99,99% nella voce {0}.', badDiscount + 1), true);
      draft.children[badDiscount].querySelector('[name="discount"]').focus();
      return;
    }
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
      focusNewPlan();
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
  function printQuote(plan, { savedAt } = {}) {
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
    if (savedAt) add('p', t('Piano salvato il {0} · revisione {1}', dates.format(new Date(savedAt)), plan.revision));
    const presented = presenterText(plan);
    if (presented) add('p', presented);
    if (plan.note) add('p', plan.note).style.whiteSpace = 'pre-wrap';
    const estimate = show.estimates && !savedAt ? estimateFor(plan) : null;
    const secondary = estimate?.coverages.some(coverage => coverage.ordinal === 2);
    const phases = phaseGroups(orderLines(plan.lines, sortSelect.value));
    if (estimate) add('p', t('Stime assicurative al {0}', dates.format(new Date(estimate.date))));
    for (const [phase, entries] of phases) {
      const lines = entries.map(entry => entry.line);
      if (phases.length > 1 || phase) add('h2', phase ? t('Fase {0}', phase) : t('Senza fase'));
      const table = add('table');
      table.style.width = '100%';
      table.style.borderCollapse = 'collapse';
      for (const { line, index: position } of entries) {
        const row = add('tr', undefined, table);
        const share = estimate?.lines[position];
        for (const [index, text] of [
          line.label ? t(line.label) : line.code, line.tooth ? t('Dente') + ' ' + line.tooth + (line.surfaces ? ' ' + line.surfaces : '') : '',
          line.quantity + ' × ' + currency.format(line.unitCents / 100)
            + (line.discountBps ? ' (' + t('Sconto {0}%', bpsText(line.discountBps)) + ')' : ''), currency.format(line.totalCents / 100),
          ...share ? [t('Primaria') + ' ' + currency.format(share.primaryCents / 100),
            ...secondary ? [t('Secondaria') + ' ' + currency.format(share.secondaryCents / 100)] : [],
            t('Paziente') + ' ' + currency.format(share.patientCents / 100)] : [],
        ].entries()) {
          const cell = add('td', text, row);
          cell.style.padding = '.3rem';
          cell.style.borderBottom = '1px solid #ccc';
          if (index >= 2) cell.style.textAlign = 'right';
        }
      }
      if (phases.length > 1) add('p', t('Subtotale') + ' ' + currency.format(lines.reduce((sum, line) => sum + line.totalCents, 0) / 100)).style.textAlign = 'right';
    }
    add('h2', t('Totale ') + currency.format(plan.totalCents / 100)).style.textAlign = 'right';
    if (estimate) {
      add('p', [t('Assicurazione primaria {0}', currency.format(estimate.totals.primaryCents / 100)),
        secondary ? t('Assicurazione secondaria {0}', currency.format(estimate.totals.secondaryCents / 100)) : '',
        t('Quota paziente {0}', currency.format(estimate.totals.patientCents / 100))].filter(Boolean).join(' · ')).style.textAlign = 'right';
      add('p', t('Le stime assicurative sono indicative e non costituiscono garanzia di rimborso.'));
    }
    add('p', t('Firma del paziente per accettazione') + ': ______________________________   ' + t('Data') + ': ____________');
    add('p', t('Documento dimostrativo con dati fittizi.'));
    view.print();
  }

  $('#treatment-line-cancel').addEventListener('click', () => lineDialog.close());
  lineDialog.addEventListener('close', () => { editedLine = null; lineFields.replaceChildren(); });
  $('#treatment-line-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!editedLine) return;
    const element = lineFields.firstElementChild;
    const value = name => element.querySelector(`[name="${name}"]`).value;
    const unitCents = toCents(value('price'));
    const details = readDetails(element);
    const quantity = element.querySelector('[name="quantity"]').valueAsNumber;
    if (unitCents === null || details.discountBps === null || !Number.isSafeInteger(quantity)) {
      notify(lineFeedback, t('Controlla quantità, prezzo e sconto della voce.'), true);
      return;
    }
    const { plan, position } = editedLine;
    const saved = await changePlan(plan, { action: 'edit-line', position, line: {
      tooth: value('tooth'), surfaces: value('surfaces').trim().toUpperCase(), priority: value('priority'), quantity, unitCents,
      phase: value('phase') ? Number(value('phase')) : null, ...details,
    } }, t('Voce aggiornata.'), lineFeedback);
    if (saved) lineDialog.close();
  });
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
        if (!confirm.open) focusNewPlan();
      }
    }
  });

  $('#treatment-header-cancel').addEventListener('click', () => headerDialog.close());
  headerDialog.addEventListener('close', () => { headerPlan = null; });
  $('#treatment-header-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!headerPlan) return;
    const saved = await changePlan(headerPlan, { action: 'header', note: $('#treatment-note').value,
      presenterId: $('#treatment-presenter').value || null, presentedOn: $('#treatment-presented').value || null },
    t('Intestazione salvata.'), headerFeedback);
    if (saved) headerDialog.close();
  });

  // Consenso dal piano: anteprima del testo con le voci, firma disegnata e salvataggio in Documenti.
  const consentBody = () => ({ template: $('#treatment-consent-template').value, signer: $('#treatment-consent-signer').value,
    planId: consentPlan.id });
  for (const input of ['#treatment-consent-template', '#treatment-consent-signer']) $(input).addEventListener('input', resetConsent);
  $('#treatment-consent-cancel').addEventListener('click', () => consentDialog.close());
  consentDialog.addEventListener('close', () => { consentPlan = null; resetConsent(); });
  $('#treatment-consent-clear').addEventListener('click', () => {
    consentInk = false;
    consentPad.getContext('2d').clearRect(0, 0, consentPad.width, consentPad.height);
  });
  $('#treatment-consent-prepare').addEventListener('click', async () => {
    if (!consentPlan || !$('#treatment-consent-form').reportValidity()) return;
    const body = consentBody();
    resetConsent();
    try {
      const result = await request('/api/patients/' + encodeURIComponent(current.id) + '/documents/consents', {
        method: 'POST', body: { ...body, action: 'preview' } });
      if (!consentPlan || JSON.stringify(body) !== JSON.stringify(consentBody())) return;
      preparedConsent = result;
      $('#treatment-consent-text').textContent = [result.title, '', result.text].join('\n');
      $('#treatment-consent-signing').hidden = false;
      $('#treatment-consent-save').disabled = false;
      notify(consentFeedback);
    } catch (error) {
      notify(consentFeedback, error.message, true);
    }
  });
  let consentDrawing = false;
  const padPoint = event => {
    const box = consentPad.getBoundingClientRect();
    return [(event.clientX - box.left) * consentPad.width / box.width, (event.clientY - box.top) * consentPad.height / box.height];
  };
  consentPad.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    consentDrawing = true;
    consentPad.setPointerCapture(event.pointerId);
    const pen = consentPad.getContext('2d');
    pen.strokeStyle = '#162d26';
    pen.lineWidth = 2.5;
    pen.lineCap = 'round';
    pen.beginPath();
    pen.moveTo(...padPoint(event));
  });
  consentPad.addEventListener('pointermove', event => {
    if (!consentDrawing) return;
    const pen = consentPad.getContext('2d');
    pen.lineTo(...padPoint(event));
    pen.stroke();
    consentInk = true;
  });
  for (const type of ['pointerup', 'pointercancel']) consentPad.addEventListener(type, () => { consentDrawing = false; });
  $('#treatment-consent-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!consentPlan || !preparedConsent) return;
    if (!consentInk) {
      notify(consentFeedback, t('Aggiungi la firma prima di salvare il consenso.'), true);
      return;
    }
    const save = $('#treatment-consent-save');
    save.disabled = true;
    try {
      const { version, textSha256 } = preparedConsent;
      await request('/api/patients/' + encodeURIComponent(current.id) + '/documents/consents', { method: 'POST',
        body: { ...consentBody(), signatureBase64: consentPad.toDataURL('image/png').split(',')[1], version, textSha256 } });
      consentDialog.close();
      notify(feedback, t('Consenso firmato salvato in Documenti.'));
    } catch (error) {
      notify(consentFeedback, error.message, true);
      save.disabled = false;
    }
  });

  return { select };
}
