import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';
import { editionText, productionTexts } from './public/edition.mjs';
import { t, translate, translateMarkup } from './public/i18n.mjs';
import { portuguese } from './public/messages-pt.mjs';

const demoWords = /dimostrativ|fittizi|Demo ·/i;
const modules = new URL('../', import.meta.url);
const sources = readdirSync(modules, { recursive: true, withFileTypes: true })
  .filter(entry => entry.isFile() && /\.(?:mjs|html)$/.test(entry.name) && !/\.test\.mjs$|^messages-pt\.mjs$|^edition\.mjs$/.test(entry.name))
  .map(entry => ({ name: entry.name, text: readFileSync(entry.parentPath + '/' + entry.name, 'utf8') }));
const localAuth = { session: () => ({ sub: 'local:admin', name: 'Dott. Prova', roles: ['amministratore', 'clinico', 'reception'] }) };

async function open(context, options) {
  const store = createAgendaStore(':memory:');
  const server = createAgendaServer(store, options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  return { store, get: (path, language = 'it-IT') => fetch('http://127.0.0.1:' + server.address().port + path, { headers: { 'Accept-Language': language } }) };
}

test('every demo text of the application has a production text, translated into Portuguese', () => {
  const used = new Set();
  const left = [];
  for (const { name, text } of sources) {
    let rest = text.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s\/\/ .*$/gm, '');
    for (const key of productionTexts.keys()) {
      // Solo il testo intero di una stringa o di un elemento: un testo più lungo non verrebbe sostituito.
      const whole = new RegExp('([\'>]\\s*)' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=\\s*(?:[\'<]|\\r?\\n))', 'g');
      rest = rest.replace(whole, (match, before) => { used.add(key); return before; });
    }
    left.push(...rest.split('\n').filter(line => demoWords.test(line)).map(line => name + ': ' + line.trim()));
  }
  assert.deepEqual(left, []);
  assert.deepEqual([...productionTexts.keys()].filter(key => !used.has(key)), []);
  for (const text of productionTexts.values()) {
    assert.doesNotMatch(text, /dimostrativ|fittizi|simulat|demo/i);
    if (text) assert.ok(Object.hasOwn(portuguese, text), text);
  }
});

test('production texts replace only whole demo texts and leave the demo unchanged', () => {
  assert.equal(editionText('Pagamento simulato', true), 'Pagamento');
  assert.equal(editionText('Pagamento simulato', false), 'Pagamento simulato');
  assert.equal(editionText('Nota: Pagamento simulato', true), 'Nota: Pagamento simulato');
  assert.equal(t('Pagamento simulato'), 'Pagamento simulato');
  const markup = '<p class="muted">Usa soltanto dati fittizi.</p><label>File dimostrativi\n  <input></label>';
  assert.equal(translateMarkup(markup, 'it-IT', false), markup);
  assert.equal(translateMarkup(markup, 'it-IT', true), '<p class="muted"></p><label>File\n  <input></label>');
  assert.equal(translateMarkup(markup, 'pt-PT', true), '<p class="muted"></p><label>' + translate('pt-PT', 'File') + '\n  <input></label>');
});

test('pages carry the edition and lose the demo texts only in production', async context => {
  const demo = await open(context, { localAuth });
  const production = await open(context, { localAuth, production: true });
  for (const [language, words] of [['it-IT', demoWords], ['pt-PT', /demonstra|fict[ií]ci|Demo ·/i]]) {
    const before = await (await demo.get('/', language)).text();
    assert.match(before, words);
    assert.doesNotMatch(before, /data-edition/);
    const after = await (await production.get('/', language)).text();
    assert.match(after, new RegExp('<html lang="' + language + '" data-edition="production">'));
    assert.doesNotMatch(after, words);
  }
  assert.equal((await production.get('/edition.mjs')).status, 200);
});

test('letters in production carry no demo footer and no demo studio name', async context => {
  for (const production of [false, true]) {
    const { store, get } = await open(context, { localAuth, production });
    const patient = store.patients.create({ firstName: 'Ada', lastName: 'Produzione' });
    for (const [language, studio] of [['it-IT', 'Studio odontoiatrico'], ['pt-PT', 'Clínica dentária']]) {
      const { paragraphs } = await (await get('/api/patients/' + patient.id + '/letters?template=postop', language)).json();
      const text = paragraphs.join('\n');
      assert.equal(/dimostrativ|fittizi|demonstra|fict[ií]ci/i.test(text), !production, text);
      assert.equal(paragraphs[0] === studio, production, paragraphs[0]);
      assert.equal(paragraphs.at(-1) === 'Dott. Prova', production);
    }
  }
});

test('production requires sign-in and a valid edition', async () => {
  const store = createAgendaStore(':memory:');
  try {
    assert.throws(() => createAgendaServer(store, { production: true }), /modalità di produzione richiede l’accesso/);
  } finally {
    store.close();
  }
  const run = env => promisify(execFile)(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], {
    timeout: 20_000, env: { ...process.env, AGENDA_DB: ':memory:', AGENDA_PORT: '1', OPENDENTAL_AUTH: 'demo', ...env },
  });
  await assert.rejects(run({ OPENDENTAL_EDITION: 'prova' }), /OPENDENTAL_EDITION deve essere demo o production/);
  await assert.rejects(run({ OPENDENTAL_EDITION: 'production' }), /modalità di produzione richiede l’accesso/);
});
