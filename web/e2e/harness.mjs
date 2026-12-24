import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { createAgendaServer } from '../modules/agenda/server.mjs';
import { createAgendaStore } from '../modules/agenda/store.mjs';
import { today as studioToday } from '../modules/agenda/public/studio-zone.mjs';

// Avvia la demo in memoria e un Chrome senza interfaccia. Usa il Chrome installato (canale 'chrome')
// oppure l'eseguibile indicato in OPENDENTAL_E2E_BROWSER. serverOptions può anche essere una funzione dell'archivio,
// per usare gli utenti di Gestione › Utenti e gruppi (store.access.directory).
// Le opzioni del browser consentono di usare fotocamera e autorizzazioni simulate nei test.
export async function startDemo(context, serverOptions = {}, { args = [], permissions = [], file = ':memory:' } = {}) {
  // Ogni risorsa registra subito la propria chiusura: se un passaggio successivo fallisce (per esempio Chrome non si
  // avvia) il processo dei test termina comunque. Si chiude nell'ordine inverso.
  const cleanup = [];
  context.after(async () => {
    const failures = [];
    for (const close of cleanup.reverse()) await Promise.resolve().then(close).catch(error => failures.push(error));
    if (failures.length) throw failures[0];
  });
  const store = createAgendaStore(file);
  cleanup.push(() => store.close());
  const server = createAgendaServer(store, typeof serverOptions === 'function' ? await serverOptions(store) : serverOptions);
  cleanup.push(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const executablePath = process.env.OPENDENTAL_E2E_BROWSER;
  const browser = await chromium.launch({ headless: process.env.OPENDENTAL_E2E_HEADED !== '1', args,
    ...(executablePath ? { executablePath } : { channel: 'chrome' }) });
  cleanup.push(() => browser.close());
  const browserContext = await browser.newContext({ baseURL: origin, locale: 'it-IT', timezoneId: 'UTC', acceptDownloads: true, permissions });
  const page = await browserContext.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  async function api(path, { method = 'GET', body } = {}) {
    const response = await page.request.fetch(path, { method, headers: { Origin: origin }, ...(body !== undefined && { data: body }) });
    const data = response.headers()['content-type']?.startsWith('application/json') ? await response.json() : await response.text();
    if (!response.ok()) throw new Error(method + ' ' + path + ' → ' + response.status() + ' ' + JSON.stringify(data));
    return data;
  }
  return { origin, page, api, errors, store };
}

// Data odierna nel fuso dello studio della demo (Europe/Rome).
export function today() {
  return studioToday('Europe/Rome');
}

// Colonna delle azioni: in Agenda e Report parte chiusa.
export async function openActions(page) {
  if (await page.locator('#context-panel').isHidden()) await page.locator('#context-toggle').click();
}

// Ricerca rapida della barra del paziente: si resta nel modulo aperto.
export async function selectPatient(page, query) {
  await page.locator('#patient-quick-query').fill(query);
  await page.locator('#patient-quick-search button[type="submit"]').click();
  await page.locator('button[data-quick-patient]').first().click();
}
