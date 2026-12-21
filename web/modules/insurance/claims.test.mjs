import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { attachAccountStore } from '../account/store.mjs';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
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
  const body = { insurer: 'Seconda', coverageBps: 5000, validFrom: '2026-01-01', version };
  assert.equal(insurance.edit(patient, full.id, body), 'updated');
  assert.deepEqual(insurance.list(patient).find(item => item.id === full.id).codeRules, listed.codeRules);
  assert.equal(insurance.edit(patient, full.id, { ...body, version: version + 1, codeRules: [] }), 'updated');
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

test('estimates each treatment plan line for primary, secondary and patient', t => {
  const { insurance, patient } = open(t);
  const primary = insurance.add(patient, { insurer: 'Primaria', coverageBps: 8000, validFrom: '2026-01-01', deductibleCents: 1000 });
  insurance.add(patient, { insurer: 'Secondaria', coverageBps: 5000, validFrom: '2026-01-01', ordinal: 2 });
  const lines = [{ code: 'DEMO-RESTAURO', amountCents: 11000 }, { code: 'DEMO-VISITA', quantity: 2, amountCents: 5000 }];
  const result = insurance.planLineEstimates(patient, { date: '2026-06-01', lines });
  // La franchigia della primaria assorbe 10 € del restauro; la secondaria copre metà del residuo.
  assert.deepEqual(result.lines.map(({ primaryCents, secondaryCents, patientCents }) => [primaryCents, secondaryCents, patientCents]),
    [[8000, 1500, 1500], [4000, 500, 500]]);
  assert.deepEqual(result.totals, { feeCents: 16000, primaryCents: 12000, secondaryCents: 2000, patientCents: 2000 });
  assert.deepEqual(result.coverages.map(({ coverageId, ordinal, insuranceCents, deductibleRemainingCents }) =>
    [coverageId === primary.id, ordinal, insuranceCents, deductibleRemainingCents]), [[true, 1, 12000, 1000], [false, 2, 2000, 0]]);
  assert.equal('annualRemainingCents' in result.coverages[0], false);

  // Con il massimale annuo la quota della primaria si esaurisce sulle prime voci.
  insurance.edit(patient, primary.id, { ...primary, annualMaxCents: 9000, version: 1 });
  const capped = insurance.planLineEstimates(patient, { date: '2026-06-01', lines });
  assert.deepEqual(capped.lines.map(line => line.primaryCents), [8000, 1000]);
  assert.equal(capped.coverages[0].annualRemainingCents, 9000);
  assert.equal(capped.totals.patientCents, capped.totals.feeCents - capped.totals.primaryCents - capped.totals.secondaryCents);
  // Fuori dal periodo di copertura le voci restano interamente a carico del paziente.
  const before = insurance.planLineEstimates(patient, { date: '2025-06-01', lines });
  assert.deepEqual(before.coverages, []);
  assert.equal(before.totals.patientCents, 16000);
  assert.throws(() => insurance.planLineEstimates(patient, { date: 'ieri', lines }), TypeError);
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

test('tracks a patient-scoped followup, enforces claim versions and retains its outcome', t => {
  const { db, insurance, patient, other, charge } = open(t);
  const coverage = insurance.add(patient, { insurer: 'Demo', coverageBps: 8000, validFrom: '2026-01-01' });
  const claim = insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [charge(4000).id] });
  const dueDate = new Date().toISOString().slice(0, 10);
  const schedule = { action: 'schedule-followup', version: 2, dueDate, note: 'Verificare lo stato della pratica demo' };
  assert.throws(() => insurance.changeClaimStatus(patient, claim, { ...schedule, version: 1 }), { status: 409 });
  insurance.changeClaimStatus(patient, claim, { action: 'send', version: 1 });
  assert.throws(() => insurance.changeClaimStatus(other, claim, schedule), { status: 404 });
  assert.throws(() => insurance.changeClaimStatus(patient, claim, { ...schedule, dueDate: '2000-01-01' }), TypeError);
  assert.throws(() => insurance.changeClaimStatus(patient, claim, { ...schedule, note: ' ' }), TypeError);
  insurance.changeClaimStatus(patient, claim, schedule);
  assert.throws(() => insurance.changeClaimStatus(patient, claim, schedule), { status: 409 });
  assert.throws(() => insurance.changeClaimStatus(patient, claim, { ...schedule, version: 3 }), { status: 409 });
  assert.equal(insurance.worklist({ status: 'sent', followup: 'due' })[0].followupDueDate, dueDate);
  assert.deepEqual(insurance.worklist({ status: 'sent', followup: 'scheduled' }), []);
  assert.deepEqual(insurance.worklist({ status: 'sent', followup: 'due', minAgeDays: '1' }), []);
  const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
  db.prepare('UPDATE insurance_claims SET sent_at = ? WHERE id = ?').run(old, claim);
  assert.equal(insurance.worklist({ status: 'sent', followup: 'due', minAgeDays: '2' })[0].id, claim);
  assert.throws(() => insurance.worklist({ minAgeDays: '0x1' }), TypeError);
  assert.throws(() => insurance.worklist({ followup: 'unexpected' }), TypeError);
  const complete = { action: 'complete-followup', version: 3, note: 'Risposta sintetica ricevuta' };
  assert.throws(() => insurance.changeClaimStatus(other, claim, complete), { status: 404 });
  assert.throws(() => insurance.changeClaimStatus(patient, claim, { ...complete, version: 2 }), { status: 409 });
  insurance.changeClaimStatus(patient, claim, complete);
  const [closed] = insurance.listClaims(patient)[0].followups;
  assert.equal(closed.note, schedule.note);
  assert.equal(closed.outcome, complete.note);
  assert.ok(closed.closedAt);
  assert.equal(insurance.worklist({ status: 'sent', followup: 'none' })[0].id, claim);
  assert.deepEqual(insurance.listClaims(other), []);
});

