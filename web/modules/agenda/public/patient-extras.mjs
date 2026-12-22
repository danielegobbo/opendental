import { locale, t, translateMarkup } from './i18n.mjs';
import { zonedFormat } from './studio-zone.mjs';

// Sezioni aggiuntive della scheda paziente: invii, piano sconto, richiami ed eliminazione della scheda.
const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const formatDay = value => value ? dayFormat.format(new Date(value + 'T00:00:00Z')) : '';
const dateTime = { format: value => zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(value) };
export const referralDirectionLabels = { from: 'Inviato da', to: 'Inviato a', custom: 'Personalizzato' };
export const referralStatusLabels = { open: 'Aperto', 'in-progress': 'In corso', closed: 'Concluso' };
const recallStatusLabels = { pending: 'Da fare', completed: 'Completato', cancelled: 'Annullato' };
// Dati che impediscono l'eliminazione, per tabella dell'archivio; le altre tabelle compaiono con il nome tecnico.
const blockerLabels = {
  appointments: 'Appuntamenti', agenda_waitlist: 'Lista d’attesa', account_entries: 'Movimenti contabili',
  account_invoices: 'Fatture', account_payment_plans: 'Piani di pagamento', clinical_profiles: 'Anamnesi',
  clinical_notes: 'Note cliniche', clinical_procedures: 'Prestazioni', clinical_medications: 'Farmaci in uso',
  clinical_prescriptions: 'Prescrizioni', clinical_problems: 'Problemi clinici', clinical_teeth: 'Stato dei denti',
  clinical_care_notes: 'Nota di trattamento e premedicazione', clinical_exam_sheets: 'Schede di visita',
  clinical_tooth_layouts: 'Dentizione e movimenti dei denti', clinical_chart_marks: 'Disegni sull’odontogramma',
  perio_exams: 'Parodontogrammi', treatment_plans: 'Piani di cura', patient_documents: 'Documenti e immagini',
  patient_consents: 'Consensi firmati', patient_insurance: 'Coperture assicurative', insurance_claims: 'Pratiche assicurative',
  patient_recalls: 'Richiami', patient_communications: 'Comunicazioni', patient_alerts: 'Avvisi',
  outbound_messages: 'Messaggi in uscita', patient_messages: 'Messaggi', patient_relationships: 'Familiari, tutori e contatti',
  patient_household_members: 'Nucleo familiare', patient_households: 'Nucleo familiare', patient_referrals: 'Invii', patient_clones: 'Cloni',
  patient_discount_plans: 'Piani sconto', patient_registration: 'Schede duplicate collegate',
};

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function button(label, accessible, run) {
  const node = element('button', label);
  node.type = 'button';
  if (accessible) node.setAttribute('aria-label', accessible);
  node.addEventListener('click', run);
  return node;
}

function show(node, text = '', error = false) {
  node.textContent = text;
  node.classList.toggle('error', error);
  node.hidden = !text;
}

const referrerName = referrer => [referrer.lastName, referrer.firstName].filter(Boolean).join(' ')
  + (referrer.specialty ? ' · ' + referrer.specialty : '');

