import { translate as translateTo } from '../agenda/public/i18n.mjs';
import { currencyUnit } from '../agenda/public/currency.mjs';
import { today as studioToday } from '../agenda/public/studio-zone.mjs';
import { letterClinic, renderLetter } from '../documents/letters.mjs';
import { analyticsCsv } from './analytics.mjs';
import { readDefinition, ReportBuilderError, reportRowLimit } from './builder.mjs';
import { chartCsv, maxDashboardCharts, ReportChartError } from './charts.mjs';
import { listReports } from './lists.mjs';
import { ReportSettingsError, standardReports } from './settings.mjs';

const allProviders = 'reports:all-providers';
const builderPath = /^\/api\/reports\/builder(?:\/(run(?:[.]csv)?)|\/([0-9a-f-]{36})(\/duplicate)?)?$/;
// Elenchi di pazienti con etichette e lettere.
const actionLists = new Set(['birthdays', 'treatment-finder', 'active-patients', 'new-patients']);
const chartsPath = /^\/api\/reports\/charts([.]csv)?$/;
const dashboardsPath = /^\/api\/reports\/dashboards(?:\/([0-9a-f-]{36}))?$/;
// Un grafico si apre a chi può aprire il report con gli stessi dati.
const chartReports = { production: 'income-annual', income: 'income-annual', ar: 'aging', 'new-patients': 'patients', broken: 'operatories' };
const forbidden = 'Operazione non consentita per il tuo ruolo.';

/** Report consentiti ai gruppi di una persona: basta un gruppo con la lettura dei report che non sia escluso. */
export function groupReports(settings, groupIds, groups) {
  const readers = groups.filter(group => groupIds.includes(group.id) && group.permissions.includes('reports:read')).map(group => group.id);
  return new Set(settings.filter(report => readers.some(id => !report.denied.includes(id))).map(report => report.id));
}

/** Produzione visibile: tutta con il permesso dedicato, altrimenti solo quella dell'operatore collegato all'utente. */
export function productionScope(permissions, access) {
  return permissions.includes(allProviders) ? { all: true, providerId: null } : { all: false, providerId: access?.providerId ?? null };
}

/** Produzione del giorno in Agenda ridotta all'operatore della persona. */
export function scopedProduction(report, scope) {
  if (scope.all) return report;
  const providers = report.providers.filter(row => scope.providerId !== null && row.providerId === scope.providerId);
  const total = key => providers.reduce((sum, row) => sum + row[key], 0);
  return { ...report, providers, totals: { scheduledCents: total('scheduledCents'), completedCents: total('completedCents'),
    goalCents: total('goalCents'), productionCents: total('productionCents') } };
}

function csvEuro(value) {
  const cents = BigInt(value);
  const digits = (cents < 0n ? -cents : cents).toString().padStart(3, '0');
  return (cents < 0n ? '-' : '') + digits.slice(0, -2) + ',' + digits.slice(-2);
}

function reportCsv(days, translate, spreadsheet, includeOutstanding, currency) {
  const unit = ` (${currencyUnit(currency)})`;
  const separator = spreadsheet ? ';' : ',';
  const headings = spreadsheet
    ? ['Data', 'Prenotati', 'Disdetti', 'Prestazioni'].map(label => translate(label))
      .concat(['Incassato', 'Addebitato'].map(label => translate(label) + unit))
    : ['data', 'appuntamenti_attivi', 'appuntamenti_disdetti', 'prestazioni', 'incassi_centesimi', 'addebiti_centesimi'];
  if (includeOutstanding) headings.push(spreadsheet ? translate('Residuo addebiti') + unit : 'residuo_addebiti_centesimi');
  const rows = [headings.join(separator)];
  for (const { date, scheduled, broken, procedures, receivedCents, billedCents, outstandingCents } of days) {
    const amounts = spreadsheet ? [csvEuro(receivedCents), csvEuro(billedCents)] : [receivedCents, billedCents];
    if (includeOutstanding) amounts.push(spreadsheet ? csvEuro(outstandingCents) : outstandingCents);
    rows.push([date, scheduled, broken, procedures, ...amounts].join(separator));
  }
  return (spreadsheet ? '\uFEFF' : '') + rows.join('\r\n') + '\r\n';
}

// Impostazioni in campi semplici per l'audit: un valore per report e proprietà.
const auditView = ({ reports, defaults }) => Object.fromEntries([
  ...reports.flatMap(({ id, name, hidden, denied }) => [[id + ' nome', name], [id + ' nascosto', hidden], [id + ' gruppi esclusi', denied.join(', ')]]),
  ['ordine', reports.map(({ id }) => id).join(', ')],
  ...Object.entries({ 'report iniziale': defaults.report, 'periodo iniziale': defaults.period, orientamento: defaults.orientation, 'nomi nei crediti': defaults.agingNames }),
]);

