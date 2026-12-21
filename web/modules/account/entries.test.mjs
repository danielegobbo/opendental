import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';

const date = '2024-02-29';
const nextDate = '2024-03-01';

function open(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Demo' }).id;
  const other = store.patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  const provider = store.availability.addProvider('Dott.ssa Prova');
  return { store, account: store.account, patient, other, provider };
}

const charge = (account, patient, amountCents = 10000, label = 'Visita di prova') =>
  account.add(patient, { kind: 'debit', label, amountCents, date });

test('records adjustments that raise or lower the balance, by direction or by type', t => {
  const { store, account, patient } = open(t);
  const credit = account.add(patient, { kind: 'adjustment', label: 'Sconto', amountCents: 1000, date, note: 'Cortesia', adjustmentType: 'courtesy' });
  assert.equal(credit.kind, 'payment');
  assert.equal(credit.subtype, 'adjustment');
  // Il tipo «Maggiorazione» aumenta il saldo; la direzione esplicita deve coincidere con quella del tipo.
  assert.equal(store.studio.definitions.get('adjustment-type', 'surcharge').direction, 'charge');
  const raised = account.add(patient, { kind: 'adjustment', label: 'Maggiorazione', amountCents: 2500, date, note: 'Urgenza', adjustmentType: 'surcharge' });
  assert.equal(raised.kind, 'debit');
  assert.equal(raised.subtype, 'adjustment');
  assert.equal(account.get(patient).balanceCents, 1500);
  assert.throws(() => account.add(patient, { kind: 'adjustment', direction: 'credit', label: 'X', amountCents: 100, date, note: 'n',
    adjustmentType: 'surcharge' }), /aumenta il saldo/);
  const free = account.add(patient, { kind: 'adjustment', direction: 'charge', label: 'Supplemento', amountCents: 500, date, note: 'Materiale' });
  assert.equal(free.kind, 'debit');
  assert.throws(() => account.add(patient, { kind: 'payment', direction: 'charge', label: 'X', amountCents: 100, date }), /solo per le rettifiche/);
  // La rettifica in aumento si fattura come gli addebiti; la rettifica a credito no.
  const invoiceable = account.invoices.list(patient).invoiceable.map(row => row.id);
  assert.ok(invoiceable.includes(raised.id) && invoiceable.includes(free.id));
  assert.ok(!invoiceable.includes(credit.id));
});

test('keeps the direction of an adjustment type once it is used', t => {
  const { store, account, patient } = open(t);
  const type = store.studio.definitions.get('adjustment-type', 'correction');
  const id = store.studio.definitions.save('adjustment-type', { id: type.id, name: type.name, position: type.position, version: type.version, direction: 'charge' });
  assert.equal(store.studio.definitions.get('adjustment-type', id).direction, 'charge');
  account.add(patient, { kind: 'adjustment', label: 'Correzione', amountCents: 100, date, note: 'Prova', adjustmentType: 'correction' });
  const used = store.studio.definitions.get('adjustment-type', 'correction');
  assert.throws(() => store.studio.definitions.save('adjustment-type', { id: used.id, name: used.name, position: used.position,
    version: used.version, direction: 'credit' }), { status: 409 });
  assert.throws(() => store.studio.definitions.save('adjustment-type', { name: 'Altro', position: 9, direction: 'su' }), TypeError);
});

test('links credit adjustments and refunds to a charge and allocates the adjustment to it', t => {
  const { account, patient, other } = open(t);
  const debit = charge(account, patient);
  const adjustment = account.add(patient, { kind: 'adjustment', label: 'Sconto', amountCents: 3000, date, note: 'Cortesia', relatedEntryId: debit.id });
  assert.equal(adjustment.relatedEntryId, debit.id);
  assert.deepEqual(account.allocations.list(patient).map(row => ({ ...row })), [{ paymentId: adjustment.id, debitId: debit.id, amountCents: 3000 }]);
  assert.throws(() => account.add(patient, { kind: 'adjustment', label: 'Sconto', amountCents: 7001, date, note: 'Troppo', relatedEntryId: debit.id }),
    /supera il residuo/);
  assert.throws(() => account.add(patient, { kind: 'payment', label: 'Incasso', amountCents: 100, date, relatedEntryId: debit.id }),
    /Solo rettifiche e rimborsi/);
  const foreign = charge(account, other);
  assert.throws(() => account.add(patient, { kind: 'refund', label: 'Rimborso', amountCents: 100, date, note: 'n', method: 'cash',
    relatedEntryId: foreign.id }), { status: 404 });
  const refund = account.add(patient, { kind: 'refund', label: 'Rimborso', amountCents: 100, date, note: 'n', method: 'cash', relatedEntryId: debit.id });
  assert.equal(refund.relatedEntryId, debit.id);
});

