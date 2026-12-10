import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { attachPatientStore } from '../patients/store.mjs';
import { attachAccountStore } from './store.mjs';

const date = '2024-02-29';
const nextDate = '2024-03-01';
const actor = { name: 'Operatore fittizio' };
const debit = { kind: 'debit', label: 'Visita di prova', amountCents: 5000, date };
const payment = { kind: 'payment', label: 'Incasso di prova', amountCents: 3000, date, method: 'cash' };

function open(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const patients = attachPatientStore(db);
  const first = patients.create({ firstName: 'Ada', lastName: 'Demo' }).id;
  const second = patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  return { db, first, second, account: attachAccountStore(db) };
}

test('previews candidates, saves only selected statements atomically and reprints the saved balances', t => {
  const { db, first, second, account } = open(t);
  account.add(first, debit);
  account.add(second, { ...debit, date: nextDate });
  const batches = account.statementBatches;
  assert.deepEqual(batches.preview({ to: date, query: 'demo ada' }).patients.map(item => item.id), [first]);
  assert.throws(() => batches.create({ from: date, to: date, patientIds: [first, second] }, actor), { status: 409 });
  assert.deepEqual(batches.list(), []);
  const batch = batches.create({ from: date, to: nextDate, patientIds: [first, second] }, actor);
  assert.deepEqual(batch.statements.map(({ statement }) => [statement.openingCents, statement.closingCents]),
    [['0', '5000'], ['0', '5000']]);
  account.add(first, payment);
  const reopened = attachAccountStore(db).statementBatches;
  assert.deepEqual(reopened.get(batch.id), batch);
  assert.equal(reopened.list()[0].patientCount, 2);
  assert.equal(reopened.list()[0].actor, actor.name);
  assert.equal('statements' in reopened.list()[0], false);
});

test('closes the day with reconciled deposits and rejects stale totals and further postings', t => {
  const { account, db, first, second } = open(t);
  account.add(first, debit);
  account.add(first, payment);
  const { version } = account.dailyClose.get(date);
  const refund = account.add(first, { ...payment, kind: 'refund', amountCents: 500, note: 'Rimborso demo' });
  account.reverse(first, refund.id, { date, note: 'Storno rimborso demo' });
  const extra = account.add(second, { ...payment, amountCents: 800, method: 'card' });
  account.reverse(second, extra.id, { date, note: 'Storno incasso demo' });
  account.add(first, { ...payment, kind: 'adjustment', method: undefined, amountCents: 50, note: 'Sconto demo' });
  const updated = account.dailyClose.get(date);
  assert.notEqual(updated.version, version);
  assert.deepEqual(updated.totals, [
    { method: 'card', incomingCents: '800', outgoingCents: '800', netCents: '0' },
    { method: 'cash', incomingCents: '3500', outgoingCents: '500', netCents: '3000' },
  ]);
  assert.throws(() => account.dailyClose.create({ date, version }, actor), { status: 409 });
  assert.throws(() => account.dailyClose.create({ date, version: updated.version,
    deposits: [{ method: 'cash', amountCents: 2000, reference: '' }, { method: 'cash', amountCents: 1001, reference: '' }] }, actor),
  /supera l’incasso netto/);
  const deposits = [{ method: 'cash', amountCents: 2000, reference: 'Distinta di prova' }];
  const closed = account.dailyClose.create({ date, version: updated.version, deposits }, actor);
  assert.deepEqual(closed.deposits, deposits);
  assert.deepEqual(attachAccountStore(db).dailyClose.get(date), closed);
  assert.throws(() => account.dailyClose.create({ date, version: updated.version, deposits }, actor), { status: 409 });
  assert.throws(() => account.add(first, payment), { status: 409 });
  assert.equal(account.add(first, { ...payment, date: nextDate }).date, nextDate);
});

test('restricts batch exports and daily closures to the accounting role', async t => {
  const store = createAgendaStore();
  const localAuth = { session: request => ({
    sub: 'synthetic', name: actor.name, roles: [request.headers.cookie === 'account=1' ? 'contabilita' : 'reception'],
  }) };
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const send = (path, body, accounting = false) => fetch(origin + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Origin: origin, Cookie: accounting ? 'account=1' : '', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Demo' }).id;
  store.account.add(patient, payment);
  assert.equal((await send('/api/account/statements')).status, 403);
  assert.equal((await send('/api/account/daily-close?date=' + date)).status, 403);
  const body = { from: date, to: date, patientIds: [patient] };
  assert.equal((await send('/api/account/statements', body)).status, 403);
  const created = await send('/api/account/statements', body, true);
  assert.equal(created.status, 201);
  const { batch } = await created.json();
  assert.equal((await send('/api/account/statements?batch=' + batch.id)).status, 403);
  const preview = await send('/api/account/daily-close?date=' + date, undefined, true);
  const { day } = await preview.json();
  assert.equal((await send('/api/account/daily-close', { date, version: day.version }, true)).status, 201);
});
