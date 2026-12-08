import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { attachPatientStore } from '../patients/store.mjs';
import { attachAccountStore } from './store.mjs';

const header = 'Codice;Descrizione;Prezzo (EUR)';

function openCatalog(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  attachPatientStore(db);
  return { db, account: attachAccountStore(db) };
}

test('previews and applies inserts and updates while preserving archived and unchanged catalog rows', t => {
  const { account } = openCatalog(t);
  account.removeProcedure('DEMO-ESTRAZIONE-SEMPLICE', 1);
  const csv = '\uFEFFCódigo;Descrição;Preço (EUR);Activa\r\n'
    + 'demo-igiene;"Higiene; ""demo""";60,75;Sim\r\n'
    + 'CSV-DEMO;Teste sintético;10.05;Sim\r\n'
    + 'DEMO-VISITA;Visita;40,00;Sim\r\n'
    + 'DEMO-ESTRAZIONE-SEMPLICE;Extração;70,00;Sim\r\n'
    + 'CSV-INATIVA;Inativa;1,00;Não\r\n';
  const preview = account.importProcedures({ csv });
  assert.deepEqual(preview.totals, { create: 1, update: 1, unchanged: 1, skipped: 2, invalid: 0 });
  assert.deepEqual(preview.items[0], {
    row: 2, code: 'DEMO-IGIENE', label: 'Higiene; "demo"', priceCents: 6075,
    action: 'update', oldLabel: 'Igiene', oldCents: 6000,
  });
  assert.equal(account.findActiveProcedure('DEMO-IGIENE').priceCents, 6000);
  assert.equal(account.findActiveProcedure('CSV-DEMO'), undefined);
  const result = account.importProcedures({ csv, expected: preview.expected }, { apply: true });
  assert.deepEqual(result, preview);
  assert.deepEqual({ ...account.findActiveProcedure('DEMO-IGIENE') }, {
    label: 'Higiene; "demo"', priceCents: 6075, version: 2,
  });
  assert.equal(account.findActiveProcedure('CSV-DEMO').priceCents, 1005);
  assert.equal(account.findActiveProcedure('DEMO-VISITA').version, 1);
  assert.equal(account.findActiveProcedure('DEMO-ESTRAZIONE-SEMPLICE'), undefined);
  assert.equal(account.findActiveProcedure('CSV-INATIVA'), undefined);
  assert.throws(() => account.importProcedures({ csv, expected: preview.expected }, { apply: true }), { status: 409 });
});

test('validates malformed input, reports physical CSV rows and blocks a batch containing errors', t => {
  const { account } = openCatalog(t);
  const csv = [
    header,
    'demo-igiene;Descrição;62,99',
    'DEMO-IGIENE;Duplicado;62,99',
    'INVALID;Descrição;1.234,56',
    'COLS;Descrição',
    'MULTILINE;"Primeira linha\nSegunda linha";1,00',
    'NEW;Descrição;15,15',
  ].join('\n');
  const preview = account.importProcedures({ csv });
  assert.deepEqual(preview.items.map(({ row, action }) => ({ row, action })), [
    { row: 2, action: 'update' },
    { row: 3, action: 'invalid' },
    { row: 4, action: 'invalid' },
    { row: 5, action: 'invalid' },
    { row: 6, action: 'invalid' },
    { row: 8, action: 'create' },
  ]);
  assert.throws(() => account.importProcedures({ csv, expected: preview.expected }, { apply: true }), TypeError);
  assert.equal(account.findActiveProcedure('DEMO-IGIENE').priceCents, 6000);
  assert.equal(account.findActiveProcedure('NEW'), undefined);
  for (const bad of [header + '\nX;"Unclosed;1,00', header, 'Codice,Descrizione,Prezzo (EUR)\nX,Y,1.00',
    header + '\nX;A;1,00\n'.repeat(251), header + '\nX;' + 'é'.repeat(24_001) + ';1,00']) {
    assert.throws(() => account.importProcedures({ csv: bad }), TypeError);
  }
});