test('adds multiple adjustments in one transaction, all or none', t => {
  const { account, patient } = open(t);
  const first = charge(account, patient, 10000, 'Igiene');
  const second = charge(account, patient, 4000, 'Visita');
  const created = account.addAdjustments(patient, { date, note: 'Convenzione', adjustmentType: 'courtesy', label: 'Sconto',
    items: [{ debitId: first.id, amountCents: 1000 }, { debitId: second.id, amountCents: 400 }] });
  assert.equal(created.length, 2);
  assert.deepEqual(created.map(entry => entry.label), ['Sconto: Igiene', 'Sconto: Visita']);
  assert.equal(account.get(patient).balanceCents, 12600);
  assert.equal(account.allocations.list(patient).length, 2);
  // Il secondo importo supera il residuo: nessuna delle due rettifiche viene registrata.
  assert.throws(() => account.addAdjustments(patient, { date, note: 'Errore', items: [
    { debitId: first.id, amountCents: 100 }, { debitId: second.id, amountCents: 3601 }] }), /supera il residuo/);
  assert.equal(account.get(patient).entries.length, 4);
  assert.throws(() => account.addAdjustments(patient, { date, note: 'n', items: [{ debitId: first.id, amountCents: 1 }, { debitId: first.id, amountCents: 1 }] }),
    /una sola volta/);
  assert.throws(() => account.addAdjustments(patient, { date, note: 'n', items: [] }), /da 1 a 100/);
  const raised = account.addAdjustments(patient, { date, note: 'Urgenza', direction: 'charge', items: [{ debitId: first.id, amountCents: 500 }] });
  assert.equal(raised[0].kind, 'debit');
});

test('reverses a charge for work not performed and refunds what was allocated to it', t => {
  const { account, patient } = open(t);
  const debit = charge(account, patient);
  const payment = account.add(patient, { kind: 'payment', label: 'Acconto', amountCents: 6000, date, method: 'card' });
  account.allocations.apply(patient, { paymentId: payment.id, debitId: debit.id, amountCents: 6000, expectedCents: 0 });
  assert.throws(() => account.notPerformed(patient, debit.id, { date: nextDate, note: 'Non eseguita' }), /metodo del rimborso/);
  const { reversal, refund } = account.notPerformed(patient, debit.id, { date: nextDate, note: 'Non eseguita', method: 'card' });
  assert.equal(reversal.reversesId, debit.id);
  assert.equal(reversal.relatedEntryId, debit.id);
  assert.equal(refund.subtype, 'refund');
  assert.equal(refund.amountCents, 6000);
  assert.equal(refund.method, 'card');
  assert.equal(refund.relatedEntryId, debit.id);
  assert.equal(account.get(patient).balanceCents, 0);
  assert.deepEqual(account.allocations.list(patient), []);
  assert.throws(() => account.notPerformed(patient, debit.id, { date: nextDate, note: 'Ancora' }), { status: 409 });
  // Senza importi imputati c'è solo lo storno.
  // Senza pagamenti imputati non c'è rimborso: la rettifica a credito collegata si storna con l'addebito.
  const unpaid = charge(account, patient, 2000);
  const discount = account.add(patient, { kind: 'adjustment', label: 'Sconto', amountCents: 500, date, note: 'Cortesia', relatedEntryId: unpaid.id });
  const result = account.notPerformed(patient, unpaid.id, { date: nextDate, note: 'Annullata' });
  assert.equal(result.refund, undefined);
  assert.ok(account.get(patient).entries.find(entry => entry.id === discount.id).reversedBy);
  assert.equal(account.get(patient).balanceCents, 0);
});