export function mountPatientExtras({ request, canWrite, canDelete = false, onModule = () => {}, onDeleted = () => {} }) {
  const profile = document.querySelector('#patient-profile');
  const anchor = document.querySelector('#patient-changes');
  const box = element('div');
  box.id = 'patient-extras';
  box.innerHTML = translateMarkup(`
    <details id="patient-referrals" hidden>
      <summary>Invii</summary>
      <ul class="patient-relationship-list" aria-label="Invii del paziente"></ul>
      <form class="fields" hidden>
        <div class="inline-fields">
          <label>Tipo <select name="direction"><option value="from">Inviato da</option><option value="to">Inviato a</option><option value="custom">Personalizzato</option></select></label>
          <label>Referente <select name="referrerId" required></select></label>
        </div>
        <div class="inline-fields">
          <label>Data <input type="date" name="date" required></label>
          <label>Stato <select name="status"><option value="open">Aperto</option><option value="in-progress">In corso</option><option value="closed">Concluso</option></select></label>
          <label>Ordine <input type="number" name="position" min="0" max="9999" step="1"></label>
        </div>
        <label>Prestazione collegata <select name="procedureId"><option value="">Nessuna</option></select></label>
        <label>Note e motivo <textarea name="note" rows="2" maxlength="1000"></textarea></label>
        <div class="patient-actions"><button type="submit">Salva invio</button> <button type="button" data-cancel>Annulla</button></div>
      </form>
      <button type="button" data-add hidden>Aggiungi invio</button>
      <p class="feedback" role="status" hidden></p>
    </details>
    <details id="patient-discount" hidden>
      <summary>Piano sconto</summary>
      <p class="muted" data-current></p>
      <ul class="patient-relationship-list" aria-label="Piani sconto del paziente"></ul>
      <form class="fields" hidden>
        <label>Piano sconto <select name="planId" required></select></label>
        <div class="inline-fields">
          <label>Inizio <input type="date" name="startDate" required></label>
          <label>Fine <input type="date" name="endDate"></label>
        </div>
        <button type="submit">Assegna piano sconto</button>
      </form>
      <p class="feedback" role="status" hidden></p>
    </details>
    <details id="patient-recall-grid" hidden>
      <summary>Richiami del paziente</summary>
      <table class="patient-recall-table">
        <thead><tr><th scope="col">Richiamo</th><th scope="col">Scadenza</th><th scope="col">Stato</th><th scope="col">Prossimo appuntamento</th><th scope="col"><span class="visually-hidden">Azioni</span></th></tr></thead>
        <tbody></tbody>
      </table>
      <p class="muted" data-empty hidden>Nessun richiamo.</p>
    </details>
    <div class="patient-actions" id="patient-delete-actions" hidden>
      <button type="button" data-delete>Elimina scheda</button>
    </div>
    <div id="patient-delete-feedback" class="feedback" role="status" hidden></div>`);
  profile.insertBefore(box, anchor);

  const referrals = box.querySelector('#patient-referrals');
  const referralList = referrals.querySelector('ul');
  const referralForm = referrals.querySelector('form');
  const referralAdd = referrals.querySelector('[data-add]');
  const referralFeedback = referrals.querySelector('.feedback');
  const discount = box.querySelector('#patient-discount');
  const discountCurrent = discount.querySelector('[data-current]');
  const discountList = discount.querySelector('ul');
  const discountForm = discount.querySelector('form');
  const discountFeedback = discount.querySelector('.feedback');
  const recallGrid = box.querySelector('#patient-recall-grid');
  const recallBody = recallGrid.querySelector('tbody');
  const recallEmpty = recallGrid.querySelector('[data-empty]');
  const deleteActions = box.querySelector('#patient-delete-actions');
  const deleteButton = deleteActions.querySelector('[data-delete]');
  const deleteFeedback = box.querySelector('#patient-delete-feedback');
  const field = (form, name) => form.elements.namedItem(name);

  let patient = null;
  let token = 0;
  let editing = null;
  let options = { referrers: [], discountPlans: [] };

  async function loadOptions() {
    try {
      options = await request('/api/patients/options');
    } catch {
      options = { referrers: [], discountPlans: [] };
    }
  }

  // Referenti attivi, più quello della riga in modifica anche se disattivato.
  function fillReferrers(current = '') {
    const select = field(referralForm, 'referrerId');
    const list = options.referrers ?? [];
    const extra = current && !list.some(item => item.id === current) && editing
      ? [new Option(t('{0} (disattivato)', editing.referrer.name), current)] : [];
    select.replaceChildren(new Option(t('Scegli un referente'), ''), ...list.map(item => new Option(referrerName(item), item.id)), ...extra);
    select.value = current;
  }

  async function fillProcedures(current = '') {
    const select = field(referralForm, 'procedureId');
    select.replaceChildren(new Option(t('Nessuna'), ''));
    try {
      const { procedures = [] } = await request('/api/patients/' + encodeURIComponent(patient.id) + '/clinical');
      select.append(...procedures.map(item => new Option([formatDay(item.date), item.code, item.label, item.tooth].filter(Boolean).join(' · '), item.id)));
    } catch {
      // Senza accesso alla cartella clinica resta solo la prestazione già collegata.
      if (current) select.append(new Option(t('Prestazione collegata'), current));
    }
    select.value = current;
  }

  async function openReferralForm(row = null) {
    editing = row;
    referralForm.reset();
    await loadOptions();
    fillReferrers(row?.referrerId ?? '');
    field(referralForm, 'direction').value = row?.direction ?? 'from';
    field(referralForm, 'status').value = row?.status ?? 'open';
    field(referralForm, 'date').value = row?.date ?? new Date().toISOString().slice(0, 10);
    field(referralForm, 'position').value = row ? String(row.position) : '';
    field(referralForm, 'note').value = row?.note ?? '';
    await fillProcedures(row?.procedureId ?? '');
    referralForm.hidden = false;
    referralAdd.hidden = true;
    field(referralForm, 'referrerId').focus();
  }

  function closeReferralForm() {
    editing = null;
    referralForm.hidden = true;
    referralAdd.hidden = !canWrite;
  }

  function renderReferrals(rows) {
    referralList.replaceChildren(...rows.map(row => {
      const item = element('li');
      const text = [t(referralDirectionLabels[row.direction]), row.referrer.name + (row.referrer.specialty ? ' (' + row.referrer.specialty + ')' : ''),
        formatDay(row.date), t(referralStatusLabels[row.status]),
        row.procedure && [row.procedure.code, row.procedure.label].filter(Boolean).join(' '), row.note].filter(Boolean).join(' · ');
      item.append(element('span', text));
      const actions = element('span', undefined, 'patient-actions');
      actions.append(button(t('Foglio di invio'), t('Stampa il foglio di invio a {0}', row.referrer.name), () => printSlip(row)));
      if (canWrite) {
        actions.append(
          button(t('Modifica'), t('Modifica invio {0}', row.referrer.name), () => openReferralForm(row)),
          button(t('Rimuovi'), t('Rimuovi invio {0}', row.referrer.name), () => {
            if (window.confirm(t('Rimuovere l’invio a {0}?', row.referrer.name))) {
              sendReferral('/' + row.id, { method: 'DELETE', body: { version: row.version } }, t('Invio rimosso.'));
            }
          }));
      }
      item.append(actions);
      return item;
    }));
    if (!rows.length) referralList.append(element('li', t('Nessun invio registrato.')));
  }

  async function sendReferral(suffix, init, message) {
    const current = patient?.id;
    try {
      const { referrals: rows } = await request('/api/patients/' + encodeURIComponent(current) + '/referrals' + suffix, init);
      if (current !== patient?.id) return false;
      renderReferrals(rows);
      show(referralFeedback, message);
      return true;
    } catch (error) {
      if (current === patient?.id) show(referralFeedback, error.message, true);
      return false;
    }
  }

  async function printSlip(row) {
    const view = window.open('', '_blank', 'width=720,height=680');
    if (!view) return;
    try {
      const data = await request('/api/patients/' + encodeURIComponent(patient.id) + '/referrals/' + row.id + '/slip');
      const doc = view.document;
      doc.title = t('Foglio di invio');
      const body = doc.body;
      body.style.fontFamily = 'system-ui, sans-serif';
      body.style.margin = '2rem';
      const line = (tag, text) => { if (text) { const node = doc.createElement(tag); node.textContent = text; body.append(node); } };
      line('p', data.studio.clinic ?? data.studio.name);
      line('h1', t('Foglio di invio'));
      line('p', t('Data: {0}', formatDay(data.date)));
      line('h2', t('Paziente'));
      const person = data.patient;
      line('p', [person.firstName + ' ' + person.lastName, person.birthDate && t('nato/a il {0}', formatDay(person.birthDate))].filter(Boolean).join(' · '));
      line('p', [person.phone, person.email].filter(Boolean).join(' · '));
      line('h2', t(referralDirectionLabels[data.referral.direction]));
      const referrer = data.referrer;
      line('p', [referrer.lastName, referrer.firstName].filter(Boolean).join(' ') + (referrer.specialty ? ' · ' + referrer.specialty : ''));
      line('p', [referrer.address, referrer.phone, referrer.email].filter(Boolean).join(' · '));
      line('h2', t('Motivo e note'));
      line('p', data.referral.note || t('Nessuna nota.'));
      if (data.referral.procedure) line('p', t('Prestazione collegata: {0}', [data.referral.procedure.code, data.referral.procedure.label].filter(Boolean).join(' ')));
      line('p', t('Stato: {0}', t(referralStatusLabels[data.referral.status])));
      line('p', t('Firma ______________________'));
      view.print();
    } catch (error) {
      view.close();
      show(referralFeedback, error.message, true);
    }
  }

  referralAdd.addEventListener('click', () => openReferralForm());
  referralForm.querySelector('[data-cancel]').addEventListener('click', closeReferralForm);
  referralForm.addEventListener('submit', async event => {
    event.preventDefault();
    const position = field(referralForm, 'position').value;
    const body = {
      direction: field(referralForm, 'direction').value, referrerId: field(referralForm, 'referrerId').value,
      date: field(referralForm, 'date').value, status: field(referralForm, 'status').value, note: field(referralForm, 'note').value,
      procedureId: field(referralForm, 'procedureId').value || null,
      ...(position !== '' && { position: Number(position) }), ...(editing && { version: editing.version }),
    };
    const saved = await sendReferral(editing ? '/' + editing.id : '', { method: editing ? 'PATCH' : 'POST', body }, t('Invio salvato.'));
    if (saved) closeReferralForm();
  });

  function planLabel(item) {
    const effect = item.kind === 'percent' ? t('sconto {0}%', item.percent) : t('listino {0}', item.feeScheduleName);
    return (item.planName ?? item.name) + ' · ' + effect;
  }

  function renderDiscount(assignments) {
    const current = assignments.find(item => item.current);
    discountCurrent.textContent = current ? t('Piano attivo: {0}', planLabel(current)) : t('Nessun piano sconto attivo.');
    discountList.replaceChildren(...assignments.map(item => {
      const row = element('li');
      row.append(element('span', [planLabel(item), t('dal {0}', formatDay(item.startDate)),
        item.endDate && t('al {0}', formatDay(item.endDate)), item.current && t('in corso')].filter(Boolean).join(' · ')));
      if (canWrite) {
        row.append(button(t('Rimuovi'), t('Rimuovi piano sconto {0}', item.planName), () => {
          if (window.confirm(t('Rimuovere il piano sconto {0}?', item.planName))) {
            sendDiscount('/' + item.id, { method: 'DELETE', body: { version: item.version } }, t('Piano sconto rimosso.'));
          }
        }));
      }
      return row;
    }));
  }

  async function sendDiscount(suffix, init, message) {
    const current = patient?.id;
    try {
      const { assignments } = await request('/api/patients/' + encodeURIComponent(current) + '/discount-plans' + suffix, init);
      if (current !== patient?.id) return false;
      renderDiscount(assignments);
      show(discountFeedback, message);
      return true;
    } catch (error) {
      if (current === patient?.id) show(discountFeedback, error.message, true);
      return false;
    }
  }

  discount.addEventListener('toggle', async () => {
    if (!discount.open || !canWrite) return;
    await loadOptions();
    field(discountForm, 'planId').replaceChildren(new Option(t('Scegli un piano sconto'), ''),
      ...(options.discountPlans ?? []).map(item => new Option(planLabel(item), item.id)));
    if (!field(discountForm, 'startDate').value) field(discountForm, 'startDate').value = new Date().toISOString().slice(0, 10);
  });
  discountForm.addEventListener('submit', async event => {
    event.preventDefault();
    const body = { planId: field(discountForm, 'planId').value, startDate: field(discountForm, 'startDate').value,
      endDate: field(discountForm, 'endDate').value || null };
    if (await sendDiscount('', { method: 'POST', body }, t('Piano sconto assegnato.'))) field(discountForm, 'endDate').value = '';
  });

  function renderRecalls(recalls) {
    recallBody.replaceChildren(...recalls.map(recall => {
      const row = element('tr');
      row.append(element('td', recall.title), element('td', formatDay(recall.dueDate)),
        element('td', t(recallStatusLabels[recall.status] ?? recall.status)),
        element('td', recall.appointmentStartMinute !== undefined ? dateTime.format(recall.appointmentStartMinute * 60_000) : '—'));
      const cell = element('td');
      cell.append(button(t('Apri'), t('Apri il richiamo {0} nel modulo Richiami', recall.title), () => openRecall(recall.id)));
      row.append(cell);
      row.addEventListener('dblclick', () => openRecall(recall.id));
      return row;
    }));
    recallEmpty.hidden = recalls.length > 0;
  }

  async function openRecall(id) {
    await onModule('recalls');
    const row = document.querySelector('#recalls-section [data-recall="' + CSS.escape(id) + '"]');
    if (!row) return;
    row.tabIndex = -1;
    row.scrollIntoView({ block: 'center' });
    row.focus();
  }

  deleteButton.addEventListener('click', async () => {
    const current = patient;
    if (!current) return;
    show(deleteFeedback);
    try {
      const { blockers } = await request('/api/patients/' + encodeURIComponent(current.id) + '/deletion');
      if (current !== patient) return;
      if (blockers.length) {
        show(deleteFeedback, t('La scheda non si può eliminare perché ha dati collegati: {0}. Usa l’archiviazione.',
          blockers.map(item => t(blockerLabels[item.table] ?? item.table) + ' (' + item.count + ')').join(', ')), true);
        return;
      }
      if (!window.confirm(t('Eliminare definitivamente la scheda di {0}? L’operazione non si può annullare.',
        current.firstName + ' ' + current.lastName))) return;
      await request('/api/patients/' + encodeURIComponent(current.id) + '/deletion', { method: 'DELETE', body: { version: current.version } });
      onDeleted(current);
    } catch (error) {
      if (current === patient) show(deleteFeedback, error.message, true);
    }
  });

  return {
    // profile: risposta di /api/patients/:id?include=registration.
    async render(selected, profileData = {}) {
      const current = ++token;
      patient = selected;
      closeReferralForm();
      for (const node of [referralFeedback, discountFeedback, deleteFeedback]) show(node);
      referrals.hidden = discount.hidden = recallGrid.hidden = deleteActions.hidden = true;
      if (!selected) return;
      discountForm.hidden = !canWrite;
      renderDiscount(profileData.discountPlan ? [profileData.discountPlan] : []);
      discount.hidden = false;
      recallGrid.hidden = !Array.isArray(profileData.recalls);
      if (!recallGrid.hidden) renderRecalls(profileData.recalls);
      deleteActions.hidden = !canDelete || Boolean(selected.mergedAt);
      try {
        const [{ referrals: rows }, { assignments }] = await Promise.all([
          request('/api/patients/' + encodeURIComponent(selected.id) + '/referrals'),
          request('/api/patients/' + encodeURIComponent(selected.id) + '/discount-plans'),
        ]);
        if (current !== token) return;
        renderReferrals(rows);
        renderDiscount(assignments);
        referrals.hidden = false;
      } catch {
        // Senza accesso agli invii la sezione resta nascosta.
      }
    },
  };
}

