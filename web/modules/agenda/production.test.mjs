import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { apiRule } from '../auth/permissions.mjs';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Produzione del giorno con obiettivo (A12): programmata dai piani collegati, eseguita dalle prestazioni, obiettivo dai turni.
const day = '2026-03-02';
const minuteOf = hour => Date.parse(day + 'T00:00:00Z') / 60_000 + hour * 60;

function open(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  t.after(() => store.close());
  const provider = store.availability.addProvider('Dott. Obiettivo');
  const current = store.availability.providers().find(item => item.id === provider.id);
  store.availability.saveProvider({ ...current, hourlyGoalCents: 15_000 });
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const other = store.patients.create({ firstName: 'Bea', lastName: 'Demo' }).id;
  return { store, provider: provider.id, patient, other };
}

function plannedVisit(store, patient, provider, hour) {
  const plan = store.treatment.create(patient, { title: 'Restauri', lines: [
    { code: 'DEMO-RESTAURO', tooth: '16', priority: 'normal', quantity: 1 },
    { code: 'DEMO-RESTAURO', tooth: '26', priority: 'normal', quantity: 2 },
  ] });
  store.treatment.accept(patient, { planId: plan.id, version: 1 });
  const visit = store.save({ patientId: patient, patientName: 'Demo', status: 'scheduled', pattern: 'XXXX',
    operatoryId: 'chair-a', startMinute: minuteOf(hour), providerId: provider }).appointment;
  const linked = store.workflow.assign(visit.id, visit.version, plan.id);
  return { plan: store.treatment.list(patient).find(item => item.id === plan.id), visit: { ...visit, version: linked.version } };
}

test('the day production adds linked plan lines, completed procedures and a goal from the shift hours', t => {
  const { store, provider, patient, other } = open(t);
  const range = { date: day, start: minuteOf(0), end: minuteOf(24) };
  assert.deepEqual(store.production.day(range).totals, { scheduledCents: 0, completedCents: 0, goalCents: 0, productionCents: 0 });

  // Due turni sovrapposti (9-13 e 12-14) valgono 5 ore; un turno del giorno dopo non conta.
  for (const [from, to] of [[9, 13], [12, 14], [33, 35]]) {
    store.availability.addWindow({ kind: 'shift', providerId: provider, operatoryId: null, startMinute: minuteOf(from), endMinute: minuteOf(to),
      reason: '', blocking: 1 });
  }
  const first = plannedVisit(store, patient, provider, 9);
  const price = first.plan.lines[0].unitCents;
  let report = store.production.day(range);
  assert.equal(report.providers.length, 1);
  assert.deepEqual({ ...report.providers[0] }, {
    providerId: provider, name: 'Dott. Obiettivo', scheduledCents: price * 3, visits: 1, completedCents: 0, procedures: 0,
    shiftMinutes: 300, goalCents: 75_000, productionCents: price * 3,
  });

  // Completando una voce, quella passa da programmata a eseguita; la voce restante resta programmata.
  store.workflow.complete(first.visit.id, first.visit.version, [0]);
  // Una prestazione inserita in Cartella nello stesso giorno, senza visita, conta come eseguita.
  store.clinical.addProcedure(other, { code: 'DEMO-RESTAURO', tooth: '36', date: day, note: '', providerId: provider });
  report = store.production.day(range);
  assert.equal(report.providers[0].completedCents, price * 2);
  assert.equal(report.providers[0].procedures, 2);
  assert.equal(report.providers[0].scheduledCents, 0, 'a completed visit no longer counts as scheduled');
  assert.equal(report.totals.productionCents, price * 2);

  // Una visita senza operatore va nella riga a parte; le visite annullate non contano.
  const second = plannedVisit(store, other, null, 15);
  const cancelled = plannedVisit(store, store.patients.create({ firstName: 'Cleo', lastName: 'Demo' }).id, provider, 13);
  store.save({ ...cancelled.visit, status: 'broken' });
  report = store.production.day(range);
  assert.equal(report.providers.length, 2);
  assert.deepEqual([report.providers[1].providerId, report.providers[1].scheduledCents, report.providers[1].goalCents],
    [null, second.plan.lines.reduce((sum, line) => sum + line.quantity * line.unitCents, 0), 0]);
  assert.equal(report.totals.goalCents, 75_000);

  // Annullando la prestazione di Cartella, esce dal prodotto eseguito.
  const chart = store.clinical.get(other).procedures.find(item => item.tooth === '36');
  store.clinical.voidProcedure(other, chart.id, { reason: 'Errore' }, { name: 'Dr. Demo' });
  assert.equal(store.production.day(range).providers[0].completedCents, price);
});

test('the hourly goal is validated and the production route needs the report permission', async t => {
  const { store, provider } = open(t);
  const current = store.availability.providers().find(item => item.id === provider);
  assert.equal(current.hourlyGoalCents, 15_000);
  for (const hourlyGoalCents of [-1, 1.5, 10_000_001, '100']) {
    assert.throws(() => store.availability.saveProvider({ ...current, hourlyGoalCents }), /obiettivo orario/);
  }
  const { hourlyGoalCents, ...withoutGoal } = current;
  assert.equal(store.availability.saveProvider(withoutGoal).hourlyGoalCents, 15_000, 'an older client keeps the goal');

  assert.equal(apiRule('/api/agenda/production', 'GET').permission, 'reports:read');
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/agenda/production?date=' + day);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).date, day);
});
