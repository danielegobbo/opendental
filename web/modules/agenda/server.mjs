import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createOidcAuth, OidcHttpError } from '../auth/oidc.mjs';
import { apiRule, permissionsFor } from '../auth/permissions.mjs';
import { createAgendaStore } from './store.mjs';

const bindAddress = '127.0.0.1';
const operatories = ['a', 'b', 'c'].map((suffix, index) => ({
  id: 'chair-' + suffix,
  name: 'Poltrona ' + (index + 1),
}));
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/login', ['login.html', 'text/html; charset=utf-8']],
  ['/access.mjs', ['access.mjs', 'text/javascript; charset=utf-8']],
  ['/access.css', ['access.css', 'text/css; charset=utf-8']],
  ['/agenda.css', ['agenda.css', 'text/css; charset=utf-8']],
  ['/agenda.mjs', ['agenda.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-grid.mjs', ['agenda-grid.mjs', 'text/javascript; charset=utf-8']],
  ['/agenda-grid.css', ['agenda-grid.css', 'text/css; charset=utf-8']],
  ['/patients.mjs', ['patients.mjs', 'text/javascript; charset=utf-8']],
  ['/clinical.mjs', ['clinical.mjs', 'text/javascript; charset=utf-8']],
  ['/clinical.css', ['clinical.css', 'text/css; charset=utf-8']],
  ['/treatment.mjs', ['treatment.mjs', 'text/javascript; charset=utf-8']],
  ['/treatment.css', ['treatment.css', 'text/css; charset=utf-8']],
  ['/account.mjs', ['account.mjs', 'text/javascript; charset=utf-8']],
  ['/account.css', ['account.css', 'text/css; charset=utf-8']],
  ['/documents.mjs', ['documents.mjs', 'text/javascript; charset=utf-8']],
  ['/documents.css', ['documents.css', 'text/css; charset=utf-8']],
  ['/recalls.mjs', ['recalls.mjs', 'text/javascript; charset=utf-8']],
  ['/recalls.css', ['recalls.css', 'text/css; charset=utf-8']],
  ['/insurance.mjs', ['insurance.mjs', 'text/javascript; charset=utf-8']],
  ['/insurance.css', ['insurance.css', 'text/css; charset=utf-8']],
  ['/reports.mjs', ['reports.mjs', 'text/javascript; charset=utf-8']],
  ['/reports.css', ['reports.css', 'text/css; charset=utf-8']],
  ['/exchange.mjs', ['exchange.mjs', 'text/javascript; charset=utf-8']],
]);
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const patientPath = new RegExp('^/api/patients/(' + uuid + ')$');
const patientModulePath = new RegExp('^/api/patients/(' + uuid + ')/(treatment|account)$');
const documentsPath = new RegExp('^/api/patients/(' + uuid + ')/documents(?:/(' + uuid + '))?$');
const documentExtensions = new Map([
  ['application/pdf', '.pdf'],
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
]);
const recallPath = new RegExp('^/api/patients/(' + uuid + ')/(?:recalls(?:/(' + uuid + '))?|(communications))$');
const insurancePath = new RegExp('^/api/patients/(' + uuid + ')/insurance(?:/(estimate))?$');
const exchangePath = new RegExp('^/api/patients/(' + uuid + ')/exchange[.]json$');
const clinicalPath = new RegExp('^/api/patients/(' + uuid + ')/clinical(?:/(notes|teeth|procedures))?$');
const clinicalWrites = new Map([
  ['PATCH:', 'updateProfile'],
  ['POST:notes', 'addNote'],
  ['PUT:teeth', 'setTooth'],
  ['POST:procedures', 'addProcedure'],
]);
const appointmentPath = new RegExp('^/api/agenda/(' + uuid + ')$');
const maxBodyBytes = 8192;
const firstMinute = Date.UTC(2000, 0, 1) / 60_000;
const lastMinute = Date.UTC(2100, 0, 1) / 60_000;

class HttpError extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function json(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(value));
}

async function parseBody(request, byteLimit = maxBodyBytes) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'Il corpo della richiesta deve essere JSON.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > byteLimit) {
      request.resume();
      throw new HttpError(413, 'Richiesta troppo grande.');
    }
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Richiesta JSON non valida.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'La richiesta deve contenere un oggetto JSON.');
  }
  return body;
}

