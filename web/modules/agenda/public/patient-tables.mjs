import { definitionLabel, definitionOptions, feeScheduleName, fillFeeSchedules, loadDefinitions } from './definitions.mjs';
import { t, translateMarkup } from './i18n.mjs';

// Etichette dei campi della sintesi del paziente (Gestione › Sintesi del paziente).
export const summaryFieldLabels = {
  patientNumber: 'Numero paziente', reference: 'Numero scheda', middleName: 'Secondo nome', preferredName: 'Nome preferito',
  title: 'Titolo', salutation: 'Saluto', birthDate: 'Data di nascita', sex: 'Sesso', preferredPronoun: 'Pronome preferito',
  phone: 'Cellulare', phoneHome: 'Telefono casa', phoneWork: 'Telefono lavoro', email: 'E-mail', additionalEmails: 'Altre e-mail',
  address: 'Indirizzo', addressNote: 'Note su indirizzo e telefono', firstVisit: 'Data della prima visita',
  arriveEarlyMinutes: 'Arrivo anticipato', billingTypeId: 'Tipo di fatturazione', primaryProviderId: 'Operatore primario',
  secondaryProviderId: 'Operatore secondario', preferredLanguage: 'Lingua di contatto',
  preferredContactChannel: 'Canale di contatto preferito', preferredConfirmationChannel: 'Canale preferito per le conferme',
  preferredRecallChannel: 'Canale preferito per i richiami', referralSource: 'Fonte di invio', feeScheduleId: 'Listino',
  consents: 'Consensi', guardians: 'Tutori', patientClassId: 'Classe del paziente', creditTypeId: 'Tipo di credito', siteId: 'Sede',
  schedulingRestricted: 'Prenotazione limitata', messageOptOuts: 'Messaggi rifiutati',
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

  // Campi aggiuntivi del paziente: definizioni con tipo, scelte, ordine, luoghi e visibilità.
  const fieldTypes = { text: 'Testo', list: 'Elenco', date: 'Data', bool: 'Sì o no', currency: 'Importo' };
  const fieldPlaces = { patient: 'Scheda del paziente', appointment: 'Foglio dell’appuntamento', account: 'Contabilità', treatment: 'Piano di cura', ortho: 'Scheda ortodontica',
    clinical: 'Cartella clinica' };
  const extra = section(container, 'patient-field-table', `
    <summary>Campi aggiuntivi del paziente</summary>
    <p class="muted">Dati propri dello studio compilati nella scheda del paziente. Un campo già compilato non si elimina: si nasconde.</p>
    <form class="clinical-fields" hidden>
      <div class="inline-fields">
        <label>Nome <input name="name" maxlength="60" required></label>
        <label>Tipo <select name="type"><option value="text">Testo</option><option value="list">Elenco</option><option value="date">Data</option><option value="bool">Sì o no</option><option value="currency">Importo</option></select></label>
        <label>Ordine <input name="position" type="number" min="1" max="999" step="1" value="1" required></label>
      </div>
      <label data-choices hidden>Scelte, una per riga <textarea name="choices" rows="4"></textarea></label>
      <fieldset><legend>Dove compare</legend>
        <label><input type="checkbox" name="location" value="patient" checked> Scheda del paziente</label>
        <label><input type="checkbox" name="location" value="appointment"> Foglio dell’appuntamento</label>
        <label><input type="checkbox" name="location" value="account"> Contabilità</label>
        <label><input type="checkbox" name="location" value="treatment"> Piano di cura</label>
        <label><input type="checkbox" name="location" value="ortho"> Scheda ortodontica</label>
        <label><input type="checkbox" name="location" value="clinical"> Cartella clinica</label>
      </fieldset>
      <label><input name="hidden" type="checkbox"> Nascosto</label>
      <div class="patient-actions"><button type="submit">Salva campo</button> <button type="button" data-new>Nuovo campo</button></div>
    </form>
    <ul class="recall-rules-list" role="list"></ul>
    <p class="feedback" role="status" hidden></p>`);
  const extraForm = extra.querySelector('form');
  const extraList = extra.querySelector('ul');
  const extraFeedback = extra.querySelector('.feedback');
  const extraField = name => extraForm.elements.namedItem(name);
  let editingExtra = null;
  extraForm.hidden = !canWrite;
  const showChoices = () => {
    const list = extraField('type').value === 'list';
    extraForm.querySelector('[data-choices]').hidden = !list;
    extraField('choices').required = list;
  };
  function editExtra(item = null) {
    editingExtra = item;
    extraForm.reset();
    if (item) {
      extraField('name').value = item.name;
      extraField('type').value = item.type;
      extraField('position').value = item.position;
      extraField('choices').value = item.choices.join('\n');
      extraField('hidden').checked = item.hidden;
      for (const box of extraForm.querySelectorAll('[name="location"]')) box.checked = item.locations.includes(box.value);
    }
    showChoices();
  }
  function renderExtras({ fields: rows }) {
    extraList.replaceChildren(...rows.map(item => {
      const row = element('li');
      row.append(element('span', [item.position + '. ' + item.name, t(fieldTypes[item.type]),
        item.type === 'list' && item.choices.join(', '), item.locations.map(place => t(fieldPlaces[place])).join(', ') || t('Nessun luogo'),
        item.hidden && t('Nascosto'), item.used && t('Compilato in {0} schede', item.used)].filter(Boolean).join(' · ')));
      if (canWrite) {
        const actions = element('span');
        actions.append(button(t('Modifica'), t('Modifica campo {0}', item.name), () => { editExtra(item); extraField('name').focus(); }), ' ');
        if (item.used) {
          actions.append(button(t(item.hidden ? 'Mostra' : 'Nascondi'), t(item.hidden ? 'Mostra campo {0}' : 'Nascondi campo {0}', item.name),
            () => sendExtra({ method: 'PUT', body: { ...item, hidden: !item.hidden } }, t('Campo aggiornato.'))));
        } else {
          actions.append(button(t('Elimina'), t('Elimina campo {0}', item.name),
            () => sendExtra({ method: 'DELETE', path: '/' + item.id + '?version=' + item.version }, t('Campo eliminato.'))));
        }
        row.append(actions);
      }
      return row;
    }));
    if (!rows.length) extraList.append(element('li', t('Nessun campo aggiuntivo.')));
  }
  async function sendExtra({ method = 'GET', body, path = '' } = {}, message) {
    try {
      renderExtras(await request('/api/tables/patient-fields' + path, method === 'GET' ? undefined : { method, body }));
      if (method !== 'GET') editExtra();
      show(extraFeedback, message ?? '');
    } catch (error) {
      show(extraFeedback, error.message, true);
    }
  }
  extra.addEventListener('toggle', () => { if (extra.open) sendExtra(); });
  extraField('type').addEventListener('change', showChoices);
  extra.querySelector('[data-new]').addEventListener('click', () => { editExtra(); extraField('name').focus(); });
  extraForm.addEventListener('submit', event => {
    event.preventDefault();
    const type = extraField('type').value;
    sendExtra({ method: 'PUT', body: {
      name: extraField('name').value, type, position: Number(extraField('position').value), hidden: extraField('hidden').checked,
      choices: type === 'list' ? extraField('choices').value.split('\n').map(item => item.trim()).filter(Boolean) : [],
      locations: [...extraForm.querySelectorAll('[name="location"]:checked')].map(box => box.value),
      ...(editingExtra && { id: editingExtra.id, version: editingExtra.version }),
    } }, t('Campo salvato.'));
  });

  // Campi obbligatori dell'anagrafica, sempre o con una condizione (minore, sesso, tipo di fatturazione).
  const requiredFieldLabels = { middleName: 'Secondo nome', preferredName: 'Nome preferito', title: 'Titolo', birthDate: 'Data di nascita',
    sex: 'Sesso', phone: 'Cellulare', phoneHome: 'Telefono casa', phoneWork: 'Telefono lavoro', email: 'E-mail', address: 'Indirizzo',
    city: 'Città', postalCode: 'Codice postale', province: 'Provincia', country: 'Paese', preferredLanguage: 'Lingua di contatto',
    reference: 'Numero scheda', referralSource: 'Fonte di invio', firstVisit: 'Data della prima visita',
    billingTypeId: 'Tipo di fatturazione', primaryProviderId: 'Operatore primario', feeScheduleId: 'Listino' };
  const sexNames = { female: 'Femmina', male: 'Maschio', other: 'Altro', unknown: 'Sconosciuto' };
  const required = section(container, 'patient-required-table', `
    <summary>Campi obbligatori</summary>
    <p class="muted">Campi da compilare nel modulo dell’anagrafica. Le altre registrazioni (familiari, cloni, importazioni) non li richiedono.</p>
    <form class="inline-fields" hidden>
      <label>Campo <select name="field" required></select></label>
      <label>Quando <select name="condition"><option value="always">Sempre</option><option value="minor">Paziente minorenne</option><option value="sex">Sesso</option><option value="billingType">Tipo di fatturazione</option></select></label>
      <label data-condition="sex" hidden>Sesso <select name="sex"><option value="female">Femmina</option><option value="male">Maschio</option><option value="other">Altro</option><option value="unknown">Sconosciuto</option></select></label>
      <label data-condition="billingType" hidden>Tipo di fatturazione <select name="billingType"></select></label>
      <button type="submit">Aggiungi regola</button>
    </form>
    <ul class="recall-rules-list" role="list"></ul>
    <p class="feedback" role="status" hidden></p>`);
  const requiredForm = required.querySelector('form');
  const requiredList = required.querySelector('ul');
  const requiredFeedback = required.querySelector('.feedback');
  requiredForm.hidden = !canWrite;
  requiredForm.elements.field.append(...Object.entries(requiredFieldLabels).map(([key, label]) => new Option(t(label), key)));
  const showCondition = () => {
    for (const node of requiredForm.querySelectorAll('[data-condition]')) node.hidden = node.dataset.condition !== requiredForm.elements.condition.value;
  };
  const conditionText = rule => rule.condition === 'always' ? t('Sempre') : rule.condition === 'minor' ? t('Paziente minorenne')
    : rule.condition === 'sex' ? t('Sesso: {0}', t(sexNames[rule.conditionValue] ?? rule.conditionValue))
      : t('Tipo di fatturazione: {0}', definitionLabel('billing-type', rule.conditionValue, rule.conditionValue));
  function renderRequired({ rules }) {
    requiredList.replaceChildren(...rules.map(rule => {
      const row = element('li');
      const label = t(requiredFieldLabels[rule.field] ?? rule.field);
      row.append(element('span', label + ' · ' + conditionText(rule)));
      if (canWrite) row.append(button(t('Rimuovi'), t('Rimuovi regola {0}', label),
        () => sendRequired({ method: 'DELETE', path: '/' + rule.id }, t('Regola rimossa.'))));
      return row;
    }));
    if (!rules.length) requiredList.append(element('li', t('Nessun campo obbligatorio oltre a nome e cognome.')));
  }
  async function sendRequired({ method = 'GET', body, path = '' } = {}, message) {
    try {
      renderRequired(await request('/api/tables/patient-required-fields' + path, method === 'GET' ? undefined : { method, body }));
      show(requiredFeedback, message ?? '');
    } catch (error) {
      show(requiredFeedback, error.message, true);
    }
  }
  required.addEventListener('toggle', async () => {
    if (!required.open) return;
    await loadDefinitions(request).catch(() => {});
    requiredForm.elements.billingType.replaceChildren(...definitionOptions('billing-type'));
    sendRequired();
  });
  requiredForm.elements.condition.addEventListener('change', showCondition);
  requiredForm.addEventListener('submit', event => {
    event.preventDefault();
    const { field, condition, sex, billingType } = requiredForm.elements;
    sendRequired({ method: 'POST', body: { field: field.value, condition: condition.value,
      ...(condition.value === 'sex' && { conditionValue: sex.value }), ...(condition.value === 'billingType' && { conditionValue: billingType.value }) } },
    t('Regola aggiunta.'));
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
