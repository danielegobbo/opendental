import { definitionEntries } from './definitions.mjs';
import { t, translateMarkup } from './i18n.mjs';
import { priceInputValue } from './account.mjs';

function node(tag, text) {
  const result = document.createElement(tag);
  if (text !== undefined) result.textContent = text;
  return result;
}

function button(text, handler) {
  const control = node('button', text);
  control.type = 'button';
  control.addEventListener('click', handler);
  return control;
}

function options(select, choices, value = '', label = t('Seleziona')) {
  select.replaceChildren(new Option(label, ''), ...choices.map(([value, name]) => new Option(name, value)));
  if (value && !choices.some(([key]) => key === value)) select.append(new Option(value, value));
  select.value = value;
}

export function mountInsurancePlans({ request, container, onChange, formatCents, twoDecimals }) {
  container.innerHTML = translateMarkup(`
    <summary>Piani assicurativi e listini per compagnia</summary>
    <p data-plan-feedback class="feedback" role="status" hidden></p>
    <button data-config-refresh type="button">Aggiorna configurazione assicurativa</button>
    <h3>Piani assicurativi condivisi</h3>
    <ul data-plan-list role="list"></ul>
    <form data-plan-form>
      <fieldset class="insurance-fields">
        <legend>Configura il piano assicurativo</legend>
        <label>Compagnia assicurativa<select name="carrierCode" required></select></label>
        <label>Nome del piano assicurativo<input name="name" maxlength="100" required></label>
        <div class="insurance-row">
          <label>Percentuale di copertura<input name="coverageBps" inputmode="decimal" maxlength="6" required></label>
          <label>Franchigia annua (EUR)<input name="deductibleCents" inputmode="decimal" maxlength="18"></label>
        </div>
        <div class="insurance-row">
          <label>Massimale annuo (EUR)<input name="annualMaxCents" inputmode="decimal" maxlength="18"></label>
          <label>Massimale (EUR)<input name="limitCents" inputmode="decimal" maxlength="18"></label>
        </div>
        <fieldset>
          <legend>Percentuali per categoria</legend>
          <ul data-category-rules class="insurance-rule-list" role="list"></ul>
          <button type="button" data-add-category>Aggiungi categoria</button>
        </fieldset>
        <fieldset>
          <legend>Percentuali per prestazione</legend>
          <ul data-code-rules class="insurance-rule-list" role="list"></ul>
          <button type="button" data-add-code>Aggiungi percentuale</button>
        </fieldset>
        <fieldset>
          <legend>Limiti di età e frequenza per prestazione</legend>
          <ul data-eligibility-rules class="insurance-rule-list" role="list"></ul>
          <button type="button" data-add-eligibility>Aggiungi limite assicurativo</button>
        </fieldset>
        <label><input type="checkbox" name="archived"> Archivia piano assicurativo</label>
        <div><button type="submit">Salva piano assicurativo</button> <button type="button" data-cancel-plan hidden>Annulla modifica</button></div>
      </fieldset>
    </form>
    <h3>Listini per compagnia</h3>
    <p class="muted">La tariffa per prestazione limita la base rimborsabile dei piani della compagnia.</p>
    <ul data-tariff-list role="list"></ul>
    <form data-tariff-form>
      <fieldset class="insurance-fields">
        <legend>Configura la tariffa</legend>
        <div class="insurance-row">
          <label>Compagnia del listino<select name="carrierCode" required></select></label>
          <label>Prestazione<select name="code" required></select></label>
          <label>Tariffa (EUR)<input name="priceCents" inputmode="decimal" maxlength="18" required></label>
        </div>
        <div><button type="submit">Salva tariffa</button> <button type="button" data-cancel-tariff hidden>Annulla modifica</button></div>
      </fieldset>
    </form>
  `);
  const $ = selector => container.querySelector(selector);
  const planForm = $('[data-plan-form]');
  const tariffForm = $('[data-tariff-form]');
  const planFields = planForm.elements;
  const tariffFields = tariffForm.elements;
  const feedback = $('[data-plan-feedback]');
  const codeList = $('[data-code-rules]');
  const categoryList = $('[data-category-rules]');
  const eligibilityList = $('[data-eligibility-rules]');
  const cancelPlan = $('[data-cancel-plan]');
  const cancelTariff = $('[data-cancel-tariff]');
  const refreshControl = $('[data-config-refresh]');
  let catalog = { plans: [], tariffs: [], carriers: [], procedures: [] };
  let editingPlan;
  let editingTariff;
  let busy = false;
  let version = 0;
  const carriers = () => catalog.carriers.map(item => [item.code, item.name]);
  const procedures = () => catalog.procedures.map(item => [item.code, item.code + ' · ' + item.label]);
  const categories = () => definitionEntries('procedure-category').filter(entry => entry.active).map(({ name }) => [name, t(name)]);

  function show(message = '', error = false) {
    feedback.textContent = message;
    feedback.hidden = !message;
    feedback.classList.toggle('error', error);
  }

  function numberInput(name, label, value, { max, min = 0, required = false } = {}) {
    const input = node('input');
    input.name = name;
    input.setAttribute('aria-label', label);
    input.placeholder = label;
    input.required = required;
    if (max !== undefined) Object.assign(input, { type: 'number', min, max });
    else Object.assign(input, { inputMode: 'decimal', maxLength: 6 });
    input.value = value ?? '';
    return input;
  }

  function addRule(list, rule = {}) {
    const row = node('li');
    row.className = 'insurance-rule';
    const choice = node('select');
    const byCategory = list === categoryList;
    choice.name = byCategory ? 'category' : 'code';
    choice.required = true;
    choice.setAttribute('aria-label', t(byCategory ? 'Categoria' : 'Prestazione'));
    options(choice, byCategory ? categories() : procedures(), byCategory ? rule.category : rule.code);
    row.append(choice);
    if (list === eligibilityList) {
      row.append(
        numberInput('minAge', t('Età minima'), rule.minAge, { max: 130 }),
        numberInput('maxAge', t('Età massima'), rule.maxAge, { max: 130 }),
        numberInput('annualQuantity', t('Quantità annua'), rule.annualQuantity, { min: 1, max: 999 }),
      );
    } else {
      row.append(numberInput('coverageBps', t('Percentuale'), rule.coverageBps === undefined ? '' : priceInputValue(rule.coverageBps), { required: true }));
    }
    row.append(button(t('Rimuovi'), () => row.remove()));
    list.append(row);
    return choice;
  }

  function resetPlan(plan) {
    editingPlan = plan;
    planForm.reset();
    options(planFields.carrierCode, carriers(), plan?.carrierCode);
    planFields.carrierCode.disabled = Boolean(plan);
    for (const name of ['coverageBps', 'deductibleCents', 'annualMaxCents', 'limitCents']) {
      planFields[name].value = plan?.[name] == null ? '' : priceInputValue(plan[name]);
    }
    planFields.name.value = plan?.name ?? '';
    planFields.archived.checked = plan?.archived ?? false;
    cancelPlan.hidden = !plan;
    for (const [list, key] of [[categoryList, 'categoryRules'], [codeList, 'codeRules'], [eligibilityList, 'eligibilityRules']]) {
      list.replaceChildren();
      for (const rule of plan?.[key] ?? []) addRule(list, rule);
    }
    if (plan) planFields.name.focus();
  }

  function resetTariff(tariff) {
    editingTariff = tariff;
    tariffForm.reset();
    options(tariffFields.carrierCode, carriers(), tariff?.carrierCode);
    options(tariffFields.code, procedures(), tariff?.code);
    tariffFields.carrierCode.disabled = tariffFields.code.disabled = Boolean(tariff);
    tariffFields.priceCents.value = tariff ? priceInputValue(tariff.priceCents) : '';
    cancelTariff.hidden = !tariff;
    if (tariff) tariffFields.priceCents.focus();
  }

  function render(data) {
    catalog = data;
    options(planFields.carrierCode, carriers(), planFields.carrierCode.value);
    options(tariffFields.carrierCode, carriers(), tariffFields.carrierCode.value);
    options(tariffFields.code, procedures(), tariffFields.code.value);
    $('[data-plan-list]').replaceChildren(...data.plans.map(plan => {
      const row = node('li');
      row.append(node('strong', plan.insurer + ' · ' + plan.name));
      if (plan.archived || plan.carrierArchived) row.append(' · ', node('span', t('Archiviato')));
      row.append(' ', button(t('Modifica'), () => resetPlan(plan)));
      return row;
    }));
    $('[data-tariff-list]').replaceChildren(...data.tariffs.map(tariff => {
      const row = node('li');
      row.append(node('strong', tariff.insurer + ' · ' + tariff.code + ' · ' + formatCents(tariff.priceCents)),
        ' ', button(t('Modifica'), () => resetTariff(tariff)),
        ' ', button(t('Rimuovi'), () => {
          if (window.confirm(t('Rimuovere la tariffa per {0}?', tariff.code))) {
            save('tariffs', { carrierCode: tariff.carrierCode, code: tariff.code, version: tariff.version, remove: true }, resetTariff);
          }
        }));
      return row;
    }));
    onChange(data);
  }

  async function refresh() {
    const current = ++version;
    try {
      const data = await request('/api/insurance/plans');
      if (current === version) render(data);
    } catch (error) {
      if (current === version && container.open) show(error.message, true);
    }
  }

  async function save(resource, body, reset) {
    if (busy) return;
    busy = true;
    planForm.querySelector('fieldset').disabled = tariffForm.querySelector('fieldset').disabled = refreshControl.disabled = true;
    show();
    ++version;
    try {
      render(await request('/api/insurance/' + resource, { method: 'PUT', body }));
      reset();
      show(t('Configurazione assicurativa aggiornata.'));
    } catch (error) {
      show(error.message, true);
    } finally {
      busy = false;
      planForm.querySelector('fieldset').disabled = tariffForm.querySelector('fieldset').disabled = refreshControl.disabled = false;
    }
  }

  function readRules(list) {
    return [...list.children].map(row => Object.fromEntries([...row.querySelectorAll('select, input')].map(control => [
      control.name, control.tagName === 'SELECT' ? control.value : control.name === 'coverageBps' ? twoDecimals(control.value)
        : control.value === '' ? null : Number(control.value),
    ])));
  }

  planForm.addEventListener('submit', event => {
    event.preventDefault();
    const amount = input => input.value === '' ? null : twoDecimals(input.value);
    if (['coverageBps', 'deductibleCents', 'annualMaxCents', 'limitCents'].some(name => planFields[name].value && amount(planFields[name]) === null)) {
      show(t('Inserisci gli importi con al massimo due decimali.'), true);
      return;
    }
    const body = {
      ...(editingPlan && { id: editingPlan.id, version: editingPlan.version }),
      carrierCode: planFields.carrierCode.value, name: planFields.name.value, archived: planFields.archived.checked,
      coverageBps: amount(planFields.coverageBps), deductibleCents: amount(planFields.deductibleCents) ?? 0,
      annualMaxCents: amount(planFields.annualMaxCents), limitCents: amount(planFields.limitCents),
      categoryRules: readRules(categoryList), codeRules: readRules(codeList), eligibilityRules: readRules(eligibilityList),
    };
    save('plans', body, resetPlan);
  });
  tariffForm.addEventListener('submit', event => {
    event.preventDefault();
    save('tariffs', {
      carrierCode: tariffFields.carrierCode.value, code: tariffFields.code.value, priceCents: twoDecimals(tariffFields.priceCents.value),
      ...(editingTariff && { version: editingTariff.version }),
    }, resetTariff);
  });
  cancelPlan.addEventListener('click', () => resetPlan());
  cancelTariff.addEventListener('click', () => resetTariff());
  $('[data-add-category]').addEventListener('click', () => addRule(categoryList).focus());
  $('[data-add-code]').addEventListener('click', () => addRule(codeList).focus());
  $('[data-add-eligibility]').addEventListener('click', () => addRule(eligibilityList).focus());
  refreshControl.addEventListener('click', refresh);
  container.addEventListener('toggle', () => { if (container.open && !busy) refresh(); });
  refresh();
}
