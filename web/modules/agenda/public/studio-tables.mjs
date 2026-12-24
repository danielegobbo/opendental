import { formatAmount, parseAmount, priceInputValue } from './account.mjs';
import { loadDefinitions } from './definitions.mjs';
import { t, translateMarkup } from './i18n.mjs';
import { appendConflictNotice } from './agenda-conflicts.mjs';

function element(tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function action(label, accessibleLabel, handle) {
  const button = element('button', label);
  button.type = 'button';
  button.setAttribute('aria-label', accessibleLabel);
  button.addEventListener('click', handle);
  return button;
}

function feedbackFor(target) {
  return (message = '', error = false) => {
    target.textContent = message;
    target.classList.toggle('error', error);
    target.hidden = !message;
  };
}

// Gestione › Definizioni: una scheda per tutte le categorie, con ordine, colore, disattivazione ed eliminazione.
export function mountDefinitionTables({ request, container, onOpenConflicts }) {
  container.innerHTML = translateMarkup(`<details class="price-tools" id="definitions">
    <summary>Definizioni</summary>
    <p class="muted">Voci usate nei menu delle schermate. Una voce già usata si disattiva: resta sulle schede registrate ma non viene più proposta. Le voci riservate si possono solo rinominare, ordinare e colorare.</p>
    <label>Categoria di definizioni <select id="definitions-category"></select></label>
    <form id="definitions-form" class="agenda-views">
      <label>Nome <input id="definitions-name" maxlength="60" required></label>
      <label>Ordine <input id="definitions-position" type="number" min="1" max="999" step="1" required value="1"></label>
      <label id="definitions-color-field">Colore <input id="definitions-color" type="color" value="#2f6f9f"></label>
      <label id="definitions-direction-field" hidden>Direzione <select id="definitions-direction">
        <option value="credit">A credito (riduce il saldo)</option>
        <option value="charge">In aumento (accresce il saldo)</option>
      </select></label>
      <label id="definitions-codes-field" hidden>Codici del listino (separati da virgola) <input id="definitions-codes" maxlength="400" placeholder="DEMO-VISITA, DEMO-IGIENE"></label>
      <label id="definitions-no-schedule-field" class="planning-consent" hidden><input id="definitions-no-schedule" type="checkbox"> Impedisci le prenotazioni</label>
      <fieldset id="definitions-allowed-field" class="availability-weekdays" hidden>
        <legend>Tipi di appuntamento ammessi (nessuno: tutti)</legend>
        <div id="definitions-allowed"></div>
      </fieldset>
      <button type="submit">Salva voce</button>
      <button id="definitions-new" type="button">Nuova voce</button>
    </form>
    <ul id="definitions-list" class="recall-rules-list" role="list"></ul>
    <p id="definitions-feedback" class="feedback" role="status" hidden></p>
  </details>`);
  const find = id => container.querySelector('#definitions-' + id);
  const details = container.querySelector('details');
  const show = feedbackFor(find('feedback'));
  const [select, form, name, position, color] = ['category', 'form', 'name', 'position', 'color'].map(find);
  let categories = [];
  let definitions = {};
  let appointmentTypes = [];
  const noSchedule = find('no-schedule');
  const direction = find('direction');
  const codes = find('codes');
  const allowed = find('allowed');
  let editing = null;
  let busy = false;
  const category = () => categories.find(item => item.id === select.value);
  const entries = () => definitions[select.value] ?? [];

  function edit(entry = null) {
    editing = entry;
    name.value = entry?.name ?? '';
    position.value = entry?.position ?? Math.min(999, Math.max(0, ...entries().map(item => item.position)) + 1);
    color.value = entry?.color ?? '#2f6f9f';
    direction.value = entry?.direction ?? 'credit';
    codes.value = (entry?.codes ?? []).join(', ');
    // Tipi di blocco: le voci riservate hanno l'opzione fissa; un tipo non prenotabile non ammette appuntamenti.
    noSchedule.checked = entry?.noSchedule ?? false;
    noSchedule.disabled = Boolean(entry && category()?.locked.includes(entry.id));
    const chosen = new Set(entry?.allowedTypes ?? []);
    allowed.replaceChildren(...appointmentTypes.filter(type => type.active || chosen.has(type.id)).map(type => {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = type.id;
      box.checked = chosen.has(type.id);
      label.append(box, ' ' + type.name);
      return label;
    }));
    syncAllowed();
  }

  function syncAllowed() {
    for (const box of allowed.querySelectorAll('input')) box.disabled = noSchedule.checked;
  }

  function render() {
    const { locked, color: colored, blockOptions, adjustmentOptions, quickOptions, fixed } = category();
    find('color-field').hidden = !colored;
    find('codes-field').hidden = !quickOptions;
    find('direction-field').hidden = !adjustmentOptions;
    find('no-schedule-field').hidden = !blockOptions;
    find('allowed-field').hidden = !blockOptions;
    find('list').replaceChildren(...entries().map(entry => {
      const item = document.createElement('li');
      const typeNames = (entry.allowedTypes ?? []).map(id => appointmentTypes.find(type => type.id === id)?.name).filter(Boolean);
      const label = element('span', [entry.position + '. ' + t(entry.name), !entry.active && t('Disattivata'),
        locked.includes(entry.id) && t('Riservata'), entry.noSchedule && t('Non prenotabile'),
        adjustmentOptions && t(entry.direction === 'charge' ? 'In aumento' : 'A credito'),
        quickOptions && entry.codes?.length && entry.codes.join(' + '),
        typeNames.length && t('Ammessi: {0}', typeNames.join(', '))].filter(Boolean).join(' · '));
      if (entry.color) {
        const swatch = element('span');
        swatch.className = 'studio-type-swatch';
        swatch.style.background = entry.color;
        swatch.setAttribute('aria-hidden', 'true');
        label.prepend(swatch);
      }
      item.append(label, action(t('Modifica'), t('Modifica {0}', t(entry.name)), () => { edit(entry); name.focus(); }));
      if (!locked.includes(entry.id)) {
        item.append(
          action(t(entry.active ? 'Disattiva' : 'Riattiva'), t(entry.active ? 'Disattiva {0}' : 'Riattiva {0}', t(entry.name)),
            () => send('PUT', { ...entry, active: !entry.active }, t('Voce aggiornata.'))),
          ...(fixed ? [] : [action(t('Elimina'), t('Elimina {0}', t(entry.name)), () => {
            if (window.confirm(t('Eliminare la voce «{0}»?', t(entry.name)))) send('DELETE', { id: entry.id, version: entry.version }, t('Voce eliminata.'));
          })]),
        );
      }
      return item;
    }));
  }

  async function load() {
    try {
      ({ categories, definitions } = await request('/api/tables/definitions'));
      appointmentTypes = (await request('/api/tables/appointment-types').catch(() => ({ appointmentTypes: [] }))).appointmentTypes;
      const current = select.value;
      select.replaceChildren(...categories.map(item => new Option(t(item.label), item.id)));
      if (categories.some(item => item.id === current)) select.value = current;
      edit();
      render();
      show();
    } catch (error) {
      show(error.message, true);
    }
  }

  async function send(method, body, message) {
    if (busy) return;
    busy = true;
    const selected = select.value;
    try {
      const data = await request('/api/tables/definitions/' + selected, { method, body });
      definitions[selected] = data.definitions;
      edit();
      render();
      show(message);
      appendConflictNotice(find('feedback'), data.conflicts, onOpenConflicts);
      await loadDefinitions(request);
    } catch (error) {
      show(error.message, true);
    } finally {
      busy = false;
    }
  }

  details.addEventListener('toggle', () => { if (details.open) load(); });
  select.addEventListener('change', () => { edit(); render(); show(); });
  find('new').addEventListener('click', () => { edit(); name.focus(); });
  noSchedule.addEventListener('change', syncAllowed);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!category()) return;
    send('PUT', { name: name.value, position: position.valueAsNumber, ...(category().color && { color: color.value }),
      ...(category().adjustmentOptions && { direction: direction.value }),
      ...(category().quickOptions && { codes: codes.value.split(',').map(code => code.trim()).filter(Boolean) }),
      ...(category().blockOptions && { noSchedule: noSchedule.checked,
        allowedTypes: noSchedule.checked ? [] : [...allowed.querySelectorAll('input:checked')].map(box => box.value) }),
      ...(editing && { id: editing.id, active: editing.active, version: editing.version }) }, t('Voce salvata.'));
  });
}

