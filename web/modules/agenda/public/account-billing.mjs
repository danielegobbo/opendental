import { can } from './access.mjs';
import { bindDefinitions, definitionLabel } from './definitions.mjs';
import { t, translateMarkup } from './i18n.mjs';
import { addDays, today } from './studio-zone.mjs';

const path = '/api/account/billing';
const modeLabels = { print: 'Stampa', email: 'E-mail', sms: 'SMS' };
const deliveryLabels = { pending: 'in coda', sending: 'in invio', sent: 'consegnato al gateway', failed: 'non riuscito', cancelled: 'annullato' };
const excludedLabels = { ready: 'già da inviare', credit: 'a credito', minimum: 'sotto il saldo minimo', age: 'più recenti dell’anzianità scelta', insurance: 'con pratiche in attesa',
  type: 'di altro tipo', inactive: 'non attivi', address: 'senza indirizzo', recent: 'con un estratto recente' };
const agingKeys = ['days0to30', 'days31to60', 'days61to90', 'days90plus'];
const agingHeadings = ['0–30 giorni', '31–60 giorni', '61–90 giorni', 'Oltre 90 giorni'];
const ageOptions = '<option value="0">Qualsiasi saldo</option><option value="30">Oltre 30 giorni</option><option value="60">Oltre 60 giorni</option><option value="90">Oltre 90 giorni</option>';
const checks = ['includeChanged', 'excludeInsurancePending', 'excludeBadAddress', 'excludeInactive', 'includeCredit', 'superFamilies'];

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(label, action, accessibleName) {
  const node = element('button', label);
  node.type = 'button';
  if (accessibleName) node.setAttribute('aria-label', accessibleName);
  node.addEventListener('click', action);
  return node;
}
function table(headings, rows, caption) {
  const node = element('table');
  if (caption) node.append(element('caption', caption));
  const head = node.createTHead().insertRow();
  for (const heading of headings) {
    const cell = element('th');
    cell.scope = 'col';
    cell.append(heading);
    head.append(cell);
  }
  node.createTBody().append(...rows);
  const wrap = element('div', undefined, 'table-wrap');
  wrap.tabIndex = 0;
  wrap.append(node);
  return wrap;
}
const fullName = person => person.lastName + ' ' + person.firstName;

// Selezione con casella generale: `keys` resta allineata alle righe mostrate.
function selection(onChange) {
  const keys = new Set();
  let boxes = [];
  let all;
  const sync = () => {
    all.checked = boxes.length > 0 && keys.size === boxes.length;
    all.indeterminate = keys.size > 0 && keys.size < boxes.length;
    onChange(keys.size);
  };
  return {
    keys,
    reset(checked = []) {
      keys.clear();
      for (const key of checked) keys.add(key);
      boxes = [];
      all = Object.assign(document.createElement('input'), { type: 'checkbox' });
      all.setAttribute('aria-label', t('Seleziona tutti'));
      all.addEventListener('change', () => {
        for (const box of boxes) {
          box.checked = all.checked;
          if (all.checked) keys.add(box.value); else keys.delete(box.value);
        }
        sync();
      });
      return all;
    },
    box(key, name) {
      const box = Object.assign(document.createElement('input'), { type: 'checkbox', value: key, checked: keys.has(key) });
      box.setAttribute('aria-label', name);
      box.addEventListener('change', () => {
        if (box.checked) keys.add(key); else keys.delete(key);
        sync();
      });
      boxes.push(box);
      return box;
    },
    sync,
  };
}

