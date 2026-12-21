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
  const register = (firstName, lastName) => store.patientRegistry.register({ firstName, lastName, birthDate: '1980-01-01' });
  return { store, account: store.account, register };
}

function household(store, head, ...members) {
  let created = store.patientHouseholds.create(head.id);
  for (const member of members) created = store.patientHouseholds.change(head.id, { action: 'add', memberId: member.id, version: created.version });
  return created;
}

test('keeps the financial notes of the household, shared by its members, with a version', t => {
  const { store, account, register } = open(t);
  const anna = register('Anna', 'Nota');
  const bruno = register('Bruno', 'Nota');
  const loner = register('Dino', 'Solo');
  household(store, anna, bruno);
  assert.deepEqual(account.family.getNote(anna.id), { scope: 'household', note: '', urgentNote: '', version: 0 });
  const saved = account.family.saveNote(anna.id, { version: 0, note: 'Paga a fine mese', urgentNote: 'Assegno respinto' });
  assert.equal(saved.version, 1);
  assert.equal(saved.updatedBy, 'Demo locale');
  // Il membro del nucleo vede la stessa nota; una versione superata è respinta.
  assert.equal(account.family.getNote(bruno.id).urgentNote, 'Assegno respinto');
  assert.throws(() => account.family.saveNote(bruno.id, { version: 0, note: 'Altro' }), { status: 409 });
  assert.equal(account.family.saveNote(bruno.id, { version: 1, note: 'Paga a fine mese', urgentNote: '' }).version, 2);
  assert.equal(account.family.getNote(loner.id).scope, 'patient');
  assert.throws(() => account.family.saveNote(loner.id, { version: 0, note: 'x'.repeat(2001) }), /al massimo 2000/);
});

test('lists the communications of the patient or the household, with or without automated ones', t => {
  const { store, account, register } = open(t);
  const anna = register('Anna', 'Contatti');
  const bruno = register('Bruno', 'Contatti');
  household(store, anna, bruno);
  store.recalls.addCommunication(anna.id, { channel: 'phone', outcome: 'reached', note: 'Sollecito del saldo' });
  store.recalls.addCommunication(bruno.id, { channel: 'email', outcome: 'message-left', note: 'Promemoria rata' });
  assert.deepEqual(account.family.communications(anna.id).items.map(item => item.text), ['Sollecito del saldo']);
  const both = account.family.communications(anna.id, { household: true });
  assert.equal(both.total, 2);
  assert.deepEqual(new Set(both.items.map(item => item.patientName)), new Set(['Anna Contatti', 'Bruno Contatti']));
  assert.equal(both.items.every(item => item.automated === false), true);
});

test('shows the super family balances, head household first', t => {
  const { store, account, register } = open(t);
  const anna = register('Anna', 'Alfa');
  const bruno = register('Bruno', 'Beta');
  household(store, anna);
  household(store, bruno);
  assert.equal(account.family.superFamily(anna.id), null);
  store.patientHouseholds.changeSuperFamily(anna.id, { action: 'add', targetId: bruno.id });
  account.add(anna.id, { kind: 'debit', amountCents: 5000, date, label: 'Visita' });
  account.add(bruno.id, { kind: 'debit', amountCents: 3000, date, label: 'Igiene' });
  const group = account.family.superFamily(bruno.id);
  assert.equal(group.balanceCents, 8000);
  assert.deepEqual(group.households.map(item => [item.isHead, item.balanceCents, item.members[0].firstName]), [[true, 5000, 'Anna'], [false, 3000, 'Bruno']]);
  assert.deepEqual(account.family.relatedPatients(anna.id).sort(), [anna.id, bruno.id].sort());
});

test('transfers credit between household members as linked adjustments and reverses both sides together', t => {
  const { store, account, register } = open(t);
  const anna = register('Anna', 'Credito');
  const bruno = register('Bruno', 'Credito');
  const other = register('Carla', 'Esterna');
  household(store, anna, bruno);
  account.add(anna.id, { kind: 'payment', label: 'Acconto', amountCents: 5000, date, method: 'cash' });
  account.add(bruno.id, { kind: 'debit', label: 'Visita', amountCents: 3000, date });
  assert.throws(() => account.transfer(anna.id, { toPatientId: other.id, amountCents: 1000, date, note: 'Prova' }), { status: 409 });
  assert.throws(() => account.transfer(anna.id, { toPatientId: bruno.id, amountCents: 5001, date, note: 'Troppo' }), /credito sufficiente/);
  assert.throws(() => account.transfer(anna.id, { toPatientId: bruno.id, amountCents: 1000, date }), /motivazione/);
  const result = account.transfer(anna.id, { toPatientId: bruno.id, amountCents: 3000, date, note: 'Paga la visita del figlio' });
  assert.equal(result.out.kind, 'debit');
  assert.equal(result.in.kind, 'payment');
  assert.equal(result.out.transferId, result.in.transferId);
  assert.equal(result.in.label, 'Trasferimento da Anna Credito');
  assert.equal(account.get(anna.id).balanceCents, -2000);
  assert.equal(account.get(bruno.id).balanceCents, 0);
  // Il credito ceduto copre il movimento in uscita: resta non imputata solo la parte non trasferita.
  assert.equal(account.get(anna.id, { includeSummary: true }).summary.unallocatedCents, 2000);
  // Non è un incasso: fuori dalla chiusura giornaliera e dalle fatture.
  assert.ok(!account.invoices.list(anna.id).invoiceable.some(row => row.id === result.out.id));
  assert.equal(account.dailyClose.get(date).totals.find(row => row.method === 'cash').incomingCents, '5000');
  // Lo storno di un lato storna anche l'altro.
  const reversal = account.reverse(bruno.id, result.in.id, { note: 'Errore', date: nextDate });
  assert.equal(reversal.transferId, result.in.transferId);
  assert.equal(account.get(anna.id).balanceCents, -5000);
  assert.equal(account.get(bruno.id).balanceCents, 3000);
  assert.ok(account.get(anna.id).entries.find(entry => entry.id === result.out.id).reversedBy);
  assert.throws(() => account.update(anna.id, result.out.id, { version: 1, adjustmentType: 'courtesy' }), { status: 409 });
});

test('serves notes, communications, super family and transfers', async t => {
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
  const anna = store.patientRegistry.register({ firstName: 'Anna', lastName: 'Rete', birthDate: '1980-01-01' });
  const bruno = store.patientRegistry.register({ firstName: 'Bruno', lastName: 'Rete', birthDate: '1980-01-01' });
  household(store, anna, bruno);
  store.account.add(anna.id, { kind: 'payment', label: 'Acconto', amountCents: 2000, date, method: 'cash' });
  const base = '/api/patients/' + anna.id + '/account';
  const note = await send('PUT', base + '/financial-note', { version: 0, note: 'Rate mensili', urgentNote: '' });
  assert.equal(note.status, 200);
  assert.equal((await (await send('GET', '/api/patients/' + bruno.id + '/account/financial-note')).json()).note, 'Rate mensili');
  assert.equal((await send('GET', base + '/communications?household=1')).status, 200);
  assert.equal((await (await send('GET', base + '/super-family')).json()).superFamily, null);
  const body = { toPatientId: bruno.id, amountCents: 1500, date, note: 'Trasferimento sintetico' };
  assert.equal((await send('POST', base + '/transfers', body, false)).status, 403);
  const moved = await send('POST', base + '/transfers', body);
  assert.equal(moved.status, 201);
  assert.equal((await moved.json()).account.balanceCents, -500);
});
