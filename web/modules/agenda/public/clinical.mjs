import { locale, t, translateMarkup } from './i18n.mjs';
import { mountClinicalRecords } from './clinical-records.mjs';

const dentitions = {
  permanent: [['18', '17', '16', '15', '14', '13', '12', '11'], ['21', '22', '23', '24', '25', '26', '27', '28'],
    ['48', '47', '46', '45', '44', '43', '42', '41'], ['31', '32', '33', '34', '35', '36', '37', '38']],
  primary: [['55', '54', '53', '52', '51'], ['61', '62', '63', '64', '65'],
    ['85', '84', '83', '82', '81'], ['71', '72', '73', '74', '75']],
};
const toothLabels = { unrecorded: t('Non registrato'), present: 'Presente', missing: t('Assente'), observed: t('Da osservare') };
const procedureLabels = { 'DEMO-VISITA': t('Visita'), 'DEMO-IGIENE': t('Igiene'), 'DEMO-RESTAURO': t('Restauro') };
const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const timestampFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const utcDate = () => new Date().toISOString().slice(0, 10);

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

function appendHistory(list, entries, describe, actionFor) {
  list.replaceChildren();
  for (const entry of entries) {
    const { heading, metadata, detail } = describe(entry);
    const item = create('li');
    if (heading) item.append(create('strong', heading));
    if (metadata) item.append(create('p', metadata, 'clinical-meta'));
    if (detail) item.append(create('p', detail, 'clinical-detail'));
    const action = actionFor?.(entry);
    if (action) item.append(action);
    list.append(item);
  }
  list.hidden = entries.length === 0;
  list.nextElementSibling.hidden = entries.length > 0;
}

