import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { studioClock } from './clock.mjs';
import { attachStudio } from './store.mjs';
import { createAgendaStore } from '../agenda/store.mjs';

// Dati sintetici. Europe/Rome: +1 in inverno, +2 in estate.
const minuteOf = iso => Date.parse(iso) / 60_000;

function openStore(context, defaultTimeZone = 'Europe/Rome') {
  const store = createAgendaStore(':memory:', { defaultTimeZone });
  context.after(() => store.close());
  return store;
}

// Fissa l'orologio di Date per la durata del test; i timer restano reali.
function freeze(context, iso) {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse(iso) });
  context.after(() => context.mock.timers.reset());
}

test('reads the studio zone for each database and falls back to UTC without studio settings', context => {
  const bare = new DatabaseSync(':memory:');
  context.after(() => bare.close());
  const lateEvening = Date.parse('2026-12-09T23:30:00Z');
  assert.equal(studioClock(bare).timeZone(), 'UTC');
  assert.equal(studioClock(bare).today(lateEvening), '2026-12-09');

  const db = new DatabaseSync(':memory:');
  context.after(() => db.close());
  const clock = studioClock(db);
  assert.equal(clock.timeZone(), 'UTC', 'le impostazioni create dopo l’orologio valgono dalla lettura successiva');
  const studio = attachStudio(db, { defaultTimeZone: 'Europe/Rome' });
  assert.equal(studioClock(db), clock);
  assert.equal(clock.today(lateEvening), '2026-12-10');
  assert.equal(clock.today(Date.parse('2026-12-09T22:59:00Z')), '2026-12-09');
  assert.equal(clock.dateOfMinute(minuteOf('2026-06-30T22:00:00Z')), '2026-07-01');
  assert.deepEqual(clock.dayRange('2026-12-10'), { start: minuteOf('2026-12-09T23:00:00Z'), end: minuteOf('2026-12-10T23:00:00Z') });

  studio.settings.save({ timeZone: 'America/New_York', version: studio.settings.get().version }, { today: '2026-12-09' });
  assert.equal(clock.today(lateEvening), '2026-12-09');
  assert.equal(studioClock(bare).timeZone(), 'UTC');
});

test('accepts today in the studio zone after local midnight and still refuses tomorrow', context => {
  freeze(context, '2026-12-09T23:30:00Z');
  const store = openStore(context);
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Fittizia', birthDate: '2026-12-10' });
  assert.equal(patient.birthDate, '2026-12-10');
  assert.throws(() => store.patients.create({ firstName: 'Bea', lastName: 'Fittizia', birthDate: '2026-12-11' }), TypeError);

  const entry = store.account.add(patient.id, { date: '2026-12-10', label: 'Addebito fittizio', kind: 'debit', amountCents: 1000 });
  assert.equal(entry.date, '2026-12-10');
  assert.throws(() => store.account.add(patient.id, { date: '2026-12-11', label: 'Futuro', kind: 'debit', amountCents: 1 }), TypeError);
  const reversal = store.account.reverse(patient.id, entry.id, { note: 'Storno fittizio' });
  assert.equal(reversal.date, '2026-12-10', 'la data predefinita dello storno è la data dello studio');

  store.clinical.addProcedure(patient.id, { date: '2026-12-10', code: 'DEMO-VISITA' });
  assert.throws(() => store.clinical.addProcedure(patient.id, { date: '2026-12-11', code: 'DEMO-VISITA' }), TypeError);
  assert.throws(() => store.perio.add(patient.id, { date: '2026-12-11', teeth: {} }), TypeError);
});

test('uses the UTC day when the studio zone is UTC', context => {
  freeze(context, '2026-12-09T23:30:00Z');
  const store = openStore(context, 'UTC');
  assert.throws(() => store.patients.create({ firstName: 'Ada', lastName: 'Fittizia', birthDate: '2026-12-10' }), TypeError);
  assert.equal(store.patients.create({ firstName: 'Ada', lastName: 'Fittizia', birthDate: '2026-12-09' }).birthDate, '2026-12-09');
});

test('completes a visit just after local midnight with the local date of the visit', context => {
  freeze(context, '2026-12-09T23:40:00Z');
  const store = openStore(context);
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Fittizia' });
  const { appointment: visit } = store.save({
    patientId: patient.id, patientName: 'Nome Fittizio', operatoryId: 'chair-a', pattern: 'XX',
    startMinute: minuteOf('2026-12-09T23:10:00Z'), status: 'scheduled',
  });
  const done = store.workflow.complete(visit.id, visit.version, [], [{ code: 'DEMO-VISITA' }]);
  assert.equal(done.status, 'completed');
  const procedures = store.clinical.get(patient.id).procedures;
  assert.deepEqual(procedures.map(item => item.date), ['2026-12-10']);
});

test('counts appointments, registrations and plans by local day and month around midnight', context => {
  const store = openStore(context);
  function schedule(iso, status = 'scheduled', operatoryId = 'chair-a') {
    assert.ok(store.save({ patientName: 'Nome Fittizio', operatoryId, pattern: 'X', startMinute: minuteOf(iso), status }).appointment);
  }
  schedule('2024-02-28T22:55:00Z');
  schedule('2024-02-28T23:00:00Z');
  schedule('2024-02-29T22:55:00Z', 'broken');
  schedule('2024-02-29T23:00:00Z');
  schedule('2024-03-01T23:00:00Z');
  const report = store.reports.get({ from: '2024-02-29', to: '2024-03-01' });
  assert.deepEqual(report.days.map(({ date, scheduled, broken }) => ({ date, scheduled, broken })), [
    { date: '2024-02-29', scheduled: 1, broken: 1 },
    { date: '2024-03-01', scheduled: 1, broken: 0 },
  ]);
  assert.equal(report.totals.scheduled, 2);

  const chairs = store.reports.run('operatories', { from: '2024-02-29', to: '2024-02-29' });
  assert.equal(chairs.rows.reduce((sum, row) => sum + row.scheduled + row.broken, 0), 2);

  // Registrazioni e piani alle 00:30 di Roma del 1° aprile, cioè il 31 marzo in UTC.
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-31T22:30:00Z') });
  context.after(() => context.mock.timers.reset());
  const patient = store.patientRegistry.register({ firstName: 'Ada', lastName: 'Fittizia' });
  store.treatment.create(patient.id, { title: 'Piano fittizio', lines: [{ code: 'DEMO-IGIENE', tooth: '11', priority: 'normal', quantity: 1, unitCents: 5000 }] });
  context.mock.timers.reset();

  const registrations = store.reports.run('patients', { from: '2026-03-31', to: '2026-04-01' });
  assert.deepEqual(registrations.rows, [{ day: '2026-03-31', created: 0 }, { day: '2026-04-01', created: 1 }]);
  assert.equal(registrations.columns[0].label, 'Data');
  const plans = store.reports.run('treatment', { from: '2026-04-01', to: '2026-04-01' });
  assert.deepEqual(plans.rows.map(row => [row.month, row.proposed]), [['2026-04', 1]]);
  assert.equal(store.reports.run('treatment', { from: '2026-03-31', to: '2026-03-31' }).rows.length, 0);
});