// Gestione › Listini: listini con prezzi propri, copia, variazione percentuale, importazione ed esportazione CSV.
export function mountFeeSchedules({ request, container, onChanged }) {
  container.innerHTML = translateMarkup(`<details class="price-tools" id="fee-schedules">
    <summary>Listini</summary>
    <p class="muted">Vale il listino del paziente, poi quello dell’operatore, infine quello dello studio. Una prestazione senza prezzo nel listino usa il prezzo dello studio, che si modifica in Prestazioni.</p>
    <form id="fee-schedules-form" class="agenda-views">
      <label>Nome del listino <input id="fee-schedules-name" maxlength="60" required></label>
      <label>Nota <input id="fee-schedules-note" maxlength="200"></label>
      <label id="fee-schedules-copy-field">Copia i prezzi da <select id="fee-schedules-copy"></select></label>
      <button type="submit">Salva listino</button>
      <button id="fee-schedules-new" type="button">Nuovo listino</button>
    </form>
    <ul id="fee-schedules-list" class="recall-rules-list" role="list"></ul>
    <p id="fee-schedules-feedback" class="feedback" role="status" hidden></p>
    <section id="fee-schedules-detail" aria-labelledby="fee-schedules-title" hidden>
      <h3 id="fee-schedules-title"></h3>
      <form id="fee-schedules-prices">
        <div class="table-wrap"><table aria-labelledby="fee-schedules-title">
          <thead><tr><th scope="col">Codice</th><th scope="col">Descrizione</th><th scope="col">Prezzo dello studio</th><th scope="col">Prezzo del listino (EUR)</th></tr></thead>
          <tbody id="fee-schedules-rows"></tbody>
        </table></div>
        <button type="submit" class="primary">Salva prezzi</button>
        <a id="fee-schedules-csv" class="reports-download" download>Scarica CSV del listino</a>
      </form>
      <form id="fee-schedules-adjust" class="agenda-views">
        <label>Variazione del listino % <input id="fee-schedules-percent" type="number" min="-50" max="100" step="0.1" required value="3"></label>
        <label>Arrotonda a <select id="fee-schedules-round">
          <option value="1">0,01 €</option><option value="10">0,10 €</option><option value="50">0,50 €</option>
          <option value="100" selected>1,00 €</option><option value="500">5,00 €</option></select></label>
        <button type="submit">Anteprima variazione</button>
      </form>
      <form id="fee-schedules-import" class="agenda-views">
        <label>CSV con i prezzi del listino <input id="fee-schedules-file" type="file" accept=".csv,text/csv" required></label>
        <button type="submit">Verifica CSV</button>
      </form>
      <div id="fee-schedules-preview" hidden>
        <div class="table-wrap"><table>
          <caption>Anteprima dei prezzi del listino</caption>
          <thead><tr><th scope="col">Codice</th><th scope="col">Descrizione</th><th scope="col">Prezzo attuale</th><th scope="col">Nuovo prezzo</th><th scope="col">Esito</th></tr></thead>
          <tbody id="fee-schedules-preview-rows"></tbody>
        </table></div>
        <button id="fee-schedules-apply" type="button" class="primary">Applica al listino selezionato</button>
      </div>
    </section>
  </details>`);
  const base = '/api/tables/fee-schedules';
  const find = id => container.querySelector('#fee-schedules-' + id);
  const details = container.querySelector('details');
  const show = feedbackFor(find('feedback'));
  const form = find('form');
  let schedules = [];
  let editing = null;
  let selected = null;
  let preview = null;
  let busy = false;
  const amount = cents => cents === null ? t('Prezzo dello studio') : formatAmount(cents);
  const title = schedule => schedule.isDefault ? t(schedule.name) : schedule.name;

  async function perform(operation, message) {
    if (busy) return false;
    busy = true;
    details.setAttribute('aria-busy', 'true');
    try {
      await operation();
      show(message ?? '');
      return true;
    } catch (error) {
      show(error.message, true);
      return false;
    } finally {
      busy = false;
      details.setAttribute('aria-busy', 'false');
    }
  }

  function clearPreview() {
    preview = null;
    find('preview').hidden = true;
  }

  function edit(schedule = null) {
    editing = schedule;
    find('name').value = schedule?.name ?? '';
    find('note').value = schedule?.note ?? '';
    find('copy-field').hidden = Boolean(schedule);
  }

  function renderList(list) {
    schedules = list;
    find('copy').replaceChildren(new Option(t('Nessuna copia'), ''), ...list.map(item => new Option(title(item), item.id)));
    find('list').replaceChildren(...list.map(schedule => {
      const item = document.createElement('li');
      const text = [title(schedule), schedule.isDefault ? t('Predefinito') : t('{0} prezzi propri', schedule.priceCount),
        t(schedule.note), !schedule.active && t('Disattivato')].filter(Boolean).join(' · ');
      item.append(element('span', text), action(t('Modifica'), t('Modifica listino {0}', title(schedule)), () => { edit(schedule); find('name').focus(); }));
      if (!schedule.isDefault) {
        item.append(action(t('Prezzi'), t('Prezzi del listino {0}', schedule.name), () => perform(() => open(schedule.id))),
          action(t(schedule.active ? 'Disattiva' : 'Riattiva'), t(schedule.active ? 'Disattiva listino {0}' : 'Riattiva listino {0}', schedule.name),
            () => perform(async () => {
              renderList((await request(base, { method: 'PUT', body: { ...schedule, active: !schedule.active } })).feeSchedules);
              if (selected?.id === schedule.id) await open(schedule.id);
              await changed();
            }, t('Listino aggiornato.'))));
      }
      return item;
    }));
  }

  // I listini compaiono nelle schede di paziente e operatore.
  async function changed() {
    await loadDefinitions(request);
    onChanged?.();
  }

  async function open(id) {
    const { schedule, items } = await request(base + '/' + id);
    selected = { ...schedule, items };
    clearPreview();
    find('title').textContent = t('Prezzi del listino {0}', schedule.name);
    find('csv').href = base + '/' + id + '.csv';
    find('rows').replaceChildren(...items.map(item => {
      const row = document.createElement('tr');
      const code = element('th', item.code);
      code.scope = 'row';
      const input = document.createElement('input');
      input.name = item.code;
      input.inputMode = 'decimal';
      input.maxLength = 12;
      input.placeholder = priceInputValue(item.studioCents);
      input.value = item.priceCents === null ? '' : priceInputValue(item.priceCents);
      input.setAttribute('aria-label', t('Prezzo di {0}', t(item.label)));
      const cell = document.createElement('td');
      cell.append(input);
      row.append(code, element('td', t(item.label)), element('td', formatAmount(item.studioCents)), cell);
      return row;
    }));
    find('detail').hidden = false;
  }

  function showPreview(rows, request_, changedCount) {
    preview = changedCount > 0 ? request_ : null;
    find('preview-rows').replaceChildren(...rows.map(item => {
      const row = document.createElement('tr');
      row.append(...[item.code, t(item.label ?? '—'), item.invalid ? '—' : amount(item.oldCents), item.invalid ? '—' : amount(item.newCents),
        t(item.outcome)].map(text => element('td', text)));
      return row;
    }));
    find('apply').disabled = !preview;
    find('preview').hidden = false;
  }

  details.addEventListener('toggle', () => {
    if (details.open) perform(async () => { renderList((await request(base)).feeSchedules); edit(); });
  });
  find('new').addEventListener('click', () => { edit(); find('name').focus(); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const body = { name: find('name').value, note: find('note').value,
      ...(editing ? { id: editing.id, active: editing.active, version: editing.version } : { copyFrom: find('copy').value || null }) };
    perform(async () => {
      renderList((await request(base, { method: 'PUT', body })).feeSchedules);
      const { id } = schedules.find(item => item.name.toLowerCase() === body.name.trim().toLowerCase()) ?? {};
      if (id && (editing ? selected?.id === id : true)) await open(id);
      edit();
      await changed();
    }, t('Listino salvato.'));
  });
  find('prices').addEventListener('submit', event => {
    event.preventDefault();
    const prices = [];
    for (const { code, priceCents } of selected.items) {
      const input = event.target.elements.namedItem(code);
      const next = input.value.trim() ? parseAmount(input.value) : null;
      if (input.value.trim() && next === null) {
        show(t('Inserisci un importo positivo con al massimo due decimali, ad esempio 25,50.'), true);
        input.focus();
        return;
      }
      if (next !== priceCents) prices.push({ code, priceCents: next });
    }
    if (!prices.length) {
      show(t('Nessun prezzo modificato.'));
      return;
    }
    perform(async () => {
      await request(base + '/' + selected.id + '/prices', { method: 'PUT', body: { version: selected.version, prices } });
      await open(selected.id);
      renderList((await request(base)).feeSchedules);
      onChanged?.();
    }, t('Prezzi del listino salvati.'));
  });
  find('adjust').addEventListener('input', clearPreview);
  find('adjust').addEventListener('submit', event => {
    event.preventDefault();
    const body = { percentBps: Math.round(find('percent').valueAsNumber * 100), roundCents: Number(find('round').value), version: selected.version };
    perform(async () => {
      const { items, changed: count } = await request(base + '/' + selected.id + '/adjust/preview', { method: 'POST', body });
      showPreview(items.map(item => ({ ...item, outcome: item.oldCents === item.newCents ? 'Invariata' : 'Da aggiornare' })), { tool: 'adjust', body }, count);
    });
  });
  find('file').addEventListener('change', clearPreview);
  find('import').addEventListener('submit', event => {
    event.preventDefault();
    const [file] = find('file').files;
    const outcomes = { set: 'Da aggiornare', cleared: 'Torna al prezzo dello studio', unchanged: 'Invariata' };
    perform(async () => {
      if (file.size > 48_000) throw new Error(t('Carica un CSV UTF-8 di massimo 48 kB.'));
      const body = { csv: await file.text(), version: selected.version };
      const { items, totals } = await request(base + '/' + selected.id + '/import/preview', { method: 'POST', body });
      showPreview(items.map(item => ({ ...item, newCents: item.priceCents, invalid: Boolean(item.error), outcome: item.error ?? outcomes[item.action] })),
        { tool: 'import', body }, totals.invalid ? 0 : totals.set + totals.cleared);
    });
  });
  find('apply').addEventListener('click', () => {
    if (!preview) return;
    const { tool, body } = preview;
    perform(async () => {
      await request(base + '/' + selected.id + '/' + tool + '/apply', { method: 'POST', body });
      if (tool === 'import') find('import').reset();
      await open(selected.id);
      renderList((await request(base)).feeSchedules);
      onChanged?.();
    }, t('Prezzi del listino salvati.'));
  });
}
