import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { attachPatientStore } from '../patients/store.mjs';
import { attachAccountStore } from './store.mjs';

function open(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const patients = attachPatientStore(db);
  return { db, patients, account: attachAccountStore(db) };
}

test('records each catalog mutation and restores archived snapshots while preserving existing charges', t => {
  const { account, patients } = open(t);
  const { id } = patients.create({ firstName: 'Ana', lastName: 'Demo' });
  const code = 'HISTORY-DEMO';
  const actor = 'local:synthetic';
  account.createProcedure({ code, label: 'Prestazione sintetica', priceCents: 1015 }, actor);
  const charge = account.add(id, { kind: 'debit', procedureCode: code, amountCents: 1015, date: '2026-03-10' });
  account.updateProcedure(code, { version: 1, label: 'Descrizione rivista', priceCents: 1020 }, actor);
  account.removeProcedure(code, 2, actor);
  assert.equal(account.findActiveProcedure(code), undefined);
  account.restoreProcedure(code, 3, actor);
  const csv = 'Codice;Descrizione;Prezzo (EUR)\nHISTORY-DEMO;Descrizione CSV;11,00\nNEW-DEMO;Prestazione da CSV;20,00';
  const { expected } = account.importProcedures({ csv });
  account.importProcedures({ csv, expected }, { apply: true, actor });
  const bulk = { percentBps: 1000, codes: [code] };
  const preview = account.adjustPrices(bulk);
  assert.equal(account.procedureHistory(code).version, 5);
  account.adjustPrices({ ...bulk, versions: preview.items }, { apply: true, actor });
  const restored = account.restoreProcedureRevision(code, { version: 6, sourceVersion: 3 }, actor);
  assert.equal(restored.version, 7);
  assert.equal(restored.revisions[0].active, false);
  assert.equal(restored.revisions[0].priceCents, 1020);
  assert.equal(restored.revisions[0].sourceVersion, 3);
  assert.equal(account.findActiveProcedure(code), undefined);
  assert.equal(account.restoreProcedureRevision(code, { version: 7, sourceVersion: 3 }, actor).version, 7);
  const active = account.restoreProcedureRevision(code, { version: 7, sourceVersion: 1 }, actor);
  assert.equal(active.version, 8);
  assert.equal(active.revisions[0].active, true);
  assert.deepEqual(active.revisions.map(item => item.operation), [
    'restored', 'restored', 'batch-price', 'imported', 'reactivated', 'deactivated', 'edited', 'created',
  ]);
  assert.ok(active.revisions.every(item => item.actor === actor));
  assert.equal(account.procedureHistory('NEW-DEMO').revisions[0].operation, 'imported');
  assert.equal(account.findActiveProcedure(code).priceCents, 1015);
  assert.deepEqual(account.get(id).entries, [charge]);
});

test('captures an accurate baseline in a legacy database and paginates without repeating entries', t => {
  const { db, account } = open(t);
  const code = 'DEMO-VISITA';
  account.updateProcedure(code, { version: 1, label: 'Valore preesistente', priceCents: 4321 });
  account.removeProcedure(code, 2);
  db.exec('DROP TABLE account_procedure_revisions');
  db.exec('ALTER TABLE account_procedure_prices DROP COLUMN category');
  const migrated = attachAccountStore(db);
  const initial = migrated.procedureHistory(code);
  assert.equal(initial.version, 3);
  assert.equal(initial.revisions[0].category, '');
  assert.deepEqual(initial.revisions.map(({ version, label, priceCents, active, operation, actor }) =>
    ({ version, label, priceCents, active, operation, actor })), [
    { version: 3, label: 'Valore preesistente', priceCents: 4321, active: false, operation: 'baseline', actor: null },
  ]);
  assert.throws(() => migrated.restoreProcedureRevision(code, { version: 3, sourceVersion: 2 }), { status: 404 });
  migrated.restoreProcedure(code, 3);
  for (let version = 4; version <= 28; version++) {
    migrated.updateProcedure(code, { version, label: 'Revisione ' + version, priceCents: 1000 + version });
  }
  const first = migrated.procedureHistory(code);
  const second = migrated.procedureHistory(code, first.nextBefore);
  assert.deepEqual([...first.revisions, ...second.revisions].map(item => item.version),
    Array.from({ length: 27 }, (_, index) => 29 - index));
  assert.equal(second.nextBefore, null);
});

