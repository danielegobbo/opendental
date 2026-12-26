import { today as studioToday } from './studio-zone.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { can } from './access.mjs';
import { mountClinicalRecords } from './clinical-records.mjs';
import { bindDefinitions, definitionColor, definitionLabel } from './definitions.mjs';
import { mountNoteTemplates } from './clinical-note-templates.mjs';
import { mountLaboratory } from './clinical-laboratory.mjs';
import { odontogramScene, permanentTeeth, primaryTeeth, renderSvg } from './odontogram-chart.mjs';
import { mountToothTools } from './clinical-tooth-tools.mjs';
import { mountClinicalSummary } from './clinical-summary.mjs';
import { mountClinicalLog } from './clinical-log.mjs';
import { mountExamSheets } from './clinical-exam-sheets.mjs';
import { fillDetailChoices, fullyEditable, mountQuickButtons, openLabFeeDialog, openProcedureEditor, procedureDetails, procedureLinks, readSurfaces,
  revisionList, shortProcedure, surfaceButtons } from './clinical-procedures.mjs';

const toothLabels = { unrecorded: t('Non registrato'), present: 'Presente', missing: t('Assente'), observed: t('Da osservare') };
const procedureLabels = { 'DEMO-VISITA': t('Visita'), 'DEMO-IGIENE': t('Igiene'), 'DEMO-RESTAURO': t('Restauro') };
const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const timestampFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

