import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { statementText } from '../billing/routes.mjs';
import { depositLines } from '../deposits/routes.mjs';
import { quoteText } from '../treatment/quote.mjs';
import { widenChecks } from '../studio/widen-check.mjs';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';
import { currencies, currencyText, limitText, moneyFormat, moneyLimits, plainMoney } from './public/currency.mjs';
import { t, translate, translateError, translateMarkup, translatorFor } from './public/i18n.mjs';
import { portuguese } from './public/messages-pt.mjs';

const localAuth = { session: () => ({ sub: 'local:admin', name: 'Dott. Prova',
  roles: ['amministratore', 'clinico', 'reception', 'contabilita', 'esportazione'] }) };
const code = 'DEMO-VISITA';
const plain = text => text.replace(/[\u00a0\u202f]/g, ' ');

function open(context, options, file) {
  const store = createAgendaStore(file, options);
  let closed = false;
  const close = () => { if (!closed) { closed = true; store.close(); } };
  context.after(close);
  return Object.assign(store, { shut: close });
}

async function serve(context, store) {
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const origin = 'http://127.0.0.1:' + server.address().port;
  return async (path, { method = 'GET', body, language = 'it-IT' } = {}) => {
    const response = await fetch(origin + path, { method,
      headers: { Origin: origin, 'Accept-Language': language, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
    const text = await response.text();
    return { status: response.status, text, data: response.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(text) : null };
  };
}

test('amounts, limits and application texts follow the currency and stay the same in euros', () => {
  assert.equal(plain(moneyFormat('it-IT', 'EUR').format(12345.6)), '12.345,60 €');
  for (const language of ['it-IT', 'pt-PT', 'pt-AO']) assert.match(plain(moneyFormat(language, 'AOA').format(12345.6)), /^12[. ]345,60 Kz$/);
  assert.deepEqual([plainMoney(1250, 'EUR'), plainMoney(1250, 'AOA'), plainMoney(1250n, 'AOA')], ['12,50 €', '12,50 Kz', '12,50 Kz']);
  assert.deepEqual([limitText(moneyLimits('EUR').price, 'EUR'), limitText(moneyLimits('AOA').price, 'AOA')], ['1.000.000 €', '1.000.000.000 Kz']);
  assert.equal(currencyText('Importo in EUR', 'EUR'), 'Importo in EUR');
  assert.equal(currencyText('Prezzo (EUR), 5 €, euro, euros, EUROPA, neuro', 'AOA'), 'Prezzo (Kz), 5 Kz, kwanza, kwanzas, EUROPA, neuro');
  assert.equal(t('Importo in EUR'), 'Importo in EUR');
  assert.equal(translatorFor('it-IT', 'AOA')('Prezzo (EUR)'), 'Prezzo (Kz)');
  assert.equal(translatorFor('pt-AO', 'AOA')('Prezzo (EUR)'), 'Preço (Kz)');
  // Un testo scritto dall'utente non è dell'applicazione e resta com'è.
  assert.equal(translatorFor('it-IT', 'AOA')('Acconto di 5 EUR'), 'Acconto di 5 EUR');
  assert.equal(translatorFor('it-IT', 'AOA')('Paziente: {0}', '5 EUR'), 'Paziente: 5 EUR');
  const markup = '<label title="Prezzo (EUR)">Importo in EUR<input></label>';
  assert.equal(translateMarkup(markup, 'it-IT', false, 'EUR'), markup);
  assert.equal(translateMarkup(markup, 'it-IT', false, 'AOA'), '<label title="Prezzo (Kz)">Importo in Kz<input></label>');
  for (const { rounding } of currencies.values()) assert.equal(rounding.length, 5);
});

test('no source writes euros outside the texts that change with the currency', () => {
  const modules = new URL('../', import.meta.url);
  const left = [];
  for (const entry of readdirSync(modules, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(?:mjs|html)$/.test(entry.name) || /\.test\.mjs$|^messages-pt\.mjs$|^currency\.mjs$|^fatturapa\.mjs$/.test(entry.name)) continue;
    const text = readFileSync(join(entry.parentPath, entry.name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/ .*$/gm, '');
    for (const line of text.split('\n')) {
      // Valori predefiniti, mappa dei caratteri del PDF e nomi di funzioni e tipi di campo.
      const rest = line.replace(/currency = 'EUR'|DEFAULT 'EUR'|\?\? 'EUR'|\['€', 0x80\]|\beuro(?=\(|: | =)|type: 'euro'/g, '');
      if (!/\bEUR\b|€|\beuros?\b/.test(rest)) continue;
      const texts = [...rest.matchAll(/'([^']*)'|>([^<>']+)(?=<|\s*$)/g)].map(match => (match[1] ?? match[2]).trim()).filter(value => /\bEUR\b|€|\beuros?\b/.test(value));
      if (!texts.length || texts.some(value => !Object.hasOwn(portuguese, value))) left.push(entry.name + ': ' + line.trim());
    }
  }
  assert.deepEqual(left, []);
});

test('a new archive takes the initial currency, an existing one keeps its own', context => {
  assert.equal(open(context).studio.settings.get().currency, 'EUR');
  assert.equal(open(context, { defaultCurrency: 'AOA' }).studio.settings.get().currency, 'AOA');
  for (const defaultCurrency of ['USD', 'aoa', 'constructor']) assert.throws(() => createAgendaStore(':memory:', { defaultCurrency }), /valuta iniziale/);
  const directory = mkdtempSync(join(tmpdir(), 'odw-currency-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'agenda.sqlite');
  open(context, {}, file).shut();
  const reopened = open(context, { defaultCurrency: 'AOA' }, file);
  assert.equal(reopened.studio.settings.get().currency, 'EUR');
  reopened.shut();
  // Archivio precedente alle impostazioni dello studio: con importi già registrati resta in euro.
  for (const [name, expected] of [['vuoto', 'AOA'], ['movimenti', 'EUR']]) {
    const old = join(directory, name + '.sqlite');
    const store = open(context, {}, old);
    const patient = store.patients.create({ firstName: 'Ada', lastName: 'Archivio' });
    if (expected === 'EUR') store.account.add(patient.id, { kind: 'debit', amountCents: 5000, date: '2026-01-10', label: 'Prova' });
    store.shut();
    const db = new DatabaseSync(old);
    db.exec('DROP TABLE studio_settings');
    db.close();
    const migrated = open(context, { defaultCurrency: 'AOA' }, old);
    assert.equal(migrated.studio.settings.get().currency, expected, name);
    migrated.shut();
  }
});

test('the currency changes only before amounts are recorded and only between known currencies', context => {
  const store = open(context);
  const { settings } = store.studio;
  const change = (currency, version = settings.get().version) => settings.save({ timeZone: 'Africa/Luanda', currency, version });
  assert.equal(settings.currencyLocked(), false, 'il listino iniziale non blocca la scelta');
  for (const currency of ['USD', 'eur', 1, {}]) assert.throws(() => change(currency), TypeError);
  assert.equal(change('AOA').currency, 'AOA');
  assert.equal(settings.save({ timeZone: 'Africa/Luanda', version: 2 }).currency, 'AOA', 'senza indicazioni resta la valuta attuale');
  assert.throws(() => change('EUR', 1), { status: 409, message: /impostazioni sono cambiate/ });
  assert.equal(change('EUR').currency, 'EUR');
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Valuta' });
  assert.equal(settings.currencyLocked(), false);
  store.account.add(patient.id, { kind: 'debit', amountCents: 5000, date: '2026-01-10', label: 'Prova' });
  assert.equal(settings.currencyLocked(), true);
  const { version } = settings.get();
  assert.throws(() => change('AOA'), { status: 409, message: /contiene già importi/ });
  assert.deepEqual([settings.get().currency, settings.get().version], ['EUR', version]);
  assert.equal(change('EUR').version, version + 1, 'le altre impostazioni si salvano ancora');
});

test('treatment plans and patient amounts block the change of currency too', context => {
  const planned = open(context);
  const patient = planned.patients.create({ firstName: 'Ada', lastName: 'Piano' });
  planned.treatment.create(patient.id, { title: 'Piano', lines: [{ code, quantity: 1, priority: 'normal' }] });
  assert.equal(planned.studio.settings.currencyLocked(), true);

  const extra = open(context);
  const person = extra.patients.create({ firstName: 'Ada', lastName: 'Campo' });
  const field = extra.patientFields.definitions.save({ name: 'Deposito', type: 'currency' });
  assert.equal(extra.studio.settings.currencyLocked(), false);
  extra.patientFields.save(person.id, { values: { [field.id]: 1000 } }, 'Prova');
  assert.equal(extra.studio.settings.currencyLocked(), true);
});

test('kwanza prices fit plans, price lists and hourly goals while euro limits do not change', context => {
  for (const [currency, factor] of [['EUR', 1], ['AOA', 1000]]) {
    const store = open(context, { defaultCurrency: currency });
    const patient = store.patients.create({ firstName: 'Ada', lastName: 'Limiti' });
    const plan = unitCents => store.treatment.create(patient.id, { title: 'Piano', lines: [{ code, quantity: 1, priority: 'normal', unitCents }] });
    const price = 100_000_000 * factor;
    assert.equal(plan(price).lines[0].unitCents, price);
    assert.throws(() => plan(price + 1), /prezzo unitario/);
    const schedules = store.account.feeSchedules;
    const id = schedules.save({ name: 'Convenzione' });
    schedules.setPrices(id, { version: 1, prices: [{ code, priceCents: price }] });
    const message = 'Inserisci un prezzo da 0,01 a ' + (factor === 1 ? '1.000.000 €' : '1.000.000.000 Kz') + ', oppure lascialo vuoto per usare il listino dello studio.';
    assert.throws(() => schedules.setPrices(id, { version: 2, prices: [{ code, priceCents: price + 1 }] }), { message });
    assert.match(translateError('pt-PT', message, currency), factor === 1 ? /^Introduza um preço de 0,01 a 1\.000\.000 € ou/ : /a 1\.000\.000\.000 Kz ou/);
    store.availability.addProvider('Dott. Prova');
    const provider = store.availability.providers()[0];
    const goal = 10_000_000 * factor;
    const save = hourlyGoalCents => store.availability.saveProvider({ ...store.availability.providers()[0], id: provider.id, hourlyGoalCents });
    save(goal);
    assert.equal(store.availability.providers()[0].hourlyGoalCents, goal);
    assert.throws(() => save(goal + 1), { message: factor === 1 ? /tra 0 e 100\.000 €\.$/ : /tra 0 e 100\.000\.000 Kz\.$/ });
  }
});

test('an archive created before this version keeps its rows and accepts kwanza prices', context => {
  const directory = mkdtempSync(join(tmpdir(), 'odw-currency-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'agenda.sqlite');
  const before = open(context, {}, file);
  const patient = before.patients.create({ firstName: 'Ada', lastName: 'Archivio' });
  before.treatment.create(patient.id, { title: 'Piano', lines: [{ code, quantity: 2, priority: 'normal', unitCents: 4321 }] });
  before.availability.addProvider('Dott. Prova');
  const schedule = before.account.feeSchedules.save({ name: 'Convenzione', copyFrom: 'studio' });
  before.shut();

  const tables = ['treatment_plan_lines', 'fee_schedule_prices', 'agenda_providers'];
  const image = db => tables.map(name => db.prepare(`SELECT rowid AS row_number, * FROM ${name} ORDER BY rowid`).all());
  const schema = db => db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all().map(row => ({ ...row, sql: row.sql.replace(/^CREATE TABLE "?(\w+)"?/, 'CREATE TABLE $1') }));
  // Riporta l'archivio alla forma precedente: limiti in euro e nessuna valuta.
  let db = new DatabaseSync(file);
  const current = schema(db);
  widenChecks(db, tables[0], [['AND 100000000000)', 'AND 100000000)']]);
  widenChecks(db, tables[1], [['AND 100000000000)', 'AND 100000000)']]);
  widenChecks(db, tables[2], [['AND 10000000000)', 'AND 10000000)']]);
  db.exec('ALTER TABLE studio_settings DROP COLUMN currency');
  assert.throws(() => db.exec('UPDATE treatment_plan_lines SET unit_cents = 100000001'), /CHECK/);
  const rows = image(db);
  assert.ok(rows.every(list => list.length));
  db.close();

  const after = open(context, { defaultCurrency: 'AOA' }, file);
  assert.equal(after.studio.settings.get().currency, 'EUR', 'un archivio esistente resta in euro');
  assert.equal(after.treatment.list(patient.id)[0].lines[0].unitCents, 4321);
  assert.equal(after.account.feeSchedules.get(schedule).name, 'Convenzione');
  after.shut();
  db = new DatabaseSync(file);
  assert.deepEqual(image(db), rows);
  assert.deepEqual(schema(db).filter(row => row.tbl_name !== 'studio_settings'), current.filter(row => row.tbl_name !== 'studio_settings'));
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  db.exec('UPDATE treatment_plan_lines SET unit_cents = 100000000000');
  assert.throws(() => db.exec('UPDATE treatment_plan_lines SET unit_cents = 100000000001'), /CHECK/);
  db.close();
});

test('pages, session, files and settings of a kwanza studio carry the currency', async context => {
  const store = open(context, { defaultCurrency: 'AOA' });
  const request = await serve(context, store);
  for (const [language, amount] of [['it-IT', 'Importo in Kz'], ['pt-AO', 'Montante em Kz']]) {
    const page = await request('/', { language });
    assert.match(page.text, new RegExp('<html lang="' + language + '" data-currency="AOA">'));
    assert.doesNotMatch(page.text, /\bEUR\b|€/);
    assert.equal(translatorFor(language, 'AOA')('Importo in EUR'), amount);
  }
  assert.equal((await request('/currency.mjs')).status, 200);
  assert.equal((await request('/api/session')).data.studio.currency, 'AOA');

  const list = await request('/api/tables/procedures.csv', { language: 'pt-AO' });
  assert.match(list.text, /Preço \(Kz\)/);
  const imported = csv => request('/api/tables/procedure-import/preview', { method: 'POST', body: { csv } });
  assert.equal((await imported(list.text)).status, 200, 'il listino scaricato si importa di nuovo');
  assert.equal((await imported('Codice;Descrizione;Prezzo (AOA)\nX-1;Prova;25000\n')).status, 200);
  const refused = await imported('Codice;Descrizione;Prezzo (EUR)\nX-1;Prova;25\n');
  assert.deepEqual([refused.status, refused.data.error], [400, 'Il CSV deve contenere le colonne Codice, Descrizione e Prezzo (Kz).']);

  const from = '2026-01-01';
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Kwanza' });
  const { settings } = (await request('/api/tables/studio')).data;
  assert.deepEqual([settings.currency, settings.currencyLocked], ['AOA', false]);
  store.account.add(patient.id, { kind: 'debit', amountCents: 2_500_000, date: from, label: 'Prova' });
  const locked = await request('/api/tables/studio', { method: 'PUT', language: 'pt-PT', body: { ...settings, currency: 'EUR' } });
  assert.deepEqual([locked.status, locked.data.error], [409, 'A moeda não pode ser alterada: o arquivo já contém montantes, que não são convertidos.']);
  assert.equal((await request('/api/tables/studio')).data.settings.currencyLocked, true);

  const query = '?from=' + from + '&to=' + from;
  assert.match((await request('/api/reports.csv' + query + '&format=spreadsheet')).text, /Addebitato \(Kz\)/);
  assert.match((await request('/api/reports.csv' + query + '&type=payments&format=spreadsheet')).text, /\(Kz\)/);
  assert.match((await request('/api/reports/charts.csv?metric=income&from=' + from + '&to=2026-01-31&format=spreadsheet')).text, /\(Kz\)/);
});

test('euro pages and price lists are unchanged', async context => {
  const request = await serve(context, open(context));
  const page = await request('/');
  assert.match(page.text, /<html lang="it-IT">/);
  assert.match((await request('/api/tables/procedures.csv')).text, /^Codice;Descrizione;Prezzo \(EUR\);Attiva\r\n/);
  assert.equal((await request('/api/tables/procedure-import/preview', { method: 'POST', body: { csv: 'Codice;Descrizione;Prezzo (Kz)\nX-1;Prova;25\n' } })).status, 400);
});

test('quotes, statements and deposit slips are written in kwanzas', () => {
  const translator = label => translate('pt-AO', label);
  const plan = { title: 'Plano', version: 1, createdAt: '2026-01-10T00:00:00Z', totalCents: 2_500_000,
    lines: [{ code, label: 'Visita', tooth: '', quantity: 1, unitCents: 2_500_000, totalCents: 2_500_000 }] };
  const statement = { openingCents: 0, closingCents: 2_500_000, entries: [{ date: '2026-01-10', label: 'Prova', kind: 'debit', amountCents: 2_500_000 }] };
  const texts = [
    quoteText(plan, { language: 'pt-AO', currency: 'AOA' }),
    statementText({ intro: 'Prova', members: [{ patient: { firstName: 'Ada', lastName: 'Kwanza' }, statement }], closingCents: 2_500_000, insuranceCents: 100, dueCents: 2_499_900 },
      { translate: translator, fill: text => text, currency: 'AOA' }),
    depositLines({ date: '2026-01-10', totalCents: 2_500_000, items: [{ date: '2026-01-10', name: 'Ada', method: 'cash', amountCents: 2_500_000 }] },
      { translate: translator, methodName: value => value, currency: 'AOA' }).join('\n'),
  ].map(plain);
  for (const text of texts) {
    assert.match(text, /25[. ]?000,00 Kz/);
    assert.doesNotMatch(text, /€|EUR/);
  }
});

test('the Italian electronic invoice is refused when amounts are not in euros', async context => {
  const store = open(context, { defaultCurrency: 'AOA' });
  const request = await serve(context, store);
  store.studio.profile.save({ ...store.studio.profile.get(), name: 'Studio Prova', street: 'Via Prova 1', postalCode: '00100', city: 'Roma', province: 'RM', vatNumber: '12345678903' });
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Fattura' });
  const entry = store.account.add(patient.id, { kind: 'debit', amountCents: 5000, date: '2026-01-10', label: 'Prova' });
  const invoices = '/api/patients/' + patient.id + '/account/invoices';
  const issued = await request(invoices, { method: 'POST', body: { entryIds: [entry.id], date: '2026-01-10', holderKind: 'company', holderName: 'Società Prova',
    holderVatNumber: '12345678903', holderStreet: 'Via Prova 2', holderPostalCode: '00100', holderCity: 'Roma' } });
  assert.equal(issued.status, 201, issued.text);
  const [invoice] = issued.data.invoices;
  const xml = await request(invoices + '/' + invoice.id + '/fatturapa.xml', { language: 'pt-PT' });
  assert.deepEqual([xml.status, xml.data.error], [409, 'A fatura eletrónica italiana só pode ser emitida quando a moeda do consultório é o Euro.']);
  const message = 'La fattura elettronica italiana si emette solo quando la valuta dello studio è Euro.';
  assert.throws(() => store.sdi.submit(patient.id, invoice.id, { document: 'invoice', version: invoice.version },
    { issuer: () => store.studio.profile.invoiceIssuer({}), actor: 'Prova' }), { status: 409, message });
  assert.equal((await request('/api/account/sdi')).data.issuer.problem, message);
});

test('the server refuses an unknown initial currency', async () => {
  await assert.rejects(promisify(execFile)(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], {
    timeout: 20_000, env: { ...process.env, AGENDA_DB: ':memory:', AGENDA_PORT: '1', OPENDENTAL_AUTH: 'demo', OPENDENTAL_CURRENCY: 'USD' },
  }), /valuta iniziale dello studio/);
});
