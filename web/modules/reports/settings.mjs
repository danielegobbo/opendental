// Elenco dei report dello studio: nomi, ordine, visibilità e gruppi esclusi (Report Setup del desktop), impostazioni
// predefinite e preferiti di ogni persona. Senza modifiche valgono l'ordine e i nomi del codice.
import { listReports } from './lists.mjs';

export const periodChoices = ['month-to-date', 'today', 'yesterday', 'week', 'last-week', 'month', 'last-month', 'year', 'last-year'];

// `production`: 'own' si può limitare al proprio operatore; 'all' riassume tutto lo studio e chiede reports:all-providers.
export const standardReports = new Map([
  ['daily', { label: 'Riepilogo giornaliero', production: 'all' }],
  ['production', { label: 'Produzione per prestazione', production: 'own' }],
  ['operatories', { label: 'Poltrone e operatori', production: 'own' }],
  ['aging', { label: 'Anzianità dei crediti' }],
  ['recalls', { label: 'Richiami per mese' }],
  ['patients', { label: 'Nuovi pazienti' }],
  ['claims', { label: 'Pratiche assicurative' }],
  ['treatment', { label: 'Accettazione piani di cura' }],
  ['payments', { label: 'Incassi per metodo', production: 'all' }],
  ['income-daily', { label: 'Produzione e incassi: movimenti', production: 'own', permissions: ['patients:read'] }],
  ['income-monthly', { label: 'Produzione e incassi per giorno', production: 'own' }],
  ['income-annual', { label: 'Produzione e incassi per mese', production: 'own' }],
  ['providers', { label: 'Produzione e incassi per operatore', production: 'own' }],
  ['net-production', { label: 'Produzione netta per prestazione', production: 'own', permissions: ['patients:read'] }],
  ['payroll', { label: 'Compensi degli operatori per giorno', production: 'own' }],
  ['payroll-detail', { label: 'Compensi degli operatori per paziente', production: 'own', permissions: ['patients:read'] }],
  ['outstanding-claims', { label: 'Pratiche assicurative in sospeso', permissions: ['patients:read', 'insurance:read'] }],
  ['unclaimed-procedures', { label: 'Prestazioni senza pratica assicurativa', permissions: ['patients:read', 'insurance:read'] }],
  ...[...listReports].map(([id, { label, production, permissions }]) => [id, { label, ...(production && { production }), ...(permissions && { permissions }) }]),
  ['custom', { label: 'Report personalizzato', production: 'all' }],
]);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const maximumFavorites = 30;

export class ReportSettingsError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => { throw new ReportSettingsError(status, message); };

