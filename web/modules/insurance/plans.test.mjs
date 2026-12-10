import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';

function open(t) {
  const store = createAgendaStore();
  t.after(() => store.close());
  store.carriers.save({ code: 'FONDO', name: 'Fondo sintetico' });
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Demo', birthDate: '2008-07-14' }).id;
  const other = store.patients.create({ firstName: 'Bea', lastName: 'Demo' }).id;
  return { store, patient, other, catalog: store.insurance.plans };
}

test('one shared plan drives multiple patients with category, code and carrier tariff precedence', t => {
  const { store, patient, other, catalog } = open(t);
  const procedures = store.account.listProcedures({ includeVersion: true });
  const visits = procedures.find(row => row.code === 'DEMO-VISITA');
  store.account.updateProcedure(visits.code, { ...visits, category: 'Prevenzione' });
  assert.equal(catalog.saveTariff({ carrierCode: 'FONDO', code: 'DEMO-VISITA', priceCents: 5000 }), 'saved');
  const input = {
    carrierCode: 'FONDO', name: 'Piano sintetico', coverageBps: 2000,
    categoryRules: [{ category: 'Prevenzione', coverageBps: 8000 }],
    codeRules: [{ code: 'DEMO-IGIENE', coverageBps: 6000 }],
  };
  assert.equal(catalog.savePlan(input), 'saved');
  const [plan] = catalog.list();
  const first = store.insurance.add(patient, { sharedPlanId: plan.id, validFrom: '2026-01-01', policy: 'ADA' });
  const second = store.insurance.add(other, {
    sharedPlanId: plan.id, validFrom: '2026-01-01', policy: 'BEA', codeRules: [{ code: 'DEMO-VISITA', coverageBps: 4000 }],
  });
  assert.equal(first.insurer, 'Fondo sintetico');
  assert.equal(second.sharedPlanName, 'Piano sintetico');
  const estimate = (subject, coverageId) => store.insurance.estimate(subject, {
    date: '2026-08-01', coverageId, totalCents: 20000,
    lines: [{ code: 'DEMO-VISITA', amountCents: 10000 }, { code: 'DEMO-IGIENE', amountCents: 10000 }],
  });
  assert.equal(estimate(patient, first.id).insuranceCents, 10000);
  assert.equal(estimate(other, second.id).insuranceCents, 8000);
  assert.equal(catalog.savePlan({ ...plan, version: 0 }), 'stale');
  assert.equal(catalog.savePlan({ ...plan, categoryRules: [{ category: 'Prevenzione', coverageBps: 5000 }] }), 'saved');
  assert.equal(estimate(patient, first.id).insuranceCents, 8500);
  const [edited] = catalog.list();
  assert.equal(catalog.savePlan({ ...edited, archived: true }), 'saved');
  assert.equal(estimate(patient, first.id).insuranceCents, 8500);
  assert.throws(() => store.insurance.add(patient, { sharedPlanId: plan.id, validFrom: '2026-01-01' }), /piano assicurativo attivo/);
  const [tariff] = catalog.tariffs();
  assert.equal(catalog.saveTariff({ ...tariff, priceCents: 0, version: 0 }), 'stale');
  assert.equal(catalog.saveTariff({ ...tariff, remove: true }), 'saved');
  assert.equal(estimate(patient, first.id).insuranceCents, 11000);
});

test('applies age and annual frequency to estimates and reserves quantity in live claims only', t => {
  const { store, patient, other, catalog } = open(t);
  catalog.savePlan({
    carrierCode: 'FONDO', name: 'Prevenzione', coverageBps: 10000,
    eligibilityRules: [{ code: 'DEMO-IGIENE', minAge: 18, maxAge: 70, annualQuantity: 2 }],
  });
  const [plan] = catalog.list();
  const first = store.insurance.add(patient, { sharedPlanId: plan.id, validFrom: '2026-01-01' });
  const second = store.insurance.add(other, { sharedPlanId: plan.id, validFrom: '2026-01-01' });
  const estimate = (subject, coverageId, date, quantity = 1) => store.insurance.estimate(subject, {
    date, coverageId, totalCents: quantity * 10000, lines: [{ code: 'DEMO-IGIENE', quantity, amountCents: quantity * 10000 }],
  });
  assert.equal(estimate(patient, first.id, '2026-07-13').restrictions[0].reason, 'age');
  assert.equal(estimate(other, second.id, '2026-07-14').restrictions[0].reason, 'birthDate');
  assert.equal(estimate(patient, first.id, '2026-07-14', 3).insuranceCents, 20000);
  const debit = store.account.add(patient, {
    kind: 'debit', date: '2026-07-20', amountCents: store.account.findActiveProcedure('DEMO-IGIENE').priceCents,
    label: 'Igiene sintetica', procedureCode: 'DEMO-IGIENE',
  });
  const claimId = store.insurance.createClaim(patient, { coverageId: first.id, entryIds: [debit.id] });
  const current = estimate(patient, first.id, '2026-08-01', 2);
  assert.equal(current.insuranceCents, 10000);
  assert.deepEqual(current.restrictions, [{ code: 'DEMO-IGIENE', reason: 'frequency', coveredQuantity: 1, quantity: 2 }]);
  assert.equal(estimate(patient, first.id, '2027-01-01', 2).insuranceCents, 20000);
  store.insurance.changeClaimStatus(patient, claimId, { action: 'cancel', version: 1 });
  assert.equal(estimate(patient, first.id, '2026-08-01', 2).insuranceCents, 20000);
});

test('insurance configuration API enforces the insurance role and exposes saved terms', async t => {
  const { store } = open(t);
  const localAuth = { session: request => ({
    sub: 'synthetic', name: 'Verifica', roles: request.headers.cookie ? ['contabilita'] : ['reception'],
  }) };
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const path = origin + '/api/insurance/plans';
  const body = JSON.stringify({ carrierCode: 'FONDO', name: 'Piano HTTP', coverageBps: 6500 });
  const headers = { origin, 'Content-Type': 'application/json' };
  assert.equal((await fetch(path, { method: 'PUT', headers, body })).status, 403);
  const response = await fetch(path, { method: 'PUT', headers: { ...headers, cookie: 'demo=1' }, body });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.plans[0].name, 'Piano HTTP');
  assert.equal(result.plans[0].coverageBps, 6500);
});