const compensationView = ({ providers }) => Object.fromEntries(providers.flatMap(({ id, name, history }) => history.map(({ effectiveFrom, bps, basis }) => ['compenso ' + name + ' (' + id.slice(0, 8) + ') ' + (effectiveFrom ? 'dal ' + effectiveFrom : 'da sempre'),
  bps === null ? 'nessuno' : csvEuro(bps) + '% ' + (basis === 'income' ? 'su incassato' : 'su produzione netta')])));

/** Report operativi, costruttore, grafici, preferiti e Gestione › Report. */
export function createReportRoutes({ store, json, parseBody, changesOf, production = false }) {
  const { settings, builder, charts } = store.reports;
  const currency = () => store.studio.settings.get().currency;
  const fail = (status, message) => { throw new ReportSettingsError(status, message); };
  const only = (method, ...methods) => { if (!methods.includes(method)) fail(405, 'Metodo non supportato.'); };
  const input = operation => {
    try {
      return operation();
    } catch (error) {
      if (error instanceof TypeError) fail(400, error.message);
      if (error instanceof ReportBuilderError || error instanceof ReportChartError) fail(error.status, error.message);
      throw error;
    }
  };
  const csv = (response, name, content) => {
    response.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"` });
    response.end(content);
  };

  return async function handle({ request, response, url, user, access, permissions, translate, language }) {
    const isBuilder = builderPath.exec(url.pathname);
    const isListActions = url.pathname === '/api/reports/list-actions';
    const isCharts = chartsPath.exec(url.pathname);
    const isDashboards = dashboardsPath.exec(url.pathname);
    if (!isBuilder && !isListActions && !isCharts && !isDashboards && !/^\/api\/(?:reports(?:[.]csv|\/options|\/favorites|\/compensation(?:\/[0-9a-f-]{36})?)?|tables\/(?:reports|compensation))$/.test(url.pathname)) return false;
    const { method } = request;
    const actor = user?.sub ?? 'demo';
    const scope = productionScope(permissions, access);
    const granted = list => access ? groupReports(list, access.groups, store.access.groups.list()) : new Set(standardReports.keys());
    // Perché un report non si apre: gruppo escluso, permesso del modulo mancante o produzione di tutto lo studio.
    const refusal = (id, allowed) => {
      const { production, permissions: needed = [] } = standardReports.get(id);
      if (!allowed.has(id)) return 'Il tuo gruppo non può aprire questo report.';
      if (needed.some(name => !permissions.includes(name))) return forbidden;
      if (production === 'all' && !scope.all) return 'Questo report riassume tutto lo studio: serve il permesso di vedere la produzione di tutti gli operatori.';
      if (production && !scope.all && !scope.providerId) return 'Il tuo utente non è collegato a un operatore e non può vedere la produzione degli altri.';
      return null;
    };

    if (url.pathname === '/api/tables/reports') {
      only(method, 'GET', 'PUT');
      const canGroups = !access || permissions.includes('users:manage');
      if (method === 'PUT') {
        const body = await parseBody(request, 65_536);
        const { before, after } = input(() => settings.save(body, (was, now) => {
          const denied = list => JSON.stringify(list.map(({ id, denied: groups }) => [id, groups]).sort());
          if (denied(was) === denied(now)) return;
          if (!canGroups) fail(403, 'Per scegliere i gruppi serve il permesso di gestire utenti e gruppi.');
          const mine = granted(was);
          if ([...granted(now)].some(id => !mine.has(id))) fail(403, 'Non puoi aumentare i tuoi permessi: chiedi a un altro amministratore.');
        }));
        response.auditChanges = changesOf(auditView(before), auditView(after));
      }
      const { version, ...defaults } = settings.defaults();
      json(response, 200, { reports: settings.list(), defaults, version, canGroups,
        groups: store.access.groups.list().filter(group => group.permissions.includes('reports:read')).map(({ id, name }) => ({ id, name })) });
      return true;
    }

    if (url.pathname === '/api/tables/compensation') {
      only(method, 'GET', 'PUT');
      if (method === 'PUT') {
        const body = await parseBody(request, 65_536);
        const { before, after } = input(() => store.reports.compensation.save(body));
        response.auditChanges = changesOf(compensationView(before), compensationView(after));
      }
      json(response, 200, store.reports.compensation.get());
      return true;
    }

    // Conteggi dei compensi: li legge chi apre il report dei compensi; li approva e li annulla chi gestisce Gestione e vede tutti gli operatori.
    const compensationPath = /^\/api\/reports\/compensation(?:\/(.+))?$/.exec(url.pathname);
    if (compensationPath) {
      const [, approvalId] = compensationPath;
      only(method, ...(approvalId ? ['DELETE'] : ['GET', 'POST']));
      const refused = refusal('payroll', granted(settings.list()));
      if (refused) fail(403, refused);
      if (method === 'GET') {
        json(response, 200, input(() => store.reports.payroll.get({ from: url.searchParams.get('from'), to: url.searchParams.get('to') }, scope.all ? null : scope.providerId)));
        return true;
      }
      if (!permissions.includes('tables:write') || !scope.all) fail(403, forbidden);
      const body = await parseBody(request);
      const result = input(() => approvalId ? store.reports.payroll.cancel(approvalId, body, user) : store.reports.payroll.approve(body ?? {}, user));
      const summary = { operatore: result.provider, periodo: result.from + ' – ' + result.to, compenso: csvEuro(result.compensationCents) };
      response.auditTarget = result.id;
      response.auditChanges = approvalId ? changesOf(summary, { motivo: result.cancelReason }) : changesOf({}, summary);
      json(response, approvalId ? 200 : 201, result);
      return true;
    }

    // Azioni sulle righe degli elenchi: etichette, lettere da modello e auguri di compleanno. Non si invia nulla.
    if (isListActions) {
      only(method, 'GET', 'POST');
      const canLetters = permissions.includes('documents:read');
      if (method === 'GET') {
        json(response, 200, { letterTemplates: canLetters ? store.documents.configuredLetters() : [] });
        return true;
      }
      const body = await parseBody(request, 131_072);
      const { action, report, ids } = body ?? {};
      const result = input(() => {
        if (!actionLists.has(report)) throw new TypeError('Azione non valida per questo report.');
        const refused = refusal(report, granted(settings.list()));
        if (refused) fail(403, refused);
        if (!Array.isArray(ids) || !ids.length || ids.length > 2000 || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string' || id.length > 64)) {
          throw new TypeError('Scegli da 1 a 2000 righe del report.');
        }
        const patients = ids.map(id => store.patientRegistry.get(id) ?? fail(404, 'Paziente non trovato.'));
        // Per i compleanni ogni azione richiede il consenso promozionale, qualunque cosa mostri la pagina.
        if (report === 'birthdays' && patients.some(patient => patient.consentMarketing !== 'yes')) {
          fail(403, 'Per i compleanni scegli solo pazienti con il consenso alle comunicazioni promozionali.');
        }
        if (action === 'labels') {
          return { labels: patients.map(({ id, firstName, lastName, address, address2, postalCode, city, country }) => (
            { id, firstName, lastName, address: [address, address2].filter(Boolean).join(' '), postalCode, city, country })) };
        }
        const profile = store.studio.profile.get();
        const name = ({ firstName, lastName }) => firstName + ' ' + lastName;
        if (action === 'greetings' && report === 'birthdays') {
          return { texts: patients.map(patient => {
            const say = (text, ...values) => translateTo(patient.preferredLanguage || language, text, ...values);
            return { patient: name(patient), title: '',
              paragraphs: [say('Gentile {0},', name(patient)), say('tanti auguri di buon compleanno!'), profile.name || say('Lo studio')] };
          }) };
        }
        if (action !== 'letter') throw new TypeError('Azione non valida per questo report.');
        if (!canLetters) fail(403, forbidden);
        const custom = store.documents.settings.find(body.template, 'letter');
        const date = studioToday(store.studio.settings.get().timeZone);
        return { texts: patients.map(patient => {
          const { title, paragraphs } = renderLetter(body.template, { patient, date, recipient: body.recipient, note: body.note,
            author: user?.name ?? 'Demo locale', ...letterClinic(profile), custom, language: patient.preferredLanguage || language, production });
          return { patient: name(patient), title, paragraphs };
        }) };
      });
      response.auditChanges = { azione: [null, action], report: [null, report], pazienti: [null, ids.length] };
      json(response, 200, result);
      return true;
    }

    // Report salvati visibili alla persona: chi non può comporne vede solo quelli approvati.
    const canBuild = permissions.includes('reports:build');
    const saved = () => builder.list(permissions, user).filter(report => canBuild || report.released);
    const savedReport = id => {
      const report = input(() => builder.get(id, permissions));
      if (!canBuild && !report.released) fail(404, 'Report salvato non trovato.');
      return report;
    };

    if (url.pathname === '/api/reports/options' || url.pathname === '/api/reports/favorites') {
      only(method, url.pathname.endsWith('options') ? 'GET' : 'PUT');
      if (method === 'PUT') {
        const body = await parseBody(request, 1024);
        input(() => settings.setFavorite(actor, body?.report, body?.selected));
        response.auditChanges = { preferito: body.selected ? [null, body.report] : [body.report, null] };
      }
      const list = settings.list();
      const allowed = granted(list);
      const reports = list.filter(report => !report.hidden && refusal(report.id, allowed) === null).map(({ id, label, name }) => ({ id, label, name, ...(listReports.has(id) && { list: listReports.get(id).period ?? 'range' }) }));
      const names = new Map([...reports.map(({ id, label, name }) => [id, { id, label, name }]), ...saved().map(({ id, name }) => [id, { id, label: name, name, saved: true }])]);
      const { report, period, orientation } = settings.defaults();
      json(response, 200, { reports, favorites: settings.favorites(actor).map(id => names.get(id)).filter(Boolean),
        defaults: { report: reports.some(({ id }) => id === report) ? report : reports[0]?.id ?? null, period, orientation },
        studio: store.studio.profile.get().name,
        scope: { all: scope.all, ...(scope.providerId && { provider: store.availability.providers().find(({ id }) => id === scope.providerId)?.name ?? '' }) } });
      return true;
    }

    // Report personalizzati: insiemi di dati e colonne da elenchi ammessi, ognuno con i permessi di lettura del proprio modulo.
    if (isBuilder) {
      const [, runPath, definitionId, duplicate] = isBuilder;
      if (runPath) {
        only(method, 'POST');
        const body = await parseBody(request);
        const definition = input(() => {
          if (!Object.hasOwn(body ?? {}, 'reportId')) return readDefinition(body?.definition, permissions);
          // Report approvato: colonne e condizioni sono quelle salvate, si cambiano solo i valori dei filtri.
          const { definition: fixed } = savedReport(body.reportId);
          const values = body.values ?? fixed.filters.map(filter => filter.value);
          if (!Array.isArray(values) || values.length !== fixed.filters.length) throw new TypeError('Indica un valore per ogni filtro del report.');
          return readDefinition({ ...fixed, filters: fixed.filters.map((filter, index) => ({ ...filter, value: values[index] })) }, permissions);
        });
        const report = input(() => builder.run(definition, scope));
        if (runPath === 'run.csv') csv(response, `report-${report.dataset}.csv`, analyticsCsv(report, { spreadsheet: body?.format === 'spreadsheet', translate, currency: currency() }));
        else json(response, 200, report);
        return true;
      }
      if (!definitionId) {
        only(method, 'GET', 'POST');
        if (method === 'GET') {
          json(response, 200, { datasets: builder.datasets(permissions), reports: saved(), rowLimit: reportRowLimit, canBuild });
          return true;
        }
        const body = await parseBody(request);
        const created = input(() => builder.create(body, user, permissions));
        response.auditTarget = created.id;
        response.auditChanges = changesOf({}, { name: created.name, dataset: created.dataset, released: created.released });
        json(response, 201, created);
        return true;
      }
      if (duplicate) {
        only(method, 'POST');
        const copy = input(() => builder.duplicate(definitionId, user, permissions));
        response.auditTarget = copy.id;
        response.auditChanges = changesOf({}, { name: copy.name, dataset: copy.dataset, duplicateOf: definitionId });
        json(response, 201, copy);
        return true;
      }
      only(method, 'GET', 'PUT', 'DELETE');
      if (method === 'GET') {
        json(response, 200, savedReport(definitionId));
        return true;
      }
      const body = await parseBody(request);
      if (method === 'PUT') {
        const { before, after } = input(() => builder.update(definitionId, body, user, permissions));
        const summary = ({ name, dataset, definition, released }) => ({ name, dataset, released, definition: JSON.stringify(definition) });
        response.auditChanges = changesOf(summary(before), summary(after));
        json(response, 200, after);
        return true;
      }
      const removed = input(() => builder.remove(definitionId, body, user, permissions));
      response.auditChanges = changesOf({ name: removed.name, dataset: removed.dataset }, {});
      json(response, 200, { deleted: removed.id });
      return true;
    }

    // Grafici nel tempo e schede di grafici dello studio.
    if (isCharts) {
      only(method, 'GET');
      const query = url.searchParams;
      const source = chartReports[query.get('metric')];
      const refused = source && refusal(source, granted(settings.list()));
      if (refused) fail(403, refused);
      const chart = input(() => charts.run({
        metric: query.get('metric'),
        from: query.get('from'),
        to: query.get('to'),
        groupBy: query.get('groupBy') ?? 'month',
        breakdown: query.get('breakdown') ?? 'none',
        topN: query.get('topN'),
        incomeKind: query.get('incomeKind') ?? 'both',
        brokenKind: query.get('brokenKind') ?? 'both',
      }, scope));
      if (isCharts[1]) csv(response, `grafico-${chart.metric}.csv`, chartCsv(chart, { spreadsheet: query.get('format') === 'spreadsheet', translate, currency: currency() }));
      else json(response, 200, chart);
      return true;
    }

    if (isDashboards) {
      const [, dashboardId] = isDashboards;
      const dashboardView = ({ name, position, charts: list }) => ({ name, position, charts: JSON.stringify(list) });
      if (!dashboardId) {
        only(method, 'GET', 'POST');
        if (method === 'GET') {
          json(response, 200, { dashboards: charts.dashboards.list(), canBuild, maxCharts: maxDashboardCharts });
          return true;
        }
        const body = await parseBody(request);
        const created = input(() => charts.dashboards.create(body));
        response.auditTarget = created.id;
        response.auditChanges = changesOf({}, dashboardView(created));
        json(response, 201, created);
        return true;
      }
      only(method, 'GET', 'PUT', 'DELETE');
      if (method === 'GET') {
        json(response, 200, input(() => charts.dashboards.get(dashboardId)));
        return true;
      }
      const body = await parseBody(request);
      if (method === 'PUT') {
        const { before, after } = input(() => charts.dashboards.update(dashboardId, body));
        response.auditChanges = changesOf(dashboardView(before), dashboardView(after));
        json(response, 200, after);
        return true;
      }
      const removed = input(() => charts.dashboards.remove(dashboardId, body));
      response.auditChanges = changesOf(dashboardView(removed), {});
      json(response, 200, { deleted: removed.id });
      return true;
    }

    only(method, 'GET');
    const query = url.searchParams;
    const type = query.get('type') ?? 'daily';
    if (!standardReports.has(type)) fail(400, 'Tipo di report non valido.');
    const refused = refusal(type, granted(settings.list()));
    if (refused) fail(403, refused);
    const asCsv = url.pathname.endsWith('.csv');
    const spreadsheet = query.get('format') === 'spreadsheet';
    if (type === 'daily') {
      const includeOutstanding = query.get('include') === 'outstanding';
      const report = input(() => store.reports.get({ from: query.get('from'), to: query.get('to') }, { includeOutstanding }));
      if (asCsv) csv(response, 'report-operativo.csv', reportCsv(report.days, translate, spreadsheet, includeOutstanding, currency()));
      else json(response, 200, report);
      return true;
    }
    const own = !scope.all && standardReports.get(type).production ? scope.providerId : null;
    // Filtri degli elenchi: parametri `f.<chiave>`, ripetuti per le scelte multiple.
    const listValues = () => Object.fromEntries([...new Set(query.keys())].filter(key => key.startsWith('f.')).map(key => [key.slice(2), query.getAll(key)]));
    // A schermo le righe hanno un limite; il file le contiene tutte, così i suoi totali tornano.
    const report = input(() => store.reports.run(type, listReports.has(type)
      ? { from: query.get('from'), to: query.get('to'), asOf: query.get('asOf'), values: listValues(), providers: own ? [own] : null, full: asCsv } : type === 'aging'
      ? { asOf: query.get('asOf'), names: settings.defaults().agingNames && permissions.includes('patients:read') }
      : type === 'outstanding-claims' ? { status: query.get('status') ?? 'sent', insurer: query.get('insurer') ?? '', provider: query.get('provider') ?? '', full: asCsv }
        : { from: query.get('from'), to: query.get('to'), procedure: query.get('procedure') ?? '', provider: own ?? query.get('provider') ?? '',
          includeProviders: query.get('include') === 'providers', providers: own ? [own] : query.getAll('provider'), full: asCsv, group: query.get('group'), metrics: query.getAll('metric') }));
    if (own && Array.isArray(report.providers)) report.providers = report.providers.filter(({ id }) => id === own);
    if (asCsv) csv(response, `report-${type}.csv`, analyticsCsv(report, { spreadsheet, translate, currency: currency() }));
    else json(response, 200, report);
    return true;
  };
}