test('preserves assigned categories during price changes and restores category-only revisions', t => {
  const { account } = open(t);
  const code = 'CATEGORIA-DEMO';
  const label = 'Prestazione sintetica';
  const listCategory = () => account.listProcedures({ includeCategory: true }).find(item => item.code === code).category;
  assert.throws(() => account.createProcedure({ code, label, priceCents: 1000, category: 'A'.repeat(61) }), TypeError);
  account.createProcedure({ code, label, priceCents: 1000, category: '  Diagnostica  ' });
  assert.equal(listCategory(), 'Diagnostica');
  assert.equal('category' in account.listProcedures().find(item => item.code === code), false);
  const csv = 'Codice;Descrizione;Prezzo (EUR)\nCATEGORIA-DEMO;Prestazione sintetica;20,00';
  const { expected } = account.importProcedures({ csv });
  account.importProcedures({ csv, expected }, { apply: true });
  const bulk = { percentBps: 1000, codes: [code] };
  account.adjustPrices({ ...bulk, versions: account.adjustPrices(bulk).items }, { apply: true });
  assert.equal(listCategory(), 'Diagnostica');
  account.updateProcedure(code, { version: 3, label, priceCents: 2200, category: 'Prevenzione' });
  assert.equal(listCategory(), 'Prevenzione');
  const result = account.restoreProcedureRevision(code, { version: 4, sourceVersion: 3 });
  assert.equal(result.version, 5);
  assert.equal(result.revisions[0].category, 'Diagnostica');
  assert.equal(listCategory(), 'Diagnostica');
  account.updateProcedure(code, { version: 5, label, priceCents: 2200, category: '' });
  assert.equal(listCategory(), undefined);
  assert.equal(account.procedureHistory(code).revisions[0].category, '');
});

test('rolls back catalog writes if revision storage fails and invalidates bulk previews if an item is archived', t => {
  const { db, account } = open(t);
  const [first, second] = ['DEMO-VISITA', 'DEMO-IGIENE'];
  const adjustment = { percentBps: 1000, codes: [first, second] };
  const { items } = account.adjustPrices(adjustment);
  account.removeProcedure(second, 1);
  assert.throws(() => account.adjustPrices({ ...adjustment, versions: items }, { apply: true }), { status: 409 });
  assert.equal(account.procedureHistory(first).revisions.length, 1);
  account.restoreProcedure(second, 2);
  const next = account.adjustPrices(adjustment);
  db.exec(`CREATE TRIGGER reject_second_revision BEFORE INSERT ON account_procedure_revisions
    WHEN NEW.code = 'DEMO-IGIENE' BEGIN SELECT RAISE(ABORT, 'revision failure'); END`);
  assert.throws(() => account.adjustPrices({ ...adjustment, versions: next.items }, { apply: true }), /revision failure/);
  assert.equal(account.findActiveProcedure(first).priceCents, 4000);
  assert.equal(account.findActiveProcedure(second).priceCents, 6000);
  assert.equal(account.procedureHistory(first).revisions.length, 1);
  assert.equal(account.procedureHistory(second).revisions.length, 3);
});

test('serializes competing restores via HTTP and uses the authenticated operator on the revision', async t => {
  const store = createAgendaStore();
  const localAuth = {
    session(request) {
      const role = request.headers.cookie?.slice('demo-role='.length);
      return role ? { sub: 'local:synthetic', roles: [role] } : null;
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
  const code = 'DEMO-VISITA';
  const path = '/api/tables/procedure-history/' + code;
  const request = (path, method, body, role = 'amministratore') => fetch(base + path, {
    method,
    headers: {
      Origin: base,
      'Accept-Language': 'pt-PT',
      ...(role && { Cookie: 'demo-role=' + role }),
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
  });
  assert.equal((await request(path, 'GET', null, '')).status, 401);
  assert.equal((await request(path, 'GET', null, 'clinico')).status, 403);
  const edits = '/api/tables/procedures/' + code;
  assert.equal((await request(edits, 'PATCH', { version: 1, label: 'Revisao 2', priceCents: 5500, category: 'Diagnóstico' })).status, 400,
    'la categoria deve esistere nelle Definizioni');
  store.studio.definitions.save('procedure-category', { name: 'Diagnóstico', position: 20 });
  const category = await request(edits, 'PATCH', { version: 1, label: 'Revisao 2', priceCents: 5500, category: 'Diagnóstico' });
  assert.equal(category.status, 200);
  assert.equal((await category.json()).procedures.find(item => item.code === code).category, 'Diagnóstico');
  const csv = await (await request('/api/tables/procedures.csv', 'GET')).text();
  assert.doesNotMatch(csv, /(?:Categoria|Diagnóstico)/);
  assert.equal((await request(edits, 'PATCH', { version: 2, label: 'Revisao 3', priceCents: 6000 })).status, 200);
  const replies = await Promise.all([1, 2].map(sourceVersion => request(path, 'POST', { version: 3, sourceVersion, actor: 'forged' })));
  assert.deepEqual(replies.map(response => response.status).sort(), [200, 409]);
  const { version, revisions } = await (await request(path, 'GET')).json();
  assert.equal(version, 4);
  assert.deepEqual(revisions.map(item => item.version), [4, 3, 2, 1]);
  assert.equal(revisions[0].operation, 'restored');
  assert.equal(revisions[0].actor, 'local:synthetic');
});
