// Grafici nel tempo e schede di grafici dello studio (OpenDentalGraph del desktop).
// Produzione netta e incassi usano income.facts così i totali coincidono con i report tabellari.
import { randomUUID } from 'node:crypto';
import { currencyUnit } from '../agenda/public/currency.mjs';
import { addDays } from '../agenda/public/studio-zone.mjs';
import { studioClock } from '../studio/clock.mjs';

const dayMs = 86_400_000;
const unassigned = '';
const unallocated = 'unallocated';
const specialNames = new Map([[unassigned, 'Senza operatore'], [unallocated, 'Incassi non imputati']]);

export const chartMetrics = ['production', 'income', 'ar', 'new-patients', 'broken'];
export const chartTypes = ['line', 'bar', 'stacked-bar'];
export const chartGroupings = ['day', 'week', 'month', 'year'];
export const chartPeriods = [
  'month-to-date', 'today', 'yesterday', 'week', 'last-week', 'month', 'last-month', 'year', 'last-year',
  'last-30-days', 'last-90-days', 'last-12-months', 'last-5-years', 'custom',
];
export const maxDashboardCharts = 6;

const metricInfo = new Map([
  ['production', { label: 'Produzione netta', unit: 'cents', providerScoped: true, totalMode: 'sum' }],
  ['income', { label: 'Incassi', unit: 'cents', providerScoped: true, totalMode: 'sum' }],
  ['ar', { label: 'Crediti aperti a fine periodo', unit: 'cents', providerScoped: false, totalMode: 'last' }],
  ['new-patients', { label: 'Nuovi pazienti', unit: 'count', providerScoped: false, totalMode: 'sum' }],
  ['broken', { label: 'Appuntamenti mancati e disdetti', unit: 'count', providerScoped: true, totalMode: 'sum' }],
]);

export class ReportChartError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const fold = value => String(value ?? '').normalize('NFC').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('it');

function utcDay(date) {
  if (typeof date !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(date)) {
    throw new TypeError('Inserisci date valide tra il 2000 e il 2099.');
  }
  const timestamp = Date.parse(date + 'T00:00:00.000Z');
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
    throw new TypeError('Inserisci date valide tra il 2000 e il 2099.');
  }
  return timestamp;
}

/** Controlla l'intervallo in base al raggruppamento: 366 giorni per giorno/settimana, 5 anni per mese/anno. */
export function readChartRange({ from, to, groupBy = 'month' } = {}) {
  if (!chartGroupings.includes(groupBy)) throw new TypeError('Scegli un raggruppamento valido: giorno, settimana, mese o anno.');
  const first = utcDay(from);
  const last = utcDay(to);
  if (last < first) throw new TypeError('La data finale precede quella iniziale.');
  if (groupBy === 'day' || groupBy === 'week') {
    if (last - first >= 366 * dayMs) throw new TypeError('Per giorno o settimana seleziona un periodo di massimo 366 giorni.');
  } else {
    const [year, month, day] = from.split('-').map(Number);
    const limit = Date.UTC(year + 5, month - 1, day);
    if (last >= limit) throw new TypeError('Per mese o anno seleziona un periodo di massimo 5 anni.');
  }
  return { from, to, first, last, groupBy };
}

