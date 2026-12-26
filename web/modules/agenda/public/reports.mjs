import { axisMargin, moneyFormat } from './currency.mjs';
import { locale, t, translateMarkup, translateValue } from './i18n.mjs';
import { mountCompensationApprovals } from './compensation-approvals.mjs';
import { mountReportBuilder } from './report-builder.mjs';
import { createReportListActions } from './report-list-actions.mjs';
import { compactCharts, mountReportCharts } from './report-charts.mjs';
import { openReportPreview } from './report-print.mjs';
import { renderReportClaims } from './report-claims.mjs';
import { addDays, today as studioToday } from './studio-zone.mjs';

const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const integer = new Intl.NumberFormat(locale);
const money = moneyFormat(locale);
const formatDate = value => day.format(new Date(value + 'T00:00:00Z'));
const month = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayMs = 86_400_000;
// Report di produzione e incassi: si filtrano per uno o più operatori. Quelli dei compensi e della produzione non hanno incassi non imputati.
const providerReports = ['income-daily', 'income-monthly', 'income-annual', 'providers', 'net-production', 'payroll', 'payroll-detail'];
const lineReports = ['income-daily', 'net-production', 'payroll-detail'];

export const periodLabels = {
  'month-to-date': 'Dal primo del mese a oggi', today: 'Oggi', yesterday: 'Ieri', week: 'Settimana in corso', 'last-week': 'Settimana scorsa',
  month: 'Mese in corso', 'last-month': 'Mese scorso', year: 'Anno in corso', 'last-year': 'Anno scorso',
};