// Strumento «Cambio stato in blocco»: anteprima dei pazienti attivi senza visite da una data, poi cambio di stato.
export function mountPatientStatusTool({ request, onChanged = () => {} }) {
  const results = document.querySelector('#patient-results');
  const tool = element('details', undefined, 'patient-status-tool');
  tool.id = 'patient-status-tool';
  tool.innerHTML = translateMarkup(`
    <summary>Cambio stato in blocco</summary>
    <p class="muted">Trova i pazienti attivi senza appuntamenti né prestazioni dalla data indicata e cambia il loro stato dopo l’anteprima.</p>
    <form class="fields">
      <div class="inline-fields">
        <label>Nessuna visita dal <input type="date" name="since" required></label>
        <label>Nuovo stato <select name="status"><option value="inactive">Inattivo</option><option value="archived">Archiviato</option></select></label>
      </div>
      <button type="submit">Anteprima</button>
    </form>
    <ul class="patient-relationship-list" aria-label="Pazienti trovati"></ul>
    <button type="button" data-apply hidden>Cambia stato ai pazienti selezionati</button>
    <p class="feedback" role="status" hidden></p>`);
  results.parentElement.append(tool);
  const form = tool.querySelector('form');
  const list = tool.querySelector('ul');
  const apply = tool.querySelector('[data-apply]');
  const feedback = tool.querySelector('.feedback');
  let preview = null;

  form.elements.since.value = new Date(Date.now() - 2 * 365 * 86_400_000).toISOString().slice(0, 10);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    show(feedback);
    try {
      const since = form.elements.since.value;
      const { patients } = await request('/api/patients/status-tool', { method: 'POST', body: { action: 'preview', since } });
      preview = { since, status: form.elements.status.value };
      list.replaceChildren(...patients.map(patient => {
        const item = element('li');
        const label = element('label');
        const box = element('input');
        box.type = 'checkbox';
        box.checked = true;
        box.value = patient.id;
        label.append(box, ' ' + patient.firstName + ' ' + patient.lastName + (patient.lastVisitMinute !== undefined
          ? ' · ' + t('ultima visita {0}', dateTime.format(patient.lastVisitMinute * 60_000)) : ' · ' + t('nessuna visita')));
        item.append(label);
        return item;
      }));
      apply.hidden = patients.length === 0;
      show(feedback, patients.length ? t('Pazienti trovati: {0}.', patients.length) : t('Nessun paziente da aggiornare.'));
    } catch (error) {
      show(feedback, error.message, true);
    }
  });
  form.elements.status.addEventListener('change', () => { if (preview) preview.status = form.elements.status.value; });
  apply.addEventListener('click', async () => {
    const ids = [...list.querySelectorAll('input:checked')].map(box => box.value);
    if (!preview || !ids.length) return;
    const label = preview.status === 'archived' ? t('Archiviato') : t('Inattivo');
    if (!window.confirm(t('Portare {0} pazienti allo stato {1}?', ids.length, label))) return;
    try {
      const { changed, skipped } = await request('/api/patients/status-tool', { method: 'POST',
        body: { action: 'apply', since: preview.since, status: preview.status, ids } });
      list.replaceChildren(...skipped.map(item => element('li', (item.name ? item.name + ': ' : '') + t(item.reason))));
      apply.hidden = true;
      preview = null;
      show(feedback, t('Stato cambiato per {0} pazienti; esclusi {1}.', changed.length, skipped.length));
      onChanged();
    } catch (error) {
      show(feedback, error.message, true);
    }
  });
}
