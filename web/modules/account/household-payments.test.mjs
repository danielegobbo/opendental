import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';

// Pagamento del nucleo ripartito: dati sintetici.
function open(t) {
  const store = createAgendaStore();
  t.after(() => store.close());
  const payer = store.patients.create({ firstName: 'Ugo', lastName: 'Nucleo' }).id;
  const member = store.patients.create({ firstName: 'Lia', lastName: 'Nucleo' }).id;
  const created = store.patientHouseholds.create(payer);
  store.patientHouseholds.change(payer, { action: 'add', memberId: member, version: created.version });
  const household = () => store.patientHouseholds.get(payer);
  const body = (overrides = {}) => ({
    requestId: randomUUID(), householdVersion: household().version, payerId: payer, date: '2026-03-02', method: 'cash',
    amountCents: 5000, shares: [{ patientId: payer, amountCents: 3000 }, { patientId: member, amountCents: 2000 }], ...overrides,
  });
  const pay = (input, from = payer) => store.account.householdPayments.create(from, input, store.patientHouseholds.get, { name: 'Test' });
  return { store, payer, member, body, pay };
}

test('splits one household payment into member payments, numbered and idempotent', t => {
  const { store, payer, member, body, pay } = open(t);
  const input = body();
  const payment = pay(input);
  assert.match(payment.number, /^RF-2026-00001$/);
  assert.deepEqual(payment.shares.map(share => [share.patientId, share.amountCents]), [[payer, 3000], [member, 2000]]);
  assert.equal(pay(input).id, payment.id, 'the same request returns the saved payment');
  assert.throws(() => pay({ ...input, amountCents: 5000, shares: [{ patientId: payer, amountCents: 4000 }, { patientId: member, amountCents: 1000 }] }),
    /riferimento/);
  const entries = store.account.get(member).entries.filter(entry => entry.kind === 'payment');
  assert.deepEqual(entries.map(entry => entry.amountCents), [2000]);
  assert.equal(store.account.householdPayments.list(member).length, 1, 'visible from every member with a share');
});

test('rejects wrong totals, stale households and reverses every share once', t => {
  const { store, member, body, pay } = open(t);
  assert.throws(() => pay(body({ amountCents: 4999 })), /somma delle quote/);
  assert.throws(() => pay(body({ householdVersion: 99 })), /nucleo familiare è cambiato/);
  assert.throws(() => pay(body({ shares: [{ patientId: member, amountCents: 5000 }] })), TypeError);
  const payment = pay(body());
  assert.throws(() => store.account.householdPayments.reverse(member, payment.id, { note: '' }, '2026-03-03'), /motivazione/);
  const reversed = store.account.householdPayments.reverse(member, payment.id, { note: 'Importo errato' }, '2026-03-03');
  assert.equal(reversed.reverseReason, 'Importo errato');
  assert.throws(() => store.account.householdPayments.reverse(member, payment.id, { note: 'Di nuovo' }, '2026-03-03'), /già stato stornato/);
});
