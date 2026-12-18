import { feeScheduleName, fillFeeSchedules, loadDefinitions } from './definitions.mjs';
import { t, translateMarkup } from './i18n.mjs';

// Etichette dei campi della sintesi del paziente (Tabelle › Sintesi del paziente).
export const summaryFieldLabels = {
  patientNumber: 'Numero paziente', reference: 'Numero scheda', middleName: 'Secondo nome', preferredName: 'Nome preferito',
  title: 'Titolo', salutation: 'Saluto', birthDate: 'Data di nascita', sex: 'Sesso', preferredPronoun: 'Pronome preferito',
  phone: 'Cellulare', phoneHome: 'Telefono casa', phoneWork: 'Telefono lavoro', email: 'E-mail', additionalEmails: 'Altre e-mail',
  address: 'Indirizzo', addressNote: 'Note su indirizzo e telefono', firstVisit: 'Data della prima visita',
  arriveEarlyMinutes: 'Arrivo anticipato', billingTypeId: 'Tipo di fatturazione', primaryProviderId: 'Operatore primario',
  secondaryProviderId: 'Operatore secondario', preferredLanguage: 'Lingua di contatto',
  preferredContactChannel: 'Canale di contatto preferito', preferredConfirmationChannel: 'Canale preferito per le conferme',
  preferredRecallChannel: 'Canale preferito per i richiami', referralSource: 'Fonte di invio', feeScheduleId: 'Listino',
  consents: 'Consensi', guardians: 'Tutori',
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
  node.setAttribute('aria-label', accessible);
  node.addEventListener('click', run);
  return node;
}

function show(node, text = '', error = false) {
  node.textContent = text;
  node.classList.toggle('error', error);
  node.hidden = !text;
}

// Sezione apribile con elenco, modulo e messaggio; `load` e `save` parlano con l'API della tabella.
function section(container, id, markup) {
  const details = element('details', undefined, 'price-tools');
  details.id = id;
  details.innerHTML = translateMarkup(markup);
  container.append(details);
  return details;
}