function requestDate(input = new Date().toISOString().slice(0, 10)) {
  const ms = Date.parse(input + 'T00:00:00.000Z');
  const start = ms / 60_000;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input) || !Number.isFinite(start)
    || start < firstMinute || start >= lastMinute || new Date(ms).toISOString().slice(0, 10) !== input) {
    throw new HttpError(400, 'Data non valida.');
  }
  return { date: input, start, end: start + 24 * 60 };
}

function placement(body) {
  const { startMinute, operatoryId } = body;
  if (!Number.isSafeInteger(startMinute) || startMinute < firstMinute
    || startMinute >= lastMinute || !operatories.some(({ id }) => id === operatoryId)) {
    throw new HttpError(400, 'Controlla data, ora e poltrona.');
  }
  return { startMinute, operatoryId };
}

function versionFrom(body) {
  if (!Number.isSafeInteger(body.version) || body.version < 1) {
    throw new HttpError(400, 'Versione dell’appuntamento mancante o non valida.');
  }
  return body.version;
}

function applyInput(operation) {
  try {
    return operation();
  } catch (error) {
    if (error instanceof TypeError) throw new HttpError(400, error.message);
    throw error;
  }
}

function reportCsv(days) {
  const rows = ['data_utc,appuntamenti_attivi,appuntamenti_disdetti,prestazioni,incassi_centesimi,addebiti_centesimi'];
  for (const { date, scheduled, broken, procedures, receivedCents, billedCents } of days) {
    rows.push([date, scheduled, broken, procedures, receivedCents, billedCents].join(','));
  }
  return rows.join('\r\n') + '\r\n';
}