test('automatically closes open followups when claims are denied or paid in a remittance', t => {
  const { insurance, patient, charge } = open(t);
  const coverage = insurance.add(patient, { insurer: 'Demo', coverageBps: 8000, validFrom: '2026-01-01' });
  const payable = insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [charge(4000).id] });
  const denied = insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [charge(4000).id] });
  const dueDate = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  for (const id of [payable, denied]) {
    insurance.changeClaimStatus(patient, id, { action: 'send', version: 1 });
    insurance.changeClaimStatus(patient, id, { action: 'schedule-followup', version: 2, dueDate, note: 'Controllo demo' });
  }
  assert.equal(insurance.worklist({ followup: 'scheduled' }).length, 2);
  assert.throws(() => insurance.remit({ payments: [{ patientId: patient, claimId: payable, paidCents: 3200,
    version: 2, date: '2026-04-01' }] }), { status: 409 });
  assert.equal(insurance.worklist({ followup: 'scheduled' }).length, 2);
  insurance.remit({ payments: [{ patientId: patient, claimId: payable, paidCents: 3200, version: 3, date: '2026-04-01' }] });
  insurance.changeClaimStatus(patient, denied, { action: 'deny', version: 3 });
  assert.equal(insurance.worklist({ status: 'all', followup: 'scheduled' }).length, 0);
  for (const claim of insurance.listClaims(patient)) {
    assert.equal(claim.followups[0].closedAt, claim.closedAt);
    assert.equal(claim.followups[0].outcome, null);
    assert.equal(claim.version, 4);
  }
});

test('exposes worklist filters and followup mutations through the insurance HTTP API', async t => {
  const store = createAgendaStore();
  const { patients, insurance, account } = store;
  const patient = patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const other = patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  const coverage = insurance.add(patient, { insurer: 'Demo', coverageBps: 8000, validFrom: '2026-01-01' });
  const charge = account.add(patient, { kind: 'debit', date: '2026-03-10', amountCents: 4000, procedureCode: 'DEMO-VISITA' });
  const claim = insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [charge.id] });
  insurance.changeClaimStatus(patient, claim, { action: 'send', version: 1 });
  const server = createAgendaServer(store, {
    localAuth: { session: () => ({ sub: 'synthetic-user', roles: ['contabilita'] }) },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = (path, body) => fetch(base + path, {
    method: body ? 'PATCH' : 'GET',
    headers: { Origin: base, ...(body && { 'Content-Type': 'application/json' }) },
    body: body && JSON.stringify(body),
  });
  const claimPath = id => '/api/patients/' + id + '/insurance/claims/' + claim;
  const due = '/api/insurance/claims?status=sent&followup=due&minAgeDays=0';
  const followup = { action: 'schedule-followup', version: 2, dueDate: new Date().toISOString().slice(0, 10), note: 'Demo' };
  assert.deepEqual((await (await request(due)).json()).claims, []);
  assert.equal((await request(claimPath(other), followup)).status, 404);
  const response = await request(claimPath(patient), followup);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).claims[0].followups[0].note, followup.note);
  assert.equal((await request(claimPath(patient), followup)).status, 409);
  const list = await (await request(due)).json();
  assert.deepEqual(list.claims.map(row => [row.id, row.followupDueDate]), [[claim, followup.dueDate]]);
  assert.equal((await request(due + 'x')).status, 400);
});