/** Estratti conto dei nuclei (Billing) e crediti per nominativo (Collections). */
export function mountBilling(container, { request, formatAmount, parseAmount, dateLabel, printBilling, canWrite, onPatient }) {
  container.innerHTML = translateMarkup(`
    <details class="account-ledger" id="account-billing">
      <summary>Estratti conto dei nuclei e solleciti</summary>
      <div data-write>
      <form class="account-form-grid" data-filters>
        <label>Dal <input name="from" type="date" required></label>
        <label>Al <input name="to" type="date" required></label>
        <label>Senza estratti dal <input name="lastBefore" type="date" required></label>
        <label>Anzianità del saldo <select name="minAge">${ageOptions}</select></label>
        <label>Saldo minimo (EUR) <input name="minimum" inputmode="decimal" maxlength="12"></label>
        <label>Tipo di fatturazione <select name="billingType"><option value="">Tutti i tipi</option></select></label>
        <label>Invio <select name="mode"><option value="patient">Secondo il paziente</option><option value="print">Stampa</option><option value="email">E-mail</option><option value="sms">SMS</option></select></label>
        <fieldset><legend>Includi ed escludi</legend>
          <label class="billing-check"><input name="excludeInsurancePending" type="checkbox"> Escludi con pratiche assicurative in attesa</label>
          <label class="billing-check"><input name="excludeBadAddress" type="checkbox"> Escludi senza indirizzo</label>
          <label class="billing-check"><input name="excludeInactive" type="checkbox"> Escludi non attivi</label>
          <label class="billing-check"><input name="includeCredit" type="checkbox"> Includi i saldi a credito</label>
          <label class="billing-check"><input name="includeChanged" type="checkbox"> Includi se ci sono movimenti dopo l’ultimo estratto</label>
          <label class="billing-check"><input name="superFamilies" type="checkbox"> Un solo estratto per super famiglia</label>
        </fieldset>
        <label class="billing-wide">Messaggio generale <textarea name="note" rows="2" maxlength="1000"></textarea></label>
        <button type="submit">Cerca conti da inviare</button>
      </form>
      <p class="muted" data-excluded></p>
      <div data-preview></div>
      <div class="account-operation-actions"><button type="button" data-generate hidden></button></div>
      </div>
      <h3>Da inviare</h3>
      <p class="muted" data-unsent-counts></p>
      <div data-unsent></div>
      <div class="account-operation-actions"><button type="button" data-send hidden></button></div>
      <p class="feedback" role="status" data-status></p>
      <ul data-failed></ul>
      <h3>Estratti inviati</h3>
      <form class="account-form-grid" data-sent-filter><label>Inviati dal <input name="from" type="date" required></label><label>Inviati al <input name="to" type="date" required></label><button type="submit">Mostra inviati</button></form>
      <p class="muted" data-sent-counts></p>
      <div data-sent></div>
      <details data-dunning><summary>Messaggi di sollecito</summary>
        <p class="muted">Ogni estratto riceve il messaggio più specifico: prima il tipo di fatturazione, poi l’anzianità maggiore. In tutti i testi valgono {nome}, {saldo}, {dovuto} e {data} negli invii per e-mail.</p>
        <div data-rules></div>
        <form class="account-form-grid" data-rule data-write>
          <label>Anzianità del sollecito <select name="minAge">${ageOptions}</select></label>
          <label>Giorni di anticipo <input name="daysInAdvance" type="number" min="0" max="30" value="0" required></label>
          <label>Tipo di fatturazione del sollecito <select name="billingTypeId"><option value="">Tutti i tipi</option></select></label>
          <label>Pratiche assicurative <select name="insurance"><option value="any">Con o senza</option><option value="yes">Solo in attesa</option><option value="no">Solo senza attese</option></select></label>
          <label class="billing-check"><input name="superFamily" type="checkbox"> Per gli estratti delle super famiglie</label>
          <label class="billing-wide">Messaggio in evidenza <input name="messageBold" maxlength="500"></label>
          <label class="billing-wide">Messaggio <textarea name="message" rows="2" maxlength="1000"></textarea></label>
          <label class="billing-wide">Oggetto dell’e-mail, se diverso <input name="emailSubject" maxlength="150"></label>
          <label class="billing-wide">Testo dell’e-mail, se diverso <textarea name="emailBody" rows="2" maxlength="2000"></textarea></label>
          <div class="account-operation-actions billing-wide"><button type="submit">Salva sollecito</button><button type="button" data-new hidden>Annulla modifica</button></div>
        </form>
      </details>
      <details data-defaults data-write><summary>Impostazioni predefinite</summary>
        <p class="muted">Si salvano anche i filtri scelti sopra, con il messaggio generale.</p>
        <form class="account-form-grid">
          <label>Giorni dall’ultimo estratto <input name="lastDays" type="number" min="0" max="366" required></label>
          <label>Giorni del periodo <input name="periodDays" type="number" min="1" max="366" required></label>
          <label class="billing-wide">Oggetto dell’e-mail <input name="emailSubject" maxlength="150"></label>
          <label class="billing-wide">Testo dell’e-mail <textarea name="emailBody" rows="3" maxlength="2000"></textarea></label>
          <label class="billing-wide">Testo dell’SMS <textarea name="smsBody" rows="2" maxlength="300"></textarea></label>
          <button type="submit">Salva come predefiniti</button>
        </form>
      </details>
    </details>
    <details class="account-ledger" id="account-collections">
      <summary>Crediti per nominativo</summary>
      <form class="account-form-grid">
        <label>Anzianità del credito <select name="minAge">${ageOptions}</select></label>
        <label>Tipo di fatturazione <select name="billingType"><option value="">Tutti i tipi</option></select></label>
        <label>Cerca nominativo <input name="query" type="search" maxlength="120"></label>
        <button type="submit">Mostra crediti</button>
      </form>
      <div data-rows></div>
      <div class="account-operation-actions" data-actions hidden>
        <button type="button" data-prepare>Prepara estratti</button>
        <label>Nuovo tipo di fatturazione <select data-type><option value="">Nessun tipo</option></select></label><button type="button" data-set-type>Cambia tipo</button>
      </div>
      <p class="feedback" role="status"></p>
    </details>
    <dialog class="billing-editor" aria-labelledby="billing-editor-title">
      <h2 id="billing-editor-title"></h2>
      <form class="account-form-grid">
        <label>Dal <input name="from" type="date" required></label>
        <label>Al <input name="to" type="date" required></label>
        <label>Invio <select name="mode"><option value="print">Stampa</option><option value="email">E-mail</option><option value="sms">SMS</option></select></label>
        <label class="billing-wide" data-for="email">Oggetto dell’e-mail <input name="subject" maxlength="150"></label>
        <label class="billing-wide" data-for="email sms">Testo iniziale <textarea name="intro" rows="3" maxlength="2000"></textarea></label>
        <label class="billing-wide" data-for="print email">Messaggio in evidenza <input name="messageBold" maxlength="500"></label>
        <label class="billing-wide" data-for="print email">Messaggio <textarea name="message" rows="2" maxlength="1000"></textarea></label>
        <label class="billing-wide" data-for="print email">Messaggio generale <textarea name="note" rows="2" maxlength="1000"></textarea></label>
        <div class="billing-preview billing-wide" tabindex="0"></div>
        <p class="feedback error billing-wide" role="alert" hidden></p>
        <div class="account-operation-actions billing-wide"><button type="submit">Salva estratto</button><button type="button" data-cancel>Chiudi</button></div>
      </form>
    </dialog>`);
  const section = container.querySelector('#account-billing');
  const $ = selector => section.querySelector(selector);
  const filters = $('[data-filters]');
  const sentFilter = $('[data-sent-filter]');
  const ruleForm = $('[data-rule]');
  const defaults = $('[data-defaults] form');
  const status = $('[data-status]');
  const generate = $('[data-generate]');
  const send = $('[data-send]');
  for (const node of section.querySelectorAll('[data-write]')) node.hidden = !canWrite;
  for (const select of container.querySelectorAll('[name="billingType"], [data-type], [name="billingTypeId"]')) bindDefinitions(select, 'billing-type', { includeInactive: select.name === 'billingType' });
  let settings = null;
  let unsent = [];
  let criteria = null;
  let editedRule = null;

  function message(text, error = false, node = status) {
    node.textContent = text;
    node.classList.toggle('error', error);
  }
  const attempt = async (operation, node = status) => {
    message('', false, node);
    try {
      await operation();
    } catch (error) {
      message(error.message, true, node);
    }
  };

  // ---- Filtri e scelta dei conti ------------------------------------------------------------------------------------

  function fillFilters() {
    const { elements } = filters;
    const day = today();
    elements.to.max = elements.from.max = elements.to.value = day;
    elements.from.value = addDays(day, -settings.periodDays);
    elements.lastBefore.value = addDays(day, -settings.lastDays);
    elements.minAge.value = settings.minAge;
    elements.minimum.value = (settings.minCents / 100).toFixed(2).replace('.', ',');
    elements.billingType.value = settings.billingTypeIds[0] ?? '';
    elements.mode.value = settings.mode;
    elements.note.value = settings.note;
    for (const name of checks) elements[name].checked = settings[name];
    for (const name of ['lastDays', 'periodDays', 'emailSubject', 'emailBody', 'smsBody']) defaults.elements[name].value = settings[name];
  }
  function readFilters() {
    const { elements } = filters;
    const minimum = elements.minimum.value.trim();
    const minCents = /^0*(?:[,.]0*)?$/.test(minimum) ? 0 : parseAmount(minimum);
    if (minCents === null) throw new Error(t('Indica un saldo minimo valido.'));
    return { minAge: Number(elements.minAge.value), minCents, billingTypeIds: elements.billingType.value ? [elements.billingType.value] : [], mode: elements.mode.value,
      note: elements.note.value, ...Object.fromEntries(checks.map(name => [name, elements[name].checked])) };
  }
  const agingCells = aging => agingKeys.map(key => element('td', aging[key] ? formatAmount(aging[key]) : '', 'account-entry-amount'));
  const amount = cents => element('td', formatAmount(cents), 'account-entry-amount');
  function nameCell({ payer, memberCount }, extra) {
    const cell = element('td', fullName(payer));
    if (memberCount > 1) cell.append(element('small', t('{0} persone', memberCount)));
    if (extra) cell.append(element('small', extra));
    return cell;
  }
  const selected = selection(size => {
    generate.hidden = !size;
    generate.textContent = t('Prepara estratti ({0})', size);
  });
  function clearPreview() {
    criteria = null;
    selected.keys.clear();
    generate.hidden = true;
    $('[data-preview]').replaceChildren();
    $('[data-excluded]').textContent = '';
  }
  filters.addEventListener('input', clearPreview);
  filters.addEventListener('submit', event => {
    event.preventDefault();
    clearPreview();
    attempt(async () => {
      const { from, to, lastBefore } = filters.elements;
      const chosen = { ...readFilters(), from: from.value, to: to.value, lastBefore: lastBefore.value };
      const { families, total, excluded } = await request(path + '/preview', { method: 'POST', body: chosen });
      criteria = chosen;
      const reasons = Object.entries(excluded).map(([reason, count]) => count + ' ' + t(excludedLabels[reason]));
      $('[data-excluded]').textContent = reasons.length ? t('Esclusi: {0}', reasons.join(', ')) : '';
      const all = selected.reset(families.map(family => family.key));
      $('[data-preview]').replaceChildren(families.length ? table([all, t('Destinatario'), t('Saldo'), t('Stima dell’assicurazione'), t('Importo dovuto'), ...agingHeadings.map(label => t(label)), t('Ultimo estratto')], families.map(family => {
        const row = element('tr');
        const box = element('td');
        box.append(selected.box(family.key, fullName(family.payer)));
        row.append(box, nameCell(family, definitionLabel('billing-type', family.payer.billingTypeId)), amount(family.balanceCents), amount(family.insuranceCents), amount(family.dueCents),
          ...agingCells(family.aging), element('td', family.lastStatement ? dateLabel(family.lastStatement) : t('mai')));
        return row;
      }), total > families.length ? t('Conti trovati: {0}. Sono mostrati i primi {1}.', total, families.length) : t('Conti trovati: {0}', total)) : element('p', t('Nessun conto da inviare con questi filtri.')));
      selected.sync();
    });
  });
  generate.addEventListener('click', () => attempt(async () => {
    generate.disabled = true;
    try {
      const { created, unsent: rows } = await request(path + '/generate', { method: 'POST', body: { ...criteria, keys: [...selected.keys] } });
      clearPreview();
      paintUnsent(rows);
      message(t('Estratti preparati: {0}', created));
    } finally {
      generate.disabled = false;
    }
  }));

  // ---- Da inviare e inviati -----------------------------------------------------------------------------------------

  const counts = rows => Object.keys(modeLabels).map(mode => t(modeLabels[mode]) + ' ' + rows.filter(row => row.mode === mode).length).join(' · ');
  const toSend = selection(size => {
    send.hidden = !canWrite || !size;
    send.textContent = t('Invia selezionati ({0})', size);
  });
  function paintUnsent(rows, keep) {
    unsent = rows;
    $('[data-unsent-counts]').textContent = rows.length ? t('Estratti: {0}', rows.length) + ' · ' + counts(rows) : '';
    const all = toSend.reset(rows.map(row => row.id).filter(id => !keep || keep.has(id)));
    $('[data-unsent]').replaceChildren(rows.length ? table([canWrite ? all : '', t('Destinatario'), t('Invio'), t('Saldo'), t('Stima dell’assicurazione'), t('Importo dovuto'), t('Ultimo estratto'), t('Messaggio'), ''], rows.map(item => {
      const row = element('tr');
      const box = element('td');
      const name = fullName(item.payer);
      if (canWrite) box.append(toSend.box(item.id, name));
      const actions = element('td', undefined, 'billing-actions');
      actions.append(button(t(canWrite ? 'Rivedi' : 'Apri'), () => attempt(() => openEditor(item.id)), t('Rivedi l’estratto di {0}', name)));
      if (canWrite) actions.append(button(t('Elimina'), () => {
        if (window.confirm(t('Eliminare l’estratto da inviare a {0}?', name))) attempt(async () => {
          await request(path + '/statements/' + item.id + '?version=' + item.version, { method: 'DELETE' });
          await refresh();
        });
      }, t('Elimina l’estratto di {0}', name)));
      const text = item.messageBold || item.message;
      row.append(box, nameCell({ payer: item.payer, memberCount: item.members.length }, item.currentCents !== item.balanceCents ? t('Saldo di oggi: {0}', formatAmount(item.currentCents)) : ''),
        element('td', t(modeLabels[item.mode])), amount(item.balanceCents), amount(item.insuranceCents), amount(item.dueCents), element('td', item.lastStatement ? dateLabel(item.lastStatement) : t('mai')),
        element('td', text.length > 60 ? text.slice(0, 60) + '…' : text), actions);
      return row;
    })) : element('p', t('Nessun estratto da inviare.')));
    toSend.sync();
  }
  function paintSent(rows) {
    $('[data-sent-counts]').textContent = rows.length ? t('Estratti: {0}', rows.length) + ' · ' + counts(rows) : '';
    $('[data-sent]').replaceChildren(rows.length ? table([t('Data'), t('Destinatario'), t('Invio'), t('Saldo'), t('Importo dovuto'), t('Autore dell’invio'), ''], rows.map(item => {
      const row = element('tr');
      const actions = element('td', undefined, 'billing-actions');
      actions.append(button(t('Ristampa'), () => printBilling(async () => [(await request(path + '/statements/' + item.id)).statement.content], error => message(error.message, true)),
        t('Ristampa l’estratto di {0}', fullName(item.payer))));
      row.append(element('td', dateLabel(item.sentOn)), nameCell(item), element('td', t(modeLabels[item.mode]) + (item.delivery ? ' · ' + t(deliveryLabels[item.delivery]) : '')),
        amount(item.closingCents), amount(item.dueCents), element('td', item.sentBy), actions);
      return row;
    })) : element('p', t('Nessun estratto inviato nel periodo.')));
  }
  async function loadSent() {
    const { from, to } = sentFilter.elements;
    paintSent((await request(path + '/statements?' + new URLSearchParams({ from: from.value, to: to.value }))).statements);
  }
  sentFilter.addEventListener('submit', event => {
    event.preventDefault();
    attempt(loadSent);
  });
  async function refresh() {
    const data = await request(path);
    settings = data.settings;
    paintUnsent(data.unsent);
    paintRules(data.dunning);
    return data;
  }

  send.addEventListener('click', () => {
    const chosen = unsent.filter(row => toSend.keys.has(row.id));
    const messages = chosen.filter(row => row.mode !== 'print').length;
    if (messages && !window.confirm(t('Inviare {0} messaggi ai destinatari? Gli altri estratti si stampano.', messages))) return;
    const failures = $('[data-failed]');
    failures.replaceChildren();
    message('');
    send.disabled = true;
    const run = async () => {
      const { sent, failed, unsent: rows } = await request(path + '/send', { method: 'POST', body: { items: chosen.map(({ id, version }) => ({ id, version })) } });
      failures.replaceChildren(...failed.map(item => element('li', fullName(chosen.find(row => row.id === item.id).payer) + ': ' + item.error)));
      paintUnsent(rows, new Set());
      await loadSent();
      message(t('Estratti inviati o stampati: {0}. Rimasti da inviare: {1}.', sent.length, rows.length), failed.length > 0);
      return sent.filter(content => content.mode === 'print');
    };
    const onError = error => message(error.message, true);
    // La finestra di stampa si apre prima dell'invio: se il browser la blocca, nessun estratto risulta stampato.
    Promise.resolve(messages < chosen.length ? printBilling(run, onError) : run().catch(onError)).finally(() => { send.disabled = false; });
  });

  // ---- Revisione ----------------------------------------------------------------------------------------------------

  const dialog = container.querySelector('dialog');
  const editor = dialog.querySelector('form');
  const editorError = dialog.querySelector('.feedback');
  let edited = null;
  const showParts = () => {
    for (const node of dialog.querySelectorAll('[data-for]')) node.hidden = !node.dataset.for.split(' ').includes(editor.elements.mode.value);
  };
  editor.elements.mode.addEventListener('change', showParts);
  function fillEditor(statement) {
    edited = statement;
    dialog.querySelector('h2').textContent = t('Estratto conto di {0}', fullName(statement.content.payer));
    for (const name of ['from', 'to', 'mode', 'subject', 'intro', 'message', 'messageBold', 'note']) editor.elements[name].value = statement[name];
    editor.elements.to.max = editor.elements.from.max = today();
    const { content } = statement;
    const lines = content.members.flatMap(({ patient, statement: part }) => [element('h3', patient.firstName + ' ' + patient.lastName), element('p', t('Saldo iniziale') + ': ' + formatAmount(part.openingCents)),
      ...part.entries.map(entry => element('p', dateLabel(entry.date) + ' · ' + entry.label + ' · ' + formatAmount(entry.kind === 'payment' ? -entry.amountCents : entry.amountCents))),
      element('p', t('Saldo finale') + ': ' + formatAmount(part.closingCents))]);
    dialog.querySelector('.billing-preview').replaceChildren(...lines, element('p', t('Saldo totale') + ': ' + formatAmount(content.closingCents)),
      element('p', t('Stima dell’assicurazione') + ': ' + formatAmount(content.insuranceCents) + ' · ' + t('Importo dovuto') + ': ' + formatAmount(content.dueCents)));
    editorError.hidden = true;
    showParts();
  }
  async function openEditor(id) {
    fillEditor((await request(path + '/statements/' + id)).statement);
    for (const field of editor.elements) if (field.name || field.type === 'submit') field.disabled = !canWrite;
    dialog.showModal();
  }
  dialog.querySelector('[data-cancel]').addEventListener('click', () => dialog.close());
  editor.addEventListener('submit', async event => {
    event.preventDefault();
    try {
      const body = Object.fromEntries(new FormData(editor));
      const { statement } = await request(path + '/statements/' + edited.id, { method: 'PATCH', body: { ...body, version: edited.version } });
      fillEditor(statement);
      const keep = new Set(toSend.keys);
      paintUnsent((await request(path)).unsent, keep);
      dialog.close();
      message(t('Estratto aggiornato.'));
    } catch (error) {
      editorError.textContent = error.message;
      editorError.hidden = false;
    }
  });

  // ---- Solleciti e impostazioni -------------------------------------------------------------------------------------

  const ageLabel = age => age ? t('Oltre {0} giorni', age) : t('Qualsiasi saldo');
  function editRule(rule) {
    editedRule = rule;
    ruleForm.reset();
    $('[data-new]').hidden = !rule;
    if (!rule) return;
    for (const name of ['minAge', 'daysInAdvance', 'insurance', 'message', 'messageBold', 'emailSubject', 'emailBody']) ruleForm.elements[name].value = rule[name];
    ruleForm.elements.billingTypeId.value = rule.billingTypeId;
    ruleForm.elements.superFamily.checked = rule.superFamily;
    ruleForm.elements.message.focus();
  }
  function paintRules(rules) {
    $('[data-rules]').replaceChildren(rules.length ? table([t('Anzianità'), t('Tipo di fatturazione'), t('Pratiche assicurative'), t('Messaggio'), ''], rules.map(rule => {
      const row = element('tr');
      const name = rule.message || rule.messageBold || rule.emailSubject || rule.emailBody;
      const actions = element('td', undefined, 'billing-actions');
      if (canWrite) actions.append(button(t('Modifica'), () => editRule(rule), t('Modifica sollecito: {0}', name)), button(t('Elimina'), () => {
        if (window.confirm(t('Eliminare questo sollecito?'))) attempt(async () => {
          paintRules((await request(path + '/dunning/' + rule.id + '?version=' + rule.version, { method: 'DELETE' })).dunning);
          editRule(null);
        });
      }, t('Elimina sollecito: {0}', name)));
      row.append(element('td', [ageLabel(rule.minAge), rule.daysInAdvance && t('{0} giorni prima', rule.daysInAdvance), rule.superFamily && t('super famiglie')].filter(Boolean).join(' · ')),
        element('td', rule.billingTypeId ? definitionLabel('billing-type', rule.billingTypeId, rule.billingTypeId) : t('Tutti i tipi')),
        element('td', t({ any: 'Con o senza', yes: 'Solo in attesa', no: 'Solo senza attese' }[rule.insurance])), element('td', name), actions);
      return row;
    })) : element('p', t('Nessun sollecito configurato.')));
  }
  $('[data-new]').addEventListener('click', () => editRule(null));
  ruleForm.addEventListener('submit', event => {
    event.preventDefault();
    const { elements } = ruleForm;
    attempt(async () => {
      const { dunning } = await request(path + '/dunning' + (editedRule ? '/' + editedRule.id : ''), { method: editedRule ? 'PATCH' : 'POST', body: {
        ...Object.fromEntries(['billingTypeId', 'insurance', 'message', 'messageBold', 'emailSubject', 'emailBody'].map(name => [name, elements[name].value])),
        minAge: Number(elements.minAge.value), daysInAdvance: Number(elements.daysInAdvance.value), superFamily: elements.superFamily.checked, ...(editedRule && { version: editedRule.version }) } });
      paintRules(dunning);
      editRule(null);
      message(t('Sollecito salvato.'));
    });
  });
  defaults.addEventListener('submit', event => {
    event.preventDefault();
    const { lastDays, periodDays, emailSubject, emailBody, smsBody } = defaults.elements;
    attempt(async () => {
      ({ settings } = await request(path + '/settings', { method: 'PUT', body: { ...readFilters(), version: settings.version, lastDays: Number(lastDays.value), periodDays: Number(periodDays.value),
        emailSubject: emailSubject.value, emailBody: emailBody.value, smsBody: smsBody.value } }));
      fillFilters();
      clearPreview();
      message(t('Impostazioni predefinite salvate.'));
    });
  });
  section.addEventListener('toggle', event => {
    if (event.target !== section || !section.open) return;
    attempt(async () => {
      const first = !settings;
      await refresh();
      if (first) {
        fillFilters();
        sentFilter.elements.to.value = today();
        sentFilter.elements.from.value = addDays(today(), -30);
      }
      await loadSent();
    });
  });

  // ---- Crediti per nominativo ---------------------------------------------------------------------------------------

  const collections = container.querySelector('#account-collections');
  const creditForm = collections.querySelector('form');
  const creditStatus = collections.querySelector('[role="status"]');
  const creditActions = collections.querySelector('[data-actions]');
  const typeSelect = collections.querySelector('[data-type]');
  let credits = [];
  const chosenCredits = selection(size => { creditActions.hidden = !canWrite || !size; });
  collections.querySelector('[data-set-type]').hidden = typeSelect.parentElement.hidden = !can('patients:write');
  async function loadCredits() {
    const { minAge, billingType, query } = creditForm.elements;
    const { rows, total, totals } = await request(path + '/collections?' + new URLSearchParams({ minAge: minAge.value, billingType: billingType.value, query: query.value }));
    credits = rows;
    const all = chosenCredits.reset();
    const lines = rows.map(item => {
      const row = element('tr');
      const box = element('td');
      if (canWrite) box.append(chosenCredits.box(item.key, fullName(item.payer)));
      const actions = element('td', undefined, 'billing-actions');
      actions.append(button(t('Apri conto'), () => onPatient(item.payer.id), t('Apri il conto di {0}', fullName(item.payer))));
      row.append(box, nameCell(item, [item.payer.phone, definitionLabel('billing-type', item.payer.billingTypeId), item.ready && t('estratto da inviare')].filter(Boolean).join(' · ')), ...agingCells(item.aging),
        amount(item.balanceCents), amount(item.insuranceCents), element('td', item.lastPayment ? dateLabel(item.lastPayment) : t('mai')), element('td', item.lastStatement ? dateLabel(item.lastStatement) : t('mai')), actions);
      return row;
    });
    if (rows.length) {
      const sum = element('tr');
      const heading = element('th', t('Totale'));
      heading.scope = 'row';
      sum.append(element('td'), heading, ...agingCells(totals.aging), amount(totals.balanceCents), amount(totals.insuranceCents), element('td'), element('td'), element('td'));
      lines.push(sum);
    }
    collections.querySelector('[data-rows]').replaceChildren(rows.length ? table([canWrite ? all : '', t('Nominativo'), ...agingHeadings.map(label => t(label)), t('Saldo'), t('Stima dell’assicurazione'), t('Ultimo pagamento'), t('Ultimo estratto'), ''], lines,
      total > rows.length ? t('Conti trovati: {0}. Sono mostrati i primi {1}.', total, rows.length) : t('Conti trovati: {0}', total)) : element('p', t('Nessun credito con questi filtri.')));
    chosenCredits.sync();
  }
  creditForm.addEventListener('submit', event => {
    event.preventDefault();
    attempt(loadCredits, creditStatus);
  });
  collections.addEventListener('toggle', () => { if (collections.open) attempt(loadCredits, creditStatus); });
  collections.querySelector('[data-prepare]').addEventListener('click', () => attempt(async () => {
    const { created, unsent: rows } = await request(path + '/prepare', { method: 'POST', body: { keys: [...chosenCredits.keys] } });
    if (settings) paintUnsent(rows);
    await loadCredits();
    message(t('Estratti preparati: {0}. Li trovi in «Da inviare».', created), false, creditStatus);
  }, creditStatus));
  collections.querySelector('[data-set-type]').addEventListener('click', () => attempt(async () => {
    const patientIds = credits.filter(item => chosenCredits.keys.has(item.key)).map(item => item.payer.id);
    const { changed, failed } = await request(path + '/billing-type', { method: 'PUT', body: { patientIds, billingTypeId: typeSelect.value } });
    await loadCredits();
    message([t('Schede aggiornate: {0}', changed), ...failed.map(item => item.name + ': ' + item.error)].join(' · '), failed.length > 0, creditStatus);
  }, creditStatus));
}
