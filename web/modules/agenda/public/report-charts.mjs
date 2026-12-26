import { axisMargin, currencySymbol, moneyFormat } from './currency.mjs';
import { printSheet } from './agenda-print.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { button, element } from './list-tools.mjs';
import { renderReportSheet } from './report-print.mjs';
import { addDays, today as studioToday } from './studio-zone.mjs';

const svgNs = 'http://www.w3.org/2000/svg';
const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const shortDay = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', timeZone: 'UTC' });
const monthFmt = new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric', timeZone: 'UTC' });
const integer = new Intl.NumberFormat(locale);
const money = moneyFormat(locale);

// Tavolozza distinguibile anche per chi ha difficoltà a distinguere rosso e verde.
const palette = ['#1B6CA8', '#E68600', '#7A5195', '#008B8B', '#D45087', '#2F4B7C', '#8C564B', '#5C6B73'];
const lineDashes = ['', '6 3', '2 3', '8 3 2 3', '10 4', '4 2 1 2'];

export const chartMetricLabels = {
  production: 'Produzione netta',
  income: 'Incassi',
  ar: 'Crediti aperti a fine periodo',
  'new-patients': 'Nuovi pazienti',
  broken: 'Appuntamenti mancati e disdetti',
};

export const chartTypeLabels = {
  line: 'Linee',
  bar: 'Barre affiancate',
  'stacked-bar': 'Barre in pila',
};

export const chartGroupingLabels = {
  day: 'Giorno',
  week: 'Settimana',
  month: 'Mese',
  year: 'Anno',
};

export const chartPeriodLabels = {
  'month-to-date': 'Dal primo del mese a oggi',
  today: 'Oggi',
  yesterday: 'Ieri',
  week: 'Settimana in corso',
  'last-week': 'Settimana scorsa',
  month: 'Mese in corso',
  'last-month': 'Mese scorso',
  year: 'Anno in corso',
  'last-year': 'Anno scorso',
  'last-30-days': 'Ultimi 30 giorni',
  'last-90-days': 'Ultimi 90 giorni',
  'last-12-months': 'Ultimi 12 mesi',
  'last-5-years': 'Ultimi 5 anni',
};