export function mountPatientTables({ request, container, canWrite }) {
  // Referenti: medici e altri invianti usati negli invii della scheda.
  const referrers = section(container, 'referrer-table', `
    <summary>Referenti</summary>
    <p class="muted">Medici e altri invianti scelti negli invii della scheda del paziente.</p>
    <form class="clinical-fields" hidden>
      <div class="inline-fields">
        <label>Cognome o denominazione <input name="lastName" maxlength="80" required></label>
        <label>Nome <input name="firstName" maxlength="80"></label>
        <label>Specialità <input name="specialty" maxlength="80"></label>
      </div>
      <div class="inline-fields">
        <label>Telefono <input name="phone" type="tel" maxlength="40"></label>
        <label>E-mail <input name="email" type="email" maxlength="160"></label>
      </div>
      <label>Indirizzo <input name="address" maxlength="200"></label>
      <label>Note <textarea name="note" rows="2" maxlength="500"></textarea></label>
      <label><input name="isDoctor" type="checkbox" checked> Medico</label>
      <label><input name="active" type="checkbox" checked> Attivo</label>
      <div class="patient-actions"><button type="submit">Salva referente</button> <button type="button" data-new>Nuovo referente</button></div>
    </form>
    <ul class="recall-rules-list" role="list"></ul>
    <p class="feedback" role="status" hidden></p>`);
  const referrerForm = referrers.querySelector('form');
  const referrerList = referrers.querySelector('ul');
  const referrerFeedback = referrers.querySelector('.feedback');
  const referrerField = name => referrerForm.elements.namedItem(name);
  let editingReferrer = null;
  referrerForm.hidden = !canWrite;

  function editReferrer(item = null) {
    editingReferrer = item;
    referrerForm.reset();
    if (item) {
      for (const key of ['lastName', 'firstName', 'specialty', 'phone', 'email', 'address', 'note']) referrerField(key).value = item[key];
      referrerField('isDoctor').checked = item.isDoctor;
      referrerField('active').checked = item.active;
    }
  }

  function renderReferrers({ referrers: rows }) {
    referrerList.replaceChildren(...rows.map(item => {
      const row = element('li');
      const name = [item.lastName, item.firstName].filter(Boolean).join(' ');
      row.append(element('span', [name, item.specialty, item.phone, item.email, !item.isDoctor && t('Non medico'),
        !item.active && t('Disattivato')].filter(Boolean).join(' · ')));
      if (canWrite) {
        const actions = element('span');
        actions.append(
          button(t('Modifica'), t('Modifica referente {0}', name), () => { editReferrer(item); referrerField('lastName').focus(); }), ' ',
          button(t(item.active ? 'Disattiva' : 'Riattiva'), t(item.active ? 'Disattiva referente {0}' : 'Riattiva referente {0}', name),
            () => saveReferrer({ ...item, active: !item.active }, t('Referente aggiornato.'))));
        row.append(actions);
      }
      return row;
    }));
    if (!rows.length) referrerList.append(element('li', t('Nessun referente.')));
  }

  async function saveReferrer(body, message) {
    try {
      renderReferrers(await request('/api/tables/referrers', body ? { method: 'PUT', body } : undefined));
      if (body) editReferrer();
      show(referrerFeedback, message ?? '');
    } catch (error) {
      show(referrerFeedback, error.message, true);
    }
  }

  referrers.addEventListener('toggle', () => { if (referrers.open) saveReferrer(); });
  referrers.querySelector('[data-new]').addEventListener('click', () => { editReferrer(); referrerField('lastName').focus(); });
  referrerForm.addEventListener('submit', event => {
    event.preventDefault();
    const body = Object.fromEntries(['lastName', 'firstName', 'specialty', 'phone', 'email', 'address', 'note']
      .map(key => [key, referrerField(key).value]));
    saveReferrer({ ...body, isDoctor: referrerField('isDoctor').checked, active: referrerField('active').checked,
      ...(editingReferrer && { id: editingReferrer.id, version: editingReferrer.version }) }, t('Referente salvato.'));
  });

  // Piani sconto: percentuale oppure listino collegato, assegnati dalla scheda del paziente.
  const plans = section(container, 'discount-plan-table', `
    <summary>Piani sconto</summary>
    <p class="muted">Sconto percentuale o listino dedicato, assegnato al paziente con data di inizio e fine.</p>
    <form class="clinical-fields" hidden>
      <label>Nome <input name="name" maxlength="80" required></label>
      <label>Tipo <select name="kind"><option value="percent">Percentuale</option><option value="fee-schedule">Listino</option></select></label>
      <label data-kind="percent">Percentuale di sconto <input name="percent" type="number" min="1" max="100" step="1"></label>
      <label data-kind="fee-schedule" hidden>Listino collegato <select name="feeScheduleId"></select></label>
      <label>Note <input name="note" maxlength="500"></label>
      <label><input name="active" type="checkbox" checked> Attivo</label>
      <div class="patient-actions"><button type="submit">Salva piano sconto</button> <button type="button" data-new>Nuovo piano sconto</button></div>
    </form>
    <ul class="recall-rules-list" role="list"></ul>
    <p class="feedback" role="status" hidden></p>`);
  const planForm = plans.querySelector('form');
  const planList = plans.querySelector('ul');
  const planFeedback = plans.querySelector('.feedback');
  const planField = name => planForm.elements.namedItem(name);
  let editingPlan = null;
  planForm.hidden = !canWrite;

  function showKind() {
    const kind = planField('kind').value;
    for (const node of planForm.querySelectorAll('[data-kind]')) node.hidden = node.dataset.kind !== kind;
    planField('percent').required = kind === 'percent';
    planField('feeScheduleId').required = kind === 'fee-schedule';
  }

  function editPlan(item = null) {
    editingPlan = item;
    planForm.reset();
    fillFeeSchedules(planField('feeScheduleId'), item?.feeScheduleId ?? '');
    // Il listino dello studio non è un listino dedicato: la prima voce resta vuota.
    planField('feeScheduleId').options[0].textContent = t('Scegli un listino');
    if (item) {
      planField('name').value = item.name;
      planField('kind').value = item.kind;
      planField('percent').value = item.percent ?? '';
      planField('note').value = item.note;
      planField('active').checked = item.active;
    }
    showKind();
  }

  function renderPlans({ plans: rows }) {
    planList.replaceChildren(...rows.map(item => {
      const row = element('li');
      const effect = item.kind === 'percent' ? t('sconto {0}%', item.percent)
        : t('listino {0}', item.feeScheduleName || feeScheduleName(item.feeScheduleId));
      row.append(element('span', [item.name, effect, item.note, !item.active && t('Disattivato')].filter(Boolean).join(' · ')));
      if (canWrite) {
        const actions = element('span');
        actions.append(
          button(t('Modifica'), t('Modifica piano sconto {0}', item.name), () => { editPlan(item); planField('name').focus(); }), ' ',
          button(t(item.active ? 'Disattiva' : 'Riattiva'), t(item.active ? 'Disattiva piano sconto {0}' : 'Riattiva piano sconto {0}', item.name),
            () => savePlan({ ...item, active: !item.active }, t('Piano sconto aggiornato.'))));
        row.append(actions);
      }
      return row;
    }));
    if (!rows.length) planList.append(element('li', t('Nessun piano sconto.')));
  }

  async function savePlan(body, message) {
    try {
      renderPlans(await request('/api/tables/discount-plans', body ? { method: 'PUT', body } : undefined));
      if (body) editPlan();
      show(planFeedback, message ?? '');
    } catch (error) {
      show(planFeedback, error.message, true);
    }
  }

  plans.addEventListener('toggle', async () => {
    if (!plans.open) return;
    await loadDefinitions(request).catch(() => {});
    editPlan(editingPlan);
    savePlan();
  });
  planField('kind').addEventListener('change', showKind);
  plans.querySelector('[data-new]').addEventListener('click', () => { editPlan(); planField('name').focus(); });
  planForm.addEventListener('submit', event => {
    event.preventDefault();
    const kind = planField('kind').value;
    savePlan({
      name: planField('name').value, kind, note: planField('note').value, active: planField('active').checked,
      ...(kind === 'percent' ? { percent: Number(planField('percent').value) } : { feeScheduleId: planField('feeScheduleId').value }),
      ...(editingPlan && { id: editingPlan.id, version: editingPlan.version }),
    }, t('Piano sconto salvato.'));
  });

  // Sintesi del paziente: campi mostrati nella scheda e loro ordine.
  const summary = section(container, 'patient-summary-table', `
    <summary>Sintesi del paziente</summary>
    <p class="muted">Scegli i campi mostrati nella scheda del paziente e il loro ordine. Gli stati (deceduto, archiviato, inattivo) compaiono sempre.</p>
    <ol class="recall-rules-list" aria-label="Campi della sintesi"></ol>
    <div class="patient-actions" hidden><button type="button" data-save>Salva campi della sintesi</button> <button type="button" data-reset>Ripristina tutti i campi</button></div>
    <p class="feedback" role="status" hidden></p>`);
  const summaryList = summary.querySelector('ol');
  const summaryActions = summary.querySelector('.patient-actions');
  const summaryFeedback = summary.querySelector('.feedback');
  let settings = null;
  let order = [];
  summaryActions.hidden = !canWrite;

  function renderSummary() {
    const chosen = new Set(settings.fields);
    summaryList.replaceChildren(...order.map((key, index) => {
      const row = element('li');
      const label = element('label');
      const box = element('input');
      box.type = 'checkbox';
      box.checked = chosen.has(key);
      box.disabled = !canWrite;
      box.addEventListener('change', () => {
        settings.fields = order.filter(item => item === key ? box.checked : settings.fields.includes(item));
      });
      label.append(box, ' ' + t(summaryFieldLabels[key] ?? key));
      row.append(label);
      if (canWrite) {
        const move = (offset) => {
          const target = index + offset;
          if (target < 0 || target >= order.length) return;
          [order[index], order[target]] = [order[target], order[index]];
          settings.fields = order.filter(item => settings.fields.includes(item));
          renderSummary();
          summaryList.children[target]?.querySelector(offset < 0 ? '[data-up]' : '[data-down]')?.focus();
        };
        const name = t(summaryFieldLabels[key] ?? key);
        const up = button('↑', t('Sposta su {0}', name), () => move(-1));
        up.dataset.up = '';
        up.disabled = index === 0;
        const down = button('↓', t('Sposta giù {0}', name), () => move(1));
        down.dataset.down = '';
        down.disabled = index === order.length - 1;
        row.append(' ', up, ' ', down);
      }
      return row;
    }));
  }

  function useSettings(data) {
    settings = { ...data, fields: [...data.fields] };
    order = [...data.fields, ...data.available.filter(key => !data.fields.includes(key))];
    renderSummary();
  }

  async function sendSummary(body, message) {
    try {
      useSettings(await request('/api/tables/patient-summary', body ? { method: 'PUT', body } : undefined));
      show(summaryFeedback, message ?? '');
    } catch (error) {
      show(summaryFeedback, error.message, true);
    }
  }

  summary.addEventListener('toggle', () => { if (summary.open) sendSummary(); });
  summary.querySelector('[data-save]').addEventListener('click', () =>
    sendSummary({ fields: settings.fields, version: settings.version }, t('Campi della sintesi salvati.')));
  summary.querySelector('[data-reset]').addEventListener('click', () =>
    sendSummary({ fields: settings.available, version: settings.version }, t('Campi della sintesi salvati.')));
}
