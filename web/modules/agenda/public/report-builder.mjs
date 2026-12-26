import { currencyUnit, moneyFormat } from './currency.mjs';
import { locale, t, translateMarkup, translateValue } from './i18n.mjs';

const path = '/api/reports/builder';
const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const integer = new Intl.NumberFormat(locale);
const money = moneyFormat(locale);
const operatorLabels = {
  contains: 'contiene', notContains: 'non contiene', equals: 'è uguale a', startsWith: 'inizia con',
  empty: 'è vuoto', notEmpty: 'non è vuoto', in: 'è uno tra', notIn: 'non è tra', from: 'dal giorno', to: 'fino al giorno',
  between: 'compreso tra', notEquals: 'è diverso da', greater: 'maggiore di', atLeast: 'almeno', less: 'minore di', atMost: 'al massimo',
};
const numeric = kind => kind === 'count' || kind === 'cents';

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function option(value, label, selected = false) {
  const node = element('option', label);
  node.value = value;
  node.selected = selected;
  return node;
}

export function formatBuilderValue(kind, value) {
  if (value === null || value === undefined || value === '') return '—';
  if (kind === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(value) ? day.format(new Date(value + 'T00:00:00Z')) : String(value);
  if (kind === 'cents') return money.format(Number(value) / 100);
  if (kind === 'count') return integer.format(value);
  return translateValue(value);
}

// Valore del filtro dal campo: gli importi si inseriscono nella valuta dello studio e viaggiano in centesimi.
export function filterValue(kind, op, inputs) {
  if (op === 'empty' || op === 'notEmpty') return null;
  if (kind === 'enum') return inputs[0];
  const read = text => {
    if (kind === 'cents') {
      const amount = Number(String(text).trim().replace(',', '.'));
      return String(text).trim() && Number.isFinite(amount) ? Math.round(amount * 100) : NaN;
    }
    if (kind === 'count') return String(text).trim() ? Number(text) : NaN;
    return text;
  };
  return op === 'between' ? inputs.map(read) : read(inputs[0]);
}

// Report → Costruttore di report: insieme di dati, colonne, filtri, raggruppamento, ordinamento, salvataggio e CSV.
export function mountReportBuilder({ request, container, onPrint, onPatient, favorites, onSaved = () => {} }) {
  container.innerHTML = translateMarkup(`
    <details id="report-builder" class="reports-breakdown report-builder">
      <summary><h3 class="reports-heading">Costruttore di report</h3></summary>
      <p class="muted">Componi un report scegliendo colonne e filtri tra quelli ammessi. Vedi solo gli insiemi di dati dei moduli che il tuo ruolo può leggere.</p>
      <form id="report-builder-form" class="report-builder-form">
        <div class="report-builder-row">
          <label>Cerca tra i report salvati <input type="search" id="report-builder-search" maxlength="80"></label>
          <label>Report salvato <select id="report-builder-saved"><option value="">Nuovo report</option></select></label>
          <label data-build>Nome del report <input id="report-builder-name" maxlength="80"></label>
          <label data-build>Insieme di dati <select id="report-builder-dataset"></select></label>
        </div>
        <fieldset data-build>
          <legend>Colonne</legend>
          <div id="report-builder-columns" class="report-builder-columns"></div>
        </fieldset>
        <fieldset id="report-builder-filter-set">
          <legend>Filtri</legend>
          <ul id="report-builder-filters" class="report-builder-filters"></ul>
          <button type="button" id="report-builder-add-filter" data-build>Aggiungi filtro</button>
        </fieldset>
        <div class="report-builder-row" data-build>
          <label>Raggruppa per <select id="report-builder-group"></select></label>
          <label id="report-builder-granularity-label" hidden>Periodo <select id="report-builder-granularity">
            <option value="day">Giorno</option><option value="month">Mese</option><option value="year">Anno</option>
          </select></label>
          <label>Ordina per <select id="report-builder-sort"></select></label>
          <label>Direzione <select id="report-builder-direction">
            <option value="asc">Crescente</option><option value="desc">Decrescente</option>
          </select></label>
          <label>Poi per <select id="report-builder-sort2"></select></label>
          <label>Direzione <select id="report-builder-direction2">
            <option value="asc">Crescente</option><option value="desc">Decrescente</option>
          </select></label>
          <label>Righe massime <input id="report-builder-limit" type="number" min="1" max="5000" value="500" required></label>
        </div>
        <label class="reports-check" data-build><input type="checkbox" id="report-builder-released"> Approvato: lo esegue anche chi non può comporre report</label>
        <div class="report-builder-actions">
          <button type="submit" class="primary">Esegui report</button>
          <button type="button" data-build id="report-builder-save">Salva report</button>
          <button type="button" data-build id="report-builder-duplicate" disabled>Duplica report</button>
          <button type="button" data-build id="report-builder-delete" disabled>Elimina report</button>
          <button type="button" id="report-builder-favorite" aria-pressed="false" hidden>Aggiungi ai preferiti</button>
          <button type="button" id="report-builder-print" hidden>Stampa</button>
          <button type="button" class="data-export" id="report-builder-csv">Scarica CSV</button>
          <button type="button" class="data-export" id="report-builder-spreadsheet">Scarica CSV per foglio di calcolo</button>
        </div>
      </form>
      <p id="report-builder-feedback" class="feedback" role="status" hidden></p>
      <div id="report-builder-result" hidden>
        <p id="report-builder-note" class="muted"></p>
        <div class="reports-table-wrap" role="region" aria-labelledby="report-builder-caption" tabindex="0">
          <table>
            <caption id="report-builder-caption">Risultato del report</caption>
            <thead><tr id="report-builder-head"></tr></thead>
            <tbody id="report-builder-rows"></tbody>
            <tfoot><tr id="report-builder-totals"></tr></tfoot>
          </table>
        </div>
      </div>
    </details>`);
  const $ = selector => container.querySelector(selector);
  const datasetSelect = $('#report-builder-dataset');
  const savedSelect = $('#report-builder-saved');
  const feedback = $('#report-builder-feedback');
  let catalog = { datasets: [], reports: [], rowLimit: 5000, canBuild: true };
  let result = null;
  let current = null;
  let generation = 0;

  function notify(message = '', error = false) {
    feedback.textContent = message;
    feedback.classList.toggle('error', error);
    feedback.hidden = !message;
  }
  const dataset = () => catalog.datasets.find(item => item.id === datasetSelect.value);
  const columnOf = key => dataset()?.columns.find(column => column.key === key);

  function filterRow(filter = {}) {
    const item = element('li', undefined, 'report-builder-filter');
    const columnSelect = element('select');
    columnSelect.setAttribute('aria-label', t('Colonna del filtro'));
    columnSelect.append(...dataset().columns.map(column => option(column.key, t(column.label), column.key === filter.column)));
    const opSelect = element('select');
    opSelect.setAttribute('aria-label', t('Condizione del filtro'));
    const values = element('span', undefined, 'report-builder-values');
    const remove = element('button', t('Rimuovi'));
    remove.type = 'button';
    remove.setAttribute('aria-label', t('Rimuovi il filtro'));
    remove.addEventListener('click', () => item.remove());
    const renderValues = value => {
      const column = columnOf(columnSelect.value);
      const op = opSelect.value;
      values.replaceChildren();
      if (op === 'empty' || op === 'notEmpty') return;
      if (column.kind === 'enum') {
        const select = element('select');
        select.multiple = true;
        select.setAttribute('aria-label', t('Valori del filtro'));
        select.append(...column.options.map(entry => option(entry.value, t(entry.label), Array.isArray(value) && value.includes(entry.value))));
        values.append(select);
        return;
      }
      const field = (initial, label) => {
        const input = element('input');
        input.type = column.kind === 'date' ? 'date' : column.kind === 'text' ? 'text' : 'text';
        input.inputMode = numeric(column.kind) ? 'decimal' : 'text';
        if (column.kind === 'text') input.maxLength = 120;
        input.setAttribute('aria-label', label);
        if (initial !== undefined && initial !== null) input.value = column.kind === 'cents' ? String(initial / 100).replace('.', locale.startsWith('it') ? ',' : '.') : initial;
        return input;
      };
      if (op === 'between') {
        values.append(field(value?.[0], t('Valore iniziale del filtro')), element('span', t(' e ')), field(value?.[1], t('Valore finale del filtro')));
      } else values.append(field(value, t('Valore del filtro') + (column.kind === 'cents' ? ` (${currencyUnit()})` : '')));
    };
    const renderOperators = () => {
      const column = columnOf(columnSelect.value);
      opSelect.replaceChildren(...column.operators.map(op => option(op, t(operatorLabels[op]), op === filter.op)));
      renderValues(filter.column === columnSelect.value ? filter.value : undefined);
    };
    columnSelect.addEventListener('change', () => { filter = {}; renderOperators(); });
    opSelect.addEventListener('change', () => renderValues());
    renderOperators();
    item.append(columnSelect, opSelect, values, remove);
    item.lock = () => {
      columnSelect.disabled = true;
      opSelect.disabled = true;
      remove.hidden = true;
    };
    item.describe = () => {
      const inputs = [...values.querySelectorAll('input, select')].map(input => input.multiple ? [...input.selectedOptions].map(entry => entry.textContent).join(', ')
        : input.type === 'date' && input.value ? formatBuilderValue('date', input.value) : input.value);
      return [columnSelect.selectedOptions[0].textContent, opSelect.selectedOptions[0].textContent, inputs.join(t(' e '))].filter(Boolean).join(' ');
    };
    item.readFilter = () => {
      const column = columnOf(columnSelect.value);
      const inputs = [...values.querySelectorAll('input, select')].map(input => input.multiple
        ? [...input.selectedOptions].map(entry => entry.value) : input.value);
      return { column: column.key, op: opSelect.value, value: filterValue(column.kind, opSelect.value, inputs) };
    };
    return item;
  }

  function renderDataset(definition = null) {
    const set = dataset();
    if (!set) return;
    const chosen = new Set(definition?.columns ?? set.columns.slice(0, 4).map(column => column.key));
    $('#report-builder-columns').replaceChildren(...set.columns.map(column => {
      const label = element('label', undefined, 'reports-check');
      const box = element('input');
      box.type = 'checkbox';
      box.name = 'column';
      box.value = column.key;
      box.checked = chosen.has(column.key);
      label.append(box, ' ' + t(column.label));
      return label;
    }));
    $('#report-builder-filters').replaceChildren(...(definition?.filters ?? []).map(filterRow));
    const group = $('#report-builder-group');
    group.replaceChildren(option('', t('Nessun raggruppamento')),
      ...set.columns.filter(column => !numeric(column.kind)).map(column => option(column.key, t(column.label), definition?.groupBy?.column === column.key)));
    $('#report-builder-granularity').value = definition?.groupBy?.granularity ?? 'day';
    renderSortOptions(definition?.sort ?? []);
    $('#report-builder-limit').value = definition?.limit ?? 500;
    toggleGranularity();
  }

  function renderSortOptions(sort = readSort()) {
    const set = dataset();
    const groupKey = $('#report-builder-group').value;
    const chosen = new Set([...container.querySelectorAll('#report-builder-columns input:checked')].map(box => box.value));
    const columns = set.columns.filter(column => chosen.has(column.key));
    const keys = groupKey ? [groupKey, 'count', ...columns.filter(column => numeric(column.kind)).map(column => column.key)]
      : columns.map(column => column.key);
    const label = key => key === 'count' ? t('Righe') : t(columnOf(key).label);
    for (const [index, id] of [[0, 'sort'], [1, 'sort2']]) {
      $('#report-builder-' + id).replaceChildren(option('', t('Ordine predefinito')),
        ...keys.map(key => option(key, label(key), sort[index]?.column === key)));
      $('#report-builder-direction' + (index ? '2' : '')).value = sort[index]?.direction ?? 'asc';
    }
  }
  function toggleGranularity() {
    $('#report-builder-granularity-label').hidden = columnOf($('#report-builder-group').value)?.kind !== 'date';
  }
  function readSort() {
    return [['sort', 'direction'], ['sort2', 'direction2']].map(([sort, direction]) => ({
      column: $('#report-builder-' + sort)?.value, direction: $('#report-builder-' + direction)?.value,
    })).filter(item => item.column);
  }

  function readDefinition() {
    const columns = [...container.querySelectorAll('#report-builder-columns input:checked')].map(box => box.value);
    const groupKey = $('#report-builder-group').value;
    const sums = new Set(columns.filter(key => numeric(columnOf(key)?.kind)));
    // Nel raggruppamento si ordina solo per la colonna di gruppo, il conteggio o le somme mostrate.
    const sort = readSort().filter(item => !groupKey || item.column === groupKey || item.column === 'count' || sums.has(item.column));
    return {
      dataset: datasetSelect.value, columns, filters: [...container.querySelectorAll('.report-builder-filter')].map(item => item.readFilter()),
      groupBy: groupKey ? { column: groupKey, ...(columnOf(groupKey).kind === 'date' && { granularity: $('#report-builder-granularity').value }) } : null,
      sort, limit: Number($('#report-builder-limit').value),
    };
  }

  const fold = value => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('it');
  // Ricerca per nome, autore o insieme di dati; il report aperto resta nell'elenco.
  function foundReports(selected) {
    const words = fold($('#report-builder-search').value).split(/\s+/).filter(Boolean);
    return catalog.reports.filter(report => {
      const text = fold([report.name, report.ownerName, t(catalog.datasets.find(set => set.id === report.dataset)?.label ?? '')].join(' '));
      return report.id === selected || words.every(word => text.includes(word));
    });
  }
  function favoritesChanged() {
    const star = $('#report-builder-favorite');
    const selected = Boolean(current && favorites?.has(current.id));
    star.hidden = !current || !favorites;
    star.setAttribute('aria-pressed', String(selected));
    star.textContent = t(selected ? 'Togli dai preferiti' : 'Aggiungi ai preferiti');
  }

  function renderSaved(selected = current?.id ?? '') {
    savedSelect.replaceChildren(option('', t(catalog.canBuild ? 'Nuovo report' : 'Scegli un report')),
      ...foundReports(selected).map(report => option(report.id, report.name + (report.editable ? '' : ' · ' + report.ownerName), report.id === selected)));
    current = catalog.reports.find(report => report.id === selected) ?? null;
    $('#report-builder-duplicate').disabled = !current;
    $('#report-builder-delete').disabled = !current?.editable;
    favoritesChanged();
  }

  function showDefinition() {
    generation++;
    clearResult();
    $('#report-builder-released').checked = current?.released ?? false;
    $('#report-builder-name').value = current?.name ?? '';
    if (current) datasetSelect.value = current.dataset;
    renderDataset(current?.definition);
    lockDefinition();
  }
  function clearResult() {
    result = null;
    $('#report-builder-result').hidden = true;
    $('#report-builder-print').hidden = true;
  }
  // Chi non può comporre report cambia solo i valori dei filtri di quelli approvati.
  function lockDefinition() {
    for (const node of container.querySelectorAll('[data-build]')) node.hidden = !catalog.canBuild;
    if (catalog.canBuild) return;
    $('#report-builder-filter-set').hidden = !current?.definition.filters.length;
    if (!current) $('#report-builder-filters').replaceChildren();
    for (const item of container.querySelectorAll('.report-builder-filter')) item.lock();
    for (const id of ['csv', 'spreadsheet']) $('#report-builder-' + id).disabled = !current;
    $('#report-builder-form').querySelector('[type="submit"]').disabled = !current;
  }

  async function load(selected) {
    catalog = await request(path);
    if (!catalog.datasets.length) {
      container.hidden = true;
      return;
    }
    const previous = datasetSelect.value;
    datasetSelect.replaceChildren(...catalog.datasets.map(set => option(set.id, t(set.label))));
    if (previous && catalog.datasets.some(set => set.id === previous)) datasetSelect.value = previous;
    $('#report-builder-limit').max = catalog.rowLimit;
    renderSaved(selected);
    if (!$('#report-builder-columns').children.length) renderDataset();
    lockDefinition();
    if (!catalog.canBuild && !catalog.reports.length) notify(t('Nessun report approvato per il tuo gruppo.'));
  }

  function showResult(report) {
    const head = report.columns.map(column => {
      const cell = element('th', t(column.label));
      cell.scope = 'col';
      if (numeric(column.kind)) cell.className = 'numeric';
      return cell;
    });
    const target = { entries: 'account', procedures: 'clinical', claims: 'insurance', recalls: 'recalls' }[report.dataset];
    const opens = Boolean(onPatient && report.patientIds?.some(Boolean));
    if (opens) head.push(Object.assign(element('th', t('Azioni')), { scope: 'col' }));
    $('#report-builder-head').replaceChildren(...head);
    $('#report-builder-rows').replaceChildren(...report.rows.map((entry, index) => {
      const row = element('tr');
      row.append(...report.columns.map(column => element('td', formatBuilderValue(column.kind, entry[column.key]),
        numeric(column.kind) ? 'numeric' : undefined)));
      if (opens) {
        const cell = row.insertCell();
        const patientId = report.patientIds[index];
        if (patientId) {
          const open = element('button', t('Apri paziente'));
          open.type = 'button';
          open.setAttribute('aria-label', t('Apri il paziente della riga {0}', index + 1));
          open.addEventListener('click', () => onPatient(patientId, target));
          cell.append(open);
        }
      }
      return row;
    }));
    $('#report-builder-totals').replaceChildren(...report.columns.map((column, index) => {
      const label = index === 0 && !numeric(column.kind);
      const value = column.key === 'count' ? report.totals.count : report.totals[column.key];
      return element(label ? 'th' : 'td', label ? t('Totale') : numeric(column.kind) ? formatBuilderValue(column.kind, value) : '',
        numeric(column.kind) ? 'numeric' : undefined);
    }), ...(opens ? [element('td')] : []));
    let note = t('{0}: {1} righe corrispondono ai filtri.', t(report.datasetLabel), integer.format(report.matched));
    if (report.grouped) note += ' ' + t('Gruppi mostrati: {0}.', integer.format(report.rows.length));
    if (report.truncated) note += ' ' + t('Sono mostrate le prime {0} righe; i totali comprendono tutte le righe filtrate. Il CSV contiene le righe mostrate, con il totale delle righe esportate e quello complessivo.', integer.format(report.limit));
    if (!report.rows.length) note += ' ' + t('Nessun dato corrisponde ai filtri.');
    $('#report-builder-note').textContent = note;
    result = { report, note };
    $('#report-builder-print').hidden = !onPrint;
    $('#report-builder-result').hidden = false;
  }

  // Con un report approvato viaggiano solo l'identificativo e i valori dei filtri.
  const execution = () => catalog.canBuild ? { definition: readDefinition() }
    : { reportId: current?.id, values: [...container.querySelectorAll('.report-builder-filter')].map(item => item.readFilter().value) };

  function printResult() {
    if (!result) return;
    const { report, note, title, filters } = result;
    onPrint({ title, filters, notes: [note], sections: [{ columns: report.columns.map(column => ({ label: t(column.label), numeric: numeric(column.kind) })),
      rows: report.rows.map(entry => report.columns.map(column => formatBuilderValue(column.kind, entry[column.key]))),
      totals: report.columns.map((column, index) => numeric(column.kind) ? formatBuilderValue(column.kind, report.totals[column.key]) : index ? '' : t('Totale')) }] });
  }

  async function run() {
    const token = ++generation;
    notify();
    try {
      // Titolo e filtri sono quelli dell'esecuzione, anche se poi la definizione cambia.
      const title = $('#report-builder-name').value.trim() || current?.name || t('Costruttore di report');
      const filters = [...container.querySelectorAll('.report-builder-filter')].map(item => item.describe());
      const report = await request(path + '/run', { method: 'POST', body: execution() });
      if (token !== generation) return;
      showResult(report);
      Object.assign(result, { title, filters });
    } catch (error) {
      if (token === generation) notify(error.message, true);
    }
  }

  async function downloadCsv(spreadsheet) {
    notify();
    try {
      const response = await fetch(path + '/run.csv', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...execution(), ...(spreadsheet && { format: 'spreadsheet' }) }) });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error ?? t('Download non riuscito.'));
      }
      const name = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') ?? '')?.[1] ?? 'report.csv';
      const link = document.createElement('a');
      link.href = URL.createObjectURL(await response.blob());
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      notify(t('File {0} scaricato.', name));
    } catch (error) {
      notify(error.message, true);
    }
  }

  async function save() {
    notify();
    const body = { name: $('#report-builder-name').value, definition: readDefinition(), released: $('#report-builder-released').checked };
    try {
      const saved = current?.editable
        ? await request(path + '/' + current.id, { method: 'PUT', body: { ...body, version: current.version } })
        : await request(path, { method: 'POST', body });
      await load(saved.id);
      onSaved();
      notify(t('Report «{0}» salvato.', saved.name));
    } catch (error) {
      notify(error.message, true);
    }
  }

  async function duplicate() {
    if (!current) return;
    notify();
    try {
      const copy = await request(path + '/' + current.id + '/duplicate', { method: 'POST', body: {} });
      await load(copy.id);
      showDefinition();
      notify(t('Creata la copia «{0}».', copy.name));
    } catch (error) {
      notify(error.message, true);
    }
  }

  async function removeReport() {
    if (!current?.editable || !window.confirm(t('Eliminare il report «{0}»?', current.name))) return;
    notify();
    try {
      const { name } = current;
      await request(path + '/' + current.id, { method: 'DELETE', body: { version: current.version } });
      current = null;
      await load('');
      showDefinition();
      onSaved();
      notify(t('Report «{0}» eliminato.', name));
    } catch (error) {
      notify(error.message, true);
    }
  }

  datasetSelect.addEventListener('change', () => renderDataset());
  $('#report-builder-columns').addEventListener('change', () => renderSortOptions());
  $('#report-builder-group').addEventListener('change', () => { toggleGranularity(); renderSortOptions(); });
  $('#report-builder-add-filter').addEventListener('click', () => {
    const row = filterRow();
    $('#report-builder-filters').append(row);
    row.querySelector('select').focus();
  });
  savedSelect.addEventListener('change', () => {
    renderSaved(savedSelect.value);
    showDefinition();
    if (current) run();
  });
  $('#report-builder-form').addEventListener('submit', event => {
    event.preventDefault();
    run();
  });
  $('#report-builder-search').addEventListener('input', () => renderSaved());
  $('#report-builder-favorite').addEventListener('click', () => current && favorites.toggle(current.id));
  $('#report-builder-print').addEventListener('click', printResult);
  $('#report-builder-save').addEventListener('click', save);
  $('#report-builder-duplicate').addEventListener('click', duplicate);
  $('#report-builder-delete').addEventListener('click', removeReport);
  $('#report-builder-csv').addEventListener('click', () => downloadCsv(false));
  $('#report-builder-spreadsheet').addEventListener('click', () => downloadCsv(true));
  const ready = load('').catch(error => notify(error.message, true));
  return {
    favoritesChanged,
    // Apre ed esegue un report salvato, dai preferiti.
    async open(id) {
      await ready;
      await load(id);
      if (!current) return;
      $('#report-builder').open = true;
      showDefinition();
      $('#report-builder').scrollIntoView({ block: 'start' });
      await run();
    },
  };
}
