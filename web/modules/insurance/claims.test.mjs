import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { attachAccountStore } from '../account/store.mjs';
import { attachPatientStore } from '../patients/store.mjs';
import { coordinate, coverageShare } from './benefits.mjs';
import { ClaimError, attachInsuranceStore } from './store.mjs';

const none = { benefitCents: 0, deductibleCents: 0 };
const base = { coverageBps: 8000, limitCents: null, annualMaxCents: null, deductibleCents: 0 };

function open(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const patients = attachPatientStore(db);
  const account = attachAccountStore(db);
  const insurance = attachInsuranceStore(db, { account, findProcedure: account.findActiveProcedure });
  const patient = patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const other = patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  const charge = (amountCents, date = '2026-03-10', procedureCode = 'DEMO-VISITA') =>
    account.add(patient, { kind: 'debit', amountCents, date, procedureCode });
  return { db, account, insurance, patient, other, charge };
}

test('applies the deductible first, per-code rates and exact rounding', () => {
  const rules = new Map([['DEMO-IGIENE', 10000], ['DEMO-ESTETICA', 0]]);
  const share = coverageShare({ ...base, deductibleCents: 5000 }, rules, [
    { code: 'DEMO-ESTETICA', amountCents: 9000 },
    { code: 'DEMO-VISITA', amountCents: 4000 },
    { code: 'DEMO-IGIENE', amountCents: 6000 },
  ], none);
  // La franchigia salta la voce allo 0%, assorbe la visita (40 €) e 10 € dell'igiene.
  assert.deepEqual(share.lines.map(line => line.deductibleCents), [0, 4000, 1000]);
  assert.equal(share.deductibleCents, 5000);
  assert.equal(share.insuranceCents, 5000);
  assert.equal(coverageShare({ ...base, coverageBps: 5000 }, new Map(), [{ code: 'X', amountCents: 3 }], none).insuranceCents, 2);
});

test('caps the benefit at the remaining annual maximum and the per-estimate limit', () => {
  const lines = [{ code: 'DEMO-RESTAURO', amountCents: 50000 }];
  const annual = coverageShare({ ...base, annualMaxCents: 100000 }, new Map(), lines, { benefitCents: 80000, deductibleCents: 0 });
  assert.equal(annual.insuranceCents, 20000);
  assert.equal(annual.annualRemainingCents, 20000);
  const used = coverageShare({ ...base, deductibleCents: 3000 }, new Map(), lines, { benefitCents: 0, deductibleCents: 3000 });
  assert.equal(used.deductibleCents, 0);
  assert.equal(used.insuranceCents, 40000);
  assert.equal(coverageShare({ ...base, limitCents: 100 }, new Map(), lines, none).insuranceCents, 100);
});

test('coordinates secondary coverage on the patient remainder', () => {
  const result = coordinate(10000, [{ insuranceCents: 8000 }, { insuranceCents: 5000 }]);
  assert.deepEqual(result, {
    totalCents: 10000, insuranceCents: 10000, patientCents: 0,
    coverages: [{ insuranceCents: 8000 }, { insuranceCents: 2000 }],
  });
});

test('stores benefit settings only when set and keeps the legacy shape otherwise', t => {
  const { insurance, patient } = open(t);
  const legacy = insurance.add(patient, { insurer: 'Demo', coverageBps: 5000, validFrom: '2026-01-01' });
  assert.equal('ordinal' in legacy, false);
  const full = insurance.add(patient, {
    insurer: 'Seconda', coverageBps: 5000, validFrom: '2026-01-01', ordinal: 2, annualMaxCents: 150000,
    deductibleCents: 2500, codeRules: [{ code: 'DEMO-IGIENE', coverageBps: 10000 }],
  });
  const listed = insurance.list(patient).find(item => item.id === full.id);
  assert.deepEqual(listed.codeRules, [{ code: 'DEMO-IGIENE', coverageBps: 10000 }]);
  assert.equal(listed.ordinal, 2);
  for (const invalid of [
    { ordinal: 3 }, { annualMaxCents: -1 }, { deductibleCents: 1.5 }, { codeRules: 'x' },
    { codeRules: [{ code: 'NON-ESISTE', coverageBps: 1 }] },
    { codeRules: [{ code: 'DEMO-IGIENE', coverageBps: 1 }, { code: 'DEMO-IGIENE', coverageBps: 2 }] },
    { codeRules: [{ code: 'DEMO-IGIENE', coverageBps: 10001 }] },
  ]) {
    assert.throws(() => insurance.add(patient, { insurer: 'X', coverageBps: 1, validFrom: '2026-01-01', ...invalid }), TypeError);
  }
  const { version } = insurance.list(patient, { editable: true }).find(item => item.id === full.id);
  assert.equal(insurance.edit(patient, full.id, { insurer: 'Seconda', coverageBps: 5000, validFrom: '2026-01-01', version }), 'updated');
  assert.equal('codeRules' in insurance.list(patient).find(item => item.id === full.id), false);
});

