import { today as studioToday } from './studio-zone.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { can } from './access.mjs';

const permanentTeeth = [
  '18', '17', '16', '15', '14', '13', '12', '11', '21', '22', '23', '24', '25', '26', '27', '28',
  '48', '47', '46', '45', '44', '43', '42', '41', '31', '32', '33', '34', '35', '36', '37', '38',
];
const siteLabels = ['DV', 'V', 'MV', 'DL', 'L', 'ML'];
const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const decimal = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function create(tag, text, className) {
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

function signed(value, format = String) {
  return (value > 0 ? '+' : '') + format(value);
}

export function mountClinicalRecords({ request, container, onProblemsChange, onChange }) {
  container.innerHTML = translateMarkup(`
    <section class="clinical-card clinical-problems" aria-labelledby="clinical-problems-title">
      <h3 id="clinical-problems-title">Problemi e diagnosi</h3>
      <form id="problem-form" class="clinical-problem-form">
        <label>Problema <input id="problem-description" list="problem-suggestions" maxlength="120" required></label>
        <datalist id="problem-suggestions"></datalist>
        <label>Dente FDI <input id="problem-tooth" maxlength="2" inputmode="numeric" pattern="[1-8][1-8]"></label>
        <label>Dal <input id="problem-onset" type="date" required></label>
        <label>Nota <input id="problem-note" maxlength="500"></label>
        <button type="submit" class="primary">Aggiungi problema</button>
      </form>
      <p class="feedback" id="problem-feedback" role="status" hidden></p>
      <p class="clinical-meta" id="problem-empty">Nessun problema registrato.</p>
      <ul id="problem-list" class="problem-list" role="list"></ul>
    </section>
    <section class="clinical-card clinical-problems" aria-labelledby="clinical-medications-title">
      <h3 id="clinical-medications-title">Farmaci in uso</h3>
      <form id="medication-form" class="clinical-problem-form">
        <label>Farmaco <input id="medication-name" maxlength="120" required></label>
        <label>Dose e frequenza <input id="medication-dosage" maxlength="160"></label>
        <label>Dal <input id="medication-start" type="date"></label>
        <label>Nota <input id="medication-note" maxlength="500"></label>
        <button type="submit" class="primary">Aggiungi farmaco</button>
      </form>
      <p class="feedback" id="medication-feedback" role="status" hidden></p>
      <p class="clinical-meta" id="medication-empty">Nessun farmaco registrato.</p>
      <ul id="medication-list" class="problem-list" role="list"></ul>
    </section>
    <section class="clinical-card clinical-perio" aria-labelledby="clinical-perio-title">
      <h3 id="clinical-perio-title">Cartella parodontale</h3>
      <p class="muted">Sei siti per dente in millimetri: profondità di sondaggio (PD) e recessione (REC), sanguinamento al sondaggio (BOP), mobilità e forcazione da 0 a 3. I denti senza misure non vengono salvati.</p>
      <form id="perio-form" class="clinical-fields">
        <div class="clinical-form-split">
          <label for="perio-date">Data dell’esame
            <input id="perio-date" type="date" min="2000-01-01" required>
          </label>
          <label for="perio-note">Nota dell’esame
            <input id="perio-note" maxlength="1000">
          </label>
        </div>
        <div class="perio-scroll">
          <table class="perio-grid">
            <caption class="visually-hidden">Misure parodontali per dente</caption>
            <thead></thead>
            <tbody></tbody>
          </table>
        </div>
        <div class="perio-actions">
          <button class="primary" type="submit">Salva esame</button>
          <button type="button" id="perio-new">Nuovo esame vuoto</button>
        </div>
        <p class="feedback" role="status" hidden></p>
      </form>
      <ul id="perio-exams" class="clinical-history" aria-label="Esami parodontali"></ul>
      <p id="perio-empty" class="clinical-empty">Nessun esame parodontale registrato.</p>
    </section>
    <section class="clinical-card clinical-rx" aria-labelledby="clinical-rx-title">
      <h3 id="clinical-rx-title">Prescrizioni</h3>
      <p class="muted">Il sistema confronta il farmaco con le allergie dell’anamnesi e chiede conferma in caso di possibile allergia.</p>
      <form id="rx-form" class="clinical-fields">
        <label for="rx-preset">Modello di prescrizione
          <select id="rx-preset"></select>
        </label>
        <label for="rx-drug">Farmaco e dosaggio
          <input id="rx-drug" maxlength="160" required>
        </label>
        <label for="rx-sig">Posologia
          <textarea id="rx-sig" rows="2" maxlength="400" required></textarea>
        </label>
        <div class="clinical-form-split">
          <label for="rx-quantity">Quantità
            <input id="rx-quantity" maxlength="80" required>
          </label>
          <label for="rx-refills">Ripetizioni
            <input id="rx-refills" type="number" min="0" max="11" value="0" required>
          </label>
          <label for="rx-date">Data
            <input id="rx-date" type="date" min="2000-01-01" required>
          </label>
        </div>
        <label for="rx-note">Note per il paziente
          <input id="rx-note" maxlength="500">
        </label>
        <label id="rx-confirm-label" class="rx-confirm" hidden>
          <input id="rx-confirm" type="checkbox"> Confermo la prescrizione nonostante la possibile allergia
        </label>
        <button class="primary" type="submit">Registra prescrizione</button>
        <p class="feedback" role="status" hidden></p>
      </form>
      <ul id="rx-list" class="clinical-history" aria-label="Prescrizioni registrate"></ul>
      <p id="rx-empty" class="clinical-empty">Nessuna prescrizione registrata.</p>
    </section>`);

  const $ = selector => container.querySelector(selector);
  const perioForm = $('#perio-form');
  const perioDate = $('#perio-date');
  const perioNote = $('#perio-note');
  const grid = $('.perio-grid');
  const perioFeedback = perioForm.querySelector('.feedback');
  const perioList = $('#perio-exams');
  const perioEmpty = $('#perio-empty');
  const rxForm = $('#rx-form');
  const rxPreset = $('#rx-preset');
  const rxFeedback = rxForm.querySelector('.feedback');
  const rxConfirm = $('#rx-confirm');
  const rxConfirmLabel = $('#rx-confirm-label');
  const rxList = $('#rx-list');
  const rxEmpty = $('#rx-empty');
  let patient = null;
  let generation = 0;
  let editingExam = null;
  let drugs = [];
  let busy = false;

  const head = grid.tHead.insertRow();
  for (const label of [t('Dente'), ...siteLabels.map(site => 'PD ' + site), ...siteLabels.map(site => 'REC ' + site),
    ...siteLabels.map(site => 'BOP ' + site), t('Mob.'), t('Forc.')]) {
    const cell = create('th', label);
    cell.scope = 'col';
    head.append(cell);
  }
  const rows = new Map();
  for (const tooth of permanentTeeth) {
    const row = grid.tBodies[0].insertRow();
    const label = create('th', tooth);
    label.scope = 'row';
    row.append(label);
    const number = (kind, index, max) => {
      const input = create('input');
      input.type = 'number';
      input.min = 0;
      input.max = max;
      input.inputMode = 'numeric';
      input.dataset.kind = kind;
      input.setAttribute('aria-label', t('{0} dente {1}', kind.toUpperCase() + (index === undefined ? '' : ' ' + siteLabels[index]), tooth));
      row.insertCell().append(input);
      return input;
    };
    const depths = siteLabels.map((_, index) => number('pd', index, 15));
    const recession = siteLabels.map((_, index) => number('rec', index, 15));
    const bleeding = siteLabels.map((site, index) => {
      const box = create('input');
      box.type = 'checkbox';
      box.setAttribute('aria-label', t('BOP {0} dente {1}', siteLabels[index], tooth));
      row.insertCell().append(box);
      return box;
    });
    const mobility = number('mob', undefined, 3);
    const furcation = number('forc', undefined, 3);
    rows.set(tooth, { depths, recession, bleeding, mobility, furcation });
  }

  const value = input => input.value === '' ? null : Number(input.value);

  function paintDepth(input) {
    const depth = value(input);
    input.classList.toggle('perio-warn', depth !== null && depth >= 4 && depth <= 5);
    input.classList.toggle('perio-alert', depth !== null && depth >= 6);
  }

  function clearGrid() {
    for (const row of rows.values()) {
      for (const input of [...row.depths, ...row.recession, row.mobility, row.furcation]) {
        input.value = '';
        paintDepth(input);
      }
      for (const box of row.bleeding) box.checked = false;
    }
  }

  function fillGrid(exam) {
    clearGrid();
    for (const entry of exam.teeth) {
      const row = rows.get(entry.tooth);
      if (!row) continue;
      entry.depths.forEach((depth, index) => { row.depths[index].value = depth ?? ''; paintDepth(row.depths[index]); });
      entry.recession.forEach((depth, index) => { row.recession[index].value = depth ?? ''; });
      entry.bleeding.forEach((flag, index) => { row.bleeding[index].checked = flag; });
      row.mobility.value = entry.mobility ?? '';
      row.furcation.value = entry.furcation ?? '';
    }
  }

  function readGrid() {
    const teeth = [];
    for (const [tooth, row] of rows) {
      const entry = {
        tooth,
        depths: row.depths.map(value), recession: row.recession.map(value), bleeding: row.bleeding.map(box => box.checked),
        mobility: value(row.mobility), furcation: value(row.furcation),
      };
      const empty = [...entry.depths, ...entry.recession, entry.mobility, entry.furcation].every(item => item === null)
        && !entry.bleeding.includes(true);
      if (!empty) teeth.push(entry);
    }
    return teeth;
  }

  function resetPerio() {
    editingExam = null;
    perioDate.value = studioToday();
    perioDate.max = studioToday();
    perioNote.value = '';
    clearGrid();
    perioForm.querySelector('[type="submit"]').textContent = t('Salva esame');
  }

  function renderExams(exams) {
    perioList.replaceChildren(...exams.map(exam => {
      const item = create('li');
      const { summary } = exam;
      item.append(create('strong', dayFormat.format(new Date(exam.date + 'T00:00:00Z')) + ' · ' + exam.recordedBy));
      const facts = [
        t('denti: {0}, siti: {1}', summary.teeth, summary.sites),
        summary.meanDepthTenths !== null && t('PD media {0} mm', decimal.format(summary.meanDepthTenths / 10)),
        t('siti 4–5 mm: {0}', summary.sites4to5),
        t('siti ≥ 6 mm: {0}', summary.sites6plus),
        summary.bleedingPercent !== null && t('BOP {0}%', summary.bleedingPercent),
        summary.maxAttachmentLoss !== null && t('perdita di attacco max {0} mm', summary.maxAttachmentLoss),
      ].filter(Boolean).join(' · ');
      item.append(create('p', facts, 'clinical-meta'));
      if (exam.change) {
        const change = exam.change;
        item.append(create('p', t('Rispetto all’esame precedente: PD media {0} mm, siti ≥ 4 mm {1}, BOP {2} punti',
          signed(change.meanDepthTenths / 10, number => decimal.format(number)), signed(change.deepSites), signed(change.bleedingPercent)),
        change.meanDepthTenths <= 0 && change.deepSites <= 0 ? 'perio-better' : 'perio-worse'));
      }
      if (exam.note) item.append(create('p', exam.note));
      const open = create('button', t('Apri nella griglia'));
      open.type = 'button';
      open.addEventListener('click', () => {
        editingExam = exam;
        perioDate.value = exam.date;
        perioNote.value = exam.note;
        fillGrid(exam);
        perioForm.querySelector('[type="submit"]').textContent = t('Salva modifiche all’esame');
        setFeedback(perioFeedback, t('Esame del {0} aperto per la modifica.', dayFormat.format(new Date(exam.date + 'T00:00:00Z'))));
        grid.scrollIntoView({ block: 'nearest' });
      });
      item.append(open);
      return item;
    }));
    perioEmpty.hidden = exams.length > 0;
  }

  function printPrescription(prescription) {
    const view = window.open('', '_blank', 'width=720,height=640');
    if (!view) return;
    const doc = view.document;
    doc.title = t('Prescrizione');
    const body = doc.body;
    body.style.fontFamily = 'system-ui, sans-serif';
    body.style.margin = '2rem';
    const line = (tag, text) => { const node = doc.createElement(tag); node.textContent = text; body.append(node); };
    line('h1', t('Prescrizione'));
    line('p', t('Paziente: {0}', patient.firstName + ' ' + patient.lastName));
    line('p', t('Data: {0}', dayFormat.format(new Date(prescription.date + 'T00:00:00Z'))));
    line('h2', prescription.drug);
    line('p', t('Posologia: {0}', prescription.sig));
    line('p', t('Quantità: {0} · Ripetizioni: {1}', prescription.quantity, prescription.refills));
    if (prescription.note) line('p', prescription.note);
    line('p', t('Prescrittore: {0}', prescription.prescriber));
    line('p', t('Documento dimostrativo con dati fittizi, non valido come ricetta.'));
    view.print();
  }

  function renderPrescriptions(prescriptions) {
    rxList.replaceChildren(...prescriptions.map(prescription => {
      const item = create('li', undefined, prescription.voidedAt ? 'rx-voided' : '');
      item.append(create('strong', prescription.drug));
      item.append(create('p', [dayFormat.format(new Date(prescription.date + 'T00:00:00Z')), prescription.quantity,
        t('ripetizioni {0}', prescription.refills), prescription.prescriber].join(' · '), 'clinical-meta'));
      item.append(create('p', prescription.sig));
      if (prescription.allergyOverride) item.append(create('p', t('Confermata nonostante possibile allergia: {0}', prescription.allergyOverride), 'rx-allergy'));
      if (prescription.voidedAt) {
        item.append(create('p', t('Annullata: {0}', prescription.voidReason), 'rx-allergy'));
        return item;
      }
      const actions = create('div', undefined, 'perio-actions');
      const print = create('button', t('Stampa'));
      print.type = 'button';
      print.addEventListener('click', () => printPrescription(prescription));
      const reason = create('input');
      reason.maxLength = 300;
      reason.placeholder = t('Motivo dell’annullamento');
      reason.setAttribute('aria-label', t('Motivo dell’annullamento'));
      const cancel = create('button', t('Annulla prescrizione'));
      cancel.hidden = reason.hidden = !can('clinical:prescribe');
      cancel.type = 'button';
      cancel.addEventListener('click', () => {
        if (!reason.value.trim()) {
          setFeedback(rxFeedback, t('Indica il motivo dell’annullamento.'), true);
          reason.focus();
          return;
        }
        send(rxFeedback, '/prescriptions/' + encodeURIComponent(prescription.id), 'PATCH',
          { version: prescription.version, reason: reason.value }, t('Prescrizione annullata.'), data => renderPrescriptions(data.prescriptions));
      });
      actions.append(print, reason, cancel);
      item.append(actions);
      return item;
    }));
    rxEmpty.hidden = prescriptions.length > 0;
  }

  function resetRx() {
    rxForm.reset();
    rxConfirm.checked = false;
    rxConfirmLabel.hidden = true;
    $('#rx-date').value = studioToday();
    $('#rx-date').max = studioToday();
  }

  function endpoint() {
    return '/api/patients/' + encodeURIComponent(patient.id) + '/clinical';
  }

  async function send(feedback, suffix, method, body, message, accept, onError) {
    if (busy || !patient) return;
    const token = generation;
    busy = true;
    setFeedback(feedback);
    try {
      const data = await request(endpoint() + suffix, { method, body });
      if (token !== generation) return;
      accept(data);
      setFeedback(feedback, message);
      onChange?.();
    } catch (error) {
      if (token !== generation) return;
      onError?.(error);
      setFeedback(feedback, error.message, true);
    } finally {
      busy = false;
    }
  }

  const problemFeedback = $('#problem-feedback');
  function renderProblems(problems, suggestions, changed = true) {
    if (changed && !suggestions) onProblemsChange?.();
    if (suggestions) $('#problem-suggestions').replaceChildren(...suggestions.map(item => new Option(t(item))));
    $('#problem-empty').hidden = problems.length > 0;
    $('#problem-list').replaceChildren(...problems.map(problem => {
      const item = create('li', undefined, problem.status === 'resolved' ? 'problem-resolved' : '');
      item.append(create('strong', problem.description + (problem.tooth ? ' · ' + t('dente {0}', problem.tooth) : '')),
        create('span', [t('dal {0}', dayFormat.format(new Date(problem.onset + 'T00:00:00Z'))),
          problem.resolvedOn && t('risolto il {0}', dayFormat.format(new Date(problem.resolvedOn + 'T00:00:00Z'))),
          problem.note, problem.author].filter(Boolean).join(' · '), 'clinical-meta'));
      const toggle = create('button', problem.status === 'active' ? t('Segna come risolto') : t('Riattiva'));
      toggle.type = 'button';
      toggle.addEventListener('click', () => send(problemFeedback, '/problems/' + encodeURIComponent(problem.id), 'PATCH',
        { action: problem.status === 'active' ? 'resolve' : 'reactivate', version: problem.version },
        t('Problema aggiornato.'), data => renderProblems(data.problems)));
      item.append(toggle);
      return item;
    }));
  }
  $('#problem-form').addEventListener('submit', event => {
    event.preventDefault();
    send(problemFeedback, '/problems', 'POST', {
      description: $('#problem-description').value, tooth: $('#problem-tooth').value.trim(),
      onset: $('#problem-onset').value, note: $('#problem-note').value,
    }, t('Problema registrato.'), data => {
      renderProblems(data.problems);
      $('#problem-form').reset();
      $('#problem-onset').value = studioToday();
    });
  });
  $('#problem-onset').value = studioToday();

  const medicationFeedback = $('#medication-feedback');
  function renderMedications(medications) {
    $('#medication-empty').hidden = medications.length > 0;
    $('#medication-list').replaceChildren(...medications.map(medication => {
      const item = create('li', undefined, medication.status === 'stopped' ? 'problem-resolved' : '');
      item.append(create('strong', medication.name + (medication.dosage ? ' · ' + medication.dosage : '')),
        create('span', [medication.startedOn && t('dal {0}', dayFormat.format(new Date(medication.startedOn + 'T00:00:00Z'))),
          medication.stoppedOn && t('sospeso il {0}', dayFormat.format(new Date(medication.stoppedOn + 'T00:00:00Z'))),
          medication.stopReason, medication.note, medication.author].filter(Boolean).join(' · '), 'clinical-meta'));
      const toggle = create('button', medication.status === 'active' ? t('Sospendi') : t('Riprendi'));
      toggle.type = 'button';
      toggle.addEventListener('click', () => {
        const reason = medication.status === 'active' ? item.querySelector('input')?.value ?? '' : '';
        send(medicationFeedback, '/medications/' + encodeURIComponent(medication.id), 'PATCH',
          { action: medication.status === 'active' ? 'stop' : 'resume', version: medication.version, ...(reason && { reason }) },
          t('Farmaco aggiornato.'), data => renderMedications(data.medications));
      });
      if (medication.status === 'active') {
        const reason = create('input');
        reason.maxLength = 200;
        reason.setAttribute('aria-label', t('Motivo della sospensione di {0}', medication.name));
        reason.placeholder = t('Motivo della sospensione');
        item.append(reason);
      }
      item.append(toggle);
      return item;
    }));
  }
  $('#medication-form').addEventListener('submit', event => {
    event.preventDefault();
    send(medicationFeedback, '/medications', 'POST', {
      name: $('#medication-name').value, dosage: $('#medication-dosage').value,
      ...($('#medication-start').value && { startedOn: $('#medication-start').value }), note: $('#medication-note').value,
    }, t('Farmaco registrato.'), data => {
      renderMedications(data.medications);
      $('#medication-form').reset();
    });
  });

  async function select(next) {
    const token = ++generation;
    patient = next;
    resetPerio();
    resetRx();
    setFeedback(perioFeedback);
    setFeedback(rxFeedback);
    perioList.replaceChildren();
    rxList.replaceChildren();
    if (!patient) return;
    const [perio, rx, problems, medications] = await Promise.all([request(endpoint() + '/perio'), request(endpoint() + '/prescriptions'),
      request(endpoint() + '/problems'), request(endpoint() + '/medications')]);
    if (token !== generation) return;
    renderProblems(problems.problems, problems.suggestions);
    renderMedications(medications.medications);
    renderExams(perio.exams);
    drugs = rx.drugs;
    rxPreset.replaceChildren(new Option(t('Scrivi il farmaco a mano'), ''), ...drugs.map(drug => new Option(drug.title ?? drug.name, drug.id)));
    renderPrescriptions(rx.prescriptions);
  }

  grid.addEventListener('input', event => {
    if (event.target.dataset.kind === 'pd') paintDepth(event.target);
  });
  $('#perio-new').addEventListener('click', () => { resetPerio(); setFeedback(perioFeedback); });
  perioForm.addEventListener('submit', event => {
    event.preventDefault();
    const teeth = readGrid();
    if (teeth.length === 0) {
      setFeedback(perioFeedback, t('Inserisci le misure di almeno un dente.'), true);
      return;
    }
    const body = { date: perioDate.value, note: perioNote.value, teeth };
    if (editingExam) body.version = editingExam.version;
    send(perioFeedback, '/perio' + (editingExam ? '/' + encodeURIComponent(editingExam.id) : ''), editingExam ? 'PUT' : 'POST', body,
      t(editingExam ? 'Esame aggiornato.' : 'Esame parodontale salvato.'), data => {
        renderExams(data.exams);
        resetPerio();
      });
  });
  rxPreset.addEventListener('change', () => {
    const drug = drugs.find(item => item.id === rxPreset.value);
    if (!drug) return;
    $('#rx-drug').value = drug.name;
    $('#rx-sig').value = drug.sig;
    $('#rx-quantity').value = drug.quantity;
    $('#rx-refills').value = drug.refills ?? 0;
    $('#rx-note').value = drug.note ?? '';
    rxConfirm.checked = false;
    rxConfirmLabel.hidden = true;
  });
  rxForm.addEventListener('input', event => {
    if (event.target.id === 'rx-drug') {
      rxConfirm.checked = false;
      rxConfirmLabel.hidden = true;
    }
  });
  rxForm.addEventListener('submit', event => {
    event.preventDefault();
    const body = {
      drug: $('#rx-drug').value, sig: $('#rx-sig').value, quantity: $('#rx-quantity').value,
      refills: Number($('#rx-refills').value), date: $('#rx-date').value, note: $('#rx-note').value,
      ...(rxConfirm.checked && { acknowledgeAllergy: true }),
    };
    send(rxFeedback, '/prescriptions', 'POST', body, t('Prescrizione registrata.'), data => {
      renderPrescriptions(data.prescriptions);
      resetRx();
    }, error => {
      if (error.details?.allergyMatches) rxConfirmLabel.hidden = false;
    });
  });

  return { select };
}