export function mountClinical({ request, container }) {
  container.classList.add('clinical-chart');
  container.setAttribute('aria-labelledby', 'clinical-title');
  container.innerHTML = translateMarkup(`
    <header class="schedule-head">
      <div>
        <h2 id="clinical-title">Cartella clinica</h2>
        <p id="clinical-subject" class="clinical-meta"></p>
      </div>
    </header>
    <p id="clinical-state" class="clinical-state" role="status">Seleziona un paziente per aprire la cartella.</p>
    <button id="clinical-retry" class="clinical-retry" type="button" hidden>Riprova</button>
    <div id="clinical-content" class="clinical-content" hidden>
      <section class="clinical-card clinical-teeth" aria-labelledby="clinical-teeth-title">
        <div class="clinical-card-head">
          <h3 id="clinical-teeth-title">Odontogramma FDI</h3>
          <div class="clinical-dentitions" role="group" aria-label="Tipo di dentizione">
            <button type="button" aria-pressed="true" data-dentition="permanent">Permanente</button>
            <button type="button" aria-pressed="false" data-dentition="primary">Decidua</button>
          </div>
        </div>
        <div class="clinical-odontogram-scroll" role="region" aria-label="Arcate dentali" tabindex="0">
          <div class="clinical-odontogram">
            <div class="clinical-quadrant-labels" aria-hidden="true"><span>Destra del paziente</span><span>Sinistra del paziente</span></div>
            <div id="clinical-arch-upper" class="clinical-arch" role="group" aria-label="Arcata superiore"></div>
            <div id="clinical-arch-lower" class="clinical-arch" role="group" aria-label="Arcata inferiore"></div>
          </div>
        </div>
        <ul class="clinical-legend" aria-label="Legenda odontogramma">
          <li data-status="unrecorded">Non registrato</li><li data-status="present">Presente</li>
          <li data-status="missing">Assente</li><li data-status="observed">Da osservare</li>
        </ul>
        <form id="clinical-tooth-form" class="clinical-tooth-form">
          <p id="clinical-selected-tooth" class="clinical-meta" aria-live="polite">Seleziona un dente.</p>
          <div class="clinical-tooth-controls">
            <label for="clinical-tooth-status">Stato del dente</label>
            <select id="clinical-tooth-status" disabled></select>
            <button class="primary" type="submit" disabled>Registra stato</button>
          </div>
          <p class="feedback" role="status" hidden></p>
        </form>
      </section>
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
      </section>
      <section class="clinical-card" aria-labelledby="clinical-procedures-title">
        <h3 id="clinical-procedures-title">Prestazioni eseguite</h3>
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
          <label for="clinical-procedure-note">Nota della prestazione</label>
          <textarea id="clinical-procedure-note" rows="2" maxlength="1000"></textarea>
          <button class="primary" type="submit">Registra prestazione</button>
          <p class="feedback" role="status" hidden></p>
        </form>
        <ul id="clinical-procedure-log" class="clinical-history" aria-label="Registro delle prestazioni"></ul>
        <p class="clinical-empty">Nessuna prestazione registrata.</p>
      </section>
      <section class="clinical-card" aria-labelledby="clinical-notes-title">
        <h3 id="clinical-notes-title">Note cliniche</h3>
        <form id="clinical-note-form" class="clinical-fields">
          <label for="clinical-note">Nota clinica</label>
          <textarea id="clinical-note" rows="3" maxlength="2000" required></textarea>
          <button class="primary" type="submit">Aggiungi nota</button>
          <p class="feedback" role="status" hidden></p>
        </form>
        <ul id="clinical-note-log" class="clinical-history" aria-label="Cronologia delle note"></ul>
        <p class="clinical-empty">Nessuna nota registrata.</p>
      </section>
      <div id="clinical-records" class="clinical-records"></div>
    </div>`);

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
  const code = $('#clinical-procedure');
  const procedureDate = $('#clinical-procedure-date');
  const procedureTooth = $('#clinical-procedure-tooth');
  const procedureNote = $('#clinical-procedure-note');
  const procedureSurfaces = $('#clinical-procedure-surfaces');
  const records = mountClinicalRecords({ request, container: $('#clinical-records') });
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
  let toothButtons = [];

  toothStatus.replaceChildren(...Object.entries(toothLabels).map(([value, name]) => new Option(name, value)));
  procedureTooth.append(new Option(t('Nessun dente'), ''));
  for (const [label, numbers] of [['Permanente', dentitions.permanent], [t('Decidua'), dentitions.primary]]) {
    const group = create('optgroup');
    group.label = label;
    group.append(...numbers.flat().sort().map(number => new Option(number, number)));
    procedureTooth.append(group);
  }

  function profileDirty() {
    return profileBase && (profileBase.medicalHistory !== history.value || profileBase.allergies !== allergies.value);
  }

  function updateControls() {
    for (const form of forms) form.querySelector('button[type="submit"]').disabled = !chart || saving;
    profileForm.querySelector('button[type="submit"]').disabled ||= !profileDirty() || profileStale;
    toothForm.querySelector('button[type="submit"]').disabled ||= !tooth;
    procedureForm.querySelector('button[type="submit"]').disabled ||= code.options.length === 0;
    toothStatus.disabled = !tooth;
    reload.disabled = saving;
  }

  function updateTeeth({ syncSelection = true } = {}) {
    const statuses = new Map((chart?.teeth ?? []).map(mark => [mark.tooth, mark.status]));
    for (const button of toothButtons) {
      const number = button.dataset.tooth;
      const status = statuses.get(number) ?? 'unrecorded';
      button.dataset.status = status;
      button.setAttribute('aria-label', 'Dente ' + number + ', ' + toothLabels[status].toLowerCase());
      button.setAttribute('aria-pressed', String(number === tooth));
    }
    selectedLabel.textContent = tooth ? t('Dente selezionato · ') + tooth : t('Seleziona un dente.');
    if (syncSelection) toothStatus.value = statuses.get(tooth) ?? 'unrecorded';
    updateControls();
  }

  function renderDentition() {
    toothButtons = [];
    switches.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.dentition === dentition)));
    const quadrants = dentitions[dentition];
    for (const [arch, groups] of [
      [$('#clinical-arch-upper'), quadrants.slice(0, 2)],
      [$('#clinical-arch-lower'), quadrants.slice(2)],
    ]) {
      const sides = groups.map(numbers => {
        const group = create('div', undefined, 'clinical-quadrant');
        for (const number of numbers) {
          const button = create('button', undefined, 'clinical-tooth');
          button.type = 'button';
          button.dataset.tooth = number;
          const icon = create('span', undefined, 'clinical-tooth-shape');
          icon.setAttribute('aria-hidden', 'true');
          button.append(icon, create('span', number));
          button.addEventListener('click', () => {
            tooth = number;
            setFeedback(toothForm.querySelector('.feedback'));
            updateTeeth();
          });
          toothButtons.push(button);
          group.append(button);
        }
        return group;
      });
      arch.replaceChildren(...sides);
    }
    updateTeeth();
  }

  function applyProfile(profile) {
    profileBase = profile;
    history.value = profile.medicalHistory;
    allergies.value = profile.allergies;
  }

  function renderChart(next, { syncTooth = false } = {}) {
    if (!profileDirty()) applyProfile(next.profile);
    chart = next;
    updateTeeth({ syncSelection: syncTooth });
    appendHistory($('#clinical-note-log'), chart.notes, entry => ({
      metadata: timestampFormat.format(new Date(entry.createdAt)) + ' UTC'
        + (entry.validatedAt ? ' · ' + t('Validata da {0} il {1}', entry.validatedBy,
          timestampFormat.format(new Date(entry.validatedAt)) + ' UTC') : ''),
      detail: entry.text,
    }), entry => {
      if (entry.validatedAt) return;
      const button = create('button', t('Valida nota'));
      button.type = 'button';
      button.addEventListener('click', () => mutate(noteForm, {
        suffix: '/notes/' + entry.id + '/validation', body: {}, message: t('Nota validata.'),
      }));
      return button;
    });
    appendHistory($('#clinical-procedure-log'), chart.procedures, entry => ({
      heading: (entry.label ? t(entry.label) : procedureLabels[entry.code] ?? entry.code)
        + (entry.quantity ? ' × ' + entry.quantity : ''),
      metadata: dayFormat.format(new Date(entry.date + 'T00:00:00Z')) + (entry.tooth ? t(' · Dente ') + entry.tooth : '')
        + (entry.surfaces ? ' ' + entry.surfaces : ''),
      detail: entry.note,
    }));
  }

  function path(patient) {
    return '/api/patients/' + encodeURIComponent(patient.id) + '/clinical';
  }

  async function select(patient, { force = false } = {}) {
    if (!force && patient?.id === selectedPatient?.id) return;
    const token = ++generation;
    selectedPatient = patient;
    chart = null;
    saving = false;
    profileBase = null;
    profileStale = false;
    tooth = null;
    dentition = 'permanent';
    content.hidden = true;
    retry.hidden = true;
    reload.hidden = true;
    subject.textContent = patient ? patient.firstName + ' ' + patient.lastName : '';
    for (const form of forms) {
      form.reset();
      setFeedback(form.querySelector('.feedback'));
    }
    procedureDate.value = utcDate();
    updateControls();
    state.hidden = false;
    state.textContent = patient ? t('Caricamento cartella…') : t('Seleziona un paziente per aprire la cartella.');
    if (!patient) {
      records.select(null);
      return;
    }
    try {
      const { catalog, ...next } = await request(path(patient) + '?include=catalog');
      if (token !== generation) return;
      code.replaceChildren(...catalog.map(item => new Option(t(item.label) + ' · ' + item.code, item.code)));
      renderDentition();
      renderChart(next, { syncTooth: true });
      await records.select(patient);
      if (token !== generation) return;
      state.hidden = true;
      content.hidden = false;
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
      suffix: '/notes', body: { text }, message: t('Nota aggiunta.'),
      accept() { if (note.value === text) note.value = ''; },
    });
  });
  for (const button of switches) {
    button.addEventListener('click', () => {
      if (dentition === button.dataset.dentition) return;
      dentition = button.dataset.dentition;
      tooth = null;
      setFeedback(toothForm.querySelector('.feedback'));
      renderDentition();
    });
  }
  toothStatus.addEventListener('change', () => setFeedback(toothForm.querySelector('.feedback')));
  toothForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!tooth) return;
    const status = toothStatus.value;
    const registeredTooth = tooth;
    mutate(toothForm, {
      suffix: '/teeth', method: 'PUT', body: { tooth, status }, message: t('Stato registrato per il dente ') + tooth + '.',
      accept(next) {
        if (tooth !== registeredTooth || toothStatus.value !== status) return;
        toothStatus.value = next.teeth.find(mark => mark.tooth === tooth)?.status ?? 'unrecorded';
      },
    });
  });
  procedureForm.addEventListener('submit', event => {
    event.preventDefault();
    const body = {
      code: code.value, tooth: procedureTooth.value, date: procedureDate.value, note: procedureNote.value,
      surfaces: [...new Set(procedureSurfaces.value.toUpperCase().replace(/[^MODBLVP]/g, ''))].join(''),
    };
    mutate(procedureForm, {
      suffix: '/procedures', body, message: t('Prestazione registrata.'),
      accept() { if (procedureNote.value === body.note) procedureNote.value = ''; },
    });
  });
  return { select };
}
