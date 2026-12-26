// Base comune degli elenchi dei Report. Ogni elenco dichiara filtri, colonne e nota; la pagina li mostra senza codice proprio.
//
// Un elenco è { id, label, note, permissions, production, period, open, filters(ctx), run(ctx, values) }:
// - label, note: italiano, con la traduzione in messages-pt.mjs.
// - permissions: letture richieste oltre a reports:read. Con nominativi serve sempre patients:read.
// - production: 'own' se si può ridurre al proprio operatore (usa ctx.providers), 'all' se riassume lo studio, altrimenti assente.
// - period: 'range' (predefinito, massimo 366 giorni), 'asOf' (una data) o 'none'.
// - open: 'account' (predefinito) o altra sezione della scheda aperta dalle righe con patientId; 'claim' apre la pratica (riga con claimId).
// - filters: elenco di { key, label, kind, options, value }. kind: 'select', 'checks' (più valori), 'check' (sì/no), 'text', 'number'.
// - run: restituisce { columns, rows, totals, note? }. Tutte le righe: il limite e il CSV sono gestiti qui.
// ctx: { db, clock, today, from, to, first, last, asOf, providers, names, facts, query(sql), has(tabella), definitions(categoria) }.
//   ctx.providers è un Set quando la persona vede solo il proprio operatore, altrimenti null. '' indica «senza operatore».
import { studioClock } from '../studio/clock.mjs';
import { creditLists } from './lists-credit.mjs';
import { dailyLists } from './lists-daily.mjs';
import { patientLists } from './lists-patients.mjs';

export const listReports = new Map([...dailyLists, ...creditLists, ...patientLists].map(list => [list.id, list]));
export const listRowLimit = 5000;

function readValue(filter, raw) {
  const invalid = () => { throw new TypeError('Filtro del report non valido.'); };
  if (!raw.length) return filter.kind === 'checks' ? filter.value ?? [] : filter.kind === 'check' ? filter.value ?? false : filter.value ?? '';
  if (filter.kind === 'checks') {
    // Un valore vuoto indica «nessuna spunta», diverso da «filtro non inviato».
    const values = raw.filter(value => value !== '');
    if (values.length > 200 || values.some(value => !filter.options.some(option => option.value === value))) invalid();
    return values;
  }
  if (raw.length > 1) invalid();
  const [value] = raw;
  if (filter.kind === 'select') return filter.options.some(option => option.value === value) ? value : invalid();
  if (filter.kind === 'check') return ['0', '1'].includes(value) ? value === '1' : invalid();
  if (filter.kind === 'number') return value === '' ? '' : /^\d{1,10}$/.test(value) ? Number(value) : invalid();
  return value.length <= 100 && !/\p{Cc}/u.test(value) ? value.trim() : invalid();
}

export function attachReportLists(db, { readRange, facts, analytics, paymentPlans, estimateLines }) {
  const clock = studioClock(db);
  const statements = new Map();
  const query = sql => statements.get(sql) ?? statements.set(sql, db.prepare(sql)).get(sql);
  const has = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));

  /** `values`: valori dei filtri come elenchi di testi per chiave. `providers`: operatori a cui la persona è limitata. */
  return function run(id, { from, to, asOf, values = {}, providers = null, full = false } = {}) {
    const list = listReports.get(id);
    const { period = 'range', open = 'account' } = list;
    const today = clock.today();
    const range = period === 'range' ? readRange({ from, to }) : period === 'asOf' ? { asOf: readRange({ from: asOf, to: asOf }).from } : {};
    db.exec('SAVEPOINT read_report_list');
    try {
      const names = new Map(has('agenda_providers') ? query('SELECT id, name FROM agenda_providers ORDER BY name COLLATE NOCASE, id').all().map(row => [row.id, row.name]) : []);
      const ctx = { db, clock, today, ...range, providers: providers && new Set(providers), names, query, has, analytics, paymentPlans, estimateLines,
        facts: keep => facts(range.from, range.to, keep),
        definitions: category => has('studio_definitions')
          ? query('SELECT id, name, active FROM studio_definitions WHERE category = ? ORDER BY position, name COLLATE NOCASE').all(category) : [] };
      const filters = (list.filters?.(ctx) ?? []).filter(filter => !(filter.scoped && ctx.providers));
      const unknown = Object.keys(values).find(key => !filters.some(filter => filter.key === key));
      if (unknown && !ctx.providers) throw new TypeError('Filtro del report non valido.');
      const chosen = Object.fromEntries(filters.map(filter => [filter.key, readValue(filter, values[filter.key] ?? [])]));
      const { rows, note, ...report } = list.run(ctx, chosen);
      return { type: id, list: true, ...(period === 'range' && { from: range.from, to: range.to }), ...(period === 'asOf' && { asOf: range.asOf }), ...(period === 'none' && { asOf: today }),
        ...report, rows: full ? rows : rows.slice(0, listRowLimit), count: rows.length, truncated: !full && rows.length > listRowLimit, open, notes: [list.note, note].filter(Boolean),
        filters: filters.map(({ scoped, ...filter }) => ({ ...filter, value: chosen[filter.key] })) };
    } finally {
      db.exec('RELEASE read_report_list');
    }
  };
}
