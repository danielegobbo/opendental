import { locale, t, translateMarkup } from './i18n.mjs';

const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const integer = new Intl.NumberFormat(locale);
const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
const formatDate = value => day.format(new Date(value + 'T00:00:00Z'));

function formatCents(value) {
  const cents = BigInt(value);
  const amount = cents < 0n ? -cents : cents;
  const fraction = String(amount % 100n).padStart(2, '0');
  const formatted = euro.formatToParts(amount / 100n)
    .map(part => part.type === 'fraction' ? fraction : part.value).join('');
  return cents < 0n ? '-' + formatted : formatted;
}

const columns = [
  ['scheduled', t('Prenotati'), value => integer.format(value)],
  ['broken', t('Disdetti'), value => integer.format(value)],
  ['procedures', t('Prestazioni'), value => integer.format(value)],
  ['receivedCents', t('Incassato'), formatCents],
  ['billedCents', t('Addebitato'), formatCents],
  ['outstandingCents', t('Residuo addebiti'), formatCents],
];

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountReports({ request, container }) {
  container.classList.add('reports-panel');
  container.setAttribute('aria-labelledby', 'reports-title');
  container.innerHTML = translateMarkup(`
    <header class="schedule-head">
      <div>
        <h2 id="reports-title">Report operativi</h2>
        <p class="muted">Dati aggregati per giorno UTC.</p>
      </div>
      <a id="reports-download" class="reports-download" download hidden>Scarica CSV</a>
    </header>
    <div class="reports-workspace">
      <form id="reports-filter" class="reports-filter">
        <label for="reports-type">Report
          <select id="reports-type">
            <option value="daily">Riepilogo giornaliero</option>
            <option value="production">Produzione per prestazione</option>
            <option value="operatories">Poltrone e operatori</option>
            <option value="aging">Anzianità dei crediti</option>
            <option value="recalls">Richiami per mese</option>
            <option value="patients">Nuovi pazienti</option>
            <option value="claims">Pratiche assicurative</option>
          </select>
        </label>
        <label for="reports-from" id="reports-from-label">Dal
          <input id="reports-from" type="date" min="2000-01-01" max="2099-12-31" required>
        </label>
        <label for="reports-to"><span id="reports-to-text">Al</span>
          <input id="reports-to" type="date" min="2000-01-01" max="2099-12-31" required>
        </label>
        <button type="submit" class="primary">Aggiorna report</button>
      </form>
      <p class="feedback" id="reports-feedback" role="status" hidden></p>
      <div id="reports-content" hidden>
        <h3 id="reports-period" class="reports-heading"></h3>
        <dl id="reports-summary" class="reports-summary" aria-label="Totali del periodo"></dl>
        <p class="muted">Il residuo mostra la parte degli addebiti del periodo ancora priva di pagamenti imputati.</p>
        <section class="reports-breakdown" aria-labelledby="reports-days-title">
          <h3 id="reports-days-title" class="reports-heading">Dati giornalieri</h3>
          <p id="reports-empty" class="muted" hidden>Nessun dato nel periodo selezionato.</p>
          <figure id="reports-chart" class="reports-chart" hidden>
            <figcaption>
              <span class="reports-legend"><i class="swatch-billed"></i>Addebitato</span>
              <span class="reports-legend"><i class="swatch-received"></i>Incassato</span>
            </figcaption>
            <div class="reports-chart-plot"></div>
            <div class="reports-tooltip" role="status" hidden></div>
          </figure>
          <div id="reports-table-wrap" class="reports-table-wrap" role="region" aria-labelledby="reports-days-title" tabindex="0">
            <table aria-labelledby="reports-days-title">
              <thead><tr id="reports-columns"><th scope="col">Data UTC</th></tr></thead>
              <tbody id="reports-days"></tbody>
            </table>
          </div>
        </section>
      </div>
      <section id="reports-analytic" class="reports-breakdown" aria-labelledby="reports-analytic-title" hidden>
        <h3 id="reports-analytic-title" class="reports-heading"></h3>
        <p id="reports-analytic-note" class="muted"></p>
        <p id="reports-analytic-empty" class="muted" hidden>Nessun dato nel periodo selezionato.</p>
        <div class="reports-table-wrap" role="region" aria-labelledby="reports-analytic-title" tabindex="0">
          <table aria-labelledby="reports-analytic-title">
            <thead><tr id="reports-analytic-columns"></tr></thead>
            <tbody id="reports-analytic-rows"></tbody>
            <tfoot><tr id="reports-analytic-totals"></tr></tfoot>
          </table>
        </div>
      </section>
    </div>`);

  const $ = (selector) => container.querySelector(selector);
  const form = $('#reports-filter');
  const from = $('#reports-from');
  const to = $('#reports-to');
  const feedback = $('#reports-feedback');
  const download = $('#reports-download');
  const summary = $('#reports-summary');
  const rows = $('#reports-days');
  const content = $('#reports-content');
  const table = $('#reports-table-wrap');
  const empty = $('#reports-empty');
  const today = new Date().toISOString().slice(0, 10);
  const type = $('#reports-type');
  const fromLabel = $('#reports-from-label');
  const toText = $('#reports-to-text');
  const analytic = $('#reports-analytic');
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const notes = {
    production: 'Prestazioni registrate in cartella e addebiti in contabilità per codice. Gli addebiti senza codice sono raggruppati.',
    operatories: 'Appuntamenti per poltrona e operatore con data di inizio nel periodo. I minuti contano solo gli appuntamenti non disdetti.',
    aging: 'Saldo aperto per paziente alla data indicata, per anzianità dell’addebito. Il credito non imputato copre prima gli addebiti più vecchi. I pazienti sono indicati solo con l’inizio dell’identificativo.',
    recalls: 'Richiami con scadenza nel periodo, raggruppati per mese. Il completamento esclude i richiami annullati.',
    patients: 'Anagrafiche create per giorno UTC.',
    claims: 'Pratiche assicurative con data delle prestazioni nel periodo, per stato.',
  };
  const formatValue = (kind, value) => value === null || value === undefined ? '—'
    : kind === 'cents' ? formatCents(value) : kind === 'count' ? integer.format(value)
      : kind === 'percent' ? decimal.format(value) + '%' : t(String(value));
  let currentRange = { from: today.slice(0, 8) + '01', to: today };
  let generation = 0;
  from.value = currentRange.from;
  to.value = currentRange.to;

  const values = new Map();
  for (const [field, label] of columns) {
    const column = element('th', label);
    column.scope = 'col';
    $('#reports-columns').append(column);
    const metric = element('div');
    const value = element('dd');
    values.set(field, value);
    metric.append(element('dt', label), value);
    summary.append(metric);
  }

  function notify(message = '', error = false) {
    feedback.textContent = message;
    feedback.classList.toggle('error', error);
    feedback.hidden = !message;
  }

  function showReport(report) {
    $('#reports-period').textContent = t('Dal ') + formatDate(report.from) + t(' al ') + formatDate(report.to);
    for (const [field, , format] of columns) values.get(field).textContent = format(report.totals[field]);
    rows.replaceChildren(...report.days.map(entry => {
      const row = element('tr');
      const heading = element('th', formatDate(entry.date));
      heading.scope = 'row';
      row.append(heading, ...columns.map(([field, , format]) => element('td', format(entry[field]))));
      return row;
    }));
    table.hidden = report.days.length === 0;
    renderChart(report.days);
    empty.hidden = report.days.length > 0;
    currentRange = { from: report.from, to: report.to };
    download.href = '/api/reports.csv?' + new URLSearchParams({ ...currentRange, format: 'spreadsheet', include: 'outstanding' });
    download.hidden = false;
    content.hidden = false;
  }

  function showAnalytic(report, params) {
    const option = type.selectedOptions[0].textContent;
    $('#reports-analytic-title').textContent = option + ' · ' + (report.asOf
      ? t('al {0}', formatDate(report.asOf)) : t('Dal ') + formatDate(report.from) + t(' al ') + formatDate(report.to));
    $('#reports-analytic-note').textContent = t(notes[report.type]);
    $('#reports-analytic-columns').replaceChildren(...report.columns.map(column => {
      const cell = element('th', t(column.label));
      cell.scope = 'col';
      if (column.kind !== 'text') cell.className = 'numeric';
      return cell;
    }));
    $('#reports-analytic-rows').replaceChildren(...report.rows.map(entry => {
      const row = element('tr');
      row.append(...report.columns.map(column => {
        const cell = element('td', formatValue(column.kind, entry[column.key]));
        if (column.kind !== 'text') cell.className = 'numeric';
        return cell;
      }));
      return row;
    }));
    $('#reports-analytic-totals').replaceChildren(...report.columns.map((column, index) => {
      const cell = element(index === 0 ? 'th' : 'td', index === 0 ? t('Totale') : column.kind === 'text' ? '' : formatValue(column.kind, report.totals[column.key]));
      if (column.kind !== 'text') cell.className = 'numeric';
      return cell;
    }));
    $('#reports-analytic-empty').hidden = report.rows.length > 0;
    download.href = '/api/reports.csv?' + new URLSearchParams({ ...params, type: report.type, format: 'spreadsheet' });
    download.hidden = false;
    content.hidden = true;
    analytic.hidden = false;
  }

  async function loadAnalytic(range) {
    const token = ++generation;
    const params = type.value === 'aging' ? { asOf: range.to } : range;
    notify(t('Caricamento del report…'));
    try {
      const report = await request('/api/reports?' + new URLSearchParams({ ...params, type: type.value }));
      if (token !== generation) return;
      currentRange = range;
      showAnalytic(report, params);
      notify(t('Report aggiornato.'));
    } catch (error) {
      if (token === generation) notify(error.message, true);
    }
  }

  // Barre affiancate per giorno: addebitato e incassato. La tabella sotto resta la vista accessibile dei valori.
  function renderChart(days) {
    const figure = $('#reports-chart');
    const plot = figure.querySelector('.reports-chart-plot');
    const tip = figure.querySelector('.reports-tooltip');
    const values = days.map(entry => [Number(entry.billedCents), Number(entry.receivedCents)]);
    const max = Math.max(0, ...values.flat());
    figure.hidden = days.length === 0 || max === 0;
    if (figure.hidden) return;
    const width = 720;
    const height = 180;
    const top = 8;
    const left = 56;
    const bottom = 22;
    const band = (width - left) / days.length;
    const bar = Math.max(1, Math.min(18, (band - 2) / 2 - 1));
    const y = cents => top + (height - top - bottom) * (1 - cents / max);
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', t('Addebitato e incassato per giorno'));
    const add = (name, attributes) => {
      const node = document.createElementNS(ns, name);
      for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
      svg.append(node);
      return node;
    };
    for (const fraction of [0, 0.5, 1]) {
      const level = y(max * fraction);
      add('line', { x1: left, x2: width, y1: level, y2: level, class: 'reports-grid' });
      add('text', { x: left - 6, y: level + 4, 'text-anchor': 'end', class: 'reports-axis' }).textContent = formatCents(Math.round(max * fraction));
    }
    const base = y(0);
    const barPath = (x, cents) => {
      const h = base - y(cents);
      if (h <= 0) return '';
      const r = Math.min(4, bar / 2, h);
      return `M${x},${base}V${base - h + r}Q${x},${base - h} ${x + r},${base - h}H${x + bar - r}Q${x + bar},${base - h} ${x + bar},${base - h + r}V${base}Z`;
    };
    days.forEach((entry, index) => {
      const start = left + index * band + (band - (bar * 2 + 2)) / 2;
      const [billed, received] = values[index];
      add('path', { d: barPath(start, billed), fill: '#257de0' });
      add('path', { d: barPath(start + bar + 2, received), fill: '#f47230' });
      const hit = add('rect', { x: left + index * band, y: top, width: band, height: height - top - bottom, fill: 'transparent' });
      const show = () => {
        tip.textContent = formatDate(entry.date) + ' · ' + t('Addebitato') + ' ' + formatCents(entry.billedCents) + ' · ' + t('Incassato') + ' ' + formatCents(entry.receivedCents);
        tip.hidden = false;
      };
      hit.addEventListener('mouseenter', show);
      hit.addEventListener('mouseleave', () => { tip.hidden = true; });
    });
    const labelEvery = Math.ceil(days.length / 8);
    days.forEach((entry, index) => {
      if (index % labelEvery) return;
      add('text', { x: left + index * band + band / 2, y: height - 6, 'text-anchor': 'middle', class: 'reports-axis' }).textContent =
        day.format(new Date(entry.date + 'T00:00:00Z')).replace(/\s?\d{4}$/, '');
    });
    plot.replaceChildren(svg);
  }

  async function load(range) {
    if (type.value !== 'daily') return loadAnalytic(range);
    analytic.hidden = true;
    const token = ++generation;
    const duration = (Date.parse(range.to + 'T00:00:00Z') - Date.parse(range.from + 'T00:00:00Z')) / 86_400_000 + 1;
    if (!Number.isInteger(duration) || duration < 1 || duration > 366) {
      content.removeAttribute('aria-busy');
      notify(t('Scegli un intervallo valido da 1 a 366 giorni.'), true);
      return;
    }
    content.setAttribute('aria-busy', 'true');
    notify(t('Caricamento del report…'));
    try {
      const report = await request('/api/reports?' + new URLSearchParams({ ...range, include: 'outstanding' }));
      if (token !== generation) return;
      showReport(report);
      notify(t('Report aggiornato.'));
    } catch (error) {
      if (token === generation) notify(error.message, true);
    } finally {
      if (token === generation) content.removeAttribute('aria-busy');
    }
  }

  type.addEventListener('change', () => {
    const aging = type.value === 'aging';
    fromLabel.hidden = aging;
    from.required = !aging;
    toText.textContent = t(aging ? 'Alla data' : 'Al');
    download.hidden = true;
    load({ from: from.value, to: to.value });
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    load({ from: from.value, to: to.value });
  });

  return { select: () => load(currentRange) };
}