test('rejects concurrent creates and updates and rolls back earlier rows when a write fails', t => {
  const { db, account } = openCatalog(t);
  const csv = header + '\nCSV-NEW;Una nuova prestazione;73,99\nDEMO-VISITA;Aggiornamento;49,50';
  const { expected } = account.importProcedures({ csv });
  account.updateProcedure('DEMO-VISITA', { label: 'Modifica nel frattempo', priceCents: 4799, version: 1 });
  assert.throws(() => account.importProcedures({ csv, expected }, { apply: true }), { status: 409 });
  assert.equal(account.findActiveProcedure('CSV-NEW'), undefined);
  const csv2 = header + '\nCSV-OTHER;Altra prestazione;73,99\nCSV-NEW;Una nuova prestazione;49,50';
  const concurrent = account.importProcedures({ csv: csv2 });
  account.createProcedure({ code: 'CSV-NEW', label: 'Creata in una seconda sessione', priceCents: 1000 });
  assert.throws(() => account.importProcedures({ csv: csv2, expected: concurrent.expected }, { apply: true }), { status: 409 });
  assert.equal(account.findActiveProcedure('CSV-OTHER'), undefined);
  assert.equal(account.findActiveProcedure('CSV-NEW').priceCents, 1000);
  const next = account.importProcedures({ csv });
  db.exec(`CREATE TRIGGER simulate_catalog_error BEFORE UPDATE ON account_procedure_prices
    WHEN NEW.code = 'DEMO-VISITA' BEGIN SELECT RAISE(ABORT, 'simulated failure'); END`);
  assert.throws(() => account.importProcedures({ csv, expected: next.expected }, { apply: true }), /simulated failure/);
  assert.equal(account.findActiveProcedure('CSV-NEW').priceCents, 1000);
});

test('round-trips the localized catalog export through the authenticated import API', async t => {
  const store = createAgendaStore();
  const localAuth = {
    session(request) {
      const role = request.headers.cookie?.slice('demo-role='.length);
      return role ? { sub: 'synthetic-user', roles: [role] } : null;
    },
  };
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const procedures = '/api/tables/procedures';
  const imports = '/api/tables/procedure-import';
  const initial = { code: 'CSV-API-DEMO', label: 'Descrição; "synthetic"', priceCents: 1529 };
  const request = (path, body, role = 'amministratore', language = 'pt-AO') => fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Origin: base,
      'Accept-Language': language,
      ...(role && { Cookie: 'demo-role=' + role }),
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
  });
  assert.equal((await request(procedures, initial)).status, 201);
  for (const language of ['it-IT', 'pt-PT', 'pt-AO']) {
    const exported = await request(procedures + '.csv', undefined, 'amministratore', language);
    assert.equal(exported.status, 200);
    const csv = await exported.text();
    assert.match(csv, /CSV-API-DEMO;"Descrição; ""synthetic""";15,29;/);
    const result = await request(imports + '/preview', { csv }, 'amministratore', language);
    assert.equal(result.status, 200);
    const preview = await result.json();
    assert.equal(preview.totals.invalid, 0);
    assert.equal(preview.totals.update, 0);
    assert.equal(preview.items.find(item => item.code === initial.code).action, 'unchanged');
  }
  const csv = header + '\nCSV-API-DEMO;Nuovo prezzo;17,07';
  assert.equal((await request(imports + '/preview', { csv }, '')).status, 401);
  assert.equal((await request(imports + '/preview', { csv }, 'contabilita')).status, 403);
  const { expected } = await (await request(imports + '/preview', { csv })).json();
  const applied = await request(imports + '/apply', { csv, expected });
  assert.equal(applied.status, 200);
  assert.equal((await applied.json()).totals.update, 1);
  const list = await (await request(procedures)).json();
  assert.deepEqual(list.procedures.find(item => item.code === initial.code),
    { ...initial, label: 'Nuovo prezzo', priceCents: 1707, version: 2 });
  assert.equal((await request(imports + '/apply', { csv, expected })).status, 409);
});