const mondayOf = date => addDays(date, -((new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7));
const lastDayOfMonth = ym => {
  const [year, month] = ym.split('-').map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
};

function bucketsOf({ from, to, first, last, groupBy }) {
  const list = [];
  if (groupBy === 'day') {
    for (let ts = first; ts <= last; ts += dayMs) {
      const date = new Date(ts).toISOString().slice(0, 10);
      list.push({ key: date, endDate: date });
    }
    return list;
  }
  if (groupBy === 'week') {
    let monday = mondayOf(from);
    const endMonday = mondayOf(to);
    while (monday <= endMonday) {
      const sunday = addDays(monday, 6);
      list.push({ key: monday, endDate: sunday < to ? sunday : to });
      monday = addDays(monday, 7);
    }
    return list;
  }
  if (groupBy === 'month') {
    let [year, month] = from.slice(0, 7).split('-').map(Number);
    const endYm = to.slice(0, 7);
    while (true) {
      const ym = `${year}-${String(month).padStart(2, '0')}`;
      const lastDay = lastDayOfMonth(ym);
      list.push({ key: ym, endDate: lastDay < to ? lastDay : to });
      if (ym === endYm) break;
      month += 1;
      if (month > 12) { month = 1; year += 1; }
    }
    return list;
  }
  const startYear = Number(from.slice(0, 4));
  const endYear = Number(to.slice(0, 4));
  for (let year = startYear; year <= endYear; year += 1) {
    const yyyy = String(year);
    const dec31 = yyyy + '-12-31';
    list.push({ key: yyyy, endDate: dec31 < to ? dec31 : to });
  }
  return list;
}

const bucketKeyOf = (date, groupBy) => groupBy === 'day' ? date
  : groupBy === 'week' ? mondayOf(date)
    : groupBy === 'month' ? date.slice(0, 7)
      : date.slice(0, 4);

function readTopN(raw) {
  if (raw === undefined || raw === null || raw === '' || raw === 'all') return null;
  const value = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > 20) {
    throw new TypeError('Indica da 1 a 20 serie principali.');
  }
  return value;
}

function readDashboardChart(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new TypeError('Configurazione del grafico non valida.');
  const title = typeof spec.title === 'string' ? spec.title.trim() : '';
  if (title.length > 80 || /[\p{Cc}\p{Bidi_Control}]/u.test(title)) {
    throw new TypeError('Il titolo del grafico ha al massimo 80 caratteri.');
  }
  const { metric, chartType = 'bar', groupBy = 'month', period = 'month-to-date', breakdown = 'none', incomeKind = 'both', brokenKind = 'both' } = spec;
  if (!metricInfo.has(metric)) throw new TypeError('Indicatore del grafico non valido.');
  if (!chartTypes.includes(chartType)) throw new TypeError('Tipo di grafico non valido.');
  if (!chartGroupings.includes(groupBy)) throw new TypeError('Scegli un raggruppamento valido: giorno, settimana, mese o anno.');
  if (!chartPeriods.includes(period)) throw new TypeError('Periodo del grafico non valido.');
  if (!['none', 'providers'].includes(breakdown)) throw new TypeError('Suddivisione del grafico non valida.');
  if (!metricInfo.get(metric).providerScoped && breakdown !== 'none') {
    throw new TypeError('Questo grafico non prevede la suddivisione per operatore.');
  }
  if (!['both', 'patient', 'insurance'].includes(incomeKind)) throw new TypeError('Tipo di incasso non valido.');
  if (!['both', 'missed', 'cancelled'].includes(brokenKind)) throw new TypeError('Tipo di appuntamento annullato non valido.');
  const topN = breakdown === 'providers' ? readTopN(spec.topN) : null;
  let from = null;
  let to = null;
  if (period === 'custom') {
    const checked = readChartRange({ from: spec.from, to: spec.to, groupBy });
    from = checked.from;
    to = checked.to;
  }
  return { title, metric, chartType, groupBy, period, from, to, breakdown, topN, incomeKind, brokenKind };
}

function readDashboardPayload(body, { requireVersion = false } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Dati della scheda non validi.');
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 80 || /[\p{Cc}\p{Bidi_Control}]/u.test(name)) {
    throw new TypeError('Il nome della scheda deve avere da 1 a 80 caratteri.');
  }
  if (!Array.isArray(body.charts) || body.charts.length > maxDashboardCharts) {
    throw new TypeError(`Una scheda può contenere al massimo ${maxDashboardCharts} grafici.`);
  }
  const charts = body.charts.map(readDashboardChart);
  let position = body.position;
  if (position !== undefined) {
    if (!Number.isSafeInteger(position) || position < 0 || position > 9999) {
      throw new TypeError('Posizione della scheda non valida.');
    }
  }
  let version;
  if (requireVersion) {
    if (!Number.isSafeInteger(body.version) || body.version < 1) throw new TypeError('Versione della scheda non valida.');
    version = body.version;
  }
  return { name, charts, position, version };
}