test('maintains a carrier directory with versioned edits, unique active names and archiving', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { attachCarriers } = await import('./carriers.mjs');
  const db = new DatabaseSync(':memory:');
  const carriers = attachCarriers(db);
  assert.equal(carriers.save({ code: 'MUT1', name: 'Mutua Demo', phone: '+351 210 000 000', payerId: 'PAY-1', defaultCoverageBps: 8000 }), 'saved');
  assert.throws(() => carriers.save({ code: 'mut2', name: 'Altra' }), /Codice/);
  assert.throws(() => carriers.save({ code: 'MUT2', name: 'mutua demo' }), /già una compagnia/);
  assert.equal(carriers.save({ code: 'MUT1', name: 'Mutua Demo', version: 9 }), 'stale');
  assert.equal(carriers.save({ code: 'MUT3', name: 'Nuova', version: 1 }), 'missing');
  assert.equal(carriers.save({ code: 'MUT1', name: 'Mutua Demo Plus', version: 1, defaultCoverageBps: 7000 }), 'saved');
  assert.deepEqual(carriers.list().map(item => [item.code, item.name, item.defaultCoverageBps, item.version]), [['MUT1', 'Mutua Demo Plus', 7000, 2]]);
  assert.equal(carriers.setArchived('MUT1', true, 2), 'saved');
  assert.equal(carriers.list().length, 0);
  assert.equal(carriers.list({ archived: true })[0].archived, true);
  db.close();
});

test('the payment plan counts only the patient own net payments, without insurance payments, reversals or refunds', t => {
  const { account, insurance, patient, charge } = open(t);
  const today = new Date().toISOString().slice(0, 10);
  const coverage = insurance.add(patient, { insurer: 'Demo', coverageBps: 8000, validFrom: '2020-01-01' });
  const visit = account.add(patient, { kind: 'debit', amountCents: 10000, date: today, label: 'Piano di cure' });
  account.paymentPlans.create(patient, { totalCents: 9000, installments: 3, firstDue: today });
  const claim = insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [visit.id] });
  insurance.changeClaimStatus(patient, claim, { action: 'send', version: 1 });
  insurance.changeClaimStatus(patient, claim, { action: 'pay', version: 2, paidCents: 5000, date: today });
  const paid = () => account.paymentPlans.list(patient, today)[0].paidCents;
  assert.equal(paid(), 0);
  account.add(patient, { kind: 'payment', amountCents: 4000, date: today, label: 'Rata', method: 'cash' });
  const wrong = account.add(patient, { kind: 'payment', amountCents: 2500, date: today, label: 'Rata errata', method: 'card' });
  assert.equal(paid(), 6500);
  account.reverse(patient, wrong.id, { note: 'Importo errato' });
  assert.equal(paid(), 4000);
  account.add(patient, { kind: 'refund', amountCents: 1000, date: today, label: 'Rimborso', method: 'cash', note: 'Anticipo restituito' });
  assert.equal(paid(), 3000);
  account.add(patient, { kind: 'refund', amountCents: 5000, date: today, label: 'Rimborso', method: 'cash', note: 'Eccedenza' });
  assert.equal(paid(), 0);
});

test('claims refuse reversed charges, refunds and reversal entries', t => {
  const { account, insurance, patient, charge } = open(t);
  const coverage = insurance.add(patient, { insurer: 'Demo', coverageBps: 8000, validFrom: '2026-01-01' });
  const kept = charge(4000);
  const reversed = account.add(patient, { kind: 'debit', amountCents: 3000, date: '2026-03-10', label: 'Errato' });
  account.reverse(patient, reversed.id, { note: 'Addebito errato', date: '2026-03-11' });
  const payment = account.add(patient, { kind: 'payment', amountCents: 1000, date: '2026-03-10', label: 'Acconto' });
  const reversal = account.reverse(patient, payment.id, { note: 'Pagamento errato', date: '2026-03-11' });
  const refund = account.add(patient, { kind: 'refund', amountCents: 500, date: '2026-03-12', label: 'Rimborso', note: 'Rimborso' });
  assert.deepEqual(insurance.claimable(patient).map(entry => entry.id), [kept.id]);
  for (const id of [reversed.id, reversal.id, refund.id]) {
    assert.throws(() => insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [id] }), error => error.status === 409);
  }
  assert.ok(insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [kept.id] }));
});

test('the simple estimate applies deductible, annual maximum already used and limit like the coordinated one', t => {
  const { insurance, patient, charge } = open(t);
  const coverage = insurance.add(patient, { insurer: 'Demo', coverageBps: 8000, validFrom: '2026-01-01',
    deductibleCents: 1000, annualMaxCents: 5000 });
  const body = { coverageId: coverage.id, date: '2026-06-01', totalCents: 6000 };
  assert.deepEqual(insurance.estimate(patient, body),
    { totalCents: 6000, insuranceCents: 4000, patientCents: 2000, deductibleCents: 1000, annualRemainingCents: 5000 });
  assert.equal(insurance.estimate(patient, body).insuranceCents,
    insurance.estimateCoordinated(patient, { date: '2026-06-01', lines: [{ code: 'DEMO-VISITA', amountCents: 6000 }] }).insuranceCents);
  // La pratica in bozza impegna franchigia e 4.000 del massimale: restano 1.000 di beneficio.
  insurance.createClaim(patient, { coverageId: coverage.id, entryIds: [charge(6000, '2026-03-10', 'DEMO-RESTAURO').id] });
  assert.deepEqual(insurance.estimate(patient, body),
    { totalCents: 6000, insuranceCents: 1000, patientCents: 5000, annualRemainingCents: 1000 });
});
