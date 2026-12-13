import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';
import { today as zonedToday } from '../agenda/public/studio-zone.mjs';

const actor = { sub: 'local:clinico', name: 'Clinico Prova' };

function open(context) {
  const store = createAgendaStore();
  context.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Pia', lastName: 'Pianificata' }).id;
  const today = zonedToday(store.studio.settings.get().timeZone);
  return { store, patient, today };
}

test('records planned procedures linked to plan lines and completes them into one billable procedure', context => {
  const { store, patient, today } = open(context);
  const plan = store.treatment.create(patient, { title: 'Restauri', lines: [
    { code: 'DEMO-RESTAURO', tooth: '16', surfaces: 'MO', priority: 'normal', quantity: 1 },
    { code: 'DEMO-RESTAURO', tooth: '26', priority: 'normal', quantity: 1 },
  ] });
  assert.equal(store.treatment.accept(patient, { planId: plan.id, version: 1 }), 'accepted');
  // Le voci aperte compaiono in Cartella finché non c'è una prestazione da eseguire che le rappresenta.
  assert.deepEqual(store.clinical.get(patient).planLines.map(line => [line.tooth, line.position]), [['16', 0], ['26', 1]]);

  const planned = store.clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '16', surfaces: 'MO', date: today, status: 'planned' });
  let chart = store.clinical.get(patient);
  const row = chart.procedures.find(item => item.id === planned.id);
  assert.deepEqual([row.status, row.planId, row.planPosition, row.planTitle, row.completable, row.pendingCharge], ['planned', plan.id, 0, 'Restauri', true, undefined]);
  assert.deepEqual(chart.planLines.map(line => line.tooth), ['26']);
  assert.equal(store.workflow.pendingCharges(patient).length, 0);
  // La stessa voce non si collega due volte.
  assert.throws(() => store.clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '16', surfaces: 'MO', date: today, status: 'planned',
    planId: plan.id, planPosition: 0 }), error => error.status === 409);
  assert.throws(() => store.clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '17', date: today, status: 'planned',
    planId: plan.id, planPosition: 1 }), /altro dente/);

  assert.equal(store.clinical.completeProcedure(patient, planned.id, { date: today }, actor), 'completed');
  assert.equal(store.clinical.completeProcedure(patient, planned.id, { date: today }, actor), 'not-planned');
  chart = store.clinical.get(patient);
  const done = chart.procedures.find(item => item.id === planned.id);
  assert.deepEqual([done.status, done.pendingCharge, done.statusHistory.map(event => [event.fromStatus, event.toStatus, event.actor])],
    [undefined, true, [['planned', 'done', 'Clinico Prova']]]);
  assert.equal(chart.procedures.filter(item => !item.voidedAt).length, 1);
  assert.equal(store.workflow.pendingCharges(patient).length, 1);
  assert.deepEqual(store.treatment.list(patient)[0].lines.map(line => Boolean(line.completed)), [true, false]);
  // Una voce eseguita in Cartella non si completa di nuovo in Agenda.
  assert.deepEqual(store.workflow.bookablePlanIds(patient, store.treatment.list(patient)), [plan.id]);
});

test('completing a plan line in the agenda turns its planned procedure into the executed one', context => {
  const { store, patient, today } = open(context);
  const plan = store.treatment.create(patient, { title: 'Igiene', lines: [{ code: 'DEMO-RESTAURO', tooth: '36', priority: 'normal', quantity: 1 }] });
  store.treatment.accept(patient, { planId: plan.id, version: 1 });
  const planned = store.clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '36', date: today, status: 'planned' });
  const start = Math.floor(Date.now() / 60_000 / 5) * 5 - 60;
  const visit = store.save({ patientId: patient, patientName: 'Pia Pianificata', status: 'scheduled', pattern: 'XX', operatoryId: 'chair-a',
    startMinute: start }, { allowOverlap: true }).appointment;
  const linked = store.workflow.assign(visit.id, visit.version, plan.id);
  store.workflow.complete(visit.id, linked.version, [0], [], actor);
  const procedures = store.clinical.get(patient).procedures.filter(item => !item.voidedAt);
  assert.equal(procedures.length, 1);
  assert.deepEqual([procedures[0].id, procedures[0].status, procedures[0].voidable], [planned.id, undefined, true]);
  assert.equal(store.workflow.pendingCharges(patient).length, 1);
});

test('links free planned procedures when a plan is created and keeps referred and condition out of charges', context => {
  const { store, patient, today } = open(context);
  const planned = store.clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '46', date: today, status: 'planned' });
  store.clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '47', date: today, status: 'referred' });
  store.clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '48', date: today, status: 'condition' });
  const plan = store.treatment.create(patient, { title: 'Nuovo piano', lines: [{ code: 'DEMO-RESTAURO', tooth: '46', priority: 'high', quantity: 1 }] });
  const chart = store.clinical.get(patient);
  assert.equal(chart.procedures.find(item => item.id === planned.id).planId, plan.id);
  assert.equal(chart.planLines, undefined);
  assert.deepEqual(chart.procedures.map(item => item.status).sort(), ['condition', 'planned', 'referred']);
  assert.equal(store.workflow.pendingCharges(patient).length, 0);
  // Revisione del piano su un altro dente: il collegamento non corrisponde più e la prestazione torna libera.
  store.treatment.revise(patient, { planId: plan.id, version: 1, title: 'Nuovo piano', lines: [{ code: 'DEMO-RESTAURO', tooth: '45', priority: 'high', quantity: 1 }] }, 'Clinico');
  assert.equal(store.clinical.get(patient).procedures.find(item => item.id === planned.id).planId, undefined);
});
