import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { attachAccountStore } from '../account/store.mjs';
import { attachPatientStore } from '../patients/store.mjs';
import { ClaimError, attachInsuranceStore } from './store.mjs';

function open(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const patients = attachPatientStore(db);
  const account = attachAccountStore(db);
  const insurance = attachInsuranceStore(db, { account, findProcedure: account.findActiveProcedure });
  const patient = patients.create({ firstName: 'Ana', lastName: 'Preautorizzazione' }).id;
  const plan = { id: '11111111-1111-4111-8111-111111111111', status: 'accepted', version: 3, lines: [
    { code: 'DEMO-RESTAURO', label: 'Restauro', tooth: '36', quantity: 1, totalCents: 20000 },
    { code: 'DEMO-VISITA', label: 'Visita', tooth: '', quantity: 1, totalCents: 5000 },
    { code: 'DEMO-IGIENE', label: 'Igiene', tooth: '', quantity: 1, totalCents: 6000, completed: true },
  ] };
  return { insurance, patient, plan };
}

test('requests a preauthorization for chosen plan lines with the coverage estimate, then records the answer', t => {
  const { insurance, patient, plan } = open(t);
  const { preauths } = insurance;
  assert.throws(() => preauths.create(patient, { plan, positions: [0], date: '2026-12-22' }),
    error => error instanceof ClaimError && error.status === 409);
  const primary = insurance.add(patient, { insurer: 'Mutua Demo', coverageBps: 8000, validFrom: '2026-01-01' }).id;
  assert.throws(() => preauths.create(patient, { plan, positions: [2], date: '2026-12-22' }), /eseguite/);
  assert.throws(() => preauths.create(patient, { plan, positions: [0, 0], date: '2026-12-22' }), /voci del piano/);
  assert.throws(() => preauths.create(patient, { plan: { ...plan, status: 'declined' }, positions: [0], date: '2026-12-22' }),
    error => error.status === 404);

  const id = preauths.create(patient, { plan, positions: [1, 0], date: '2026-12-22' }, 'Operatore');
  let [item] = preauths.list(patient);
  assert.deepEqual([item.coverageId, item.insurer, item.planRevision, item.status, item.createdBy, item.feeCents, item.estimateCents],
    [primary, 'Mutua Demo', 3, 'draft', 'Operatore', 25000, 20000]);
  assert.deepEqual(item.lines.map(line => [line.position, line.tooth, line.estimateCents]), [[0, '36', 16000], [1, '', 4000]]);
  assert.throws(() => preauths.create(patient, { plan, positions: [0], date: '2026-12-22' }), /già in una preautorizzazione/);

  assert.equal(preauths.change(patient, id, { version: 1, action: 'receive', date: '2026-12-23', authorized: [] }), 'stale');
  assert.equal(preauths.change(patient, id, { version: 1, action: 'send', date: '2026-12-22' }), 'updated');
  assert.equal(preauths.change(patient, id, { version: 1, action: 'send', date: '2026-12-22' }), 'stale');
  assert.throws(() => preauths.change(patient, id, { version: 2, action: 'receive', date: '2026-12-30',
    authorized: [{ position: 0, cents: 20001 }, { position: 1, cents: 0 }] }), /onorario/);
  assert.throws(() => preauths.change(patient, id, { version: 2, action: 'receive', date: '2026-12-30',
    authorized: [{ position: 0, cents: 100 }] }), /ogni voce/);
  assert.equal(preauths.change(patient, id, { version: 2, action: 'receive', date: '2026-12-30', note: 'Protocollo 42',
    authorized: [{ position: 0, cents: 15000 }, { position: 1, cents: 0 }] }), 'updated');
  [item] = preauths.list(patient);
  assert.deepEqual([item.status, item.sentOn, item.answeredOn, item.note, item.authorizedCents, item.lines.map(line => line.authorizedCents)],
    ['received', '2026-12-22', '2026-12-30', 'Protocollo 42', 15000, [15000, 0]]);
  assert.equal(preauths.change(patient, id, { version: 3, action: 'cancel' }), 'stale');
  assert.equal(preauths.change(patient, '00000000-0000-4000-8000-000000000000', { version: 1, action: 'cancel' }), 'missing');
});

test('a denied preauthorization needs a reason and frees the lines for a new request', t => {
  const { insurance, patient, plan } = open(t);
  insurance.add(patient, { insurer: 'Mutua Demo', coverageBps: 5000, validFrom: '2026-01-01' });
  const id = insurance.preauths.create(patient, { plan, positions: [0], date: '2026-12-22' });
  insurance.preauths.change(patient, id, { version: 1, action: 'send', date: '2026-12-22' });
  assert.throws(() => insurance.preauths.change(patient, id, { version: 2, action: 'deny', date: '2026-12-29' }), /motivo/);
  assert.equal(insurance.preauths.change(patient, id, { version: 2, action: 'deny', date: '2026-12-29', note: 'Non coperto' }), 'updated');
  const again = insurance.preauths.create(patient, { plan, positions: [0], date: '2026-12-29' });
  assert.equal(insurance.preauths.change(patient, again, { version: 1, action: 'cancel' }), 'updated');
  assert.deepEqual(insurance.preauths.list(patient).map(item => [item.status, item.note]), [['cancelled', ''], ['denied', 'Non coperto']]);
});
