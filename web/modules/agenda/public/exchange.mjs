import { today as studioToday } from './studio-zone.mjs';
import { t, translateMarkup } from './i18n.mjs';
import { mountHl7Interface } from './hl7-interface.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const validId = value => typeof value === 'string' && uuid.test(value);
const validTimestamp = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const noRepeatedIds = entries => new Set(entries.map(entry => entry.id)).size === entries.length;

export function readExchange(source) {
  const data = JSON.parse(source);
  if (data?.schema !== 'opendental-web.patient-exchange' || ![1, 2].includes(data.version) || !validId(data.subjectId)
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


export function mountExchange({ request, container, canImport = true }) {
  container.classList.add('schedule');
  container.setAttribute('aria-labelledby', 'exchange-title');
  container.innerHTML = translateMarkup(`
    <header class="schedule-head"><h2 id="exchange-title">Scambio dati</h2></header>
    <div class="exchange-content">
      <section class="exchange-card" aria-labelledby="exchange-export-title">
        <h3 id="exchange-export-title">Esporta il paziente</h3>
        <p>Esporta gli appuntamenti e le prestazioni dimostrative del paziente in JSON.</p>
        <p class="muted">L’esportazione contiene gli identificativi e i dati operativi. Nome, recapiti, note, allegati e movimenti contabili sono esclusi.</p>
        <p id="exchange-patient" role="status">Seleziona un paziente per esportare.</p>
        <fieldset class="exchange-options" id="exchange-options" hidden>
          <legend>Opzioni JSON</legend>
          <label>Versione JSON
            <select id="exchange-version">
              <option value="2">Versione 2</option>
              <option value="1">Versione 1</option>
            </select>
          </label>
          <label><input type="checkbox" value="plans"> Piani di cura (codici e quantità)</label>
          <label><input type="checkbox" value="recalls"> Richiami aperti (solo scadenze)</label>
        </fieldset>
        <p class="muted">La versione 2 conserva quantità, superfici dentali, operatore e data di completamento. Le poltrone e gli operatori possono essere associati a quelli della destinazione.</p>
        <a id="exchange-download" class="exchange-download" download hidden>Scarica JSON</a>
        <a id="exchange-fhir" class="exchange-download" download hidden>Scarica FHIR R4</a>
        <a id="exchange-hl7" class="exchange-download" download hidden>Scarica HL7 v2 (ADT^A04)</a>
        <p class="muted">Il formato FHIR R4 (Bundle di tipo collection) include anagrafica, appuntamenti, prestazioni con dente FDI e, se il ruolo consente la cartella, le allergie.</p>
      </section>
      <section class="exchange-card" aria-labelledby="exchange-import-title">
        <h3 id="exchange-import-title">Importa nel paziente selezionato</h3>
        <p class="muted">Carica un file JSON versione 1 o 2. L’anteprima controlla poltrone, sovrapposizioni in agenda, codici del listino e identificativi già presenti. La versione 1 assegna quantità 1 alle prestazioni e non riporta l’operatore.</p>
        <form id="exchange-import-form" class="fields">
          <label>File di scambio <input type="file" accept=".json,application/json" required></label>
          <button type="submit">Verifica file</button>
          <p class="feedback" role="status" hidden></p>
        </form>
        <div id="exchange-preview" class="exchange-preview" hidden>
          <fieldset id="exchange-import-options" class="exchange-options" hidden>
            <legend>Opzioni per la destinazione</legend>
            <div id="exchange-destination-fields" class="fields"></div>
            <label id="exchange-recalls-option" hidden><input id="exchange-include-recalls" type="checkbox"> Importa anche le scadenze dei richiami</label>
            <p id="exchange-recalls-note" class="muted" hidden>I richiami importati sono singoli e restano aperti, senza ricorrenza o invio di messaggi.</p>
            <button type="button" id="exchange-recheck">Aggiorna anteprima</button>
          </fieldset>
          <dl>
            <div><dt>Appuntamenti da importare</dt><dd data-field="createAppointments"></dd></div>
            <div><dt>Prestazioni da importare</dt><dd data-field="createProcedures"></dd></div>
            <div><dt>Appuntamenti già presenti</dt><dd data-field="existingAppointments"></dd></div>
            <div><dt>Prestazioni già presenti</dt><dd data-field="existingProcedures"></dd></div>
            <div hidden><dt>Richiami da importare</dt><dd data-field="createRecalls"></dd></div>
            <div hidden><dt>Richiami già presenti</dt><dd data-field="existingRecalls"></dd></div>
          </dl>
          <ul class="exchange-warnings" role="list"></ul>
          <ul class="exchange-errors" role="list"></ul>
          <details id="exchange-records" hidden>
            <summary>Dettaglio dei record da importare</summary>
            <ul id="exchange-records-list"></ul>
          </details>
          <label id="exchange-mapping-label" hidden><input id="exchange-mapping" type="checkbox"> Confermo l’associazione dei record a questo paziente</label>
          <button type="button" id="exchange-import" class="primary" disabled>Importa</button>
          <p class="feedback" id="exchange-import-feedback" role="status" hidden></p>
        </div>
      </section>
      <section class="exchange-card" aria-labelledby="exchange-patients-title" id="exchange-patients-card">
        <h3 id="exchange-patients-title">Importa anagrafiche da CSV, FHIR o HL7</h3>
        <p class="muted">Sono accettati anche un Bundle FHIR R4 o una risorsa Patient in JSON e messaggi HL7 v2 con segmento PID. <a class="data-export" href="/api/exchange/patients.csv" download>Scarica le anagrafiche attive in CSV</a> con le stesse colonne.</p>
        <p class="muted">Colonne riconosciute: firstName, lastName (obbligatorie), birthDate (AAAA-MM-GG), phone, email, address, city, postalCode, country, reference. Separatore virgola o punto e virgola, massimo 500 righe. I possibili duplicati vengono saltati; con righe errate non si importa nulla.</p>
        <form id="exchange-patients-form" class="fields">
          <label>File CSV, JSON o HL7 <input type="file" accept=".csv,text/csv,.json,application/json,.hl7,.txt" required></label>
          <button type="submit">Verifica file</button>
        </form>
        <div id="exchange-patients-preview" class="exchange-preview" hidden>
          <p data-field="summary"></p>
          <ul class="exchange-errors" role="list"></ul>
          <button type="button" id="exchange-patients-import" class="primary">Importa anagrafiche</button>
        </div>
        <p class="feedback" id="exchange-patients-feedback" role="status" hidden></p>
      </section>
      <section class="exchange-card data-export" aria-labelledby="exchange-agenda-title">
        <h3 id="exchange-agenda-title">Esporta l’agenda</h3>
        <p class="muted">CSV con identificativo, inizio UTC, durata, poltrona, stato e identificativo paziente. Nessun nominativo. Massimo 31 giorni.</p>
        <form id="exchange-agenda-form" class="exchange-range">
          <label>Dal <input name="from" type="date" required></label>
          <label>Al <input name="to" type="date" required></label>
          <button type="submit">Scarica CSV agenda</button>
          <button type="submit" value="ics">Scarica iCalendar</button>
          <button type="submit" value="hl7">Scarica HL7 SIU</button>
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
  const mapping = $('#exchange-mapping');
  const mappingLabel = $('#exchange-mapping-label');
  const recordDetails = $('#exchange-records');
  const importOptions = $('#exchange-import-options');
  const destinationFields = $('#exchange-destination-fields');
  const includeRecalls = $('#exchange-include-recalls');
  const recheck = $('#exchange-recheck');
  const agendaForm = $('#exchange-agenda-form');
  let generation = 0;
  let selected;
  let pending = null;
  let draft = null;

  function exportUrl() {
    const include = [...options.querySelectorAll('input:checked')].map(box => box.value);
    const params = new URLSearchParams({ version: $('#exchange-version').value });
    if (include.length) params.set('include', include.join(','));
    return '/api/patients/' + encodeURIComponent(selected.id) + '/exchange.json?' + params;
  }

  function resetImport() {
    generation++;
    pending = null;
    draft = null;
    preview.hidden = true;
    mapping.checked = false;
    mapping.disabled = false;
    mappingLabel.hidden = true;
    recordDetails.hidden = true;
    recordDetails.open = false;
    importButton.disabled = true;
    importOptions.hidden = true;
    importOptions.disabled = false;
    destinationFields.replaceChildren();
    includeRecalls.checked = false;
    setFeedback(feedback);
    setFeedback(importFeedback);
  }

  function showDestinationOptions(result) {
    const config = result.schedulingMapping;
    destinationFields.replaceChildren();
    for (const [collection, label] of [['operatories', 'Poltrona di origine {0}'], ['providers', 'Operatore di origine {0}']]) {
      for (const { sourceId, targetId } of config?.[collection] ?? []) {
        const field = element('label', t(label, sourceId));
        const select = element('select');
        select.dataset.kind = collection;
        select.dataset.sourceId = sourceId;
        select.setAttribute('aria-label', t(label, sourceId));
        const placeholder = element('option', t('Scegli una destinazione'));
        placeholder.value = '';
        select.append(placeholder);
        for (const { id, name } of config.destinations[collection]) {
          const option = element('option', name);
          option.value = id;
          select.append(option);
        }
        select.value = targetId || '';
        field.append(select);
        destinationFields.append(field);
      }
    }
    const recallsAvailable = result.canImportRecalls && Array.isArray(draft.recalls) && draft.recalls.length > 0;
    $('#exchange-recalls-option').hidden = !recallsAvailable;
    $('#exchange-recalls-note').hidden = !recallsAvailable;
    importOptions.hidden = !canImport || (!destinationFields.childElementCount && !recallsAvailable);
  }

  function showPreview(result) {
    for (const cell of preview.querySelectorAll('[data-field]')) {
      const value = result.summary[cell.dataset.field];
      cell.parentElement.hidden = value === undefined;
      cell.textContent = value ?? '';
    }
    showDestinationOptions(result);
    preview.querySelector('.exchange-warnings').replaceChildren(...result.warnings.map(text => element('li', t(text))));
    preview.querySelector('.exchange-errors').replaceChildren(...result.errors.map(text => element('li', t(text))));
    const nothing = result.summary.createAppointments + result.summary.createProcedures + (result.summary.createRecalls ?? 0) === 0;
    const requiresMapping = pending.data.subjectId !== selected.id;
    recordDetails.hidden = true;
    if (result.recordsToImport && !nothing) {
      const { appointments, procedures, recalls = [] } = result.recordsToImport;
      const appointmentLabels = { scheduled: 'Prenotato', broken: 'Disdetto', completed: 'Completato' };
      const destinationNames = collection => new Map(
        (result.schedulingMapping?.destinations[collection] ?? []).map(({ id, name }) => [id, name]),
      );
      const chairs = destinationNames('operatories');
      const providers = destinationNames('providers');
      $('#exchange-records-list').replaceChildren(
        ...appointments.map(item => {
          const label = t('Appuntamento {0} UTC · {1} min · {2} · {3}', item.beginsAt.slice(0, 16).replace('T', ' '),
            item.durationMinutes, chairs.get(item.operatoryId) ?? item.operatoryId, t(appointmentLabels[item.status]));
          const provider = providers.get(item.providerId);
          return element('li', provider ? label + ' · ' + provider : label);
        }),
        ...procedures.map(item => {
          const label = t('Prestazione {0} · {1} · quantità {2}', item.code, item.date, item.quantity);
          const site = item.tooth ? t(' · dente {0}', item.tooth) : '';
          return element('li', label + site + (item.surfaces ? ' (' + item.surfaces + ')' : ''));
        }),
        ...recalls.map(item => element('li', t('Richiamo del {0}', item.dueDate))),
      );
      recordDetails.hidden = false;
    }
    mappingLabel.hidden = !canImport || !result.ok || nothing || !requiresMapping;
    importButton.disabled = !result.ok || nothing || !canImport || requiresMapping;
    importButton.hidden = !canImport;
    preview.hidden = false;
    const emptyMessage = !$('#exchange-recalls-option').hidden && !includeRecalls.checked
      ? 'Seleziona le scadenze dei richiami per includerle nell’importazione.'
      : 'Il file è valido e tutti i record sono già presenti.';
    setFeedback(feedback, result.ok
      ? t(nothing ? emptyMessage : 'Anteprima pronta. Controlla i dati e conferma l’importazione.')
      : t('Il file contiene errori: correggili prima di importare.'), !result.ok);
  }

  async function checkDraft(data, token) {
    const patientId = selected.id;
    const result = await request('/api/patients/' + encodeURIComponent(patientId) + '/exchange/preview', { method: 'POST', body: data });
    if (token !== generation) return;
    pending = { data, confirmationToken: result.confirmationToken };
    showPreview(result);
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
      if (token !== generation) return;
      delete data.importOptions;
      delete data.confirmation;
      draft = data;
      await checkDraft(draft, token);
    } catch (error) {
      if (token !== generation) return;
      setFeedback(feedback, error instanceof SyntaxError ? t('Formato di scambio non valido.') : t(error.message), true);
    }
  });
  importOptions.addEventListener('change', () => {
    pending = null;
    importButton.disabled = true;
    mappingLabel.hidden = true;
    mapping.checked = false;
    setFeedback(importFeedback);
    setFeedback(feedback, t('Aggiorna l’anteprima per verificare le nuove opzioni.'));
  });
  recheck.addEventListener('click', async () => {
    if (!draft || !selected || draft.version !== 2) return;
    const token = ++generation;
    const nextOptions = { includeRecalls: !$('#exchange-recalls-option').hidden && includeRecalls.checked, operatories: [], providers: [] };
    for (const select of destinationFields.querySelectorAll('select')) {
      const { sourceId, kind } = select.dataset;
      if (select.value && select.value !== sourceId) nextOptions[kind].push({ sourceId, targetId: select.value });
    }
    pending = null;
    mapping.checked = false;
    importButton.disabled = true;
    importOptions.disabled = true;
    try {
      await checkDraft({ ...draft, importOptions: nextOptions }, token);
    } catch (error) {
      if (token === generation) setFeedback(feedback, t(error.message), true);
    } finally {
      if (token === generation) importOptions.disabled = false;
    }
  });
  importButton.addEventListener('click', async () => {
    if (!pending || !selected || importButton.disabled) return;
    const token = generation;
    importButton.disabled = true;
    mapping.disabled = true;
    importOptions.disabled = true;
    try {
      const { data, confirmationToken } = pending;
      const body = data.version === 2 ? { ...data, confirmation: { token: confirmationToken, mapPatient: mapping.checked } } : data;
      const { imported } = await request('/api/patients/' + encodeURIComponent(selected.id) + '/exchange/import', { method: 'POST', body });
      if (token !== generation) return;
      pending = null;
      mappingLabel.hidden = true;
      importOptions.hidden = true;
      const message = imported.createRecalls === undefined
        ? t('Importazione completata: {0} appuntamenti e {1} prestazioni.', imported.createAppointments, imported.createProcedures)
        : t('Importazione completata: {0} appuntamenti, {1} prestazioni e {2} richiami.',
          imported.createAppointments, imported.createProcedures, imported.createRecalls);
      setFeedback(importFeedback, message);
    } catch (error) {
      if (token !== generation) return;
      setFeedback(importFeedback, error.message + (error.details?.errors?.length ? ' ' + error.details.errors.join(' ') : ''), true);
    } finally {
      if (token === generation) {
        mapping.disabled = false;
        importOptions.disabled = false;
      }
    }
  });
  mapping.addEventListener('change', () => { importButton.disabled = !mapping.checked; });
  input.addEventListener('change', resetImport);
  options.addEventListener('change', () => { if (selected) download.href = exportUrl(); });
  agendaForm.elements.from.value = studioToday();
  agendaForm.elements.to.value = studioToday();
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
    link.href = '/api/exchange/agenda.' + (['ics', 'hl7'].includes(event.submitter?.value) ? event.submitter.value : 'csv') + '?from=' + from.value + '&to=' + to.value;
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
      const text = await file.text();
      const trimmed = text.replace(/^﻿/, '').trimStart();
      const payload = trimmed.startsWith('{') ? { fhir: text } : trimmed.startsWith('MSH') ? { hl7: trimmed } : { csv: text };
      const { summary, rows } = await request('/api/exchange/patients/preview', { method: 'POST', body: payload });
      patientsCsv = payload;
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
      const { summary } = await request('/api/exchange/patients/import', { method: 'POST', body: patientsCsv });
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
  const hl7 = mountHl7Interface({ request, container: $('.exchange-content'), canWrite: canImport });
  return {
    select(patient) {
      hl7.refresh();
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