/** Giorni del periodo rapido rispetto a oggi: settimana da lunedì, mese e anno interi. */
export function periodRange(period, today) {
  const [year, month] = today.split('-').map(Number);
  const monday = addDays(today, -((new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7));
  const wholeMonth = offset => {
    const day = (next, date) => new Date(Date.UTC(year, month - 1 + offset + next, date)).toISOString().slice(0, 10);
    return { from: day(0, 1), to: day(1, 0) };
  };
  switch (period) {
    case 'today': return { from: today, to: today };
    case 'yesterday': return { from: addDays(today, -1), to: addDays(today, -1) };
    case 'week': return { from: monday, to: addDays(monday, 6) };
    case 'last-week': return { from: addDays(monday, -7), to: addDays(monday, -1) };
    case 'month': return wholeMonth(0);
    case 'last-month': return wholeMonth(-1);
    case 'year': return { from: year + '-01-01', to: year + '-12-31' };
    case 'last-year': return { from: year - 1 + '-01-01', to: year - 1 + '-12-31' };
    default: return { from: today.slice(0, 8) + '01', to: today };
  }
}

export function precedingPeriod({ from, to }) {
  const start = Date.parse(from + 'T00:00:00Z');
  const end = Date.parse(to + 'T00:00:00Z');
  const length = end - start + dayMs;
  if (!Number.isSafeInteger(length) || length < dayMs || length > 366 * dayMs || start - length < Date.UTC(2000, 0, 1)) return null;
  const date = value => new Date(value).toISOString().slice(0, 10);
  return { from: date(start - length), to: date(start - dayMs) };
}

function formatCents(value) {
  const cents = BigInt(value);
  const amount = cents < 0n ? -cents : cents;
  const fraction = String(amount % 100n).padStart(2, '0');
  const formatted = money.formatToParts(amount / 100n)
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

export function comparisonRows(report, previous) {
  return columns.map(([field, label, format]) => {
    const current = BigInt(report.totals[field]);
    const prior = BigInt(previous.totals[field]);
    const delta = current - prior;
    return { field, label, current, prior, delta, format };
  });
}

export function comparisonCsv(report, previous) {
  const spreadsheetAmount = (value, currency) => currency
    ? (value / 100n).toString().replace(/^0$/, value < 0n ? '-0' : '0') + ',' + String((value < 0n ? -value : value) % 100n).padStart(2, '0')
    : value.toString();
  const rows = [
    [t('Indicatore'), t('Periodo corrente'), t('Periodo precedente'), t('Differenza'), t('Dal'), t('Al'), t('Dal (precedente)'), t('Al (precedente)')],
    ...comparisonRows(report, previous).map(({ field, label, current, prior, delta }) => [
      label, ...[current, prior, delta].map(value => spreadsheetAmount(value, field.endsWith('Cents'))),
      report.from, report.to, previous.from, previous.to,
    ]),
  ];
  return '\uFEFF' + rows.map(row => row.map(value =>
    /[;"\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value).join(';')).join('\r\n') + '\r\n';
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function mountReports({ request, container, userName = '', onClaim, onClaimsCreated, onPatient }) {
  container.classList.add('reports-panel');
  container.setAttribute('aria-labelledby', 'reports-title');
  container.innerHTML = translateMarkup(`
    <header class="schedule-head">
      <div>
        <h2 id="reports-title">Report operativi</h2>
        <p class="muted">Dati aggregati per giorno nel fuso dello studio.</p>
      </div>
      <div class="reports-head-actions">
        <button type="button" id="reports-print" hidden>Stampa</button>
        <a id="reports-download" class="reports-download" download hidden>Scarica CSV</a>
      </div>
    </header>
    <div class="reports-workspace">
      <nav id="reports-favorites" class="reports-favorites" aria-label="Report preferiti" hidden><span class="muted">Preferiti</span></nav>
      <p id="reports-scope" class="muted" hidden></p>
      <form id="reports-filter" class="reports-filter">
        <label for="reports-type">Report
          <select id="reports-type">
          </select>
        </label>
        <button type="button" id="reports-favorite" aria-pressed="false">Aggiungi ai preferiti</button>
        <label id="reports-period-label" for="reports-range">Periodo
          <select id="reports-range"></select>
        </label>
        <label for="reports-from" id="reports-from-label">Dal
          <input id="reports-from" type="date" min="2000-01-01" max="2099-12-31" required>
        </label>
        <label for="reports-to"><span id="reports-to-text">Al</span>
          <input id="reports-to" type="date" min="2000-01-01" max="2099-12-31" required>
        </label>
        <label id="reports-procedure-label" for="reports-procedure" hidden>Codice o descrizione prestazione
          <input id="reports-procedure" type="search" maxlength="100">
        </label>
        <label id="reports-provider-label" for="reports-provider" hidden>Operatore
          <select id="reports-provider">
            <option value="">Tutti gli operatori</option>
            <option value="unassigned">Senza operatore assegnato</option>
          </select>
        </label>
        <label id="reports-compare-label" class="reports-check"><input id="reports-compare" type="checkbox"> Confronta con il periodo precedente</label>
        <fieldset id="reports-claims" hidden>
          <legend>Filtri delle pratiche in sospeso</legend>
          <label>Stato della pratica <select id="reports-claims-status">
            <option value="sent">Inviate in attesa di esito</option><option value="denied">Respinte da ripresentare</option>
            <option value="draft">Bozze da inviare</option><option value="all">Tutte le pratiche in sospeso</option>
          </select></label>
          <label>Compagnia <select id="reports-claims-insurer"><option value="">Tutte le compagnie</option></select></label>
          <label>Operatore della pratica <select id="reports-claims-provider"><option value="">Tutti gli operatori</option>
            <option value="unassigned">Senza operatore assegnato</option></select></label>
        </fieldset>
        <fieldset id="reports-providers" class="reports-choices" hidden>
          <legend>Operatori (nessuna spunta: tutti)</legend>
          <div data-choices></div>
        </fieldset>
        <div id="reports-list-filters" class="reports-list-filters" hidden></div>
        <fieldset id="reports-custom" hidden>
          <legend>Impostazioni del report personalizzato</legend>
          <label>Raggruppa per <select id="reports-group">
            <option value="day">Giorno</option><option value="week">Settimana</option><option value="month">Mese</option>
          </select></label>
          <label class="reports-check"><input type="checkbox" name="metric" value="scheduled" checked> In programma</label>
          <label class="reports-check"><input type="checkbox" name="metric" value="broken"> Disdetti</label>
          <label class="reports-check"><input type="checkbox" name="metric" value="procedures"> Prestazioni registrate</label>
          <label class="reports-check"><input type="checkbox" name="metric" value="billedCents" checked> Addebitato</label>
          <label class="reports-check"><input type="checkbox" name="metric" value="receivedCents" checked> Incassato</label>
          <label class="reports-check"><input type="checkbox" name="metric" value="outstandingCents"> Residuo</label>
        </fieldset>
        <button type="submit" class="primary">Aggiorna report</button>
      </form>
      <p class="feedback" id="reports-feedback" role="status" hidden></p>
      <div id="reports-content" hidden>
        <h3 id="reports-period" class="reports-heading"></h3>
        <dl id="reports-summary" class="reports-summary" aria-label="Totali del periodo"></dl>
        <p class="muted">Il residuo mostra la parte degli addebiti del periodo ancora priva di pagamenti imputati.</p>
        <section id="reports-comparison" class="reports-breakdown reports-comparison" aria-labelledby="reports-comparison-title" hidden>
          <div class="reports-comparison-heading">
            <h3 id="reports-comparison-title" class="reports-heading">Confronto dei periodi</h3>
            <button type="button" id="reports-compare-download">Scarica confronto CSV</button>
          </div>
          <p id="reports-comparison-period" class="muted"></p>
          <div class="reports-table-wrap" role="region" aria-labelledby="reports-comparison-title" tabindex="0">
            <table aria-labelledby="reports-comparison-title">
              <thead><tr><th scope="col">Indicatore</th><th scope="col">Periodo corrente</th><th scope="col">Periodo precedente</th><th scope="col">Differenza</th></tr></thead>
              <tbody id="reports-comparison-rows"></tbody>
            </table>
          </div>
        </section>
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
              <thead><tr id="reports-columns"><th scope="col">Data</th></tr></thead>
              <tbody id="reports-days"></tbody>
            </table>
          </div>
        </section>
      </div>
      <section id="reports-analytic" class="reports-breakdown" aria-labelledby="reports-analytic-title" hidden>
        <h3 id="reports-analytic-title" class="reports-heading"></h3>
        <p id="reports-analytic-note" class="muted"></p>
        <p id="reports-analytic-empty" class="muted" hidden>Nessun dato nel periodo selezionato.</p>
        <figure id="reports-analytic-chart" class="reports-bars" hidden>
          <figcaption class="muted"></figcaption>
          <div class="reports-bars-list" role="img"></div>
        </figure>
        <div class="reports-table-wrap" role="region" aria-labelledby="reports-analytic-title" tabindex="0">
          <table aria-labelledby="reports-analytic-title">
            <thead><tr id="reports-analytic-columns"></tr></thead>
            <tbody id="reports-analytic-rows"></tbody>
            <tfoot><tr id="reports-analytic-totals"></tr></tfoot>
          </table>
        </div>
      </section>
    </div>
    <div id="reports-builder"></div>
    <div id="reports-charts"></div>`);

  const $ = (selector) => container.querySelector(selector);
  let options = { reports: [], favorites: [], defaults: { report: null, period: 'month-to-date', orientation: 'portrait' }, studio: '', scope: { all: true } };
  // Ultimo report mostrato, pronto per l'anteprima di stampa.
  let printable = null;
  const preview = model => openReportPreview({ studio: options.studio, userName, ...model }, {
    // Una tabella con molte colonne non sta su un foglio verticale.
    orientation: model.sections.some(section => section.columns.length > 8) ? 'landscape' : options.defaults.orientation });
  const builder = mountReportBuilder({ request, container: $('#reports-builder'), onPrint: preview, onPatient,
    favorites: { has: id => options.favorites.some(item => item.id === id), toggle: toggleFavorite }, onSaved: () => loadOptions().catch(() => {}) });
  mountReportCharts({ request, container: $('#reports-charts'), studio: () => options.studio, userName,
    scope: () => options.scope, orientation: () => options.defaults.orientation });
  const form = $('#reports-filter');
  const from = $('#reports-from');
  const to = $('#reports-to');
  const feedback = $('#reports-feedback');
  const download = $('#reports-download');
  const printButton = $('#reports-print');
  const summary = $('#reports-summary');
  const rows = $('#reports-days');
  const content = $('#reports-content');
  const table = $('#reports-table-wrap');
  const empty = $('#reports-empty');
  const today = studioToday();
  const type = $('#reports-type');
  const fromLabel = $('#reports-from-label');
  const toText = $('#reports-to-text');
  const analytic = $('#reports-analytic');
  const listActions = createReportListActions({ request, section: analytic });
  const approvals = mountCompensationApprovals({ request, container: analytic, mayApprove: () => options.scope.all, onChange: () => loadAnalytic(currentRange) });
  const providerFilter = $('#reports-provider');
  const compare = $('#reports-compare');
  const comparison = $('#reports-comparison');
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const notes = {
    production: 'Prestazioni registrate in cartella e addebiti in contabilità per codice. Gli addebiti senza codice sono raggruppati.',
    operatories: 'Appuntamenti per poltrona e operatore con data di inizio nel periodo. I minuti contano solo gli appuntamenti non disdetti.',
    aging: 'Saldo aperto per paziente alla data indicata, per anzianità dell’addebito. Il credito non imputato copre prima gli addebiti più vecchi.',
    recalls: 'Richiami con scadenza nel periodo, raggruppati per mese. Il completamento esclude i richiami annullati.',
    patients: 'Anagrafiche create per giorno nel fuso dello studio.',
    claims: 'Pratiche assicurative con data delle prestazioni nel periodo, per stato.',
    treatment: 'Piani di cura per mese di proposta: accettati, rifiutati e in attesa, con valori e percentuale di accettazione sui piani decisi.',
    payments: 'Incassi del periodo per metodo di pagamento; i rimborsi riducono il netto, le rettifiche sono escluse. Uno storno conta nella propria data, con il metodo del movimento originale.',
    'income-daily': 'Una riga per movimento. Un pagamento imputato ad addebiti di più operatori ha una riga per ciascuno; i rimborsi riducono gli incassi. Uno storno ha una riga propria, con segno opposto, nella sua data. I trasferimenti nel nucleo sono esclusi.',
    'income-monthly': 'Totale previsto: produzione netta più le voci da eseguire dei piani collegati alle visite aperte. L’obiettivo viene dall’obiettivo orario degli operatori per le ore di turno.',
    'income-annual': 'Totale previsto: produzione netta più le voci da eseguire dei piani collegati alle visite aperte. Contano solo i giorni del periodo scelto.',
    providers: 'Produzione: addebiti del periodo attribuiti all’operatore del movimento, altrimenti della visita o della prestazione. Incassato: pagamenti del periodo imputati a quegli addebiti, al netto dei rimborsi; la parte non imputata è indicata a parte.',
    'net-production': 'Una riga per addebito con le rettifiche del periodo riferite a lui. Gli storni e le rettifiche senza addebito o su addebiti di altri periodi hanno una riga propria.',
    payroll: 'Base di calcolo e compenso per operatore e giorno, con la percentuale in vigore quel giorno. I giorni di un conteggio approvato mostrano gli importi approvati; le differenze successive sono nella riga Conguaglio. È un prospetto interno, non un documento fiscale.',
    'payroll-detail': 'Base di calcolo e compenso per operatore, giorno e paziente, con la percentuale in vigore quel giorno. I giorni di un conteggio approvato mostrano gli importi approvati; le differenze successive sono nella riga Conguaglio. È un prospetto interno, non un documento fiscale.',
    'outstanding-claims': 'Pratiche non ancora pagate né chiuse, per anzianità dall’invio (le bozze dalla creazione) alla data di oggi. Le fasce sommano l’importo atteso dalla compagnia. Apri la pratica dalla riga per registrare esito o sollecito.',
    'unclaimed-procedures': 'Addebiti del periodo di pazienti con una copertura primaria valida in quella data e nessuna pratica. Scegli gli addebiti per creare le bozze, oppure apri il paziente dalla riga.',
    custom: 'I totali includono solo i giorni selezionati, anche quando il report raggruppa per settimana o mese.',
  };
  const reportQuery = (params, type, format) => {
    const { metrics, providers, list, ...filters } = params;
    const query = new URLSearchParams({ ...filters, type, ...(format && { format }) });
    for (const metric of metrics ?? []) query.append('metric', metric);
    for (const [key, values] of list ?? []) for (const value of values) query.append('f.' + key, value);
    for (const provider of providers ?? []) query.append('provider', provider);
    return query;
  };
  const formatValue = (kind, value) => value === null || value === undefined || value === '' ? '—'
    : kind === 'date' ? formatDate(value) : kind === 'month' ? month.format(new Date(value + '-01T00:00:00Z')) : kind === 'cents' ? formatCents(value) : kind === 'count' ? integer.format(value)
      : kind === 'percent' ? decimal.format(value) + '%' : translateValue(value);
  let currentRange = periodRange('month-to-date', today);
  let comparedReports;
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
    printable = () => dailySheet(report);
    printButton.hidden = false;
    empty.hidden = report.days.length > 0;
    currentRange = { from: report.from, to: report.to };
    download.href = '/api/reports.csv?' + new URLSearchParams({ ...currentRange, format: 'spreadsheet', include: 'outstanding' });
    download.hidden = false;
    content.hidden = false;
  }

  const typeName = () => type.selectedOptions[0]?.textContent ?? '';
  const periodText = ({ asOf, from, to }) => asOf ? t('Alla data {0}', formatDate(asOf)) : from ? t('Dal ') + formatDate(from) + t(' al ') + formatDate(to) : '';
  function dailySheet(report) {
    const line = metrics => columns.map(([field, , format]) => format(metrics[field]));
    const sections = [{ columns: [{ label: t('Data') }, ...columns.map(([, label]) => ({ label, numeric: true }))],
      rows: report.days.map(entry => [formatDate(entry.date), ...line(entry)]), totals: [t('Totale'), ...line(report.totals)] }];
    if (comparedReports) {
      const [current, previous] = comparedReports;
      sections.push({ title: t('Confronto dei periodi') + ' · ' + $('#reports-comparison-period').textContent,
        columns: ['Indicatore', 'Periodo corrente', 'Periodo precedente', 'Differenza'].map((label, index) => ({ label: t(label), numeric: index > 0 })),
        rows: comparisonRows(current, previous).map(({ label, current: now, prior, delta, format }) => [label, format(now), format(prior), (delta > 0n ? '+' : '') + format(delta)]) });
    }
    return { title: typeName(), period: periodText(report), sections };
  }
  // Filtri attivi in parole, come compaiono nella pagina.
  function activeFilters(params) {
    const chosen = select => select.selectedOptions[0]?.textContent ?? '';
    if (params.list) return listFilters.fields.map(field => [field.label, field.text()]).filter(([, text]) => text).map(([label, text]) => label + ': ' + text)
      .concat(!options.scope.all && options.scope.provider ? t('Operatore: {0}', options.scope.provider) : []);
    return [params.procedure && t('Prestazione: {0}', params.procedure),
      type.value === 'outstanding-claims' && t('Stato: {0}', chosen($('#reports-claims-status'))),
      params.insurer && t('Compagnia: {0}', params.insurer),
      params.provider && t('Operatore: {0}', chosen(type.value === 'outstanding-claims' ? $('#reports-claims-provider') : providerFilter)),
      params.providers?.length && t('Operatori: {0}', [...$('#reports-providers').querySelectorAll('input:checked')].map(input => input.parentElement.textContent.trim()).join(', ')),
      !options.scope.all && options.scope.provider && t('Operatore: {0}', options.scope.provider)].filter(Boolean);
  }

  function showComparison(report, previous) {
    $('#reports-comparison-period').textContent = t('Periodo precedente dal {0} al {1}', formatDate(previous.from), formatDate(previous.to));
    $('#reports-comparison-rows').replaceChildren(...comparisonRows(report, previous).map(({ label, current, prior, delta, format }) => {
      const row = element('tr');
      const heading = element('th', label);
      heading.scope = 'row';
      row.append(heading, element('td', format(current)), element('td', format(prior)),
        element('td', (delta > 0n ? '+' : '') + format(delta)));
      return row;
    }));
    comparedReports = [report, previous];
    comparison.hidden = false;
  }

  // Barre orizzontali sulla misura principale (importi, altrimenti conteggi), nell'ordine naturale delle righe.
  function renderBars(report) {
    const figure = $('#reports-analytic-chart');
    const label = report.columns.find(column => column.kind === 'text') ?? report.columns[0];
    const measure = report.columns.find(column => column.kind === 'cents') ?? report.columns.find(column => column.kind === 'count');
    const rows = report.rows.slice(0, 31);
    const max = Math.max(0, ...rows.map(row => Number(row[measure?.key]) || 0));
    figure.hidden = report.list && !report.bars || lineReports.includes(report.type) || report.type === 'payroll' || !label || !measure || max <= 0 || rows.length < 2;
    if (figure.hidden) return;
    figure.querySelector('figcaption').textContent = t(measure.label) + (report.rows.length > rows.length ? ' · ' + t('prime {0} righe', rows.length) : '');
    const list = figure.querySelector('.reports-bars-list');
    list.setAttribute('aria-label', t('Grafico a barre: {0}', t(measure.label)));
    list.replaceChildren(...rows.map(row => {
      const value = Number(row[measure.key]) || 0;
      const line = element('div', undefined, 'reports-bar-row');
      const bar = element('span', undefined, 'reports-bar');
      bar.style.width = (Math.max(0, value) / max * 100).toFixed(2) + '%';
      line.title = formatValue(label.kind, row[label.key]) + ': ' + formatValue(measure.kind, value);
      line.append(element('span', formatValue(label.kind, row[label.key]), 'reports-bar-label'),
        Object.assign(element('span', undefined, 'reports-bar-track'), { ariaHidden: 'true' }),
        element('span', formatValue(measure.kind, value), 'reports-bar-value'));
      line.children[1].append(bar);
      return line;
    }));
  }

  function showAnalytic(report, params) {
    const option = type.selectedOptions[0].textContent;
    $('#reports-analytic-title').textContent = option + ' · ' + (report.asOf
      ? t('al {0}', formatDate(report.asOf)) : t('Dal ') + formatDate(report.from) + t(' al ') + formatDate(report.to));
    let note = notes[report.type];
    if (report.type === 'production' && params.provider) {
      note = params.provider === 'untracked'
        ? 'Quantità registrate in cartella al di fuori del completamento di una visita.'
        : 'Quantità delle prestazioni collegate a visite concluse. Addebiti e incassi sono consultabili nei report complessivi.';
    }
    note = report.list ? report.notes.map(text => t(text)).join(' ') : t(note);
    if (report.list) {
      note += ' ' + t('Righe: {0}', integer.format(report.count));
      if (report.truncated) note += ' ' + t('Sono mostrate le prime {0} righe; il CSV e i totali comprendono tutte le righe.', integer.format(report.rows.length));
    }
    if (report.type === 'aging' && !report.rows.some(row => row.patientId)) note += ' ' + t('I pazienti sono indicati solo con l’inizio dell’identificativo.');
    const claimsReport = ['outstanding-claims', 'unclaimed-procedures'].includes(report.type) || report.open === 'claim';
    const claimRow = report.type === 'outstanding-claims' || report.open === 'claim';
    const claimOf = entry => report.open === 'claim' ? entry.claimId ?? null : report.type === 'outstanding-claims' ? entry.id : null;
    const opener = claimsReport ? onClaim : report.rows.some(row => row.patientId) ? onPatient : undefined;
    if (report.type === 'unclaimed-procedures') {
      note += ' ' + t('Prestazioni: {0}', report.rows.length);
      if (report.truncated) note += ' ' + t('Sono mostrate le prime {0} righe; il CSV e i totali comprendono tutte le righe.', report.rows.length);
    }
    if (report.type === 'outstanding-claims') {
      note += ' ' + t('Pratiche: {0}', report.claims ?? report.rows.length) + ' · ' + report.columns.filter(column => column.key.startsWith('days'))
        .map(column => t(column.label) + ': ' + integer.format(report.counts[column.key])).join(' · ');
      if (report.truncated) note += ' ' + t('Sono mostrate le prime {0} righe; il CSV e i totali comprendono tutte le righe.', report.rows.length);
    }
    if (providerReports.includes(report.type) && report.truncated) note += ' ' + t('Sono mostrate le prime {0} righe; il CSV e i totali comprendono tutte le righe.', report.rows.length);
    if (report.compensation) {
      note += ' ' + (report.compensation.length ? t('Compensi: {0}', report.compensation.map(row => row.provider + ' ' + formatCents(row.compensationCents)).join(' · '))
        : t('Nessuna percentuale impostata per gli operatori del periodo.'));
    }
    const numeric = kind => ['cents', 'count', 'percent'].includes(kind);
    $('#reports-analytic-columns').replaceChildren(...report.columns.map(column => {
      const cell = element('th', t(column.label));
      cell.scope = 'col';
      if (numeric(column.kind)) cell.className = 'numeric';
      return cell;
    }), ...(opener ? [Object.assign(element('th', t('Azioni')), { scope: 'col' })] : []));
    $('#reports-analytic-rows').replaceChildren(...report.rows.map(entry => {
      const row = element('tr');
      row.append(...report.columns.map(column => {
        const cell = element('td', formatValue(column.kind, column.kind === 'enum' ? t(entry[column.key]) : entry[column.key]));
        if (numeric(column.kind)) cell.className = 'numeric';
        return cell;
      }));
      if (opener) {
        const open = element('button', t(claimRow && claimOf(entry) ? 'Apri pratica' : 'Apri paziente'));
        open.type = 'button';
        open.setAttribute('aria-label', t(claimRow && claimOf(entry) ? 'Apri la pratica di {0}' : claimsReport ? 'Apri le assicurazioni di {0}' : (report.open ?? 'account') === 'account' ? 'Apri il conto di {0}' : 'Apri la scheda di {0}', entry.patient));
        open.addEventListener('click', () => claimsReport ? onClaim(entry.patientId, claimOf(entry))
          : onPatient(entry.patientId, report.open ?? 'account'));
        const actions = row.insertCell();
        if (entry.patientId) actions.append(open);
      }
      return row;
    }));
    $('#reports-analytic-totals').replaceChildren(...report.columns.map((column, index) => {
      const label = index === 0 && !numeric(column.kind);
      const cell = element(label ? 'th' : 'td', label ? t('Totale') : !numeric(column.kind) ? '' : formatValue(column.kind, report.totals[column.key]));
      if (numeric(column.kind)) cell.className = 'numeric';
      return cell;
    }), ...(opener ? [element('td')] : []));
    listActions.update(report);
    $('#reports-analytic-note').textContent = note;
    renderReportClaims(report, { table: $('#reports-analytic-rows').closest('table'), request,
      refresh: () => loadAnalytic(currentRange), notify, onCreated: onClaimsCreated, isCurrent: () => type.value === report.type });
    renderBars(report);
    approvals.show(report.compensation ? { from: report.from, to: report.to } : null);
    printable = () => ({ title: option, period: periodText(report), filters: activeFilters(params), notes: [note],
      sections: [{ columns: report.columns.map(column => ({ label: t(column.label), numeric: numeric(column.kind) })),
        rows: report.rows.map(entry => report.columns.map(column => formatValue(column.kind, column.kind === 'enum' ? t(entry[column.key]) : entry[column.key]))),
        totals: report.columns.map((column, index) => numeric(column.kind) ? formatValue(column.kind, report.totals[column.key]) : index ? '' : t('Totale')) }] });
    printButton.hidden = false;
    const emptyResult = $('#reports-analytic-empty');
    const emptyMessage = report.type === 'production' && (params.procedure || params.provider) ? 'Nessuna prestazione corrisponde al filtro.'
      : params.provider ? 'Nessun appuntamento corrisponde al filtro.' : 'Nessun dato nel periodo selezionato.';
    emptyResult.textContent = t(emptyMessage);
    emptyResult.hidden = report.rows.length > 0;
    download.href = '/api/reports.csv?' + reportQuery(params, report.type, 'spreadsheet');
    download.hidden = false;
    content.hidden = true;
    analytic.hidden = false;
  }

  // Elenchi: filtri dichiarati dal server, uno per tipo di campo.
  const listOption = () => options.reports.find(({ id }) => id === type.value)?.list;
  let listFilters = { type: null, fields: [] };
  function listValues() {
    if (listFilters.type !== type.value) return [];
    return listFilters.fields.map(({ key, kind, read }) => {
      const value = read();
      return [key, kind === 'checks' ? value.length ? value : [''] : [value]];
    });
  }
  function renderListFilters(report) {
    const box = $('#reports-list-filters');
    const focused = box.contains(document.activeElement) ? document.activeElement.dataset.filter : null;
    const name = option => option.literal ? option.label : t(option.label);
    const fields = report.filters.map(({ key, label, kind, options: choices = [], value }) => {
      if (kind === 'checks') {
        const node = element('fieldset', undefined, 'reports-choices');
        const group = element('div');
        group.dataset.choices = '';
        group.append(...choices.map(option => {
          const line = element('label', undefined, 'reports-check');
          const input = Object.assign(element('input'), { type: 'checkbox', value: option.value, checked: value.includes(option.value) });
          input.dataset.filter = key + '|' + option.value;
          line.append(input, ' ' + name(option));
          return line;
        }));
        node.append(element('legend', t(label)), group);
        return { key, kind, node, read: () => [...group.querySelectorAll('input:checked')].map(input => input.value),
          text: () => [...group.querySelectorAll('input:checked')].map(input => input.parentElement.textContent.trim()).join(', '), label: t(label).replace(/ \(.*\)$/, '') };
      }
      const node = element('label', undefined, kind === 'check' ? 'reports-check' : undefined);
      const input = element(kind === 'select' ? 'select' : 'input');
      input.dataset.filter = key;
      if (kind === 'select') {
        input.append(...choices.map(option => new Option(name(option), option.value)));
        input.value = value;
        // Una scelta da elenco si applica subito, come negli altri report.
        input.addEventListener('change', () => load({ from: from.value, to: to.value }));
      } else if (kind === 'check') Object.assign(input, { type: 'checkbox', checked: value });
      else Object.assign(input, kind === 'number' ? { type: 'number', min: 0, max: 9_999_999_999, value } : { type: 'search', maxLength: 100, value });
      node.append(...(kind === 'check' ? [input, ' ' + t(label)] : [t(label) + ' ', input]));
      return { key, kind, node, label: t(label), read: () => kind === 'check' ? input.checked ? '1' : '0' : input.value.trim(),
        text: () => kind === 'select' ? input.value && input.selectedOptions[0].textContent : kind === 'check' ? input.checked && t('sì') : input.value.trim() };
    });
    listFilters = { type: report.type, fields };
    box.replaceChildren(...fields.map(field => field.node));
    box.hidden = !fields.length;
    if (focused) [...box.querySelectorAll('[data-filter]')].find(node => node.dataset.filter === focused)?.focus();
  }

  function renderProviderChoices(report, chosen) {
    const income = report.type.startsWith('income') || report.type === 'providers';
    const choices = [...report.providers.map(({ id, name }) => [id, name]), ...(report.type.startsWith('payroll') ? [] : [['unassigned', t('Senza operatore')]]),
      ...(income ? [['unallocated', t('Incassi non imputati')]] : [])];
    const list = $('#reports-providers [data-choices]');
    const focused = list.contains(document.activeElement) ? document.activeElement.value : null;
    list.replaceChildren(...choices.map(([value, name]) => {
      const label = element('label', undefined, 'reports-check');
      const input = Object.assign(element('input'), { type: 'checkbox', value, checked: chosen.includes(value) });
      label.append(input, ' ' + name);
      return label;
    }));
    if (focused) list.querySelector(`input[value="${focused}"]`)?.focus();
  }

  async function loadAnalytic(range) {
    const token = ++generation;
    const params = listOption() ? { ...(listOption() === 'range' ? range : listOption() === 'asOf' ? { asOf: range.to } : {}), list: listValues() } : type.value === 'aging' ? { asOf: range.to } : { ...range };
    if (type.value === 'production') {
      const procedure = $('#reports-procedure').value.trim();
      if (procedure) params.procedure = procedure;
    }
    if (type.value === 'operatories' || type.value === 'production') {
      if (providerFilter.value) params.provider = providerFilter.value;
      params.include = 'providers';
    }
    if (providerReports.includes(type.value)) {
      params.include = 'providers';
      if (options.scope.all) params.providers = [...$('#reports-providers').querySelectorAll('input:checked')].map(input => input.value);
    }
    if (type.value === 'outstanding-claims') {
      delete params.from;
      delete params.to;
      params.status = $('#reports-claims-status').value;
      for (const key of ['insurer', 'provider']) if ($('#reports-claims-' + key).value) params[key] = $('#reports-claims-' + key).value;
    }
    if (type.value === 'custom') {
      params.group = $('#reports-group').value;
      params.metrics = [...new FormData(form).getAll('metric')];
    }
    notify(t('Caricamento del report…'));
    try {
      const report = await request('/api/reports?' + reportQuery(params, type.value));
      if (token !== generation) return;
      currentRange = range;
      if (report.list) renderListFilters(report);
      else if (report.type === 'outstanding-claims') {
        for (const [key, entries, first] of [['insurer', report.insurers.map(name => [name, name]), t('Tutte le compagnie')],
          ['provider', [['unassigned', t('Senza operatore assegnato')], ...report.providers.map(({ id, name }) => [id, name])], t('Tutti gli operatori')]]) {
          const select = $('#reports-claims-' + key);
          select.replaceChildren(new Option(first, ''), ...entries.map(([value, name]) => new Option(name, value)));
          select.value = params[key] ?? '';
        }
      } else if (providerReports.includes(report.type)) {
        renderProviderChoices(report, params.providers ?? []);
      } else if (report.providers) {
        const production = report.type === 'production';
        const choices = [
          ['', t(production ? 'Tutta la produzione' : 'Tutti gli operatori')],
          ['unassigned', t('Senza operatore assegnato')],
          ...(production ? [['untracked', t('Senza collegamento alla visita')]] : []),
          ...report.providers.map(({ id, name }) => [id, name]),
        ];
        providerFilter.replaceChildren(...choices.map(([value, name]) => {
          const option = element('option', name);
          option.value = value;
          return option;
        }));
        providerFilter.value = params.provider ?? '';
      }
      showAnalytic(report, params);
      notify(t('Report aggiornato.'));
    } catch (error) {
      if (token === generation) notify(error.message, true);
    }
  }

  // Barre affiancate per giorno: addebitato e incassato. La tabella sotto resta la vista accessibile dei valori.
  let chartDays = [];
  compactCharts.addEventListener('change', () => { if (chartDays.length) renderChart(chartDays); });
  function renderChart(days) {
    chartDays = days;
    const figure = $('#reports-chart');
    const plot = figure.querySelector('.reports-chart-plot');
    const tip = figure.querySelector('.reports-tooltip');
    const values = days.map(entry => [Number(entry.billedCents), Number(entry.receivedCents)]);
    const max = Math.max(0, ...values.flat());
    figure.hidden = days.length === 0 || max === 0;
    if (figure.hidden) return;
    const compact = compactCharts.matches;
    const width = compact ? 330 : 720;
    const height = 180;
    const top = 8;
    const left = axisMargin([formatCents(Math.round(max)), formatCents(Math.round(max / 2))], 56);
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
    const labelEvery = Math.ceil(days.length / (compact ? 4 : 8));
    days.forEach((entry, index) => {
      if (index % labelEvery) return;
      add('text', { x: left + index * band + band / 2, y: height - 6, 'text-anchor': 'middle', class: 'reports-axis' }).textContent =
        day.format(new Date(entry.date + 'T00:00:00Z')).replace(/[\s/]?\d{4}$/, '');
    });
    plot.replaceChildren(svg);
  }

  async function load(range) {
    comparison.hidden = true;
    comparedReports = undefined;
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
      if (compare.checked) {
        const period = precedingPeriod(range);
        if (!period) {
          notify(t('Il periodo precedente deve iniziare dal 1 gennaio 2000.'), true);
          return;
        }
        try {
          const previous = await request('/api/reports?' + new URLSearchParams({ ...period, include: 'outstanding' }));
          if (token === generation) showComparison(report, previous);
        } catch (error) {
          if (token === generation) notify(t('Confronto non disponibile: {0}', error.message), true);
        }
      }
    } catch (error) {
      if (token === generation) notify(error.message, true);
    } finally {
      if (token === generation) content.removeAttribute('aria-busy');
    }
  }

  // Un report nuovo o una scelta diversa: quello precedente non si stampa né si scarica più.
  function clearOutput() {
    printable = null;
    printButton.hidden = true;
    download.hidden = true;
  }
  function applyType() {
    const list = listOption();
    const aging = type.value === 'aging' || list === 'asOf';
    if (listFilters.type !== type.value) $('#reports-list-filters').hidden = true;
    else $('#reports-list-filters').hidden = !listFilters.fields.length;
    // Senza la produzione di tutti gli operatori la scelta è già fissata dal server.
    $('#reports-compare-label').hidden = type.value !== 'daily';
    $('#reports-custom').hidden = type.value !== 'custom';
    $('#reports-claims').hidden = type.value !== 'outstanding-claims';
    $('#reports-providers').hidden = !providerReports.includes(type.value) || !options.scope.all;
    // Scelte che il nuovo report non prevede: tolte prima di interrogare il server.
    const excluded = type.value.startsWith('payroll') ? ['unassigned', 'unallocated'] : type.value === 'net-production' ? ['unallocated'] : [];
    for (const input of $('#reports-providers').querySelectorAll('input:checked')) if (excluded.includes(input.value)) input.checked = false;
    const undated = type.value === 'outstanding-claims' || list === 'none';
    fromLabel.hidden = aging || undated;
    to.closest('label').hidden = undated;
    $('#reports-procedure-label').hidden = type.value !== 'production';
    $('#reports-provider-label').hidden = (type.value !== 'operatories' && type.value !== 'production') || !options.scope.all;
    $('#reports-period-label').hidden = undated;
    if (type.value !== 'production' && providerFilter.value === 'untracked') providerFilter.value = '';
    from.required = !aging && !undated;
    to.required = !undated;
    toText.textContent = t(aging ? 'Alla data' : 'Al');
    clearOutput();
    renderFavorites();
  }
  type.addEventListener('change', () => {
    applyType();
    load(asOfToday({ from: from.value, to: to.value }));
  });
  // Un credito si calcola al massimo a oggi, anche se il periodo scelto finisce dopo.
  function asOfToday(range) {
    if ((type.value !== 'aging' && listOption() !== 'asOf') || range.to <= studioToday()) return range;
    to.value = studioToday();
    return { ...range, to: to.value };
  }
  const rangeSelect = $('#reports-range');
  rangeSelect.append(...Object.entries(periodLabels).map(([id, label]) => new Option(t(label), id)), new Option(t('Personalizzato'), 'custom'));
  function applyPeriod(period) {
    rangeSelect.value = period;
    if (period === 'custom') return;
    const range = periodRange(period, studioToday());
    from.value = range.from;
    to.value = range.to;
  }
  rangeSelect.addEventListener('change', () => {
    if (rangeSelect.value === 'custom') return from.focus();
    applyPeriod(rangeSelect.value);
    load(asOfToday({ from: from.value, to: to.value }));
  });
  for (const input of [from, to]) input.addEventListener('input', () => { rangeSelect.value = 'custom'; });

  function renderFavorites() {
    const nav = $('#reports-favorites');
    nav.replaceChildren(nav.firstElementChild, ...options.favorites.map(item => {
      const open = element('button', item.name || t(item.label));
      open.type = 'button';
      open.addEventListener('click', () => {
        if (item.saved) return builder.open(item.id);
        type.value = item.id;
        applyType();
        load(asOfToday({ from: from.value, to: to.value }));
      });
      return open;
    }));
    nav.hidden = !options.favorites.length;
    const star = $('#reports-favorite');
    const selected = options.favorites.some(item => item.id === type.value);
    star.hidden = !type.value;
    star.setAttribute('aria-pressed', String(selected));
    star.textContent = t(selected ? 'Togli dai preferiti' : 'Aggiungi ai preferiti');
    builder.favoritesChanged();
  }
  async function toggleFavorite(report) {
    const selected = !options.favorites.some(item => item.id === report);
    try {
      options = await request('/api/reports/favorites', { method: 'PUT', body: { report, selected } });
      renderFavorites();
    } catch (error) {
      notify(error.message, true);
    }
  }
  $('#reports-favorite').addEventListener('click', () => toggleFavorite(type.value));
  printButton.addEventListener('click', () => printable && preview(printable()));

  // Elenco dei report consentiti, con nomi e ordine dello studio.
  async function loadOptions() {
    options = await request('/api/reports/options');
    const previous = type.value;
    type.replaceChildren(...options.reports.map(({ id, label, name }) => new Option(name || t(label), id)));
    if (options.reports.some(({ id }) => id === previous)) type.value = previous;
    const scope = $('#reports-scope');
    scope.hidden = options.scope.all;
    scope.textContent = options.scope.all ? '' : options.scope.provider ? t('Produzione del solo operatore {0}.', options.scope.provider)
      : t('Il tuo utente non è collegato a un operatore: i report di produzione non sono disponibili.');
    renderFavorites();
    return previous !== type.value;
  }
  let opened = false;
  async function open() {
    try {
      const changed = await loadOptions();
      if (!opened) {
        opened = true;
        applyPeriod(options.defaults.period);
        currentRange = { from: from.value, to: to.value };
        if (options.defaults.report) type.value = options.defaults.report;
      }
      if (!type.value) {
        clearOutput();
        content.hidden = true;
        analytic.hidden = true;
        return notify(t('Nessun report disponibile per il tuo gruppo.'));
      }
      if (changed) applyType();
      currentRange = asOfToday(currentRange);
      await load(currentRange);
    } catch (error) {
      notify(error.message, true);
    }
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    load({ from: from.value, to: to.value });
  });
  compare.addEventListener('change', () => load({ from: from.value, to: to.value }));
  $('#reports-compare-download').addEventListener('click', () => {
    if (!comparedReports) return;
    const url = URL.createObjectURL(new Blob([comparisonCsv(...comparedReports)], { type: 'text/csv;charset=utf-8' }));
    const link = element('a');
    link.href = url;
    link.download = 'report-confronto.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  for (const id of ['status', 'insurer', 'provider']) $('#reports-claims-' + id).addEventListener('change', () => load(currentRange));
  return { select: open };
}