function create(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function setFeedback(element, text = '', error = false) {
  element.textContent = text;
  element.classList.toggle('error', error);
  element.hidden = !text;
}

// Titolo della voce con il colore del tipo di nota scelto nelle Definizioni.
function entryHeading(text, color) {
  const heading = create('strong', text);
  if (color) {
    const swatch = create('span', undefined, 'studio-type-swatch');
    swatch.style.background = color;
    swatch.setAttribute('aria-hidden', 'true');
    heading.prepend(swatch);
  }
  return heading;
}

function appendHistory(list, entries, describe, actionFor) {
  list.replaceChildren();
  for (const entry of entries) {
    const { heading, color, metadata, detail } = describe(entry);
    const item = create('li');
    if (heading) item.append(entryHeading(heading, color));
    if (metadata) item.append(create('p', metadata, 'clinical-meta'));
    if (detail) item.append(create('p', detail, 'clinical-detail'));
    const action = actionFor?.(entry);
    if (action) item.append(action);
    list.append(item);
  }
  list.hidden = entries.length === 0;
  list.nextElementSibling.hidden = entries.length > 0;
}

export function clinicalProgressEntries({ notes, procedures }, { from = '', to = '' } = {}) {
  return [
    ...notes.map(entry => ({ entry, kind: 'note', date: entry.serviceDate ?? entry.createdAt.slice(0, 10) })),
    ...procedures.map(entry => ({ entry, kind: 'procedure', date: entry.date })),
  ].filter(({ date }) => (!from || date >= from) && (!to || date <= to))
    .sort((a, b) => b.date.localeCompare(a.date) || b.entry.createdAt.localeCompare(a.entry.createdAt));
}

function describeNote(entry) {
  return {
    heading: entry.typeId ? definitionLabel('clinical-note-type', entry.typeId) || undefined : undefined,
    color: definitionColor('clinical-note-type', entry.typeId),
    metadata: (entry.procedures ? t('Nota di gruppo del {0}: {1}', dayFormat.format(new Date(entry.serviceDate + 'T00:00:00Z')),
      entry.procedures.map(shortProcedure).join(', ')) + ' · ' : '') + timestampFormat.format(new Date(entry.createdAt)) + ' UTC'
      + (entry.author ? ' · ' + t('Autore: {0}', entry.author) : '')
      + (entry.validatedAt ? ' · ' + t('Validata da {0} il {1}', entry.validatedBy,
        timestampFormat.format(new Date(entry.validatedAt)) + ' UTC') : ''),
    detail: entry.text,
  };
}

// Stati delle prestazioni come in Open Dental: eseguita, da eseguire, esistente, eseguita altrove, riferita, condizione.
export const procedureStatusLabels = {
  done: 'Eseguita nello studio', planned: 'Da eseguire', existing: 'Esistente', 'existing-other': 'Eseguita altrove',
  referred: 'Riferita ad altro studio', condition: 'Condizione',
};

/** Filtro del registro delle prestazioni per stato; «voided» mostra le sole annullate. */
export function filterProcedures(procedures, status = '') {
  if (!status) return procedures;
  if (status === 'voided') return procedures.filter(entry => entry.voidedAt);
  return procedures.filter(entry => !entry.voidedAt && (entry.status ?? 'done') === status);
}

function describeProcedure(entry) {
  const status = entry.status ?? 'done';
  return {
    heading: (entry.label ? t(entry.label) : procedureLabels[entry.code] ?? entry.code)
      + (entry.quantity ? ' × ' + entry.quantity : ''),
    metadata: dayFormat.format(new Date(entry.date + 'T00:00:00Z')) + (entry.tooth ? t(' · Dente ') + entry.tooth : '')
      + (entry.surfaces ? ' ' + entry.surfaces : '')
      + (status !== 'done' ? ' · ' + t(procedureStatusLabels[status] ?? status) : '')
      + procedureDetails(entry).map(text => ' · ' + text).join('')
      + procedureLinks(entry).map(text => ' · ' + text).join('')
      + (entry.planTitle ? ' · ' + t('Piano: {0}', entry.planTitle) : '')
      + (entry.statusHistory?.length ? ' · ' + entry.statusHistory.map(event => t('{0} → {1} il {2} ({3})', t(procedureStatusLabels[event.fromStatus]),
        t(procedureStatusLabels[event.toStatus]), dayFormat.format(new Date(event.date + 'T00:00:00Z')), event.actor)).join(' · ') : '')
      + (entry.providerName ? ' · ' + entry.providerName : '')
      + (entry.voidedAt ? ' · ' + t('Annullata da {0}: {1}', entry.voidedBy, entry.voidReason)
        : entry.charged ? ' · ' + t('Addebitata') : entry.pendingCharge ? ' · ' + t('Da addebitare in Contabilità') : ''),
    detail: entry.note,
  };
}

export function mountClinical({ request, container, canWrite = true, canSaveImage = false, links, onBillingChange, onDocumentsChange, onCommunication }) {
  container.classList.add('clinical-chart');
  container.setAttribute('aria-labelledby', 'clinical-title');
  container.innerHTML = translateMarkup(`
    <header class="schedule-head">
      <div>
        <h2 id="clinical-title">Cartella clinica</h2>
        <p id="clinical-subject" class="clinical-meta"></p>
      </div>
      <button id="clinical-progress-open" type="button" disabled>Stampa cronologia clinica</button>
    </header>
    <p id="clinical-state" class="clinical-state" role="status">Seleziona un paziente per aprire la cartella.</p>
    <button id="clinical-retry" class="clinical-retry" type="button" hidden>Riprova</button>
    <div id="clinical-content" class="clinical-content" hidden>
      <section id="clinical-summary" class="clinical-card clinical-summary" aria-labelledby="clinical-summary-title"></section>
      <section class="clinical-card clinical-teeth" aria-labelledby="clinical-teeth-title">
        <div class="clinical-card-head">
          <h3 id="clinical-teeth-title">Odontogramma FDI</h3>
          <div class="clinical-dentitions" role="group" aria-label="Tipo di dentizione">
            <button type="button" aria-pressed="true" data-dentition="permanent">Permanente</button>
            <button type="button" aria-pressed="false" data-dentition="primary">Decidua</button>
            <button type="button" aria-pressed="false" data-dentition="mixed">Mista</button>
          </div>
          <div class="clinical-dentitions" role="group" aria-label="Selezione dei denti">
            <button id="clinical-multi-select" type="button" aria-pressed="false">Selezione multipla</button>
            <button id="clinical-clear-selection" type="button" disabled>Azzera selezione</button>
          </div>
        </div>
        <div class="clinical-odontogram-scroll" role="region" aria-label="Arcate dentali" tabindex="0">
          <svg id="clinical-odontogram" class="clinical-odontogram" role="group" aria-label="Odontogramma FDI"></svg>
        </div>
        <div id="clinical-tooth-date" class="clinical-tooth-date"></div>
        <ul class="clinical-legend" aria-label="Legenda odontogramma">
          <li data-status="unrecorded">Non registrato</li><li data-status="present">Presente</li>
          <li data-status="missing">Assente</li><li data-status="observed">Da osservare</li>
          <li data-mark="plan">Da eseguire</li><li data-mark="treated">Eseguita</li>
          <li data-mark="existing">Esistente</li><li data-mark="existing-other">Eseguita altrove</li>
          <li data-mark="referred">Riferita</li><li data-mark="condition">Condizione</li>
          <li data-mark="problem">Problema aperto</li>
        </ul>
        <form id="clinical-tooth-form" class="clinical-tooth-form">
          <p id="clinical-selected-tooth" class="clinical-meta" aria-live="polite">Seleziona un dente.</p>
          <div class="clinical-tooth-controls">
            <label for="clinical-tooth-status">Stato del dente</label>
            <select id="clinical-tooth-status" disabled></select>
            <button class="primary" type="submit" disabled>Registra stato</button>
            <button id="clinical-tooth-plan" type="button" disabled>Pianifica prestazione sul dente</button>
            <button id="clinical-edentulous" type="button" disabled>Segna edentulia</button>
          </div>
          <p class="feedback" role="status" hidden></p>
        </form>
        <details id="clinical-tooth-tools" class="clinical-tooth-tools"></details>
        <div id="clinical-tooth-history" class="clinical-tooth-history" hidden>
          <h4 id="clinical-tooth-history-title">Storia del dente</h4>
          <ul class="clinical-history" aria-labelledby="clinical-tooth-history-title"></ul>
        </div>
      </section>
      <section id="clinical-log" class="clinical-card clinical-log" aria-labelledby="clinical-log-title"></section>
      <section class="clinical-card clinical-profile" aria-labelledby="clinical-profile-title">
        <h3 id="clinical-profile-title">Anamnesi e allergie</h3>
        <form id="clinical-profile-form" class="clinical-fields">
          <label for="clinical-history">Anamnesi</label>
          <textarea id="clinical-history" rows="4" maxlength="1500"></textarea>
          <label for="clinical-allergies">Allergie</label>
          <textarea id="clinical-allergies" rows="3" maxlength="1000"></textarea>
          <button class="primary" type="submit" disabled>Salva anamnesi</button>
          <p class="feedback" role="status" hidden></p>
          <button id="clinical-reload" type="button" hidden>Scarta bozze e ricarica la cartella</button>
        </form>
        <details id="clinical-profile-history" class="clinical-profile-history" hidden>
          <summary>Storico dell’anamnesi</summary>
          <ul class="clinical-history"></ul>
        </details>
      </section>
      <section class="clinical-card" aria-labelledby="clinical-procedures-title">
        <h3 id="clinical-procedures-title">Prestazioni eseguite</h3>
        <div id="clinical-quick" class="clinical-quick" role="group" aria-label="Prestazioni rapide" hidden></div>
        <form id="clinical-procedure-form" class="clinical-fields">
          <label for="clinical-procedure">Prestazione</label>
          <select id="clinical-procedure" required></select>
          <div class="clinical-form-split">
            <label for="clinical-procedure-date">Data prestazione
              <input id="clinical-procedure-date" type="date" min="2000-01-01" max="2099-12-31" required>
            </label>
            <label for="clinical-procedure-tooth">Dente della prestazione
              <select id="clinical-procedure-tooth"></select>
            </label>
            <label for="clinical-procedure-surfaces">Superfici
              <input id="clinical-procedure-surfaces" maxlength="5" placeholder="M O D B L V P" autocapitalize="characters">
            </label>
          </div>
          <div class="clinical-form-split">
            <label for="clinical-procedure-status">Stato
              <select id="clinical-procedure-status">
                <option value="done">Eseguita nello studio</option>
                <option value="existing">Esistente</option>
                <option value="existing-other">Eseguita altrove</option>
                <option value="planned">Da eseguire</option>
                <option value="referred">Riferita ad altro studio</option>
                <option value="condition">Condizione</option>
              </select>
            </label>
            <label for="clinical-procedure-provider">Operatore
              <select id="clinical-procedure-provider"><option value="">Nessun operatore</option></select>
            </label>
          </div>
          <div class="clinical-form-split clinical-form-thirds">
            <label for="clinical-procedure-diagnosis">Diagnosi<select id="clinical-procedure-diagnosis"></select></label>
            <label for="clinical-procedure-prognosis">Prognosi<select id="clinical-procedure-prognosis"></select></label>
            <label for="clinical-procedure-priority">Priorità<select id="clinical-procedure-priority"></select></label>
          </div>
          <label for="clinical-procedure-note">Nota della prestazione</label>
          <textarea id="clinical-procedure-note" rows="2" maxlength="1000"></textarea>
          <button class="primary" type="submit">Registra prestazione</button>
          <p class="feedback" role="status" hidden></p>
        </form>
        <div id="clinical-plan-lines" class="clinical-plan-lines" hidden>
          <h4 id="clinical-plan-lines-title">Voci dei piani da riportare in Cartella</h4>
          <ul class="clinical-history" aria-labelledby="clinical-plan-lines-title"></ul>
        </div>
        <label class="clinical-filter" for="clinical-procedure-filter">Mostra
          <select id="clinical-procedure-filter">
            <option value="">Tutte le prestazioni</option>
            <option value="done">Eseguite nello studio</option>
            <option value="planned">Da eseguire</option>
            <option value="existing">Esistenti</option>
            <option value="existing-other">Eseguite altrove</option>
            <option value="referred">Riferite ad altro studio</option>
            <option value="condition">Condizioni</option>
            <option value="voided">Annullate</option>
          </select>
        </label>
        <div id="clinical-procedure-batch" class="clinical-batch" role="group" aria-label="Azioni sulle prestazioni selezionate" hidden>
          <span class="clinical-meta" aria-live="polite"></span>
          <button type="button" data-batch="edit">Modifica selezionate</button>
          <button type="button" data-batch="existing">Segna esistenti</button>
          <button type="button" data-batch="existing-other">Segna eseguite altrove</button>
          <button type="button" data-batch="group-note">Nota di gruppo</button>
          <button type="button" data-batch="group-visits">Più visite</button>
          <button type="button" data-batch="lab-fee">Spesa di laboratorio</button>
          <button type="button" data-batch="clear">Deseleziona</button>
        </div>
        <ul id="clinical-procedure-log" class="clinical-history" aria-label="Registro delle prestazioni"></ul>
        <p class="clinical-empty">Nessuna prestazione registrata.</p>
      </section>
      <section class="clinical-card" aria-labelledby="clinical-notes-title">
        <div class="clinical-card-head">
          <h3 id="clinical-notes-title">Note cliniche</h3>
          <button id="clinical-note-templates-open" type="button" disabled>Modelli di nota</button>
        </div>
        <form id="clinical-note-form" class="clinical-fields">
          <label for="clinical-note-type">Tipo di nota</label>
          <select id="clinical-note-type"></select>
          <div id="clinical-note-group" class="clinical-batch" hidden>
            <p class="clinical-meta"></p>
            <label class="clinical-check"><input name="collectNotes" type="checkbox"> Riunisci qui le note delle prestazioni</label>
            <button type="button">Torna alla nota singola</button>
          </div>
          <label for="clinical-note">Nota clinica</label>
          <textarea id="clinical-note" rows="3" maxlength="2000" required></textarea>
          <button class="primary" type="submit">Aggiungi nota</button>
          <p class="feedback" role="status" hidden></p>
        </form>
        <ul id="clinical-note-log" class="clinical-history" aria-label="Cronologia delle note"></ul>
        <p class="clinical-empty">Nessuna nota registrata.</p>
      </section>
      <div id="clinical-records" class="clinical-records"></div>
      <div id="clinical-laboratory"></div>
    </div>
    <dialog id="clinical-progress" aria-labelledby="clinical-progress-title">
      <h2 id="clinical-progress-title">Cronologia clinica</h2>
      <div class="clinical-progress-controls">
        <label>Dal <input name="from" type="date"></label>
        <label>Al <input name="to" type="date"></label>
        <label><input name="includeProfile" type="checkbox"> Includi anamnesi e allergie</label>
        <label><input name="includeTeeth" type="checkbox"> Includi lo stato dei denti</label>
      </div>
      <p class="feedback" role="status" hidden></p>
      <article class="clinical-progress-report"></article>
      <div class="dialog-actions">
        <button type="button" data-close>Chiudi</button>
        <button type="button" class="primary" data-print>Stampa</button>
      </div>
    </dialog>`);

  const $ = (selector) => container.querySelector(selector);
  const subject = $('#clinical-subject');
  const state = $('#clinical-state');
  const content = $('#clinical-content');
  const retry = $('#clinical-retry');
  const reload = $('#clinical-reload');
  const profileForm = $('#clinical-profile-form');
  const noteForm = $('#clinical-note-form');
  const procedureForm = $('#clinical-procedure-form');
  const toothForm = $('#clinical-tooth-form');
  const history = $('#clinical-history');
  const allergies = $('#clinical-allergies');
  const note = $('#clinical-note');
  const noteType = $('#clinical-note-type');
  bindDefinitions(noteType, 'clinical-note-type');
  const templatesButton = $('#clinical-note-templates-open');
  const noteTemplates = mountNoteTemplates({ container, request, note, canWrite });
  templatesButton.hidden = !canWrite;
  const code = $('#clinical-procedure');
  const procedureDate = $('#clinical-procedure-date');
  const procedureTooth = $('#clinical-procedure-tooth');
  const procedureNote = $('#clinical-procedure-note');
  const procedureSurfaces = $('#clinical-procedure-surfaces');
  const surfacePicker = surfaceButtons(procedureSurfaces);
  procedureSurfaces.closest('.clinical-form-split').after(surfacePicker.group);
  const procedureDetailInputs = { diagnosis: $('#clinical-procedure-diagnosis'), prognosis: $('#clinical-procedure-prognosis'),
    priority: $('#clinical-procedure-priority') };
  fillDetailChoices(procedureDetailInputs);
  const quickButtons = $('#clinical-quick');
  mountQuickButtons(quickButtons, registerQuick);
  const multiSelect = $('#clinical-multi-select');
  const clearSelection = $('#clinical-clear-selection');
  const edentulous = $('#clinical-edentulous');
  const batchBar = $('#clinical-procedure-batch');
  const records = mountClinicalRecords({ request, container: $('#clinical-records'), onProblemsChange: refreshOdontogram,
    onChange: () => log.reload() });
  const laboratory = mountLaboratory({ request, container: $('#clinical-laboratory'), canWrite, onChange: () => log.reload() });
  const log = mountClinicalLog({ request, container: $('#clinical-log'), canWrite, procedureStatuses: procedureStatusLabels, readTeeth: () => selection,
    onEdit(id) {
      const entry = chart?.procedures.find(item => item.id === id);
      if (entry && !saving) editProcedures([entry]);
    }, onSheet: id => examSheets.open(id) });
  const examBox = create('div');
  container.append(examBox);
  const examSheets = mountExamSheets({ request, container: examBox, canWrite, onChange: () => log.reload() });
  const summary = mountClinicalSummary({ request, container: $('#clinical-summary'), canWrite, links, onExamSheets: () => examSheets.open(),
    onCommunication() {
      log.reload();
      onCommunication?.();
    } });
  const progressOpen = $('#clinical-progress-open');
  const progressDialog = $('#clinical-progress');
  const progressReport = progressDialog.querySelector('article');
  const progressFeedback = progressDialog.querySelector('.feedback');
  const progressPrint = progressDialog.querySelector('[data-print]');
  const selectedLabel = $('#clinical-selected-tooth');
  const toothStatus = $('#clinical-tooth-status');
  const forms = [profileForm, noteForm, procedureForm, toothForm];
  const switches = [...container.querySelectorAll('[data-dentition]')];
  let selectedPatient = null;
  let chart = null;
  let profileBase = null;
  let profileStale = false;
  let saving = false;
  let generation = 0;
  let dentition = 'permanent';
  let tooth = null;
  // Odontogramma a una data passata: sola consultazione, finché non si torna a oggi o la scheda cambia.
  let past = null;
  // Denti scelti insieme: «tooth» resta l'ultimo toccato, per stato e storia.
  let selection = new Set();
  let multiple = false;
  let picked = new Set();
  let chartProviders = [];
  let editor = null;

  toothStatus.replaceChildren(...Object.entries(toothLabels).map(([value, name]) => new Option(name, value)));
  procedureTooth.append(new Option(t('Nessun dente'), ''));
  for (const [label, numbers] of [['Permanente', permanentTeeth], [t('Decidua'), primaryTeeth]]) {
    const group = create('optgroup');
    group.label = label;
    group.append(...[...numbers].sort().map(number => new Option(number, number)));
    procedureTooth.append(group);
  }

  // Con più denti scelti il modulo propone di registrare la prestazione su tutti.
  // Il modulo della prestazione segue la selezione: un dente, più denti oppure nessuno.
  function syncProcedureTooth() {
    const option = [...procedureTooth.options].find(item => item.value === 'selection');
    if (selection.size < 2) {
      option?.remove();
      procedureTooth.value = tooth ?? '';
      return;
    }
    const text = t('Denti selezionati: {0}', [...selection].sort().join(', '));
    if (option) option.textContent = text;
    else {
      procedureTooth.prepend(new Option(text, 'selection'));
      procedureTooth.value = 'selection';
    }
  }

  function selectTooth(number, extend) {
    if (extend) {
      if (selection.has(number)) selection.delete(number);
      else selection.add(number);
      tooth = selection.has(number) ? number : [...selection].at(-1) ?? null;
    } else {
      selection = new Set([number]);
      tooth = number;
    }
    afterSelection();
  }

  function resetSelection() {
    selection = new Set();
    tooth = null;
  }

  function afterSelection() {
    setFeedback(toothForm.querySelector('.feedback'));
    syncProcedureTooth();
    updateTeeth();
    loadToothHistory();
  }

  function profileDirty() {
    return profileBase && (profileBase.medicalHistory !== history.value || profileBase.allergies !== allergies.value);
  }

  function updateControls() {
    for (const form of forms) form.querySelector('button[type="submit"]').disabled = !chart || saving;
    profileForm.querySelector('button[type="submit"]').disabled ||= !profileDirty() || profileStale;
    toothForm.querySelector('button[type="submit"]').disabled ||= !tooth;
    $('#clinical-tooth-plan').disabled = !canWrite || !chart || saving || !tooth;
    procedureForm.querySelector('button[type="submit"]').disabled ||= code.options.length === 0;
    toothStatus.disabled = !tooth;
    clearSelection.disabled = selection.size === 0;
    edentulous.hidden = !canWrite;
    edentulous.disabled = !chart || saving || Boolean(past);
    if (past) toothForm.querySelector('button[type="submit"]').disabled = true;
    for (const button of quickButtons.querySelectorAll('button')) button.disabled = !canWrite || !chart || saving;
    for (const button of batchBar.querySelectorAll('button')) button.disabled = saving;
    reload.disabled = saving;
    tools.refresh({ enabled: Boolean(chart) && !saving, hidden: (shownChart()?.layout ?? []).filter(item => item.hidden).map(item => item.tooth),
      workDates: (chart?.procedures ?? []).filter(entry => !entry.voidedAt).map(entry => entry.date) });
    progressOpen.disabled = !chart || content.hidden || saving;
    templatesButton.disabled = !canWrite || !chart || content.hidden || saving;
  }

  // Storia del dente selezionato: stati registrati, prestazioni e problemi, dal più recente.
  const toothHistory = $('#clinical-tooth-history');
  let toothHistoryToken = 0;
  async function loadToothHistory() {
    const token = ++toothHistoryToken;
    if (!tooth || !selectedPatient) {
      toothHistory.hidden = true;
      return;
    }
    try {
      const data = await request(path(selectedPatient) + '/teeth/' + tooth + '/history');
      if (token !== toothHistoryToken) return;
      const day = value => dayFormat.format(new Date(value.length === 10 ? value + 'T00:00:00Z' : value));
      const entries = [
        ...data.events.map(event => ({ when: event.recordedAt.slice(0, 10), text: t('Stato: {0}', toothLabels[event.status] ?? event.status) })),
        ...data.procedures.map(item => ({ when: item.date, text: (item.label ?? item.code) + (item.surfaces ? ' · ' + item.surfaces : '') + (item.note ? ' · ' + item.note : '') })),
        ...data.problems.map(problem => ({ when: problem.onset, text: t('Problema: {0}', problem.description) + (problem.status === 'resolved' ? ' · ' + t('risolto') : '') })),
      ].sort((a, b) => b.when.localeCompare(a.when));
      toothHistory.querySelector('h4').textContent = t('Storia del dente {0}', data.tooth);
      toothHistory.querySelector('ul').replaceChildren(...(entries.length ? entries.map(entry => {
        const item = create('li');
        item.append(create('strong', day(entry.when)), ' ' + entry.text);
        return item;
      }) : [create('li', t('Nessun evento registrato per questo dente.'))]));
      toothHistory.hidden = false;
    } catch {
      if (token === toothHistoryToken) toothHistory.hidden = true;
    }
  }

  const svg = $('#clinical-odontogram');
  const shownChart = () => past ?? chart;

  function describeTooth({ tooth: number, unerupted }, statuses, overlay) {
    const marks = overlay.get(number) ?? {};
    const details = [t('Dente {0}', number), unerupted ? t('non erotto') : t(toothLabels[statuses.get(number) ?? 'unrecorded']).toLowerCase()];
    if (marks.surfaces) details.push(t('superfici trattate {0}', marks.surfaces));
    else if (marks.treated) details.push(t('prestazioni registrate: {0}', marks.treated));
    // Il colore non basta: esistenti ed eseguite altrove si leggono anche nell'etichetta.
    const works = new Set([marks.whole, ...Object.values(marks.faces ?? {})]);
    for (const status of ['existing', 'existing-other']) if (works.has(status)) details.push(t(procedureStatusLabels[status]).toLowerCase());
    if (marks.planned) details.push(t('pianificato: {0}', marks.planned.join(', ')));
    if (marks.referred) details.push(t('riferito: {0}', marks.referred.join(', ')));
    if (marks.problems) details.push(t('problemi aperti: {0}', marks.problems.join(', ')));
    return { label: details.join(', '), selected: selection.has(number) };
  }

  const sceneInput = () => ({ view: dentition, teeth: shownChart()?.teeth, odontogram: shownChart()?.odontogram, layout: shownChart()?.layout,
    marks: shownChart()?.marks, sides: [t('Destra del paziente'), t('Sinistra del paziente')] });

  function updateTeeth({ syncSelection = true } = {}) {
    const statuses = new Map((shownChart()?.teeth ?? []).map(mark => [mark.tooth, mark.status]));
    const overlay = new Map((shownChart()?.odontogram ?? []).map(entry => [entry.tooth, entry]));
    renderSvg(svg, odontogramScene(sceneInput()), item => describeTooth(item, statuses, overlay));
    selectedLabel.textContent = selection.size > 1 ? t('Denti selezionati: {0}', [...selection].sort().join(', '))
      : tooth ? t('Dente selezionato · ') + tooth : t('Seleziona un dente.');
    log.render();
    if (syncSelection) toothStatus.value = new Map((chart?.teeth ?? []).map(mark => [mark.tooth, mark.status])).get(tooth) ?? 'unrecorded';
    updateControls();
  }

  // Un dente si sceglie con il clic o, da tastiera, con Invio o Spazio.
  svg.addEventListener('click', event => {
    const number = event.target.closest('[data-tooth]')?.dataset.tooth;
    if (number && tools.selecting()) selectTooth(number, multiple || event.ctrlKey || event.metaKey);
  });
  svg.addEventListener('keydown', event => {
    const number = event.target.closest('[data-tooth]')?.dataset.tooth;
    if (!number || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    selectTooth(number, multiple || event.ctrlKey || event.metaKey);
  });

  const tools = mountToothTools({ container: $('#clinical-tooth-tools'), dateContainer: $('#clinical-tooth-date'), svg, canWrite, canSaveImage,
    state: () => ({ selection, asOf: past?.date ?? null, patientName: subject.textContent, scene: sceneInput() }),
    send: ({ form, ...change }) => mutate(form, change),
    async saveImage(body) {
      await request('/api/patients/' + encodeURIComponent(selectedPatient.id) + '/documents', { method: 'POST', body });
      onDocumentsChange?.();
      summary.refresh();
    },
    onDate: showDate });

  let dateToken = 0;
  async function showDate(date) {
    const token = ++dateToken;
    if (!chart) return;
    try {
      const next = date ? await request(path(selectedPatient) + '/odontogram?date=' + date) : null;
      if (token !== dateToken || !chart) return;
      past = next;
      setFeedback(toothForm.querySelector('.feedback'));
    } catch (error) {
      if (token !== dateToken) return;
      setFeedback(toothForm.querySelector('.feedback'), error.message, true);
    }
    updateTeeth();
  }

  async function refreshOdontogram() {
    const patient = selectedPatient;
    if (!patient || !chart) return;
    try {
      const next = await request(path(patient));
      if (patient === selectedPatient && chart) {
        chart = { ...chart, odontogram: next.odontogram };
        updateTeeth({ syncSelection: false });
      }
    } catch {
      // L'odontogramma si riallinea alla prossima apertura della cartella.
    }
  }

  function renderDentition() {
    switches.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.dentition === dentition)));
    updateTeeth();
  }

  const isMixed = view => Boolean(view?.layout?.some(item => item.primary));

  function applyProfile(profile) {
    profileBase = profile;
    history.value = profile.medicalHistory;
    allergies.value = profile.allergies;
  }

  function renderChart(next, { syncTooth = false } = {}) {
    if (!profileDirty()) applyProfile(next.profile);
    // Una dentizione appena cambiata si vede subito; senza decidui segnati la vista mista torna alla permanente.
    if (JSON.stringify(next.layout?.filter(item => item.primary)) !== JSON.stringify(chart?.layout?.filter(item => item.primary))) {
      if (isMixed(next)) dentition = 'mixed';
      else if (dentition === 'mixed') dentition = 'permanent';
      switches.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.dentition === dentition)));
    }
    chart = next;
    past = null;
    dateToken += 1;
    // Versioni salvate dell'anamnesi, dalla più recente, con autore e data.
    const revisions = next.profileHistory ?? [];
    const historyBox = $('#clinical-profile-history');
    historyBox.hidden = revisions.length === 0;
    historyBox.querySelector('ul').replaceChildren(...revisions.map(item => {
      const row = create('li');
      row.append(create('strong', t('Versione {0} · {1} · {2}', item.version, new Date(item.savedAt).toLocaleString(), item.author)),
        create('p', t('Anamnesi') + ': ' + (item.medicalHistory || '—')), create('p', t('Allergie') + ': ' + (item.allergies || '—')));
      return row;
    }));
    updateTeeth({ syncSelection: syncTooth });
    appendHistory($('#clinical-note-log'), chart.notes, describeNote, entry => {
      if (entry.validatedAt || !canWrite || !can('clinical:sign')) return;
      const button = create('button', t('Valida nota'));
      button.type = 'button';
      button.addEventListener('click', () => mutate(noteForm, {
        suffix: '/notes/' + entry.id + '/validation', body: {}, message: t('Nota validata.'),
      }));
      return button;
    });
    renderNoteGroup();
    log.update(chart);
    renderPlanLines();
    const filtered = filterProcedures(chart.procedures, $('#clinical-procedure-filter').value);
    picked = new Set(chart.procedures.filter(entry => !entry.voidedAt && picked.has(entry.id)).map(entry => entry.id));
    renderBatch();
    appendHistory($('#clinical-procedure-log'), filtered, describeProcedure, entry => {
      const canVoid = can('clinical:void-procedure') && (entry.pendingCharge || entry.voidable);
      if (!canWrite || entry.voidedAt) return entry.revisions && revisionList(entry, chartProviders, formatTimestamp);
      // Annullamento motivato di una prestazione non ancora addebitata, anche se registrata dal completamento della visita.
      const box = create('span', undefined, 'clinical-void');
      if (entry.completable) {
        // Da eseguire → eseguita: la stessa prestazione diventa addebitabile, con la data di esecuzione.
        const doneOn = create('input');
        doneOn.type = 'date';
        doneOn.value = studioToday();
        doneOn.max = studioToday();
        doneOn.min = entry.date;
        doneOn.setAttribute('aria-label', t('Data di esecuzione'));
        const complete = create('button', t('Segna come eseguita'));
        complete.type = 'button';
        complete.addEventListener('click', () => mutate(procedureForm, {
          suffix: '/procedures/' + entry.id, method: 'PATCH', body: { action: 'complete', date: doneOn.value },
          message: t('Prestazione registrata come eseguita: da addebitare in Contabilità.'), accept: () => onBillingChange?.(),
        }));
        box.append(doneOn, complete);
      }
      box.append(...editControls(entry));
      if (entry.revisions) box.append(revisionList(entry, chartProviders, formatTimestamp));
      if (!canVoid) return box;
      const reason = create('input');
      reason.maxLength = 300;
      reason.placeholder = t('Motivo dell’annullamento');
      reason.setAttribute('aria-label', t('Motivo dell’annullamento'));
      const button = create('button', t('Annulla prestazione'));
      button.type = 'button';
      button.addEventListener('click', () => mutate(procedureForm, {
        suffix: '/procedures/' + entry.id, method: 'PATCH', body: { reason: reason.value }, message: t('Prestazione annullata.'),
        accept: () => onBillingChange?.(),
      }));
      box.append(reason, button);
      return box;
    });
    if (filtered.length === 0 && chart.procedures.length) $('#clinical-procedure-log').nextElementSibling.textContent = t('Nessuna prestazione con questo stato.');
    else $('#clinical-procedure-log').nextElementSibling.textContent = t('Nessuna prestazione registrata.');
    if (progressDialog.open) renderProgress();
  }

  const formatTimestamp = value => timestampFormat.format(new Date(value)) + ' UTC';
  const procedureName = entry => (entry.label ? t(entry.label) : entry.code) + (entry.tooth ? ' ' + entry.tooth : '');

  // Selezione della riga, modifica e passaggio a esistente o eseguita altrove.
  function editControls(entry) {
    const choose = create('label', undefined, 'clinical-pick');
    const box = create('input');
    box.type = 'checkbox';
    box.checked = picked.has(entry.id);
    box.setAttribute('aria-label', t('Seleziona {0}', procedureName(entry)));
    box.addEventListener('change', () => {
      if (box.checked) picked.add(entry.id);
      else picked.delete(entry.id);
      renderBatch();
    });
    choose.append(box);
    const edit = create('button', t('Modifica'));
    edit.type = 'button';
    edit.setAttribute('aria-label', t('Modifica {0}', procedureName(entry)));
    edit.addEventListener('click', () => editProcedures([entry]));
    const controls = [choose, edit];
    for (const [linked, action, text, message] of [[entry.visitGroup, 'ungroup-visits', 'Togli dalle più visite', 'Prestazione tolta dal gruppo di visite.'],
      [entry.labFeeOf, 'detach-lab', 'Scollega spesa di laboratorio', 'Spesa di laboratorio scollegata.']]) {
      if (!linked) continue;
      const button = create('button', t(text));
      button.type = 'button';
      button.addEventListener('click', () => changeLinks(procedureForm, { action, ids: [entry.id] }, t(message)));
      controls.push(button);
    }
    if (fullyEditable(entry)) {
      for (const [status, text] of [['existing', 'Segna esistente'], ['existing-other', 'Segna eseguita altrove']]) {
        if (entry.status === status) continue;
        const button = create('button', t(text));
        button.type = 'button';
        button.addEventListener('click', () => setProcedureStatus([entry], status));
        controls.push(button);
      }
    }
    return controls;
  }

  function renderBatch() {
    batchBar.hidden = !canWrite || picked.size === 0;
    batchBar.querySelector('span').textContent = t('{0} selezionate', picked.size);
    batchBar.querySelector('[data-batch="group-visits"]').hidden = picked.size < 2;
    batchBar.querySelector('[data-batch="lab-fee"]').hidden = picked.size < 2 || picked.size > 3;
  }

  function changeLinks(form, body, message, accept) {
    mutate(form, { suffix: '/procedure-links', body, message, onFailure: reloadAfterConflict, accept });
  }

  // Nota di gruppo: le prestazioni scelte si allegano alla nota in scrittura, con lo stesso tipo, modello e validazione delle altre.
  const noteGroup = $('#clinical-note-group');
  let noteProcedures = [];
  const groupEntries = () => (chart?.procedures ?? []).filter(entry => noteProcedures.includes(entry.id));
  function renderNoteGroup() {
    noteProcedures = groupEntries().filter(entry => !entry.voidedAt).map(entry => entry.id);
    noteGroup.hidden = !noteProcedures.length;
    noteGroup.querySelector('p').textContent = t('Nota di gruppo per: {0}', groupEntries().map(shortProcedure).join(', '));
    noteGroup.querySelector('label').hidden = !groupEntries().some(entry => entry.note);
  }
  function setNoteGroup(ids) {
    noteProcedures = ids;
    noteForm.elements.collectNotes.checked = false;
    renderNoteGroup();
  }
  function startGroupNote(entries) {
    if (entries.some(entry => entry.status) || new Set(entries.map(entry => entry.date)).size > 1 || new Set(entries.map(entry => entry.providerId ?? '')).size > 1) {
      setFeedback(procedureForm.querySelector('.feedback'), t('La nota di gruppo riguarda prestazioni eseguite nello stesso giorno dallo stesso operatore.'), true);
      return;
    }
    setFeedback(procedureForm.querySelector('.feedback'));
    setNoteGroup(entries.map(entry => entry.id));
    note.focus();
  }
  noteGroup.querySelector('button').addEventListener('click', () => setNoteGroup([]));
  noteForm.elements.collectNotes.addEventListener('change', event => {
    if (!event.target.checked) return;
    note.value = [note.value.trimEnd(), ...groupEntries().map(entry => entry.note)].filter(Boolean).join('\n');
    if (note.value.length > note.maxLength) setFeedback(noteForm.querySelector('.feedback'), t('La bozza supera i 2000 caratteri.'), true);
  });

  const versionsOf = entries => entries.map(entry => ({ id: entry.id, version: entry.version ?? 1 }));

  // Dopo un conflitto si rileggono le versioni: chiuso l'editor, la scheda mostra i valori attuali.
  async function reloadAfterConflict(error) {
    if (error.status !== 409) return;
    const patient = selectedPatient;
    try {
      const next = await request(path(patient));
      if (patient === selectedPatient && chart) renderChart(next);
    } catch {
      // Resta il messaggio del conflitto.
    }
  }

  function editProcedures(entries) {
    editor = openProcedureEditor({ container, entries, teeth: [...permanentTeeth, ...primaryTeeth].sort(), providers: chartProviders,
      save({ form, changes, close }) {
        mutate(form, {
          suffix: '/procedures', method: 'PATCH', body: { action: 'edit', items: versionsOf(entries), changes },
          onFailure: reloadAfterConflict,
          accept() {
            close();
            picked.clear();
            setFeedback(procedureForm.querySelector('.feedback'), entries.length > 1 ? t('Prestazioni modificate: {0}.', entries.length) : t('Prestazione modificata.'));
            onBillingChange?.();
          },
        });
      } });
  }

  function setProcedureStatus(entries, status) {
    const linked = entries.some(entry => entry.planId);
    mutate(procedureForm, {
      suffix: '/procedures', method: 'PATCH', body: { action: 'status', status, items: versionsOf(entries) },
      message: t('Stato aggiornato: {0}.', t(procedureStatusLabels[status]).toLowerCase())
        + (linked ? ' ' + t('La voce del piano di cura resta aperta: toglila dal piano se non serve più.') : ''),
      onFailure: reloadAfterConflict,
      accept() {
        picked.clear();
        onBillingChange?.();
      },
    });
  }

  // Voci aperte dei piani di trattamento: si riportano in Cartella come prestazioni da eseguire collegate, senza doppioni.
  function renderPlanLines() {
    const box = $('#clinical-plan-lines');
    const lines = chart?.planLines ?? [];
    box.hidden = !lines.length;
    box.querySelector('ul').replaceChildren(...lines.map(line => {
      const item = create('li');
      item.append(create('strong', (line.label ? t(line.label) : line.code) + (line.quantity > 1 ? ' × ' + line.quantity : '')),
        create('p', [t('Piano: {0}', line.planTitle), line.tooth && t('Dente {0}', line.tooth) + (line.surfaces ? ' ' + line.surfaces : ''),
          line.planStatus === 'accepted' ? t('Accettato') : t('Proposto')].filter(Boolean).join(' · '), 'clinical-meta'));
      if (canWrite) {
        const add = create('button', t('Registra da eseguire'));
        add.type = 'button';
        add.addEventListener('click', () => mutate(procedureForm, {
          suffix: '/procedures', body: { code: line.code, tooth: line.tooth, surfaces: line.surfaces ?? '', date: studioToday(), note: '',
            status: 'planned', planId: line.planId, planPosition: line.position },
          message: t('Prestazione da eseguire registrata.'),
        }));
        item.append(add);
      }
      return item;
    }));
  }

  function renderProgress() {
    if (!chart) return;
    const from = progressDialog.querySelector('[name="from"]').value;
    const to = progressDialog.querySelector('[name="to"]').value;
    const invalid = from && to && from > to;
    progressPrint.disabled = Boolean(invalid);
    progressReport.replaceChildren();
    setFeedback(progressFeedback, invalid ? t('La data finale precede quella iniziale.') : '', Boolean(invalid));
    if (invalid) return;
    progressReport.append(create('h3', t('Cronologia clinica')), create('p', subject.textContent));
    const period = [from && t('Dal') + ' ' + dayFormat.format(new Date(from + 'T00:00:00Z')),
      to && t('Al') + ' ' + dayFormat.format(new Date(to + 'T00:00:00Z'))].filter(Boolean).join(' · ');
    if (period) progressReport.append(create('p', period));
    if (progressDialog.querySelector('[name="includeProfile"]').checked) {
      progressReport.append(create('h4', t('Anamnesi')), create('p', chart.profile.medicalHistory || '—'),
        create('h4', t('Allergie')), create('p', chart.profile.allergies || '—'));
    }
    if (progressDialog.querySelector('[name="includeTeeth"]').checked) {
      progressReport.append(create('h4', t('Odontogramma FDI')), create('p', chart.teeth.map(({ tooth, status }) =>
        tooth + ' ' + toothLabels[status]).join(' · ') || '—'));
    }
    const events = create('ol', undefined, 'clinical-progress-events');
    for (const { entry, kind } of clinicalProgressEntries(chart, { from, to })) {
      const { heading, color, metadata, detail } = kind === 'note' ? describeNote(entry) : describeProcedure(entry);
      const item = create('li');
      item.append(entryHeading(heading ?? t('Nota clinica'), color), create('p', metadata));
      if (detail) item.append(create('p', detail));
      events.append(item);
    }
    progressReport.append(events.childElementCount ? events : create('p', t('Nessuna voce nel periodo selezionato.')));
  }

  function path(patient) {
    return '/api/patients/' + encodeURIComponent(patient.id) + '/clinical';
  }

  async function select(patient, { force = false } = {}) {
    if (!force && patient?.id === selectedPatient?.id) {
      // Tornando in Cartella: visite pianificate, piani e immagini possono essere cambiati negli altri moduli.
      if (chart) summary.refresh();
      return;
    }
    const token = ++generation;
    selectedPatient = patient;
    chart = null;
    noteTemplates.close();
    if (progressDialog.open) progressDialog.close();
    progressReport.replaceChildren();
    saving = false;
    profileBase = null;
    profileStale = false;
    resetSelection();
    syncProcedureTooth();
    picked.clear();
    setNoteGroup([]);
    examSheets.select(patient);
    editor?.close();
    toothHistoryToken++;
    toothHistory.hidden = true;
    dentition = 'permanent';
    past = null;
    dateToken += 1;
    tools.reset();
    content.hidden = true;
    retry.hidden = true;
    reload.hidden = true;
    subject.textContent = patient ? patient.firstName + ' ' + patient.lastName : '';
    for (const form of forms) {
      form.reset();
      setFeedback(form.querySelector('.feedback'));
    }
    surfacePicker.refresh();
    procedureDate.value = studioToday();
    updateControls();
    state.hidden = false;
    state.textContent = patient ? t('Caricamento cartella…') : t('Seleziona un paziente per aprire la cartella.');
    laboratory.select(patient);
    log.select(patient);
    summary.select(patient);
    if (!patient) {
      records.select(null);
      return;
    }
    try {
      const { catalog, providers, ...next } = await request(path(patient) + '?include=catalog');
      if (token !== generation) return;
      code.replaceChildren(...catalog.map(item => new Option(t(item.label) + ' · ' + item.code, item.code)));
      chartProviders = providers ?? [];
      const providerSelect = $('#clinical-procedure-provider');
      const chosenProvider = providerSelect.value;
      providerSelect.replaceChildren(new Option(t('Nessun operatore'), ''), ...(providers ?? []).map(item => new Option(item.name, item.id)));
      if ([...providerSelect.options].some(option => option.value === chosenProvider)) providerSelect.value = chosenProvider;
      renderChart(next, { syncTooth: true });
      renderDentition();
      await records.select(patient);
      if (token !== generation) return;
      state.hidden = true;
      content.hidden = false;
      updateControls();
    } catch (error) {
      if (token !== generation) return;
      state.textContent = error.message;
      retry.hidden = false;
    }
  }

  async function mutate(form, { suffix = '', method = 'POST', body, message, accept, onFailure, syncTooth = false }) {
    if (!chart || saving) return;
    const token = generation;
    const feedback = form.querySelector('.feedback');
    saving = true;
    updateControls();
    setFeedback(feedback);
    try {
      const next = await request(path(selectedPatient) + suffix, { method, body });
      if (token !== generation) return;
      accept?.(next);
      renderChart(next, { syncTooth });
      setFeedback(feedback, message);
      if (tooth) loadToothHistory();
    } catch (error) {
      if (token !== generation) return;
      onFailure?.(error);
      setFeedback(feedback, error.message, true);
    } finally {
      if (token === generation) {
        saving = false;
        updateControls();
      }
    }
  }

  profileForm.addEventListener('input', updateControls);
  templatesButton.addEventListener('click', () => noteTemplates.open());
  progressOpen.addEventListener('click', () => {
    if (!chart || progressOpen.disabled) return;
    for (const filter of progressDialog.querySelectorAll('input')) {
      if (filter.type === 'checkbox') filter.checked = false;
      else filter.value = '';
    }
    renderProgress();
    progressDialog.showModal();
  });
  progressDialog.addEventListener('input', renderProgress);
  progressDialog.querySelector('[data-close]').addEventListener('click', () => progressDialog.close());
  progressPrint.addEventListener('click', () => {
    if (!chart || !progressDialog.open || progressPrint.disabled) return;
    document.body.querySelector(':scope > .clinical-print-sheet')?.remove();
    const sheet = progressReport.cloneNode(true);
    sheet.classList.add('clinical-print-sheet');
    document.body.append(sheet);
    window.addEventListener('afterprint', () => sheet.remove(), { once: true });
    window.print();
  });
  profileForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!profileBase || !profileDirty() || profileStale) return;
    const input = { medicalHistory: history.value, allergies: allergies.value, version: profileBase.version };
    mutate(profileForm, {
      method: 'PATCH', body: input, message: t('Anamnesi salvata.'),
      accept({ profile }) {
        const historyEdited = history.value !== input.medicalHistory;
        const allergiesEdited = allergies.value !== input.allergies;
        profileBase = profile;
        if (!historyEdited) history.value = profile.medicalHistory;
        if (!allergiesEdited) allergies.value = profile.allergies;
      },
      onFailure(error) {
        if (error.status !== 409) return;
        profileStale = true;
        reload.hidden = false;
      },
    });
  });
  retry.addEventListener('click', () => select(selectedPatient, { force: true }));
  reload.addEventListener('click', () => select(selectedPatient, { force: true }));
  noteForm.addEventListener('submit', event => {
    event.preventDefault();
    const text = note.value;
    if (!text.trim()) {
      setFeedback(noteForm.querySelector('.feedback'), t('Scrivi una nota per continuare.'), true);
      note.focus();
      return;
    }
    mutate(noteForm, {
      suffix: '/notes', body: { text, ...(noteType.value && { typeId: noteType.value }),
        ...(noteProcedures.length && { procedures: versionsOf(groupEntries()), collectNotes: noteForm.elements.collectNotes.checked }) },
      message: noteProcedures.length ? t('Nota di gruppo aggiunta.') : t('Nota aggiunta.'), onFailure: reloadAfterConflict,
      accept() {
        if (note.value === text) note.value = '';
        noteProcedures = [];
        noteForm.elements.collectNotes.checked = false;
        picked.clear();
      },
    });
  });
  for (const button of switches) {
    button.addEventListener('click', () => {
      if (dentition === button.dataset.dentition) return;
      dentition = button.dataset.dentition;
      resetSelection();
      setFeedback(toothForm.querySelector('.feedback'));
      syncProcedureTooth();
      renderDentition();
    });
  }
  multiSelect.addEventListener('click', () => {
    multiple = !multiple;
    multiSelect.setAttribute('aria-pressed', String(multiple));
  });
  clearSelection.addEventListener('click', () => {
    resetSelection();
    afterSelection();
  });
  // Edentulia: tutti i denti permanenti assenti in un solo salvataggio.
  edentulous.addEventListener('click', () => {
    if (!window.confirm(t('Segnare come assenti tutti i 32 denti permanenti?'))) return;
    mutate(toothForm, {
      suffix: '/teeth', method: 'PUT', body: { teeth: permanentTeeth, status: 'missing' },
      message: t('Edentulia registrata: 32 denti assenti.'), syncTooth: true,
    });
  });
  batchBar.addEventListener('click', event => {
    const action = event.target.closest('[data-batch]')?.dataset.batch;
    if (!action || !chart) return;
    const entries = chart.procedures.filter(entry => picked.has(entry.id));
    if (action === 'edit') editProcedures(entries);
    else if (action === 'group-note') startGroupNote(entries);
    else if (action === 'group-visits') {
      changeLinks(procedureForm, { action, ids: entries.map(entry => entry.id) }, t('Prestazioni riunite in più visite.'), () => picked.clear());
    } else if (action === 'lab-fee') {
      editor = openLabFeeDialog({ container, entries, save({ form, parentId, ids, close }) {
        changeLinks(form, { action: 'attach-lab', parentId, ids }, '', () => {
          close();
          picked.clear();
          setFeedback(procedureForm.querySelector('.feedback'), t('Spesa di laboratorio collegata.'));
        });
      } });
    }
    else if (action === 'clear') {
      picked.clear();
      renderChart(chart);
    } else setProcedureStatus(entries, action);
  });
  toothStatus.addEventListener('change', () => setFeedback(toothForm.querySelector('.feedback')));
  // Dall'odontogramma: prepara il modulo delle prestazioni come «da eseguire» sul dente selezionato.
  $('#clinical-tooth-plan').addEventListener('click', () => {
    if (!tooth) return;
    procedureTooth.value = selection.size > 1 ? 'selection' : tooth;
    $('#clinical-procedure-status').value = 'planned';
    procedureDate.value = studioToday();
    code.focus();
    setFeedback(procedureForm.querySelector('.feedback'), t('Scegli la prestazione da eseguire sul dente {0} e registrala.', [...selection].sort().join(', ')));
  });
  $('#clinical-procedure-filter').addEventListener('change', () => chart && renderChart(chart));
  toothForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!tooth) return;
    const status = toothStatus.value;
    const registeredTooth = tooth;
    const teeth = [...selection].sort();
    mutate(toothForm, {
      suffix: '/teeth', method: 'PUT', body: teeth.length > 1 ? { teeth, status } : { tooth, status },
      message: teeth.length > 1 ? t('Stato registrato per {0} denti.', teeth.length) : t('Stato registrato per il dente ') + tooth + '.',
      accept(next) {
        if (tooth !== registeredTooth || toothStatus.value !== status) return;
        toothStatus.value = next.teeth.find(mark => mark.tooth === tooth)?.status ?? 'unrecorded';
      },
    });
  });
  procedureForm.addEventListener('submit', event => {
    event.preventDefault();
    registerProcedures({ code: code.value }, 1);
  });

  // Valori comuni del modulo, su un dente o su tutti quelli selezionati.
  function registerProcedures(work, codes) {
    const onSelection = procedureTooth.value === 'selection';
    const body = {
      ...work, ...(onSelection ? { teeth: [...selection].sort() } : { tooth: procedureTooth.value }),
      date: procedureDate.value, note: procedureNote.value,
      status: $('#clinical-procedure-status').value, providerId: $('#clinical-procedure-provider').value || null,
      surfaces: readSurfaces(procedureSurfaces),
      ...Object.fromEntries(Object.entries(procedureDetailInputs).filter(([, input]) => input.value).map(([name, input]) => [name, input.value])),
    };
    const count = codes * (onSelection ? selection.size : 1);
    mutate(procedureForm, {
      suffix: '/procedures', body, message: count > 1 ? t('Prestazioni registrate: {0}.', count) : t('Prestazione registrata.'),
      accept() {
        if (procedureNote.value === body.note) procedureNote.value = '';
        // Diagnosi, prognosi e priorità valgono per la sola prestazione appena registrata.
        for (const [name, input] of Object.entries(procedureDetailInputs)) if (input.value === (body[name] ?? '')) input.value = '';
        onBillingChange?.();
      },
    });
  }

  function registerQuick(entry) {
    if (!canWrite || !chart) return;
    if (!procedureDate.reportValidity()) return;
    registerProcedures({ codes: entry.codes }, entry.codes.length);
  }
  return { select, refreshSummary: () => summary.refresh() };
}
