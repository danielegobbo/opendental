import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';

test('counts completed and pending quantities once in the studio calendar year', t => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'Europe/Rome' });
  t.after(() => store.close());
  const patientId = store.patients.create({ firstName: 'Ada', lastName: 'Demo', birthDate: '2008-07-14' }).id;
  const code = 'DEMO-IGIENE';
  store.carriers.save({ code: 'FONDO', name: 'Fondo sintetico' });
  store.insurance.plans.savePlan({ carrierCode: 'FONDO', name: 'Piano sintetico', coverageBps: 10000,
    eligibilityRules: [{ code, minAge: 18, maxAge: 70, annualQuantity: 4 }] });
  store.insurance.add(patientId, { sharedPlanId: store.insurance.plans.list()[0].id,
    validFrom: '2026-01-01', validTo: '2026-12-31' });
  function book(instant, quantities) {
    const plan = store.treatment.create(patientId, { title: 'Igiene', lines: quantities.map(quantity => ({
      code, quantity, priority: 'normal',
    })) });
    store.treatment.accept(patientId, { planId: plan.id, version: plan.version });
    return store.save({ patientId, patientName: 'Ada Demo', startMinute: Date.parse(instant) / 60_000,
      operatoryId: 'chair-a', status: 'scheduled', pattern: 'XXXX' }, { planId: plan.id }).appointment;
  }
  const earlier = book('2026-01-03T09:00:00Z', [1]);
  store.workflow.complete(earlier.id, earlier.version, [0]);
  const chart = store.clinical.addProcedure(patientId, { code, date: '2026-03-10' });
  const pending = book('2025-12-31T23:15:00Z', [1]); // 1 gennaio 2026 a Roma.
  book('2025-12-31T22:15:00Z', [8]); // 31 dicembre 2025 a Roma.
  const visit = book('2026-07-14T09:00:00Z', [1, 1]);
  const reasons = () => store.insurance.appointmentWarnings(visit).map(warning => warning.reason);
  assert.deepEqual(reasons(), ['Limite annuale di prestazioni superato.']);
  store.clinical.voidProcedure(patientId, chart.id, { reason: 'Inserita per errore' });
  assert.deepEqual(reasons(), []);
  const moved = store.save({ id: visit.id, version: visit.version, startMinute: visit.startMinute - 1440 }).appointment;
  assert.deepEqual(store.insurance.appointmentWarnings(moved).map(warning => warning.reason), ['Età fuori dai limiti della copertura.']);
  store.save({ id: pending.id, version: pending.version, status: 'broken' });
  book('2026-07-20T09:00:00Z', [1]);
  assert.deepEqual(reasons(), []);
  const future = book('2027-01-04T09:00:00Z', [8]);
  assert.deepEqual(store.insurance.appointmentWarnings(future), []);
});