test('stores the provider of an entry and edits non-accounting fields with history', t => {
  const { store, account, patient, provider } = open(t);
  assert.throws(() => account.add(patient, { kind: 'payment', label: 'Incasso', amountCents: 100, date, providerId: 'nessuno' }), /operatore attivo/);
  const payment = account.add(patient, { kind: 'payment', label: 'Incasso', amountCents: 2000, date, method: 'cash', providerId: provider.id });
  assert.equal(payment.providerId, provider.id);
  assert.equal(payment.version, 1);
  assert.deepEqual(account.get(patient).entries, [payment]);
  const edited = account.update(patient, payment.id, { version: 1, method: 'card', note: 'Pos', label: 'Incasso di febbraio', providerId: null });
  assert.equal(edited.version, 2);
  assert.equal(edited.method, 'card');
  assert.equal(edited.providerId, undefined);
  assert.equal(edited.amountCents, 2000);
  assert.throws(() => account.update(patient, payment.id, { version: 1, note: 'Vecchia' }), { status: 409 });
  assert.throws(() => account.update(patient, payment.id, { version: 2, amountCents: 1 }), /Si possono modificare solo/);
  const { revisions } = account.entryHistory(patient, payment.id);
  assert.equal(revisions.length, 1);
  assert.deepEqual(revisions[0].changes, { label: ['Incasso', 'Incasso di febbraio'], note: [null, 'Pos'], providerId: [provider.id, null],
    method: ['cash', 'card'] });
  assert.equal(account.update(patient, payment.id, { version: 2, note: 'Pos' }).version, 2);
  // Descrizione delle prestazioni e degli storni non modificabile; periodo chiuso bloccato.
  const adjustment = account.add(patient, { kind: 'adjustment', label: 'Sconto', amountCents: 100, date, note: 'Cortesia' });
  assert.throws(() => account.update(patient, adjustment.id, { version: 1, label: 'Altro' }), { status: 409 });
  assert.throws(() => account.update(patient, adjustment.id, { version: 1, note: '' }), /motivazione/);
  assert.throws(() => account.update(patient, adjustment.id, { version: 1, adjustmentType: 'surcharge' }), /direzione diversa/);
  assert.equal(account.update(patient, adjustment.id, { version: 1, adjustmentType: 'courtesy' }).adjustmentType, 'courtesy');
  const settings = store.studio.settings.get();
  store.studio.settings.save({ ...settings, lockDate: date }, { today: nextDate });
  assert.throws(() => account.update(patient, payment.id, { version: 2, note: 'Chiuso' }), /periodo contabile è chiuso/);
});

test('serves the new entry routes with their permissions', async t => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  const localAuth = { session: request => ({
    sub: 'synthetic', name: 'Operatore fittizio', roles: [request.headers.cookie === 'account=1' ? 'contabilita' : 'reception'],
  }) };
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const send = (method, path, body, accounting = true) => fetch(origin + path, {
    method, headers: { Origin: origin, Cookie: accounting ? 'account=1' : '', 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Demo' }).id;
  const provider = store.availability.addProvider('Dott. Prova');
  const base = '/api/patients/' + patient + '/account';
  const debit = store.account.add(patient, { kind: 'debit', label: 'Visita', amountCents: 5000, date });
  const multiple = { date, note: 'Convenzione', items: [{ debitId: debit.id, amountCents: 500 }] };
  assert.equal((await send('POST', base + '/adjustments', multiple, false)).status, 403);
  const created = await send('POST', base + '/adjustments', multiple);
  assert.equal(created.status, 201, await created.clone().text());
  assert.equal((await created.json()).account.balanceCents, 4500);
  const patched = await send('PATCH', base + '/entries/' + debit.id, { version: 1, note: 'Prima visita' });
  assert.equal(patched.status, 200);
  assert.equal((await patched.json()).entry.note, 'Prima visita');
  const history = await (await send('GET', base + '/entries/' + debit.id + '/history')).json();
  assert.equal(history.revisions[0].actor, 'Operatore fittizio');
  assert.equal((await send('POST', base + '/entries/' + debit.id + '/not-performed', { note: 'Non eseguita' }, false)).status, 403);
  const voided = await send('POST', base + '/entries/' + debit.id + '/not-performed', { note: 'Non eseguita', date: nextDate });
  assert.equal(voided.status, 201);
  assert.equal((await voided.json()).account.balanceCents, 0);
  const definitions = await (await send('GET', '/api/account/definitions')).json();
  assert.deepEqual(definitions.providers, [{ id: provider.id, name: 'Dott. Prova', active: true }]);
  assert.ok(definitions.adjustmentTypes.some(type => type.direction === 'charge'));
});
