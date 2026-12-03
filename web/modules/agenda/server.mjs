import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgendaStore } from './store.mjs';

const bindAddress = '127.0.0.1';
const operatories = ['a', 'b', 'c'].map((suffix, index) => ({
  id: 'chair-' + suffix,
  name: 'Poltrona ' + (index + 1),
}));
const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/agenda.css', ['agenda.css', 'text/css; charset=utf-8']],
  ['/agenda.mjs', ['agenda.mjs', 'text/javascript; charset=utf-8']],
]);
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

async function parseBody(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'Il corpo della richiesta deve essere JSON.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBodyBytes) {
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

function saved(result) {
  if (result.missing) throw new HttpError(404, 'Appuntamento non trovato.');
  if (result.stale) throw new HttpError(409, 'L’appuntamento è cambiato. Aggiorna l’agenda e riprova.');
  if (result.broken) throw new HttpError(409, 'L’appuntamento è già disdetto.');
  if (result.conflicts) {
    throw new HttpError(409, 'La poltrona è già occupata in questa fascia.', { conflicts: result.conflicts });
  }
  return result;
}

export function createAgendaServer(store) {
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    const { method, headers } = request;
    try {
      const actualPort = server.address().port;
      const origin = 'http://' + bindAddress + ':' + actualPort;
      if (headers.host !== bindAddress + ':' + actualPort) {
        throw new HttpError(403, 'Usa l’indirizzo locale indicato dal server.');
      }
      if (!request.url.startsWith('/') || request.url.startsWith('//')) {
        throw new HttpError(400, 'Percorso non valido.');
      }
      const url = new URL(request.url, origin);
      if (method === 'GET' && staticFiles.has(url.pathname)) {
        const [file, type] = staticFiles.get(url.pathname);
        const bytes = await readFile(new URL('./public/' + file, import.meta.url));
        response.writeHead(200, { 'Content-Type': type });
        response.end(bytes);
        return;
      }

      if (method !== 'GET' && headers.origin && headers.origin !== origin) {
        throw new HttpError(403, 'Origine della richiesta non autorizzata.');
      }
      if (url.pathname === '/api/agenda') {
        if (method === 'GET') {
          const { date, start, end } = requestDate(url.searchParams.get('date') ?? undefined);
          json(response, 200, { appointments: store.list(start, end), operatories, date });
          return;
        }
        if (method === 'POST') {
          const body = await parseBody(request);
          const patientName = typeof body.patientName === 'string' ? body.patientName.trim() : '';
          if (!patientName || patientName.length > 100 || typeof body.pattern !== 'string'
            || !/^[X/]{1,108}$/.test(body.pattern)) {
            throw new HttpError(400, 'Inserisci un nome fittizio e una durata valida, da 5 a 540 minuti.');
          }
          const result = store.save({ ...placement(body), patientName, pattern: body.pattern, status: 'scheduled' });
          json(response, 201, saved(result));
          return;
        }
        throw new HttpError(405, 'Metodo non supportato.');
      }

      const appointmentPath = /^\/api\/agenda\/([\da-f-]{36})$/i.exec(url.pathname);
      if (appointmentPath && (method === 'PATCH' || method === 'DELETE')) {
        const [, id] = appointmentPath;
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
      if (error instanceof HttpError) {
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
  const store = createAgendaStore(filename);
  const server = createAgendaServer(store);
  server.once('close', () => store.close());
  server.listen(Number(process.env.AGENDA_PORT ?? 3080), bindAddress, () => {
    console.log('Agenda demo disponibile su http://' + bindAddress + ':' + server.address().port);
  });
}
