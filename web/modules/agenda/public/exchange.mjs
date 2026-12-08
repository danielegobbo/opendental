import { t, translateMarkup } from './i18n.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const validId = value => typeof value === 'string' && uuid.test(value);
const validTimestamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const noRepeatedIds = entries => new Set(entries.map(entry => entry.id)).size === entries.length;

export function readExchange(source) {
  const data = JSON.parse(source);
  if (data?.schema !== 'opendental-web.patient-exchange' || data.version !== 1 || !validId(data.subjectId)
    || !validTimestamp(data.exportedAt) || !Array.isArray(data.appointments) || !Array.isArray(data.procedures)) {
    throw new TypeError('Formato di scambio non valido.');
  }
  const validAppointment = entry => validId(entry?.id) && validTimestamp(entry.beginsAt)
    && Number.isSafeInteger(entry.durationMinutes) && entry.durationMinutes > 0 && entry.durationMinutes % 5 === 0
    && typeof entry.operatoryId === 'string' && entry.operatoryId.length > 0
    && ['scheduled', 'broken', 'completed'].includes(entry.status);
  const validProcedure = entry => validId(entry?.id) && typeof entry.code === 'string' && entry.code.length > 0
    && typeof entry.tooth === 'string' && typeof entry.date === 'string' && validTimestamp(entry.date + 'T00:00:00.000Z');
  if (!data.appointments.every(validAppointment) || !data.procedures.every(validProcedure)
    || !noRepeatedIds(data.appointments) || !noRepeatedIds(data.procedures)) {
    throw new TypeError('Il file contiene record non validi o duplicati.');
  }
  return { subjectId: data.subjectId, appointments: data.appointments.length, procedures: data.procedures.length };
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function setFeedback(node, text = '', error = false) {
  node.textContent = text;
  node.classList.toggle('error', error);
  node.hidden = !text;
}

const todayUtc = () => new Date().toISOString().slice(0, 10);

export function mountExchange({ request, container, canImport = true }) {
  container.classList.add('schedule');
  container.setAttribute('aria-labelledby', 'exchange-title');
  container.innerHTML = translateMarkup(`
    <header class="schedule-head"><h2 id="exchange-title">Scambio dati</h2></header>
    <div class="exchange-content">
      <section class="exchange-card" aria-labelledby="exchange-export-title">
        <h3 id="exchange-export-title">Esporta il paziente</h3>
        <p>Esporta gli appuntamenti e le prestazioni dimostrative del paziente in JSON, con formato versione 1.</p>
        <p class="muted">L’esportazione contiene gli identificativi e i dati operativi. Nome, recapiti, note, allegati e movimenti contabili sono esclusi.</p>
        <p id="exchange-patient" role="status">Seleziona un paziente per esportare.</p>
        <fieldset class="exchange-options" id="exchange-options" hidden>
          <legend>Includi anche</legend>
          <label><input type="checkbox" value="plans"> Piani di cura (codici e quantità)</label>
          <label><input type="checkbox" value="recalls"> Richiami aperti (solo scadenze)</label>
        </fieldset>
        <a id="exchange-download" class="exchange-download" download hidden>Scarica JSON</a>
        <a id="exchange-fhir" class="exchange-download" download hidden>Scarica FHIR R4</a>
        <a id="exchange-hl7" class="exchange-download" download hidden>Scarica HL7 v2 (ADT^A04)</a>
        <p class="muted">Il formato FHIR R4 (Bundle di tipo collection) include anagrafica, appuntamenti, prestazioni con dente FDI e, se il ruolo consente la cartella, le allergie.</p>
      </section>
      <section class="exchange-card" aria-labelledby="exchange-import-title">
        <h3 id="exchange-import-title">Importa nel paziente selezionato</h3>
        <p class="muted">Carica un file versione 1. L’anteprima controlla formato, poltrone, sovrapposizioni in agenda, codici del listino e identificativi già presenti. L’importazione scrive tutto o niente; ripeterla non crea duplicati.</p>
        <form id="exchange-import-form" class="fields">
          <label>File di scambio <input type="file" accept=".json,application/json" required></label>
          <button type="submit">Verifica file</button>
          <p class="feedback" role="status" hidden></p>
        </form>
        <div id="exchange-preview" class="exchange-preview" hidden>
          <dl>
            <div><dt>Appuntamenti da importare</dt><dd data-field="createAppointments"></dd></div>
            <div><dt>Prestazioni da importare</dt><dd data-field="createProcedures"></dd></div>
            <div><dt>Appuntamenti già presenti</dt><dd data-field="existingAppointments"></dd></div>
            <div><dt>Prestazioni già presenti</dt><dd data-field="existingProcedures"></dd></div>
          </dl>
          <ul class="exchange-warnings" role="list"></ul>
          <ul class="exchange-errors" role="list"></ul>
          <button type="button" id="exchange-import" class="primary" disabled>Importa</button>
          <p class="feedback" id="exchange-import-feedback" role="status" hidden></p>
        </div>
      </section>
      <section class="exchange-card" aria-labelledby="exchange-patients-title" id="exchange-patients-card">
        <h3 id="exchange-patients-title">Importa anagrafiche da CSV</h3>
        <p class="muted">Colonne riconosciute: firstName, lastName (obbligatorie), birthDate (AAAA-MM-GG), phone, email, address, city, postalCode, country, reference. Separatore virgola o punto e virgola, massimo 500 righe. I possibili duplicati vengono saltati; con righe errate non si importa nulla.</p>
        <form id="exchange-patients-form" class="fields">
          <label>File CSV <input type="file" accept=".csv,text/csv" required></label>
          <button type="submit">Verifica file</button>
        </form>
        <div id="exchange-patients-preview" class="exchange-preview" hidden>
          <p data-field="summary"></p>
          <ul class="exchange-errors" role="list"></ul>
          <button type="button" id="exchange-patients-import" class="primary">Importa anagrafiche</button>
        </div>
        <p class="feedback" id="exchange-patients-feedback" role="status" hidden></p>
      </section>
      <section class="exchange-card" aria-labelledby="exchange-agenda-title">
        <h3 id="exchange-agenda-title">Esporta l’agenda</h3>
        <p class="muted">CSV con identificativo, inizio UTC, durata, poltrona, stato e identificativo paziente. Nessun nominativo. Massimo 31 giorni.</p>
        <form id="exchange-agenda-form" class="exchange-range">
          <label>Dal <input name="from" type="date" required></label>
          <label>Al <input name="to" type="date" required></label>
          <button type="submit">Scarica CSV agenda</button>
          <button type="submit" value="ics">Scarica iCalendar</button>
          <p class="feedback" role="status" hidden></p>
        </form>
      </section>
    </div>`);
  const $ = selector => container.querySelector(selector);
  const name = $('#exchange-patient');
  const download = $('#exchange-download');
  const options = $('#exchange-options');
  const form = $('#exchange-import-form');
  const input = form.querySelector('input');
  const feedback = form.querySelector('[role="status"]');
  const preview = $('#exchange-preview');
  const importButton = $('#exchange-import');
  const importFeedback = $('#exchange-import-feedback');
  const agendaForm = $('#exchange-agenda-form');
  let generation = 0;
  let selected;
  let pending = null;

  function exportUrl() {
    const include = [...options.querySelectorAll('input:checked')].map(box => box.value);
    return '/api/patients/' + encodeURIComponent(selected.id) + '/exchange.json' + (include.length ? '?include=' + include.join(',') : '');
  }

  function resetImport() {
    generation++;
    pending = null;
    preview.hidden = true;
    importButton.disabled = true;
    setFeedback(feedback);
    setFeedback(importFeedback);
  }

  function showPreview(result) {
    for (const cell of preview.querySelectorAll('[data-field]')) cell.textContent = result.summary[cell.dataset.field];
    preview.querySelector('.exchange-warnings').replaceChildren(...result.warnings.map(text => element('li', t(text))));
    preview.querySelector('.exchange-errors').replaceChildren(...result.errors.map(text => element('li', text)));
    const nothing = result.summary.createAppointments + result.summary.createProcedures === 0;
    importButton.disabled = !result.ok || nothing || !canImport;
    importButton.hidden = !canImport;
    preview.hidden = false;
    setFeedback(feedback, result.ok
      ? t(nothing ? 'Il file è valido e tutti i record sono già presenti.' : 'Anteprima pronta. Controlla i dati e conferma l’importazione.')
      : t('Il file contiene errori: correggili prima di importare.'), !result.ok);
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const file = input.files[0];
    if (!file || !selected) return;
    resetImport();
    const token = generation;
    try {
      if (file.size > 512 * 1024) throw new TypeError(t('Scegli un file di massimo 512 KiB.'));
      const data = JSON.parse(await file.text());
      readExchange(JSON.stringify(data));
      const result = await request('/api/patients/' + encodeURIComponent(selected.id) + '/exchange/preview', { method: 'POST', body: data });
      if (token !== generation) return;
      pending = data;
      showPreview(result);
    } catch (error) {
      if (token !== generation) return;
      setFeedback(feedback, error instanceof SyntaxError ? t('Formato di scambio non valido.') : t(error.message), true);
    }
  });
  importButton.addEventListener('click', async () => {
    if (!pending || !selected) return;
    const token = generation;
    importButton.disabled = true;
    try {
      const { imported } = await request('/api/patients/' + encodeURIComponent(selected.id) + '/exchange/import', { method: 'POST', body: pending });
      if (token !== generation) return;
      pending = null;
      setFeedback(importFeedback, t('Importazione completata: {0} appuntamenti e {1} prestazioni.', imported.createAppointments, imported.createProcedures));
    } catch (error) {
      if (token !== generation) return;
      setFeedback(importFeedback, error.message + (error.details?.errors?.length ? ' ' + error.details.errors.join(' ') : ''), true);
    }
  });
  input.addEventListener('change', resetImport);
  options.addEventListener('change', () => { if (selected) download.href = exportUrl(); });
  agendaForm.elements.from.value = todayUtc();
  agendaForm.elements.to.value = todayUtc();
  agendaForm.addEventListener('submit', event => {
    event.preventDefault();
    const { from, to } = agendaForm.elements;
    const span = (Date.parse(to.value) - Date.parse(from.value)) / 86_400_000;
    const message = agendaForm.querySelector('.feedback');
    if (!(span >= 0 && span <= 30)) {
      setFeedback(message, t('Scegli un intervallo valido da 1 a 31 giorni.'), true);
      return;
    }
    setFeedback(message);
    const link = element('a');
    link.href = '/api/exchange/agenda.' + (event.submitter?.value === 'ics' ? 'ics' : 'csv') + '?from=' + from.value + '&to=' + to.value;
    link.download = '';
    link.click();
  });
  const fhir = $('#exchange-fhir');
  const patientsForm = $('#exchange-patients-form');
  const patientsPreview = $('#exchange-patients-preview');
  const patientsFeedback = $('#exchange-patients-feedback');
  const patientsImport = $('#exchange-patients-import');
  let patientsCsv = null;
  patientsImport.hidden = !canImport;
  patientsForm.querySelector('input').addEventListener('change', () => { patientsPreview.hidden = true; patientsCsv = null; setFeedback(patientsFeedback); });
  patientsForm.addEventListener('submit', async event => {
    event.preventDefault();
    const file = patientsForm.querySelector('input').files[0];
    if (!file) return;
    patientsPreview.hidden = true;
    try {
      const csv = await file.text();
      const { summary, rows } = await request('/api/exchange/patients/preview', { method: 'POST', body: { csv } });
      patientsCsv = csv;
      patientsPreview.querySelector('[data-field="summary"]').textContent =
        t('Righe {0}: nuove {1}, duplicati saltati {2}, errori {3}.', summary.total, summary.new, summary.duplicate, summary.error);
      patientsPreview.querySelector('.exchange-errors').replaceChildren(...rows.filter(row => row.status !== 'new')
        .map(row => element('li', t('Riga {0}: {1}', row.line, t(row.message)))));
      patientsImport.disabled = summary.error > 0 || summary.new === 0;
      patientsPreview.hidden = false;
      setFeedback(patientsFeedback);
    } catch (error) {
      setFeedback(patientsFeedback, error.message, true);
    }
  });
  patientsImport.addEventListener('click', async () => {
    if (!patientsCsv) return;
    patientsImport.disabled = true;
    try {
      const { summary } = await request('/api/exchange/patients/import', { method: 'POST', body: { csv: patientsCsv } });
      patientsCsv = null;
      patientsPreview.hidden = true;
      patientsForm.reset();
      setFeedback(patientsFeedback, t('Anagrafiche importate: {0}.', summary.new));
    } catch (error) {
      setFeedback(patientsFeedback, error.message, true);
      patientsImport.disabled = false;
    }
  });
  form.hidden = false;
  return {
    select(patient) {
      selected = patient;
      resetImport();
      form.reset();
      download.hidden = !patient;
      fhir.hidden = !patient;
      $('#exchange-hl7').hidden = !patient;
      options.hidden = !patient;
      form.querySelector('button').disabled = !patient;
      if (!patient) {
        name.textContent = t('Seleziona un paziente per esportare.');
        download.removeAttribute('href');
        return;
      }
      name.textContent = patient.firstName + ' ' + patient.lastName;
      download.href = exportUrl();
      fhir.href = '/api/patients/' + encodeURIComponent(patient.id) + '/exchange.fhir.json';
      $('#exchange-hl7').href = '/api/patients/' + encodeURIComponent(patient.id) + '/exchange.hl7';
    },
  };
}