/** Intervallo di date per i periodi rapidi dei grafici. */
export function chartPeriodRange(period, today) {
  const [year, month] = today.split('-').map(Number);
  const monday = addDays(today, -((new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7));
  const wholeMonth = offset => {
    const pick = (next, date) => new Date(Date.UTC(year, month - 1 + offset + next, date)).toISOString().slice(0, 10);
    return { from: pick(0, 1), to: pick(1, 0) };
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
    case 'last-30-days': return { from: addDays(today, -29), to: today };
    case 'last-90-days': return { from: addDays(today, -89), to: today };
    case 'last-12-months': {
      const start = new Date(Date.UTC(year, month - 12, 1)).toISOString().slice(0, 10);
      return { from: start, to: today };
    }
    case 'last-5-years': return { from: (year - 4) + '-01-01', to: today };
    default: return { from: today.slice(0, 8) + '01', to: today };
  }
}

function formatCents(value) {
  const cents = BigInt(Math.round(value));
  const amount = cents < 0n ? -cents : cents;
  const fraction = String(amount % 100n).padStart(2, '0');
  const formatted = money.formatToParts(amount / 100n)
    .map(part => part.type === 'fraction' ? fraction : part.value).join('');
  return cents < 0n ? '-' + formatted : formatted;
}

function formatAxisValue(value, unit) {
  if (unit !== 'cents') return integer.format(Math.round(value));
  if (value === 0) return '0 ' + currencySymbol();
  if (Math.abs(value) >= 100 && value % 100 === 0) {
    return integer.format(value / 100) + ' ' + currencySymbol();
  }
  return formatCents(value);
}

const formatChartValue = (value, unit) => unit === 'cents' ? formatCents(value) : integer.format(value);

function formatBucketLabel(bucket, groupBy, compact = false) {
  if (groupBy === 'day') {
    const date = new Date(bucket + 'T00:00:00Z');
    return compact ? shortDay.format(date) : day.format(date);
  }
  if (groupBy === 'week') {
    const date = new Date(bucket + 'T00:00:00Z');
    return compact ? shortDay.format(date) : t('Sett. {0}', day.format(date));
  }
  if (groupBy === 'month') return monthFmt.format(new Date(bucket + '-01T00:00:00Z'));
  return bucket;
}

/** Calcola tacche leggibili per una singola scala verticale, gestendo valori negativi e intervalli nulli. */
export function niceScale(rawMin, rawMax, targetTicks = 5) {
  let min = Math.min(0, rawMin);
  let max = Math.max(0, rawMax);
  if (min === 0 && max === 0) max = 100;
  const span = max - min;
  const rough = span / Math.max(2, targetTicks - 1);
  const mag = 10 ** Math.floor(Math.log10(rough));
  const norm = rough / mag;
  const mult = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  const step = mult * mag;
  const axisMin = Math.floor(min / step) * step;
  const axisMax = Math.ceil(max / step) * step;
  const ticks = [];
  const count = Math.round((axisMax - axisMin) / step);
  for (let i = 0; i <= count; i += 1) {
    const value = Math.round((axisMin + i * step) * 1e6) / 1e6;
    ticks.push(Object.is(value, -0) ? 0 : value);
  }
  return { min: axisMin, max: axisMax, step, ticks };
}

function seriesName(series) {
  return series.literal ? series.label : t(series.label);
}

// Sul telefono il disegno è più stretto: ridotto a tutta larghezza, le scritte sugli assi restano leggibili.
export const compactCharts = globalThis.matchMedia?.('(max-width: 640px)') ?? { matches: false, addEventListener() {} };

/** Costruisce il grafico SVG autonomo (con stili incorporati per esportazione e stampa). */
function buildSvgChart({ chart, chartType, title, visibleSeries, seriesColors, onInspect, compact = false }) {
  const width = compact ? 330 : 760;
  const height = 270;
  const top = 16;
  const right = compact ? 8 : 18;
  const bottom = 38;
  const plotH = height - top - bottom;
  const buckets = chart.buckets;

  let rawMin = 0;
  let rawMax = 0;
  if (chartType === 'stacked-bar') {
    for (let i = 0; i < buckets.length; i += 1) {
      let pos = 0;
      let neg = 0;
      for (const s of visibleSeries) {
        const val = s.values[i] ?? 0;
        if (val >= 0) pos += val; else neg += val;
      }
      if (pos > rawMax) rawMax = pos;
      if (neg < rawMin) rawMin = neg;
    }
  } else {
    for (const s of visibleSeries) {
      for (const val of s.values) {
        if (val > rawMax) rawMax = val;
        if (val < rawMin) rawMin = val;
      }
    }
  }
  if (rawMin === 0 && rawMax === 0) rawMax = chart.unit === 'cents' ? 10000 : 10;
  const scale = niceScale(rawMin, rawMax, 5);
  const left = axisMargin(scale.ticks.map(tick => formatAxisValue(tick, chart.unit)), compact ? 66 : 78);
  const plotW = width - left - right;
  const yOf = value => top + plotH * (1 - (value - scale.min) / (scale.max - scale.min));
  const yZero = yOf(0);

  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('xmlns', svgNs);
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  svg.setAttribute('role', onInspect ? 'group' : 'img');
  svg.setAttribute('aria-label', title);

  const add = (tag, attrs = {}, parent = svg) => {
    const node = document.createElementNS(svgNs, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    parent.append(node);
    return node;
  };
  // Colori come attributi: la CSP blocca gli stili incorporati e il file SVG scaricato deve reggersi da solo.
  const axisText = { fill: '#44574f', 'font-size': 11, 'font-family': 'system-ui, sans-serif' };
  add('title').textContent = title;
  add('rect', { x: 0, y: 0, width, height, fill: '#ffffff' });

  for (const tick of scale.ticks) {
    const y = yOf(tick);
    add('line', { x1: left, x2: width - right, y1: y, y2: y, stroke: tick === 0 ? '#7d8f86' : '#e3e9e6', 'stroke-width': tick === 0 ? 1.4 : 1 });
    add('text', { x: left - 8, y: y + 4, 'text-anchor': 'end', ...axisText }).textContent = formatAxisValue(tick, chart.unit);
  }

  const band = plotW / Math.max(1, buckets.length);
  const highlight = add('rect', { x: left, y: top, width: band, height: plotH, fill: '#1b6ca8', 'fill-opacity': .1, visibility: 'hidden' });

  if (chartType === 'bar') {
    const n = Math.max(1, visibleSeries.length);
    const groupW = Math.min(band * 0.82, n * 26);
    const barW = Math.max(2, (groupW - (n - 1) * 2) / n);
    const offset0 = (band - (barW * n + (n - 1) * 2)) / 2;
    visibleSeries.forEach((s, sIdx) => {
      const color = seriesColors.get(s.key);
      buckets.forEach((_, bIdx) => {
        const val = s.values[bIdx] ?? 0;
        if (val === 0) return;
        const yVal = yOf(val);
        const y = Math.min(yVal, yZero);
        const h = Math.max(1, Math.abs(yZero - yVal));
        const x = left + bIdx * band + offset0 + sIdx * (barW + 2);
        add('rect', { x: x.toFixed(2), y: y.toFixed(2), width: barW.toFixed(2), height: h.toFixed(2), fill: color, rx: Math.min(2, barW / 3).toFixed(2) });
      });
    });
  } else if (chartType === 'stacked-bar') {
    const barW = Math.max(2, Math.min(34, band * 0.68));
    const pad = (band - barW) / 2;
    buckets.forEach((_, bIdx) => {
      let posAcc = 0;
      let negAcc = 0;
      for (const s of visibleSeries) {
        const val = s.values[bIdx] ?? 0;
        if (val === 0) continue;
        const color = seriesColors.get(s.key);
        const x = left + bIdx * band + pad;
        if (val > 0) {
          const yTop = yOf(posAcc + val);
          const yBot = yOf(posAcc);
          posAcc += val;
          add('rect', { x: x.toFixed(2), y: yTop.toFixed(2), width: barW.toFixed(2), height: Math.max(1, yBot - yTop).toFixed(2), fill: color });
        } else {
          const yTop = yOf(negAcc);
          const yBot = yOf(negAcc + val);
          negAcc += val;
          add('rect', { x: x.toFixed(2), y: yTop.toFixed(2), width: barW.toFixed(2), height: Math.max(1, yBot - yTop).toFixed(2), fill: color });
        }
      }
    });
  } else {
    visibleSeries.forEach((s, sIdx) => {
      const color = seriesColors.get(s.key);
      const dash = lineDashes[sIdx % lineDashes.length];
      const coords = buckets.map((_, bIdx) => [
        left + bIdx * band + band / 2,
        yOf(s.values[bIdx] ?? 0),
      ]);
      if (coords.length > 1) {
        const d = coords.map(([x, y], idx) => `${idx === 0 ? 'M' : 'L'}${x.toFixed(2)},${y.toFixed(2)}`).join(' ');
        add('path', {
          d, fill: 'none', stroke: color, 'stroke-width': 2.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
          ...(dash && { 'stroke-dasharray': dash }),
        });
      }
      if (buckets.length <= 60) {
        for (const [x, y] of coords) {
          add('circle', { cx: x.toFixed(2), cy: y.toFixed(2), r: buckets.length > 35 ? 2.5 : 3.5, fill: color, stroke: '#ffffff', 'stroke-width': 1 });
        }
      }
    });
  }

  // Etichette asse X diradate per leggibilità.
  const labelEvery = Math.max(1, Math.ceil(buckets.length / (compact ? 4 : 8)));
  buckets.forEach((bucket, index) => {
    if (index % labelEvery !== 0 && index !== buckets.length - 1) return;
    if (index !== buckets.length - 1 && buckets.length - 1 - index <= labelEvery / 2) return;
    add('text', {
      x: (left + index * band + band / 2).toFixed(2),
      y: height - 12,
      'text-anchor': 'middle',
      ...axisText,
    }).textContent = formatBucketLabel(bucket, chart.groupBy, true);
  });

  // Fasce interattive per mouse e tastiera (frecce sinistra/destra).
  const hits = [];
  buckets.forEach((bucket, index) => {
    const label = formatBucketLabel(bucket, chart.groupBy);
    const details = visibleSeries.map(s => `${seriesName(s)}: ${formatChartValue(s.values[index] ?? 0, chart.unit)}`).join(' · ');
    const hit = add('rect', {
      x: (left + index * band).toFixed(2),
      y: top,
      width: Math.max(4, band).toFixed(2),
      height: plotH,
      class: 'rc-hit',
      fill: 'transparent',
      tabindex: index ? -1 : 0,
      role: 'button',
      'aria-label': `${label} — ${details}`,
    });
    const show = () => {
      highlight.setAttribute('x', (left + index * band).toFixed(2));
      highlight.setAttribute('width', band.toFixed(2));
      highlight.setAttribute('visibility', 'visible');
      onInspect?.(`${label}: ${details}`);
    };
    const hide = () => {
      highlight.setAttribute('visibility', 'hidden');
      onInspect?.('');
    };
    hit.addEventListener('mouseenter', show);
    hit.addEventListener('focus', () => {
      for (const other of hits) other.setAttribute('tabindex', other === hit ? '0' : '-1');
      show();
    });
    hit.addEventListener('mouseleave', hide);
    hit.addEventListener('blur', hide);
    hit.addEventListener('keydown', event => {
      if (event.key === 'ArrowRight' && index + 1 < hits.length) { event.preventDefault(); hits[index + 1].focus(); }
      else if (event.key === 'ArrowLeft' && index > 0) { event.preventDefault(); hits[index - 1].focus(); }
      else if (event.key === 'Home') { event.preventDefault(); hits[0].focus(); }
      else if (event.key === 'End') { event.preventDefault(); hits[hits.length - 1].focus(); }
    });
    hits.push(hit);
  });

  return svg;
}

function chartQueryParams(spec, range) {
  const params = new URLSearchParams({
    metric: spec.metric,
    from: range.from,
    to: range.to,
    groupBy: spec.groupBy,
    breakdown: spec.breakdown ?? 'none',
  });
  if (spec.breakdown === 'providers' && spec.topN) params.set('topN', String(spec.topN));
  if (spec.metric === 'income' && spec.incomeKind) params.set('incomeKind', spec.incomeKind);
  if (spec.metric === 'broken' && spec.brokenKind) params.set('brokenKind', spec.brokenKind);
  return params;
}

/** Monta la sezione richiudibile «Grafici» sotto il costruttore dei report. */
export function mountReportCharts({ request, container, studio = () => '', userName = '', scope = () => ({ all: true }), orientation = () => 'portrait' }) {
  container.innerHTML = translateMarkup(`
    <details id="report-charts" class="reports-breakdown report-charts">
      <summary><h3 class="reports-heading">Grafici</h3></summary>
      <p class="muted">Andamento nel tempo di produzione netta, incassi, crediti aperti, nuovi pazienti e appuntamenti mancati o disdetti.</p>
      <div class="report-charts__toolbar">
        <label>Scheda di grafici
          <select id="report-charts-dashboard">
            <option value="">Grafico singolo</option>
          </select>
        </label>
        <button type="button" id="report-charts-refresh">Aggiorna</button>
        <button type="button" id="report-charts-new-dashboard" data-chart-build hidden>Nuova scheda</button>
        <button type="button" id="report-charts-edit-dashboard" data-chart-build hidden>Modifica scheda</button>
        <button type="button" id="report-charts-delete-dashboard" data-chart-build hidden>Elimina scheda</button>
      </div>
      <form id="report-charts-dashboard-form" class="report-charts__dashboard-form" hidden>
        <label>Nome della scheda <input id="report-charts-dashboard-name" maxlength="80" required></label>
        <label>Posizione <input id="report-charts-dashboard-pos" type="number" min="0" max="9999" value="0" required></label>
        <button type="submit" class="primary">Salva scheda</button>
        <button type="button" id="report-charts-dashboard-cancel">Annulla</button>
      </form>
      <form id="report-charts-form" class="report-charts__form">
        <label>Indicatore
          <select id="report-charts-metric"></select>
        </label>
        <label>Tipo di grafico
          <select id="report-charts-type"></select>
        </label>
        <label>Raggruppamento
          <select id="report-charts-group"></select>
        </label>
        <label>Periodo
          <select id="report-charts-period"></select>
        </label>
        <label>Dal
          <input id="report-charts-from" type="date" min="2000-01-01" max="2099-12-31" required>
        </label>
        <label>Al
          <input id="report-charts-to" type="date" min="2000-01-01" max="2099-12-31" required>
        </label>
        <label id="report-charts-income-wrap" hidden>Incassi
          <select id="report-charts-income-kind">
            <option value="both">Pazienti e compagnie</option>
            <option value="patient">Solo pazienti</option>
            <option value="insurance">Solo compagnie</option>
          </select>
        </label>
        <label id="report-charts-broken-wrap" hidden>Appuntamenti
          <select id="report-charts-broken-kind">
            <option value="both">Mancati e disdetti</option>
            <option value="missed">Solo mancati</option>
            <option value="cancelled">Solo disdetti</option>
          </select>
        </label>
        <label id="report-charts-breakdown-wrap">Suddivisione
          <select id="report-charts-breakdown">
            <option value="none">Totale</option>
            <option value="providers">Per operatore</option>
          </select>
        </label>
        <label id="report-charts-topn-wrap" hidden>Serie principali
          <input id="report-charts-topn" type="number" min="1" max="20" value="5" placeholder="Tutte">
        </label>
        <label id="report-charts-title-wrap" data-chart-build hidden>Titolo nella scheda
          <input id="report-charts-title" maxlength="80" placeholder="Automatico">
        </label>
        <div class="report-charts__form-actions">
          <button type="submit" class="primary">Mostra grafico</button>
          <button type="button" id="report-charts-add-card" data-chart-build hidden>Aggiungi alla scheda</button>
        </div>
      </form>
      <p id="report-charts-feedback" class="feedback" role="status" hidden></p>
      <div id="report-charts-grid" class="report-charts__grid"></div>
    </details>`);

  const $ = selector => container.querySelector(selector);
  const details = $('#report-charts');
  const dashboardSelect = $('#report-charts-dashboard');
  const dashboardForm = $('#report-charts-dashboard-form');
  const metricSelect = $('#report-charts-metric');
  const typeSelect = $('#report-charts-type');
  const groupSelect = $('#report-charts-group');
  const periodSelect = $('#report-charts-period');
  const fromInput = $('#report-charts-from');
  const toInput = $('#report-charts-to');
  const incomeWrap = $('#report-charts-income-wrap');
  const incomeKindSelect = $('#report-charts-income-kind');
  const brokenWrap = $('#report-charts-broken-wrap');
  const brokenKindSelect = $('#report-charts-broken-kind');
  const breakdownWrap = $('#report-charts-breakdown-wrap');
  const breakdownSelect = $('#report-charts-breakdown');
  const topnWrap = $('#report-charts-topn-wrap');
  const topnInput = $('#report-charts-topn');
  const titleInput = $('#report-charts-title');
  const feedback = $('#report-charts-feedback');
  const grid = $('#report-charts-grid');

  let state = { dashboards: [], canBuild: false, maxCharts: 6, currentDashboardId: '', editingDashboard: null, dirtyCharts: null, replacing: null };
  let initialized = false;
  let generation = 0;

  for (const [id, label] of Object.entries(chartTypeLabels)) typeSelect.append(new Option(t(label), id));
  for (const [id, label] of Object.entries(chartGroupingLabels)) groupSelect.append(new Option(t(label), id));
  for (const [id, label] of Object.entries(chartPeriodLabels)) periodSelect.append(new Option(t(label), id));
  periodSelect.append(new Option(t('Personalizzato'), 'custom'));

  const today = () => studioToday();
  function applyQuickPeriod(period) {
    periodSelect.value = period;
    if (period === 'custom') return;
    const range = chartPeriodRange(period, today());
    fromInput.value = range.from;
    toInput.value = range.to;
  }
  applyQuickPeriod('last-12-months');
  groupSelect.value = 'month';

  function notify(message = '', error = false) {
    feedback.textContent = message;
    feedback.classList.toggle('error', error);
    feedback.hidden = !message;
  }

  function syncMetricOptions() {
    const current = metricSelect.value;
    const all = scope().all !== false;
    const entries = Object.entries(chartMetricLabels).filter(([id]) => all || !['ar', 'new-patients'].includes(id));
    metricSelect.replaceChildren(...entries.map(([id, label]) => new Option(t(label), id)));
    if (entries.some(([id]) => id === current)) metricSelect.value = current;
  }

  function syncFilterVisibility() {
    const metric = metricSelect.value;
    const all = scope().all !== false;
    const providerScoped = ['production', 'income', 'broken'].includes(metric);
    incomeWrap.hidden = metric !== 'income';
    brokenWrap.hidden = metric !== 'broken';
    breakdownWrap.hidden = !all || !providerScoped;
    if (!all || !providerScoped) breakdownSelect.value = 'none';
    topnWrap.hidden = breakdownWrap.hidden || breakdownSelect.value !== 'providers';
  }

  function readSpecFromForm() {
    const metric = metricSelect.value;
    const breakdown = breakdownWrap.hidden ? 'none' : breakdownSelect.value;
    const rawTop = topnInput.value.trim();
    return {
      title: titleInput.value.trim(),
      metric,
      chartType: typeSelect.value,
      groupBy: groupSelect.value,
      period: periodSelect.value,
      ...(periodSelect.value === 'custom' && { from: fromInput.value, to: toInput.value }),
      breakdown,
      topN: breakdown === 'providers' && rawTop ? Number(rawTop) : null,
      incomeKind: metric === 'income' ? incomeKindSelect.value : 'both',
      brokenKind: metric === 'broken' ? brokenKindSelect.value : 'both',
    };
  }

  function applySpecToForm(spec) {
    syncMetricOptions();
    if ([...metricSelect.options].some(opt => opt.value === spec.metric)) metricSelect.value = spec.metric;
    typeSelect.value = spec.chartType ?? 'bar';
    groupSelect.value = spec.groupBy ?? 'month';
    if (spec.period === 'custom') {
      periodSelect.value = 'custom';
      fromInput.value = spec.from ?? today();
      toInput.value = spec.to ?? today();
    } else {
      applyQuickPeriod(spec.period ?? 'last-12-months');
    }
    incomeKindSelect.value = spec.incomeKind ?? 'both';
    brokenKindSelect.value = spec.brokenKind ?? 'both';
    breakdownSelect.value = spec.breakdown ?? 'none';
    topnInput.value = spec.topN ? String(spec.topN) : '';
    titleInput.value = spec.title ?? '';
    syncFilterVisibility();
  }

  function printChart({ chart, chartType, title, visibleSeries, seriesColors }) {
    const periodText = t('Dal ') + day.format(new Date(chart.from + 'T00:00:00Z')) + t(' al ') + day.format(new Date(chart.to + 'T00:00:00Z'));
    const hasRowTotal = visibleSeries.length > 1;
    const tableSection = {
      columns: [
        { label: t('Periodo') },
        ...visibleSeries.map(s => ({ label: seriesName(s), numeric: true })),
        ...(hasRowTotal ? [{ label: t('Totale'), numeric: true }] : []),
      ],
      rows: chart.buckets.map((bucket, idx) => {
        const vals = visibleSeries.map(s => s.values[idx] ?? 0);
        const rowSum = vals.reduce((a, b) => a + b, 0);
        return [
          formatBucketLabel(bucket, chart.groupBy),
          ...vals.map(v => formatChartValue(v, chart.unit)),
          ...(hasRowTotal ? [formatChartValue(rowSum, chart.unit)] : []),
        ];
      }),
      totals: [
        t(chart.totalMode === 'last' ? 'Alla fine del periodo' : 'Totale'),
        ...visibleSeries.map(s => formatChartValue(s.total, chart.unit)),
        ...(hasRowTotal ? [formatChartValue(
          chart.totalMode === 'last'
            ? visibleSeries.reduce((sum, s) => sum + (s.values.at(-1) ?? 0), 0)
            : visibleSeries.reduce((sum, s) => sum + s.total, 0),
          chart.unit,
        )] : []),
      ],
    };

    const filters = [t('Raggruppamento: {0}', t(chartGroupingLabels[chart.groupBy]))];
    if (chart.breakdown === 'providers') {
      filters.push(chart.topN ? t('Serie principali: {0}', chart.topN) : t('Tutti gli operatori'));
    }

    const renderFull = root => {
      const model = { studio: studio(), userName, title, period: periodText, filters, sections: [tableSection] };
      renderReportSheet(root, model);
      const figure = element('figure', undefined, 'report-chart-print');
      const legend = element('figcaption', undefined, 'report-chart-print__legend');
      for (const s of visibleSeries) {
        const item = element('span', undefined, 'report-chart-print__item');
        const swatch = element('i');
        swatch.style.background = seriesColors.get(s.key);
        item.append(swatch, document.createTextNode(seriesName(s)));
        legend.append(item);
      }
      const svgClone = buildSvgChart({ chart, chartType, title, visibleSeries, seriesColors });
      svgClone.removeAttribute('width');
      svgClone.removeAttribute('height');
      figure.append(legend, svgClone);
      const table = root.querySelector('.report-sheet__table');
      if (table) root.insertBefore(figure, table);
      else root.append(figure);
    };

    const dialog = element('dialog', undefined, 'report-preview');
    dialog.setAttribute('aria-labelledby', 'report-chart-preview-title');
    const heading = element('h2', t('Anteprima di stampa'));
    heading.id = 'report-chart-preview-title';
    const choice = element('select');
    const defaultOrientation = chart.buckets.length > 10 ? 'landscape' : orientation();
    for (const [value, label] of [['portrait', 'Verticale'], ['landscape', 'Orizzontale']]) {
      choice.append(new Option(t(label), value, false, value === defaultOrientation));
    }
    const label = element('label', t('Orientamento') + ' ');
    label.append(choice);
    const sheet = element('div', undefined, 'report-sheet');
    sheet.tabIndex = 0;
    sheet.setAttribute('role', 'region');
    sheet.setAttribute('aria-label', t('Foglio del report'));
    renderFull(sheet);
    const turn = () => { sheet.dataset.orientation = choice.value; };
    choice.addEventListener('change', turn);
    turn();
    const printBtn = button(t('Stampa'), () => printSheet('report-' + choice.value, renderFull));
    printBtn.className = 'primary';
    const actions = element('div', undefined, 'report-preview__actions');
    actions.append(label, printBtn, button(t('Chiudi'), () => dialog.close()));
    dialog.append(heading, actions, sheet);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    document.body.append(dialog);
    dialog.showModal();
  }

  function downloadSvg({ svg, title }) {
    const serializer = new XMLSerializer();
    const markup = '<?xml version="1.0" encoding="UTF-8"?>\n' + serializer.serializeToString(svg);
    const url = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml;charset=utf-8' }));
    const link = element('a');
    link.href = url;
    link.download = (title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'grafico') + '.svg';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function downloadCsv(spec, range) {
    notify();
    try {
      const params = chartQueryParams(spec, range);
      params.set('format', 'spreadsheet');
      const response = await fetch('/api/reports/charts.csv?' + params.toString(), { credentials: 'same-origin' });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error ?? t('Download non riuscito.'));
      }
      const name = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') ?? '')?.[1] ?? 'grafico.csv';
      const url = URL.createObjectURL(await response.blob());
      const link = element('a');
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify(t('File {0} scaricato.', name));
    } catch (error) {
      notify(error.message, true);
    }
  }

  const redraws = new WeakMap();
  compactCharts.addEventListener('change', () => { for (const card of grid.children) redraws.get(card)?.(); });

  function renderChartCard({ spec, range, chart, index = null }) {
    const card = element('article', undefined, 'report-chart-card');
    const title = spec.title || t(chart.label);
    const periodText = t('Dal ') + day.format(new Date(chart.from + 'T00:00:00Z')) + t(' al ') + day.format(new Date(chart.to + 'T00:00:00Z'));

    const header = element('header', undefined, 'report-chart-card__head');
    const titleBox = element('div');
    titleBox.append(
      element('h4', title, 'report-chart-card__title'),
      element('p', `${periodText} · ${t(chartGroupingLabels[chart.groupBy])} · ${t(chart.totalMode === 'last' ? 'Alla fine del periodo' : 'Totale')}: ${formatChartValue(chart.total, chart.unit)}`, 'muted'),
    );

    const actions = element('div', undefined, 'report-chart-card__actions');
    const seriesColors = new Map(chart.series.map((s, idx) => [s.key, palette[idx % palette.length]]));
    const hiddenKeys = new Set();
    const visibleSeries = () => chart.series.filter(s => !hiddenKeys.has(s.key));

    let currentSvg = null;
    const printBtn = button(t('Stampa'), () => {
      if (!visibleSeries().length) return;
      printChart({ chart, chartType: spec.chartType, title, visibleSeries: visibleSeries(), seriesColors });
    });
    const svgBtn = button(t('Scarica SVG'), () => {
      if (!currentSvg) return;
      const svg = buildSvgChart({ chart, chartType: spec.chartType, title, visibleSeries: visibleSeries(), seriesColors, onInspect() {} });
      downloadSvg({ svg, title });
    });
    const csvBtn = button(t('Scarica CSV'), () => downloadCsv(spec, range));
    actions.append(printBtn, svgBtn, csvBtn);

    if (index !== null && state.canBuild && state.editingDashboard) {
      const editBtn = button(t('Modifica'), () => {
        applySpecToForm(spec);
        state.replacing = index;
        syncDashboardControls();
        metricSelect.focus();
      });
      const upBtn = button(t('Su'), () => moveDashboardCard(index, -1));
      upBtn.disabled = index === 0;
      const downBtn = button(t('Giù'), () => moveDashboardCard(index, 1));
      downBtn.disabled = index >= (state.dirtyCharts?.length ?? 0) - 1;
      const delBtn = button(t('Rimuovi'), () => removeDashboardCard(index));
      actions.append(editBtn, upBtn, downBtn, delBtn);
    }
    header.append(titleBox, actions);
    card.append(header);

    if (!chart.series.length || !chart.buckets.length) {
      card.append(element('p', t('Nessun dato nel periodo selezionato.'), 'muted'));
      return card;
    }

    const legend = element('div', undefined, 'report-chart-card__legend');
    legend.setAttribute('role', 'group');
    legend.setAttribute('aria-label', t('Legenda del grafico'));
    const plot = element('div', undefined, 'report-chart-card__plot');
    const readout = element('p', t('Passa sul grafico o usa i tasti freccia per leggere i valori.'), 'report-chart-card__readout');
    readout.setAttribute('role', 'status');

    function redraw() {
      const vis = visibleSeries();
      if (!vis.length) {
        currentSvg = null;
        plot.replaceChildren(element('p', t('Seleziona almeno una serie dalla legenda.'), 'muted'));
        return;
      }
      currentSvg = buildSvgChart({
        chart,
        chartType: spec.chartType,
        title,
        visibleSeries: vis,
        seriesColors,
        compact: compactCharts.matches,
        onInspect: text => {
          readout.textContent = text || t('Passa sul grafico o usa i tasti freccia per leggere i valori.');
        },
      });
      plot.replaceChildren(currentSvg);
    }

    for (const s of chart.series) {
      const item = element('button', undefined, 'report-chart-card__legend-item');
      item.type = 'button';
      item.setAttribute('aria-pressed', 'true');
      const swatch = element('i');
      swatch.style.background = seriesColors.get(s.key);
      item.append(swatch, element('span', `${seriesName(s)} (${formatChartValue(s.total, chart.unit)})`));
      item.addEventListener('click', () => {
        if (hiddenKeys.has(s.key)) hiddenKeys.delete(s.key);
        else hiddenKeys.add(s.key);
        item.setAttribute('aria-pressed', String(!hiddenKeys.has(s.key)));
        redraw();
      });
      legend.append(item);
    }
    redraw();
    redraws.set(card, redraw);

    // Tabella accessibile con gli stessi dati del grafico.
    const tableWrap = element('div', undefined, 'reports-table-wrap');
    tableWrap.tabIndex = 0;
    tableWrap.setAttribute('role', 'region');
    tableWrap.setAttribute('aria-label', t('Tabella dei dati: {0}', title));
    const table = element('table');
    table.append(element('caption', t('Dati del grafico: {0}', title)));
    const headRow = table.createTHead().insertRow();
    const hasRowTotal = chart.series.length > 1;
    const colHead = (text, numeric = false) => {
      const th = element('th', text, numeric ? 'numeric' : undefined);
      th.scope = 'col';
      return th;
    };
    headRow.append(colHead(t('Periodo')), ...chart.series.map(s => colHead(seriesName(s), true)), ...(hasRowTotal ? [colHead(t('Totale'), true)] : []));
    const tbody = table.createTBody();
    chart.buckets.forEach((bucket, bIdx) => {
      const row = tbody.insertRow();
      const rowHead = element('th', formatBucketLabel(bucket, chart.groupBy));
      rowHead.scope = 'row';
      row.append(
        rowHead,
        ...chart.series.map(s => element('td', formatChartValue(s.values[bIdx], chart.unit), 'numeric')),
        ...(hasRowTotal ? [element('td', formatChartValue(chart.bucketTotals[bIdx], chart.unit), 'numeric')] : []),
      );
    });
    const footRow = table.createTFoot().insertRow();
    const footHead = element('th', t(chart.totalMode === 'last' ? 'Alla fine del periodo' : 'Totale'));
    footHead.scope = 'row';
    footRow.append(
      footHead,
      ...chart.series.map(s => element('td', formatChartValue(s.total, chart.unit), 'numeric')),
      ...(hasRowTotal ? [element('td', formatChartValue(chart.total, chart.unit), 'numeric')] : []),
    );
    tableWrap.append(table);

    card.append(legend, plot, readout, tableWrap);
    return card;
  }

  async function fetchChart(spec) {
    const range = spec.period === 'custom' ? { from: spec.from, to: spec.to } : chartPeriodRange(spec.period, today());
    const chart = await request('/api/reports/charts?' + chartQueryParams(spec, range).toString());
    return { spec, range, chart };
  }

  async function renderSingleChart() {
    const token = ++generation;
    const spec = readSpecFromForm();
    notify(t('Caricamento del grafico…'));
    try {
      const loaded = await fetchChart(spec);
      if (token !== generation) return;
      grid.replaceChildren(renderChartCard(loaded));
      notify(t('Grafico aggiornato.'));
    } catch (error) {
      if (token === generation) notify(error.message, true);
    }
  }

  async function renderDashboard() {
    const token = ++generation;
    const charts = state.editingDashboard ? state.dirtyCharts : currentDashboard()?.charts;
    if (!charts) return renderSingleChart();
    if (!charts.length) {
      grid.replaceChildren(element('p', t('La scheda è vuota: configura un grafico e aggiungilo alla scheda.'), 'muted'));
      return;
    }
    notify(t('Caricamento della scheda…'));
    const cards = await Promise.all(charts.map(async (spec, index) => {
      try {
        const loaded = await fetchChart(spec);
        return renderChartCard({ ...loaded, index });
      } catch (error) {
        const errCard = element('article', undefined, 'report-chart-card');
        errCard.append(
          element('h4', spec.title || t(chartMetricLabels[spec.metric] ?? 'Grafico'), 'report-chart-card__title'),
          element('p', error.message, 'feedback error'),
        );
        if (state.canBuild && state.editingDashboard) {
          errCard.append(button(t('Rimuovi'), () => removeDashboardCard(index)));
        }
        return errCard;
      }
    }));
    if (token !== generation) return;
    grid.replaceChildren(...cards);
    notify(t('Scheda aggiornata.'));
  }

  const currentDashboard = () => state.dashboards.find(item => item.id === state.currentDashboardId) ?? null;

  function syncDashboardControls() {
    const current = currentDashboard();
    const editing = Boolean(state.editingDashboard);
    for (const node of container.querySelectorAll('[data-chart-build]')) node.hidden = !state.canBuild;
    $('#report-charts-edit-dashboard').hidden = !state.canBuild || !current || editing;
    $('#report-charts-delete-dashboard').hidden = !state.canBuild || !current || editing;
    if (!editing) state.replacing = null;
    const add = $('#report-charts-add-card');
    add.hidden = !state.canBuild || !editing || (state.replacing === null && (state.dirtyCharts?.length ?? 0) >= state.maxCharts);
    add.textContent = t(state.replacing === null ? 'Aggiungi alla scheda' : 'Sostituisci il grafico {0}', (state.replacing ?? 0) + 1);
    dashboardForm.hidden = !state.canBuild || !editing;
    if (editing) {
      $('#report-charts-dashboard-name').value = state.editingDashboard.name;
      $('#report-charts-dashboard-pos').value = String(state.editingDashboard.position);
    }
  }

  function renderDashboardSelect(selectedId = state.currentDashboardId) {
    dashboardSelect.replaceChildren(
      new Option(t('Grafico singolo'), ''),
      ...state.dashboards.map(item => new Option(item.name, item.id)),
    );
    state.currentDashboardId = state.dashboards.some(item => item.id === selectedId) ? selectedId : '';
    dashboardSelect.value = state.currentDashboardId;
    syncDashboardControls();
  }

  function moveDashboardCard(index, delta) {
    if (!state.dirtyCharts) return;
    const next = index + delta;
    if (next < 0 || next >= state.dirtyCharts.length) return;
    const [moved] = state.dirtyCharts.splice(index, 1);
    state.dirtyCharts.splice(next, 0, moved);
    state.replacing = null;
    syncDashboardControls();
    renderDashboard();
  }

  function removeDashboardCard(index) {
    if (!state.dirtyCharts) return;
    state.dirtyCharts.splice(index, 1);
    state.replacing = null;
    syncDashboardControls();
    renderDashboard();
  }

  async function loadDashboards(selectId) {
    const data = await request('/api/reports/dashboards');
    state.dashboards = data.dashboards;
    state.canBuild = data.canBuild;
    state.maxCharts = data.maxCharts ?? 6;
    state.editingDashboard = null;
    state.dirtyCharts = null;
    renderDashboardSelect(selectId ?? state.currentDashboardId);
    if (state.currentDashboardId) await renderDashboard();
    else await renderSingleChart();
  }

  $('#report-charts-dashboard-name').addEventListener('input', event => { if (state.editingDashboard) state.editingDashboard.name = event.target.value; });
  $('#report-charts-dashboard-pos').addEventListener('input', event => { if (state.editingDashboard) state.editingDashboard.position = event.target.value; });
  metricSelect.addEventListener('change', syncFilterVisibility);
  breakdownSelect.addEventListener('change', syncFilterVisibility);
  periodSelect.addEventListener('change', () => {
    if (periodSelect.value === 'custom') fromInput.focus();
    else applyQuickPeriod(periodSelect.value);
  });
  for (const input of [fromInput, toInput]) input.addEventListener('input', () => { periodSelect.value = 'custom'; });

  $('#report-charts-form').addEventListener('submit', event => {
    event.preventDefault();
    if (state.currentDashboardId && !state.editingDashboard) {
      state.currentDashboardId = '';
      dashboardSelect.value = '';
      syncDashboardControls();
    }
    if (state.editingDashboard) return renderDashboard();
    renderSingleChart();
  });

  $('#report-charts-refresh').addEventListener('click', () => {
    if (state.currentDashboardId) renderDashboard();
    else renderSingleChart();
  });

  dashboardSelect.addEventListener('change', () => {
    state.currentDashboardId = dashboardSelect.value;
    state.editingDashboard = null;
    state.dirtyCharts = null;
    syncDashboardControls();
    if (state.currentDashboardId) renderDashboard();
    else renderSingleChart();
  });

  $('#report-charts-new-dashboard').addEventListener('click', () => {
    state.editingDashboard = { id: null, name: '', position: state.dashboards.length };
    state.dirtyCharts = [readSpecFromForm()];
    syncDashboardControls();
    $('#report-charts-dashboard-name').focus();
    renderDashboard();
  });

  $('#report-charts-edit-dashboard').addEventListener('click', () => {
    const current = currentDashboard();
    if (!current) return;
    state.editingDashboard = { id: current.id, name: current.name, position: current.position, version: current.version };
    state.dirtyCharts = structuredClone(current.charts);
    syncDashboardControls();
    renderDashboard();
  });

  $('#report-charts-dashboard-cancel').addEventListener('click', () => {
    state.editingDashboard = null;
    state.dirtyCharts = null;
    syncDashboardControls();
    if (state.currentDashboardId) renderDashboard();
    else renderSingleChart();
  });

  $('#report-charts-add-card').addEventListener('click', () => {
    if (!state.dirtyCharts) return;
    if (state.replacing !== null) {
      state.dirtyCharts[state.replacing] = readSpecFromForm();
      state.replacing = null;
      syncDashboardControls();
      renderDashboard();
      return;
    }
    if (state.dirtyCharts.length >= state.maxCharts) {
      notify(t('Una scheda può contenere al massimo {0} grafici.', state.maxCharts), true);
      return;
    }
    state.dirtyCharts.push(readSpecFromForm());
    syncDashboardControls();
    renderDashboard();
  });

  dashboardForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (!state.editingDashboard) return;
    notify();
    const payload = {
      name: $('#report-charts-dashboard-name').value,
      position: Number($('#report-charts-dashboard-pos').value),
      charts: state.dirtyCharts ?? [],
    };
    try {
      const saved = state.editingDashboard.id
        ? await request('/api/reports/dashboards/' + state.editingDashboard.id, {
          method: 'PUT',
          body: { ...payload, version: state.editingDashboard.version },
        })
        : await request('/api/reports/dashboards', { method: 'POST', body: payload });
      await loadDashboards(saved.id);
      notify(t('Scheda «{0}» salvata.', saved.name));
    } catch (error) {
      notify(error.message, true);
    }
  });

  $('#report-charts-delete-dashboard').addEventListener('click', async () => {
    const current = currentDashboard();
    if (!current || !window.confirm(t('Eliminare la scheda «{0}»?', current.name))) return;
    notify();
    try {
      await request('/api/reports/dashboards/' + current.id, { method: 'DELETE', body: { version: current.version } });
      await loadDashboards('');
      notify(t('Scheda «{0}» eliminata.', current.name));
    } catch (error) {
      notify(error.message, true);
    }
  });

  details.addEventListener('toggle', () => {
    if (!details.open) return;
    syncMetricOptions();
    syncFilterVisibility();
    if (!initialized) {
      initialized = true;
      loadDashboards('').catch(error => notify(error.message, true));
    }
  });
}