export function attachReportCharts(db, { facts }) {
  const clock = studioClock(db);
  const has = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));

  db.exec(`
    CREATE TABLE IF NOT EXISTS report_dashboards (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      name_key TEXT NOT NULL UNIQUE,
      charts TEXT NOT NULL CHECK (json_valid(charts)),
      position INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
  `);

  const lazy = sql => {
    let stmt;
    return {
      all: (...args) => (stmt ??= db.prepare(sql)).all(...args),
      iterate: (...args) => (stmt ??= db.prepare(sql)).iterate(...args),
    };
  };

  const providersQuery = lazy('SELECT id, name FROM agenda_providers ORDER BY name COLLATE NOCASE, id');
  // Con gli storni compresi, un movimento stornato conta fino al giorno prima dello storno, come nell’anzianità dei crediti.
  const arEntries = lazy(`
    SELECT e.patient_id AS patientId, e.date, e.kind, e.amount_cents AS amount
    FROM account_entries e
    WHERE e.date <= ? ORDER BY e.date, e.rowid
  `);
  const registrations = lazy(`
    SELECT patient_id AS patientId, occurred_at AS occurredAt
    FROM patient_registration_events
    WHERE action LIKE 'created%' AND occurred_at >= ? AND occurred_at < ?
    ORDER BY occurred_at, sequence
  `);
  const brokenAppointments = lazy(`
    SELECT start_minute AS minute, COALESCE(provider_id, '') AS provider, COALESCE(broken_kind, 'cancelled') AS brokenKind
    FROM appointments
    WHERE status = 'broken' AND start_minute >= ? AND start_minute < ?
    ORDER BY start_minute
  `);

  function providerSeries({ bucketIndex, buckets, items, names, topN }) {
    const byProvider = new Map();
    for (const { key, provider, value } of items) {
      const idx = bucketIndex.get(key);
      if (idx === undefined || !value) continue;
      if (!byProvider.has(provider)) byProvider.set(provider, new Array(buckets.length).fill(0));
      byProvider.get(provider)[idx] += value;
    }
    const labelOf = id => names.get(id) ?? specialNames.get(id) ?? 'Senza operatore';
    const active = [...byProvider.entries()]
      .map(([id, values]) => ({
        key: id || 'unassigned',
        label: labelOf(id),
        literal: names.has(id),
        values,
        total: values.reduce((sum, value) => sum + value, 0),
      }))
      .filter(series => series.values.some(value => value !== 0))
      .sort((a, b) => b.total - a.total || Math.abs(b.total) - Math.abs(a.total) || a.label.localeCompare(b.label, 'it'));

    if (!topN || active.length <= topN) return active;
    const head = active.slice(0, topN);
    const otherValues = new Array(buckets.length).fill(0);
    for (const series of active.slice(topN)) {
      for (let i = 0; i < buckets.length; i += 1) otherValues[i] += series.values[i];
    }
    return [...head, {
      key: 'other',
      label: 'Altri',
      literal: false,
      values: otherValues,
      total: otherValues.reduce((sum, value) => sum + value, 0),
    }];
  }

  function computeSeries(params, scope = { all: true }) {
    const metric = params?.metric;
    if (!metricInfo.has(metric)) throw new TypeError('Indicatore del grafico non valido.');
    const info = metricInfo.get(metric);
    const groupBy = params.groupBy ?? 'month';
    const range = readChartRange({ from: params.from, to: params.to, groupBy });
    const breakdown = params.breakdown ?? 'none';
    if (!['none', 'providers'].includes(breakdown)) throw new TypeError('Suddivisione del grafico non valida.');
    if (!info.providerScoped && breakdown !== 'none') throw new TypeError('Questo grafico non prevede la suddivisione per operatore.');
    const topN = breakdown === 'providers' ? readTopN(params.topN) : null;
    const incomeKind = params.incomeKind ?? 'both';
    if (!['both', 'patient', 'insurance'].includes(incomeKind)) throw new TypeError('Tipo di incasso non valido.');
    const brokenKind = params.brokenKind ?? 'both';
    if (!['both', 'missed', 'cancelled'].includes(brokenKind)) throw new TypeError('Tipo di appuntamento annullato non valido.');

    if (!scope.all) {
      if (!info.providerScoped) {
        throw new ReportChartError(403, 'Questo grafico riassume tutto lo studio: serve il permesso di vedere la produzione di tutti gli operatori.');
      }
      if (!scope.providerId) {
        throw new ReportChartError(403, 'Il tuo utente non è collegato a un operatore e non può vedere la produzione degli altri.');
      }
    }

    const buckets = bucketsOf(range);
    const bucketIndex = new Map(buckets.map((bucket, index) => [bucket.key, index]));
    const emptyValues = () => new Array(buckets.length).fill(0);

    db.exec('SAVEPOINT read_report_chart');
    try {
      const names = new Map(has('agenda_providers') ? providersQuery.all().map(({ id, name }) => [id, name]) : []);
      const keep = scope.all ? () => true : provider => provider === scope.providerId;
      let series = [];

      if (metric === 'production') {
        const items = facts(range.from, range.to, keep)
          .map(item => ({ key: bucketKeyOf(item.date, groupBy), provider: item.provider, value: (item.billedCents ?? 0) + (item.adjustmentCents ?? 0) }))
          .filter(item => item.value !== 0);
        if (breakdown === 'providers') {
          series = providerSeries({ bucketIndex, buckets, items, names, topN });
        } else {
          const values = emptyValues();
          for (const item of items) {
            const idx = bucketIndex.get(item.key);
            if (idx !== undefined) values[idx] += item.value;
          }
          const label = scope.all ? 'Produzione netta' : (names.get(scope.providerId) ?? 'Produzione netta');
          series = [{ key: 'net', label, literal: !scope.all && names.has(scope.providerId), values, total: values.reduce((a, b) => a + b, 0) }];
        }
      } else if (metric === 'income') {
        const raw = facts(range.from, range.to, keep);
        if (breakdown === 'providers') {
          const items = raw.map(item => ({
            key: bucketKeyOf(item.date, groupBy),
            provider: item.provider,
            value: (incomeKind === 'insurance' ? 0 : item.patientCents ?? 0) + (incomeKind === 'patient' ? 0 : item.insuranceCents ?? 0),
          })).filter(item => item.value !== 0);
          series = providerSeries({ bucketIndex, buckets, items, names, topN });
        } else {
          const patientValues = emptyValues();
          const insuranceValues = emptyValues();
          for (const item of raw) {
            const idx = bucketIndex.get(bucketKeyOf(item.date, groupBy));
            if (idx === undefined) continue;
            patientValues[idx] += item.patientCents ?? 0;
            insuranceValues[idx] += item.insuranceCents ?? 0;
          }
          if (incomeKind !== 'insurance') {
            series.push({ key: 'patient', label: 'Incassi dei pazienti', literal: false, values: patientValues, total: patientValues.reduce((a, b) => a + b, 0) });
          }
          if (incomeKind !== 'patient') {
            series.push({ key: 'insurance', label: 'Incassi delle compagnie', literal: false, values: insuranceValues, total: insuranceValues.reduce((a, b) => a + b, 0) });
          }
        }
      } else if (metric === 'ar') {
        const values = emptyValues();
        if (has('account_entries')) {
          const balances = new Map();
          let openTotal = 0;
          let bucketCursor = 0;
          for (const row of arEntries.iterate(range.to)) {
            while (bucketCursor < buckets.length && row.date > buckets[bucketCursor].endDate) {
              values[bucketCursor] = openTotal;
              bucketCursor += 1;
            }
            const prev = balances.get(row.patientId) ?? 0;
            const next = prev + (row.kind === 'debit' ? row.amount : -row.amount);
            balances.set(row.patientId, next);
            openTotal += Math.max(0, next) - Math.max(0, prev);
          }
          while (bucketCursor < buckets.length) {
            values[bucketCursor] = openTotal;
            bucketCursor += 1;
          }
        }
        series = [{ key: 'ar', label: 'Crediti aperti', literal: false, values, total: values.at(-1) ?? 0 }];
      } else if (metric === 'new-patients') {
        const values = emptyValues();
        if (has('patient_registration_events')) {
          const isoStart = new Date(clock.dayRange(range.from).start * 60_000).toISOString();
          const isoEnd = new Date(clock.dayRange(range.to).end * 60_000).toISOString();
          const seen = new Set();
          for (const row of registrations.all(isoStart, isoEnd)) {
            if (seen.has(row.patientId)) continue;
            seen.add(row.patientId);
            const date = clock.dateOfTime(Date.parse(row.occurredAt));
            const idx = bucketIndex.get(bucketKeyOf(date, groupBy));
            if (idx !== undefined) values[idx] += 1;
          }
        }
        series = [{ key: 'new-patients', label: 'Nuovi pazienti', literal: false, values, total: values.reduce((a, b) => a + b, 0) }];
      } else if (metric === 'broken') {
        const items = [];
        if (has('appointments')) {
          const start = clock.dayRange(range.from).start;
          const end = clock.dayRange(range.to).end;
          for (const row of brokenAppointments.iterate(start, end)) {
            if (!keep(row.provider)) continue;
            if (brokenKind !== 'both' && row.brokenKind !== brokenKind) continue;
            items.push({ key: bucketKeyOf(clock.dateOfMinute(row.minute), groupBy), provider: row.provider, brokenKind: row.brokenKind, value: 1 });
          }
        }
        if (breakdown === 'providers') {
          series = providerSeries({ bucketIndex, buckets, items, names, topN });
        } else {
          const missedValues = emptyValues();
          const cancelledValues = emptyValues();
          for (const item of items) {
            const idx = bucketIndex.get(item.key);
            if (idx === undefined) continue;
            if (item.brokenKind === 'missed') missedValues[idx] += 1;
            else cancelledValues[idx] += 1;
          }
          if (brokenKind !== 'cancelled') {
            series.push({ key: 'missed', label: 'Mancati', literal: false, values: missedValues, total: missedValues.reduce((a, b) => a + b, 0) });
          }
          if (brokenKind !== 'missed') {
            series.push({ key: 'cancelled', label: 'Disdetti', literal: false, values: cancelledValues, total: cancelledValues.reduce((a, b) => a + b, 0) });
          }
        }
      }

      const bucketTotals = buckets.map((_, i) => series.reduce((sum, entry) => sum + entry.values[i], 0));
      const grandTotal = info.totalMode === 'last' ? (bucketTotals.at(-1) ?? 0) : bucketTotals.reduce((a, b) => a + b, 0);
      return {
        metric,
        label: info.label,
        unit: info.unit,
        totalMode: info.totalMode,
        from: range.from,
        to: range.to,
        groupBy,
        breakdown,
        topN,
        buckets: buckets.map(bucket => bucket.key),
        series,
        bucketTotals,
        total: grandTotal,
      };
    } finally {
      db.exec('RELEASE read_report_chart');
    }
  }

  // Gestione delle schede di grafici (report_dashboards).
  const fields = 'id, name, charts, position, created_at AS createdAt, updated_at AS updatedAt, version';
  const listDashboards = db.prepare(`SELECT ${fields} FROM report_dashboards ORDER BY position, name_key, id`);
  const dashboardById = db.prepare(`SELECT ${fields} FROM report_dashboards WHERE id = ?`);
  const sameDashboardName = db.prepare('SELECT id FROM report_dashboards WHERE name_key = ?');
  const nextPosition = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS value FROM report_dashboards');
  const insertDashboard = db.prepare(`
    INSERT INTO report_dashboards (id, name, name_key, charts, position, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const updateDashboard = db.prepare(`
    UPDATE report_dashboards SET name = ?, name_key = ?, charts = ?, position = ?, updated_at = ?, version = version + 1
    WHERE id = ? AND version = ?
  `);
  const deleteDashboard = db.prepare('DELETE FROM report_dashboards WHERE id = ? AND version = ?');

  const presentDashboard = row => row ? { ...row, charts: JSON.parse(row.charts) } : null;

  function atomic(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function freeDashboardName(name, excludeId = null) {
    const existing = sameDashboardName.get(fold(name));
    if (existing && existing.id !== excludeId) throw new ReportChartError(409, 'Esiste già una scheda di grafici con questo nome.');
  }

  const dashboards = {
    list: () => listDashboards.all().map(presentDashboard),
    get(id) {
      const row = typeof id === 'string' ? dashboardById.get(id) : undefined;
      if (!row) throw new ReportChartError(404, 'Scheda di grafici non trovata.');
      return presentDashboard(row);
    },
    create(body) {
      const { name, charts, position } = readDashboardPayload(body);
      return atomic(() => {
        freeDashboardName(name);
        const id = randomUUID();
        const now = new Date().toISOString();
        const pos = position ?? nextPosition.get().value;
        insertDashboard.run(id, name, fold(name), JSON.stringify(charts), pos, now, now);
        return presentDashboard(dashboardById.get(id));
      });
    },
    update(id, body) {
      const { name, charts, position, version } = readDashboardPayload(body, { requireVersion: true });
      return atomic(() => {
        const before = dashboards.get(id);
        freeDashboardName(name, id);
        const pos = position ?? before.position;
        const changes = updateDashboard.run(name, fold(name), JSON.stringify(charts), pos, new Date().toISOString(), id, version).changes;
        if (!changes) throw new ReportChartError(409, 'La scheda di grafici è cambiata. Aggiorna e riprova.');
        return { before, after: presentDashboard(dashboardById.get(id)) };
      });
    },
    remove(id, body) {
      if (!body || typeof body !== 'object' || !Number.isSafeInteger(body.version) || body.version < 1) {
        throw new TypeError('Versione della scheda non valida.');
      }
      return atomic(() => {
        const before = dashboards.get(id);
        const changes = deleteDashboard.run(id, body.version).changes;
        if (!changes) throw new ReportChartError(409, 'La scheda di grafici è cambiata. Aggiorna e riprova.');
        return before;
      });
    },
  };

  return { run: computeSeries, dashboards };
}

/** Esportazione CSV del grafico: nel formato foglio di calcolo usa punto e virgola, virgola decimale e BOM. */
export function chartCsv(chart, { spreadsheet = false, translate = text => text, currency = 'EUR' } = {}) {
  const separator = spreadsheet ? ';' : ',';
  const quote = value => {
    const text = String(value ?? '');
    return text.includes(separator) || /["\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
  };
  const safeText = value => /^[=+\-@\t\r]/.test(String(value)) ? "'" + value : String(value);
  const euro = cents => {
    const value = BigInt(cents);
    const digits = (value < 0n ? -value : value).toString().padStart(3, '0');
    return (value < 0n ? '-' : '') + digits.slice(0, -2) + ',' + digits.slice(-2);
  };
  const formatVal = value => chart.unit === 'cents' && spreadsheet ? euro(value) : String(value);
  const labelOf = series => series.literal ? series.label : translate(series.label);
  const unitSuffix = spreadsheet && chart.unit === 'cents' ? ` (${currencyUnit(currency)})` : '';
  const hasRowTotal = chart.series.length > 1;

  const heading = [
    spreadsheet ? translate('Periodo') : 'periodo',
    ...chart.series.map(series => (spreadsheet ? labelOf(series) + unitSuffix : series.key)),
    ...(hasRowTotal ? [spreadsheet ? translate('Totale') + unitSuffix : 'totale'] : []),
  ];
  const lines = [heading.map(v => quote(safeText(v))).join(separator)];
  chart.buckets.forEach((bucket, index) => {
    const cells = [
      safeText(bucket),
      ...chart.series.map(series => formatVal(series.values[index])),
      ...(hasRowTotal ? [formatVal(chart.bucketTotals[index])] : []),
    ];
    lines.push(cells.map(quote).join(separator));
  });
  if (chart.series.length) {
    const footerLabel = translate(chart.totalMode === 'last' ? 'Alla fine del periodo' : 'Totale');
    const footer = [
      safeText(footerLabel),
      ...chart.series.map(series => formatVal(series.total)),
      ...(hasRowTotal ? [formatVal(chart.total)] : []),
    ];
    lines.push(footer.map(quote).join(separator));
  }
  return (spreadsheet ? '\uFEFF' : '') + lines.join('\r\n') + '\r\n';
}