test('coordinates primary and secondary coverages valid at the estimate date', t => {
  const { insurance, patient } = open(t);
  insurance.add(patient, { insurer: 'Primaria', coverageBps: 8000, validFrom: '2026-01-01', deductibleCents: 1000 });
  insurance.add(patient, { insurer: 'Secondaria', coverageBps: 5000, validFrom: '2026-01-01', ordinal: 2 });
  insurance.add(patient, { insurer: 'Scaduta', coverageBps: 10000, validFrom: '2020-01-01', validTo: '2020-12-31' });
  const result = insurance.estimateCoordinated(patient, { date: '2026-06-01', lines: [{ code: 'DEMO-RESTAURO', amountCents: 11000 }] });
  assert.equal(result.coverages[0].insurer, 'Primaria');
  assert.equal(result.coverages[0].insuranceCents, 8000);
  assert.equal(result.coverages[0].deductibleCents, 1000);
  assert.equal(result.coverages[1].insuranceCents, 3000);
  assert.equal(result.patientCents, 0);
  assert.throws(() => insurance.estimateCoordinated(patient, { date: '2019-01-01', lines: [{ code: 'X', amountCents: 1 }] }), /Nessuna copertura/);
});

test('runs the claim lifecycle, consumes the annual maximum and posts the payment to the account', t => {
  const { insurance, account, patient, other, charge } = open(t);
  const coverage = insurance.add(patient, { insurer: 'Demo', coverageBps: 8000, validFrom: '2026-01-01', annualMaxCents: 5000 });
  const visit = charge(4000);
  const filling = charge(6000, '2026-03-11', 'DEMO-RESTAURO');
  const claimId = insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [visit.id, filling.id] });
  let [claim] = insurance.listClaims(patient);
  assert.equal(claim.status, 'draft');
  assert.equal(claim.feeCents, 10000);
  assert.equal(claim.estimateCents, 5000);
  assert.deepEqual(claim.lines.map(line => line.estimateCents), [3200, 1800]);
  assert.equal(claim.serviceDate, '2026-03-11');
  assert.throws(() => insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [visit.id] }),
    error => error instanceof ClaimError && error.status === 409);
  assert.deepEqual(insurance.claimable(patient).map(entry => entry.claimedBy), [[coverage.id], [coverage.id]]);
  // Il massimale annuo è già impegnato dalla pratica in bozza.
  const later = charge(4000, '2026-05-02');
  const second = insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [later.id] });
  assert.equal(insurance.listClaims(patient).find(item => item.id === second).estimateCents, 0);

  assert.throws(() => insurance.changeClaimStatus(patient, claimId, { action: 'pay', version: 1, paidCents: 1, date: '2026-04-01' }),
    error => error.status === 409);
  assert.equal(insurance.changeClaimStatus(patient, claimId, { action: 'send', version: 1 }), 'sent');
  assert.throws(() => insurance.changeClaimStatus(patient, claimId, { action: 'send', version: 1 }), error => error.status === 409);
  assert.throws(() => insurance.changeClaimStatus(patient, claimId, { action: 'pay', version: 2, paidCents: 10001, date: '2026-04-01' }), TypeError);
  assert.equal(insurance.changeClaimStatus(patient, claimId, { action: 'pay', version: 2, paidCents: 4500, date: '2026-04-01' }), 'paid');
  [claim] = insurance.listClaims(patient).filter(item => item.id === claimId);
  assert.equal(claim.paidCents, 4500);
  const payment = account.get(patient).entries.find(entry => entry.id === claim.paymentEntryId);
  assert.equal(payment.kind, 'payment');
  assert.equal(payment.amountCents, 4500);
  assert.equal(payment.label, 'Pagamento assicurazione · Demo');
  assert.equal(account.get(patient).balanceCents, 14000 - 4500);

  assert.equal(insurance.changeClaimStatus(patient, second, { action: 'cancel', version: 1 }), 'cancelled');
  assert.throws(() => insurance.changeClaimStatus(other, claimId, { action: 'send', version: 3 }), error => error.status === 404);
  assert.throws(() => insurance.changeClaimStatus(patient, claimId, { action: 'riapri', version: 3 }), TypeError);
});