export function attachReportSettings(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS report_settings (
      report TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      position INTEGER NOT NULL,
      hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
      denied TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(denied))
    ) STRICT;
    CREATE TABLE IF NOT EXISTS report_defaults (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      report TEXT NOT NULL DEFAULT 'daily',
      period TEXT NOT NULL DEFAULT 'month-to-date',
      orientation TEXT NOT NULL DEFAULT 'portrait' CHECK (orientation IN ('portrait', 'landscape')),
      aging_names INTEGER NOT NULL DEFAULT 0 CHECK (aging_names IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    INSERT INTO report_defaults (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
    CREATE TABLE IF NOT EXISTS report_favorites (
      user_id TEXT NOT NULL,
      report TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, report)
    ) STRICT;
  `);
  const rows = db.prepare('SELECT report, name, position, hidden, denied FROM report_settings');
  const saveRow = db.prepare(`INSERT INTO report_settings (report, name, position, hidden, denied) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (report) DO UPDATE SET name = excluded.name, position = excluded.position, hidden = excluded.hidden, denied = excluded.denied`);
  const readDefaults = db.prepare('SELECT report, period, orientation, aging_names AS agingNames, version FROM report_defaults WHERE id = 1');
  const saveDefaults = db.prepare(`UPDATE report_defaults SET report = ?, period = ?, orientation = ?, aging_names = ?, version = version + 1
    WHERE id = 1 AND version = ?`);
  const favoriteRows = db.prepare('SELECT report FROM report_favorites WHERE user_id = ? ORDER BY created_at, rowid');
  const addFavorite = db.prepare('INSERT INTO report_favorites (user_id, report, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING');
  const removeFavorite = db.prepare('DELETE FROM report_favorites WHERE user_id = ? AND report = ?');

  function list() {
    const saved = new Map(rows.all().map(row => [row.report, row]));
    // Un report aggiunto in una versione futura compare in fondo, nell'ordine del codice.
    return [...standardReports].map(([id, { label }], index) => {
      const row = saved.get(id);
      return { id, label, name: row?.name ?? '', hidden: row?.hidden === 1, denied: row ? JSON.parse(row.denied) : [], position: row?.position ?? 1000 + index };
    }).sort((a, b) => a.position - b.position).map(({ position, ...report }) => report);
  }
  const defaults = () => {
    const { agingNames, ...row } = readDefaults.get();
    return { ...row, agingNames: agingNames === 1 };
  };

  return {
    list,
    defaults,
    // Elenco completo in ordine, più le impostazioni predefinite. `check` riceve l'elenco prima e dopo, nella stessa transazione.
    save(body, check = () => {}) {
      if (!Array.isArray(body?.reports) || body.reports.length !== standardReports.size
        || new Set(body.reports.map(item => item?.id)).size !== standardReports.size
        || body.reports.some(item => !standardReports.has(item?.id))) throw new TypeError('Indica tutti i report, senza ripetizioni.');
      const next = body.reports.map(({ id, name = '', hidden = false, denied = [] }) => {
        if (typeof name !== 'string' || name.trim().length > 80 || /[\p{Cc}\p{Bidi_Control}]/u.test(name)) throw new TypeError('Il nome del report ha al massimo 80 caratteri.');
        if (typeof hidden !== 'boolean') throw new TypeError('Indica se il report è nascosto.');
        if (!Array.isArray(denied) || denied.length > 100 || new Set(denied).size !== denied.length
          || denied.some(group => typeof group !== 'string' || !/^[a-z0-9-]{1,40}$/.test(group))) throw new TypeError('Scegli gruppi esistenti, senza ripetizioni.');
        return { id, name: name.trim(), hidden, denied: [...denied].sort() };
      });
      const { report, period, orientation, agingNames } = body.defaults ?? {};
      if (!standardReports.has(report)) throw new TypeError('Scegli un report iniziale valido.');
      if (!periodChoices.includes(period)) throw new TypeError('Scegli un periodo iniziale valido.');
      if (!['portrait', 'landscape'].includes(orientation)) throw new TypeError('Scegli un orientamento valido.');
      if (typeof agingNames !== 'boolean') throw new TypeError('Indica se mostrare i nomi.');
      if (next.find(item => item.id === report).hidden) throw new TypeError('Il report iniziale non può essere nascosto.');
      db.exec('BEGIN IMMEDIATE');
      try {
        const before = { reports: list(), defaults: defaults() };
        if (!saveDefaults.run(report, period, orientation, Number(agingNames), Number.isSafeInteger(body.version) ? body.version : 0).changes) {
          fail(409, 'Le impostazioni dei report sono cambiate. Aggiorna e riprova.');
        }
        next.forEach((item, index) => saveRow.run(item.id, item.name, index, Number(item.hidden), JSON.stringify(item.denied)));
        const after = { reports: list(), defaults: defaults() };
        check(before.reports, after.reports);
        db.exec('COMMIT');
        return { before, after };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    favorites: userId => favoriteRows.all(userId).map(row => row.report),
    setFavorite(userId, report, selected) {
      if (typeof report !== 'string' || (!standardReports.has(report) && !uuid.test(report))) throw new TypeError('Report non valido.');
      if (typeof selected !== 'boolean') throw new TypeError('Indica se il report è tra i preferiti.');
      if (selected && favoriteRows.all(userId).length >= maximumFavorites) fail(409, 'Puoi avere al massimo 30 report preferiti.');
      if (selected) addFavorite.run(userId, report, new Date().toISOString());
      else removeFavorite.run(userId, report);
    },
  };
}