function writeDocument(response, document, preview) {
  const { metadata, content } = document;
  const extension = documentExtensions.get(metadata.mimeType);
  const original = encodeURIComponent(metadata.name.toWellFormed()).replace(/[!'()*]/g, character =>
    '%' + character.charCodeAt(0).toString(16).toUpperCase());
  const disposition = preview ? 'inline' : 'attachment';
  response.writeHead(200, {
    'Content-Type': metadata.mimeType,
    'Content-Length': content.length,
    'Content-Disposition': disposition + '; filename="allegato' + extension + '"'
      + "; filename*=UTF-8''" + original,
  });
  response.end(content);
}

function saved(result) {
  if (result.missing) throw new HttpError(404, 'Appuntamento non trovato.');
  if (result.stale) throw new HttpError(409, 'L’appuntamento è cambiato. Aggiorna l’agenda e riprova.');
  if (result.broken) throw new HttpError(409, 'L’appuntamento è già disdetto.');
  if (result.conflicts) {
    throw new HttpError(409, 'La poltrona è già occupata in questa fascia.', { conflicts: result.conflicts });
  }
  return result;
}

export function createAgendaServer(store, { oidc, publicOrigin } = {}) {
  const oidcOrigin = oidc && new URL(publicOrigin);
  if (oidcOrigin && (oidcOrigin.protocol !== 'https:' || publicOrigin !== oidcOrigin.origin)) {
    throw new TypeError('L’origine pubblica deve essere un’origine HTTPS senza percorso.');
  }
  function audit(entry) {
    try {
      store.audit.add(entry);
    } catch (error) {
      console.error('Scrittura audit non riuscita:', error.code ?? error.name);
    }
  }

  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const { method, headers } = request;
    try {
      const actualPort = server.address().port;
      const host = oidcOrigin ? oidcOrigin.host : bindAddress + ':' + actualPort;
      const origin = oidcOrigin ? oidcOrigin.origin : 'http://' + host;
      if (headers.host !== host) throw new HttpError(403, 'Usa l’indirizzo configurato per il server.');
      if (!request.url.startsWith('/') || request.url.startsWith('//')) {
        throw new HttpError(400, 'Percorso non valido.');
      }
      const url = new URL(request.url, origin);
      if (url.origin !== origin) throw new HttpError(400, 'Percorso non valido.');
      let user = oidc ? oidc.session(request) : null;
      const permissions = oidc
        ? permissionsFor(user?.roles ?? [])
        : permissionsFor(['reception', 'clinico', 'contabilita', 'esportazione']);

      if (oidc && url.pathname === '/auth/login' && method === 'GET') {
        return await oidc.begin(request, response);
      }
      if (oidc && url.pathname === '/auth/callback' && method === 'GET') {
        try {
          user = await oidc.callback(request, response, url);
          audit({ actor: user?.sub, operation: 'auth:login', status: response.statusCode });
        } catch (error) {
          audit({ operation: 'auth:login', status: error.status ?? 500 });
          throw error;
        }
        return;
      }
      if (oidc && url.pathname === '/auth/logout' && method === 'POST') {
        if (headers.origin !== origin) throw new HttpError(403, 'Origine della richiesta non autorizzata.');
        await oidc.logout(request, response);
        audit({ actor: user?.sub, operation: 'auth:logout', status: response.statusCode });
        return;
      }

      if (oidc && method === 'GET' && url.pathname === '/' && !user) {
        response.writeHead(303, { Location: '/login' });
        response.end();
        return;
      }
      if (method === 'GET' && staticFiles.has(url.pathname)) {
        const [file, type] = staticFiles.get(url.pathname);
        const bytes = await readFile(new URL('./public/' + file, import.meta.url));
        response.writeHead(200, { 'Content-Type': type });
        response.end(bytes);
        return;
      }

      if (url.pathname === '/api/session' && method === 'GET') {
        if (oidc && !user) throw new HttpError(401, 'Accedi per continuare.');
        json(response, 200, {
          mode: oidc ? 'oidc' : 'demo',
          user: { name: user?.name ?? 'Demo locale', roles: user?.roles ?? [] },
          permissions,
        });
        return;
      }

      if (url.pathname.startsWith('/api/') && oidc) {
        const rule = apiRule(url.pathname, method);
        response.once('finish', () => audit({
          actor: user?.sub,
          operation: rule?.permission ?? 'api:unknown',
          targetId: rule?.targetId,
          status: response.statusCode,
        }));
        if (!user) throw new HttpError(401, 'Accedi per continuare.');
        if (!rule || !permissions.includes(rule.permission)) {
          throw new HttpError(403, 'Operazione non consentita per il tuo ruolo.');
        }
      }

      if (method !== 'GET' && (oidc || headers.origin) && headers.origin !== origin) {
        throw new HttpError(403, 'Origine della richiesta non autorizzata.');
      }
      if (url.pathname === '/api/audit' && method === 'GET' && oidc) {
        json(response, 200, { events: store.audit.latest() });
        return;
      }
      if (url.pathname === '/api/patients') {
        if (method === 'GET') {
          const query = (url.searchParams.get('q') ?? '').trim();
          if (query.length > 120 || /[\u0000-\u001f\u007f]/.test(query)) {
            throw new HttpError(400, 'Inserisci un testo di ricerca valido di massimo 120 caratteri.');
          }
          json(response, 200, { patients: store.patients.search(query) });
          return;
        }
        if (method === 'POST') {
          const body = await parseBody(request);
          const patient = applyInput(() => store.patients.create(body));
          json(response, 201, { patient });
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }
      const clinicalMatch = clinicalPath.exec(url.pathname);
      if (clinicalMatch) {
        const [, id, area = ''] = clinicalMatch;
        const change = clinicalWrites.get(method + ':' + area);
        if (!change && (method !== 'GET' || area)) throw new HttpError(405, 'Metodo non supportato.');
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');
        if (change) {
          const body = await parseBody(request, 16_384);
          const outcome = applyInput(() => store.clinical[change](id, body));
          if (change === 'updateProfile' && !outcome) {
            throw new HttpError(409, 'L’anamnesi è cambiata. Ricarica la cartella prima di salvare.');
          }
        }
        json(response, method === 'POST' ? 201 : 200, store.clinical.get(id));
        return;
      }

      const patientModuleMatch = patientModulePath.exec(url.pathname);
      if (patientModuleMatch) {
        const [, id, module] = patientModuleMatch;
        if (!store.patients.get(id)) throw new HttpError(404, 'Paziente non trovato.');

        if (module === 'account') {
          if (method === 'POST') {
            const body = await parseBody(request);
            applyInput(() => store.account.add(id, body));
          } else if (method !== 'GET') {
            throw new HttpError(405, 'Metodo non supportato.');
          }
          json(response, method === 'POST' ? 201 : 200, store.account.get(id));
          return;
        }

        if (method === 'GET') {
          json(response, 200, { plans: store.treatment.list(id) });
          return;
        }
        if (method === 'POST') {
          const body = await parseBody(request, 32_768);
          const plan = applyInput(() => store.treatment.create(id, body));
          json(response, 201, { plan });
          return;
        }
        if (method === 'PATCH') {
          const body = await parseBody(request);
          const outcome = applyInput(() => store.treatment.accept(id, body));
          if (outcome === 'missing') throw new HttpError(404, 'Piano di cura non trovato.');
          if (outcome === 'stale') throw new HttpError(409, 'Piano di cura aggiornato. Ricarica e riprova.');
          json(response, 200, { plans: store.treatment.list(id) });
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }

      const documentsMatch = documentsPath.exec(url.pathname);
      if (documentsMatch) {
        const [, patientId, documentId] = documentsMatch;
        if (!store.patients.get(patientId)) throw new HttpError(404, 'Paziente non trovato.');
        if (documentId) {
          if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
          const document = store.documents.get(patientId, documentId);
          if (!document) throw new HttpError(404, 'Allegato non trovato.');
          const preview = url.searchParams.get('preview') === '1';
          if (preview && document.metadata.category !== 'image') {
            throw new HttpError(415, 'L’anteprima è disponibile per PNG e JPEG.');
          }
          writeDocument(response, document, preview);
          return;
        }
        if (method === 'POST') {
          const body = await parseBody(request, 7 * 1024 * 1024);
          applyInput(() => store.documents.add(patientId, body));
        } else if (method !== 'GET') {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        json(response, method === 'POST' ? 201 : 200, { documents: store.documents.list(patientId) });
        return;
      }

      if (url.pathname === '/api/recalls') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const { date: through } = requestDate(url.searchParams.get('through') ?? undefined);
        json(response, 200, { recalls: store.recalls.queue(through), through });
        return;
      }

      const recallMatch = recallPath.exec(url.pathname);
      if (recallMatch) {
        const [, patientId, recallId, communications] = recallMatch;
        const allowed = recallId ? ['PATCH'] : communications ? ['POST'] : ['GET', 'POST'];
        if (!allowed.includes(method)) throw new HttpError(405, 'Metodo non supportato.');
        if (!store.patients.get(patientId)) throw new HttpError(404, 'Paziente non trovato.');
        if (method === 'POST') {
          const body = await parseBody(request);
          applyInput(() => communications
            ? store.recalls.addCommunication(patientId, body)
            : store.recalls.addRecall(patientId, body));
        }
        if (method === 'PATCH') {
          const body = await parseBody(request);
          const outcome = applyInput(() => store.recalls.transitionRecall(patientId, recallId, body));
          if (outcome === 'missing') throw new HttpError(404, 'Richiamo non trovato.');
          if (outcome === 'stale') throw new HttpError(409, 'Richiamo già aggiornato. Ricarica e riprova.');
        }
        json(response, method === 'POST' ? 201 : 200, store.recalls.get(patientId));
        return;
      }

      const insuranceMatch = insurancePath.exec(url.pathname);
      if (insuranceMatch) {
        const [, patientId, estimate] = insuranceMatch;
        if (method !== 'POST' && (method !== 'GET' || estimate)) {
          throw new HttpError(405, 'Metodo non supportato.');
        }
        if (!store.patients.get(patientId)) throw new HttpError(404, 'Paziente non trovato.');
        if (method === 'POST') {
          const body = await parseBody(request);
          if (estimate) {
            const plan = store.treatment.list(patientId).find(plan => plan.id === body.planId);
            if (!plan) throw new HttpError(404, 'Piano di cura non trovato per questo paziente.');
            const totals = applyInput(() => store.insurance.estimate(patientId, {
              coverageId: body.coverageId, date: body.date, totalCents: plan.totalCents,
            }));
            if (!totals) throw new HttpError(404, 'Copertura non trovata per questo paziente.');
            json(response, 200, totals);
            return;
          }
          applyInput(() => store.insurance.add(patientId, body));
        }
        const plans = store.treatment.list(patientId).map(({ id, title, status, totalCents }) => ({
          id, title, status, totalCents,
        }));
        json(response, method === 'POST' ? 201 : 200, { coverages: store.insurance.list(patientId), plans });
        return;
      }

      if (url.pathname === '/api/reports' || url.pathname === '/api/reports.csv') {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const report = applyInput(() => store.reports.get({
          from: url.searchParams.get('from'), to: url.searchParams.get('to'),
        }));
        if (url.pathname === '/api/reports.csv') {
          response.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': 'attachment; filename="report-operativo.csv"',
          });
          response.end(reportCsv(report.days));
        } else {
          json(response, 200, report);
        }
        return;
      }

      const exchangeMatch = exchangePath.exec(url.pathname);
      if (exchangeMatch) {
        if (method !== 'GET') throw new HttpError(405, 'Metodo non supportato.');
        const [, patientId] = exchangeMatch;
        if (!store.patients.get(patientId)) throw new HttpError(404, 'Paziente non trovato.');
        response.setHeader('Content-Disposition', 'attachment; filename="opendental-web-v1.json"');
        json(response, 200, store.exchange.get(patientId));
        return;
      }

      const patientMatch = patientPath.exec(url.pathname);
      if (patientMatch && method === 'GET') {
        const [, id] = patientMatch;
        const patient = store.patients.get(id);
        if (!patient) throw new HttpError(404, 'Paziente non trovato.');
        json(response, 200, { patient, appointments: permissions.includes('agenda:read') ? store.listByPatient(id) : [] });
        return;
      }

      if (url.pathname === '/api/agenda') {
        if (method === 'GET') {
          const { date, start, end } = requestDate(url.searchParams.get('date') ?? undefined);
          json(response, 200, { appointments: store.list(start, end), operatories, date });
          return;
        }
        if (method === 'POST') {
          const body = await parseBody(request);
          if (typeof body.pattern !== 'string'
            || !/^[X/]{1,108}$/.test(body.pattern)) {
            throw new HttpError(400, 'Inserisci una durata valida, da 5 a 540 minuti.');
          }
          const patient = typeof body.patientId === 'string' && store.patients.get(body.patientId);
          if (!patient) throw new HttpError(400, 'Seleziona un paziente registrato.');
          const patientName = patient.firstName + ' ' + patient.lastName;
          const result = store.save({
            ...placement(body), patientId: patient.id, patientName, pattern: body.pattern, status: 'scheduled',
          });
          json(response, 201, saved(result));
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }

      const appointmentMatch = appointmentPath.exec(url.pathname);
      if (appointmentMatch && (method === 'PATCH' || method === 'DELETE')) {
        const [, id] = appointmentMatch;
        const body = await parseBody(request);
        const version = versionFrom(body);
        if (method === 'DELETE') {
          json(response, 200, saved(store.remove(id, version)));
          return;
        }
        let change;
        if (Object.hasOwn(body, 'status')) {
          if (body.status !== 'broken' || Object.hasOwn(body, 'startMinute') || Object.hasOwn(body, 'operatoryId')) {
            throw new HttpError(400, 'La disdetta deve essere inviata separatamente dallo spostamento.');
          }
          change = { status: 'broken' };
        } else {
          change = placement(body);
        }
        json(response, 200, saved(store.save({ id, version, ...change })));
        return;
      }
      throw new HttpError(404, 'Risorsa non trovata.');
    } catch (error) {
      if (error instanceof HttpError || error instanceof OidcHttpError) {
        json(response, error.status, { error: error.message, ...error.details });
      } else {
        console.error('Agenda demo:', error.code ?? error.name);
        json(response, 500, { error: 'Errore interno dell’agenda.' });
      }
    }
  });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const filename = process.env.AGENDA_DB ?? join(homedir(), '.opendental-web-demo', 'agenda.sqlite');
  if (filename !== ':memory:') mkdirSync(dirname(resolve(filename)), { recursive: true, mode: 0o700 });
  const publicOrigin = process.env.OPENDENTAL_PUBLIC_ORIGIN;
  const oidcRequested = publicOrigin || process.env.OPENDENTAL_OIDC_ISSUER
    || process.env.OPENDENTAL_OIDC_CLIENT_ID || process.env.OPENDENTAL_OIDC_CLIENT_SECRET
    || process.env.OPENDENTAL_OIDC_ACR;
  const mode = process.env.OPENDENTAL_AUTH ?? (oidcRequested ? 'oidc' : 'demo');
  if (!['demo', 'oidc'].includes(mode)) throw new TypeError('OPENDENTAL_AUTH deve essere demo o oidc.');
  if (mode === 'demo' && oidcRequested) throw new TypeError('La configurazione del provider richiede OPENDENTAL_AUTH=oidc.');
  let oidc;
  if (mode === 'oidc') {
    oidc = await createOidcAuth({
      origin: publicOrigin,
      issuer: process.env.OPENDENTAL_OIDC_ISSUER,
      clientId: process.env.OPENDENTAL_OIDC_CLIENT_ID,
      clientSecret: process.env.OPENDENTAL_OIDC_CLIENT_SECRET,
      requiredAcr: process.env.OPENDENTAL_OIDC_ACR,
    });
  }
  const store = createAgendaStore(filename);
  const server = createAgendaServer(store, { oidc, publicOrigin });
  server.once('close', () => store.close());
  server.listen(Number(process.env.AGENDA_PORT ?? 3080), bindAddress, () => {
    console.log('OpenDental Web disponibile su ' + (publicOrigin ?? 'http://' + bindAddress + ':' + server.address().port));
  });
}