test('denied claims free their charges, secondary claims start from the primary remainder and invalid claims write nothing', t => {
  const { insurance, patient, charge } = open(t);
  const primary = insurance.add(patient, { insurer: 'Primaria', coverageBps: 8000, validFrom: '2026-01-01' });
  const secondary = insurance.add(patient, { insurer: 'Secondaria', coverageBps: 5000, validFrom: '2026-01-01', ordinal: 2 });
  const visit = charge(4000);
  const claimId = insurance.createClaim(patient, { coverageId: primary.id, entryIds: [visit.id] });
  const secondId = insurance.createClaim(patient, { coverageId: secondary.id, entryIds: [visit.id] });
  // Secondaria: 50% della parte non coperta dalla primaria (4000 - 3200).
  assert.equal(insurance.listClaims(patient).find(item => item.id === secondId).estimateCents, 400);
  insurance.changeClaimStatus(patient, claimId, { action: 'send', version: 1 });
  insurance.changeClaimStatus(patient, claimId, { action: 'deny', version: 2 });
  assert.deepEqual(insurance.claimable(patient)[0].claimedBy, [secondary.id]);
  insurance.createClaim(patient, { coverageId: primary.id, entryIds: [visit.id] });

  const before = insurance.listClaims(patient).length;
  const old = charge(4000, '2025-12-31');
  assert.throws(() => insurance.createClaim(patient, { coverageId: primary.id, entryIds: [old.id] }), /non è valida/);
  const next = charge(4000, '2026-12-01');
  assert.throws(() => insurance.createClaim(patient, { coverageId: primary.id, entryIds: [next.id, 'missing'] }),
    error => error.status === 404);
  assert.throws(() => insurance.createClaim(patient, { coverageId: primary.id, entryIds: [next.id, next.id] }), TypeError);
  assert.throws(() => insurance.createClaim(patient, { coverageId: 'missing', entryIds: [next.id] }), error => error.status === 404);
  assert.equal(insurance.listClaims(patient).length, before);
});

test('lists open claims across patients and posts a remittance atomically', t => {
  const { insurance, account, patient, charge } = open(t);
  const coverage = insurance.add(patient, { insurer: 'Demo', coverageBps: 8000, validFrom: '2026-01-01' });
  const first = insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [charge(4000).id] });
  const second = insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [charge(6000, '2026-03-11', 'DEMO-RESTAURO').id] });
  const pending = insurance.worklist();
  assert.deepEqual(pending.map(claim => [claim.status, claim.firstName, claim.insurer]), [['draft', 'Ana', 'Demo'], ['draft', 'Ana', 'Demo']]);
  assert.ok(pending.every(claim => Number.isInteger(claim.ageDays)));
  for (const id of [first, second]) insurance.changeClaimStatus(patient, id, { action: 'send', version: 1 });
  const before = account.get(patient).balanceCents;
  assert.throws(() => insurance.remit({ payments: [
    { patientId: patient, claimId: first, paidCents: 3200, version: 2, date: '2026-04-01' },
    { patientId: patient, claimId: second, paidCents: 999999, version: 2, date: '2026-04-01' },
  ] }), /supera/);
  assert.equal(account.get(patient).balanceCents, before, 'failed remittance posts nothing');
  assert.deepEqual(insurance.remit({ payments: [
    { patientId: patient, claimId: first, paidCents: 3200, version: 2, date: '2026-04-01' },
    { patientId: patient, claimId: second, paidCents: 4800, version: 2, date: '2026-04-01' },
  ] }), { paid: 2, totalCents: 8000 });
  assert.equal(account.get(patient).balanceCents, before - 8000);
  assert.equal(insurance.worklist().length, 0);
  assert.equal(insurance.worklist({ status: 'paid' }).length, 2);
  assert.throws(() => insurance.worklist({ status: 'boh' }), TypeError);
});

test('records the denial reason and resubmits a denied claim once as a new draft', t => {
  const { insurance, patient, charge } = open(t);
  const coverage = insurance.add(patient, { insurer: 'Demo', policy: 'POL-1', coverageBps: 8000, validFrom: '2026-01-01' });
  const claimId = insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [charge(4000).id] });
  insurance.changeClaimStatus(patient, claimId, { action: 'send', version: 1 });
  assert.throws(() => insurance.changeClaimStatus(patient, claimId, { action: 'deny', version: 2, reason: 'x'.repeat(301) }), TypeError);
  insurance.changeClaimStatus(patient, claimId, { action: 'deny', version: 2, reason: 'Codice non coperto' });
  let [denied] = insurance.listClaims(patient);
  assert.deepEqual([denied.status, denied.denialReason, denied.policy], ['denied', 'Codice non coperto', 'POL-1']);
  const created = insurance.resubmitClaim(patient, claimId, { version: 3 });
  const claims = insurance.listClaims(patient);
  assert.equal(claims.find(claim => claim.id === created).status, 'draft');
  assert.equal(claims.find(claim => claim.id === claimId).resubmittedAs, created);
  assert.throws(() => insurance.resubmitClaim(patient, claimId, { version: 4 }), /una sola volta/);
});
