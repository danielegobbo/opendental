import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaStore } from './store.mjs';

// Funzioni mancanti emerse dalla revisione di parità del 10 dicembre 2026: dati sintetici.
function open(t, options = { defaultTimeZone: 'UTC' }) {
  const store = createAgendaStore(':memory:', options);
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  return { store, patient };
}

test('studio opening hours are validated and stored per weekday', t => {
  const { store } = open(t);
  const settings = store.studio.settings.get();
  assert.equal(settings.openingHours.length, 7);
  assert.deepEqual(settings.openingHours[0], { start: 480, end: 1080 });
  const hours = [{ start: 540, end: 1140 }, null, { start: 480, end: 780 }, { start: 480, end: 1080 },
    { start: 480, end: 1080 }, null, null];
  store.studio.settings.save({ timeZone: settings.timeZone, lockDate: null, openingHours: hours, version: settings.version });
  assert.deepEqual(store.studio.settings.get().openingHours, hours);
  const current = store.studio.settings.get();
  for (const invalid of [hours.slice(1), [...hours.slice(0, 6), { start: 600, end: 600 }], [...hours.slice(0, 6), { start: 481, end: 600 }],
    [...hours.slice(0, 6), { start: 0, end: 1445 }]]) {
    assert.throws(() => store.studio.settings.save({ timeZone: current.timeZone, lockDate: null, openingHours: invalid, version: current.version }), TypeError);
  }
  store.studio.settings.save({ timeZone: current.timeZone, lockDate: null, version: current.version });
  assert.deepEqual(store.studio.settings.get().openingHours, hours, 'omitting the hours keeps them unchanged');
});

test('free-slot search skips closed days and stays within opening hours', t => {
  const { store } = open(t);
  const provider = store.availability.addProvider('Operatrice Orari');
  const hours = [{ start: 540, end: 600 }, null, null, null, null, null, null];
  const monday = Date.parse('2030-03-04T00:00:00Z') / 60_000;
  for (let day = 0; day < 7; day += 1) {
    store.availability.addWindow({ kind: 'shift', providerId: provider.id, startMinute: monday + day * 1440, endMinute: monday + day * 1440 + 1440, operatoryId: null, reason: '', blocking: 0 });
  }
  const slots = store.findOpenings({ from: monday + 1440, to: monday + 7 * 1440, providerId: provider.id, operatoryIds: ['chair-a'],
    duration: 30, dailyStart: 0, dailyEnd: 1440, openingHours: hours });
  assert.deepEqual(slots, [], 'Tuesday to Sunday are closed');
  const monday1 = store.findOpenings({ from: monday, to: monday + 1440, providerId: provider.id, operatoryIds: ['chair-a'],
    duration: 30, dailyStart: 0, dailyEnd: 1440, openingHours: hours });
  assert.ok(monday1.length > 0);
  assert.ok(monday1.every(slot => slot.startMinute >= monday + 540 && slot.startMinute + 30 <= monday + 600));
  const narrowed = store.findOpenings({ from: monday, to: monday + 1440, providerId: provider.id, operatoryIds: ['chair-a'],
    duration: 30, dailyStart: 560, dailyEnd: 1440, openingHours: hours });
  assert.ok(narrowed.every(slot => slot.startMinute >= monday + 560));
});

test('treatment plan lines keep surfaces and pass them to the chart when the visit is completed', t => {
  const { store, patient } = open(t);
  assert.throws(() => store.treatment.create(patient, { title: 'Piano', lines: [{ code: 'DEMO-RESTAURO', surfaces: 'O', priority: 'normal', quantity: 1 }] }),
    /superfici non valide/);
  assert.throws(() => store.treatment.create(patient, { title: 'Piano', lines: [{ code: 'DEMO-RESTAURO', tooth: '16', surfaces: 'OO', priority: 'normal', quantity: 1 }] }),
    /superfici non valide/);
  const plan = store.treatment.create(patient, { title: 'Restauri', lines: [
    { code: 'DEMO-RESTAURO', tooth: '16', surfaces: 'mo', priority: 'normal', quantity: 1 },
    { code: 'DEMO-RESTAURO', tooth: '26', priority: 'normal', quantity: 1 },
  ] });
  const lines = store.treatment.list(patient)[0].lines;
  assert.equal(lines[0].surfaces, 'MO');
  assert.equal('surfaces' in lines[1], false);
  assert.equal(store.treatment.accept(patient, { planId: plan.id, version: 1 }), 'accepted');
  const provider = store.availability.addProvider('Operatrice Superfici');
  const start = Date.parse('2026-03-02T09:00:00Z') / 60_000;
  store.availability.addWindow({ kind: 'shift', providerId: provider.id, startMinute: start - 60, endMinute: start + 480, operatoryId: null, reason: '', blocking: 0 });
  const visit = store.save({ patientId: patient, patientName: 'Ana Demo', status: 'scheduled', pattern: 'XXXX', operatoryId: 'chair-a',
    startMinute: start, providerId: provider.id }).appointment;
  const linked = store.workflow.assign(visit.id, visit.version, plan.id);
  store.workflow.complete(visit.id, linked.version, [0]);
  const procedure = store.clinical.get(patient).procedures.find(item => item.tooth === '16');
  assert.equal(procedure.surfaces, 'MO');
});

test('assistant time in the pattern occupies the chair but not the provider', t => {
  const { store, patient } = open(t);
  const other = store.patients.create({ firstName: 'Bea', lastName: 'Demo' }).id;
  const provider = store.availability.addProvider('Operatrice Assistente');
  const start = Date.parse('2030-03-04T09:00:00Z') / 60_000;
  store.availability.addWindow({ kind: 'shift', providerId: provider.id, startMinute: start + 10, endMinute: start + 120, operatoryId: null, reason: '', blocking: 0 });
  // 10 minuti di assistente prima e dopo: il turno dell'operatore deve coprire solo la parte centrale.
  const first = store.save({ patientId: patient, patientName: 'Ana Demo', status: 'scheduled', pattern: '//XXXX//', operatoryId: 'chair-a',
    startMinute: start, providerId: provider.id });
  assert.ok(first.appointment, 'assistant time may fall outside the provider shift');
  assert.throws(() => store.save({ patientId: patient, patientName: 'Ana Demo', status: 'scheduled', pattern: 'XXXXXX', operatoryId: 'chair-b',
    startMinute: start + 120, providerId: provider.id }), /turno/);
  // La seconda visita dell'operatore inizia durante il tempo finale dell'assistente della prima, su un'altra poltrona.
  const second = store.save({ patientId: other, patientName: 'Bea Demo', status: 'scheduled', pattern: 'XXXX', operatoryId: 'chair-b',
    startMinute: start + 30, providerId: provider.id });
  assert.ok(second.appointment, 'the provider is free during the assistant-only slots');
  assert.throws(() => store.save({ patientId: other, patientName: 'Bea Demo', status: 'scheduled', pattern: 'XXXX', operatoryId: 'chair-c',
    startMinute: start + 20, providerId: provider.id }), /già occupato/);
  // La poltrona resta occupata per tutta la durata, compreso il tempo dell'assistente.
  const chair = store.save({ patientId: other, patientName: 'Bea Demo', status: 'scheduled', pattern: 'X', operatoryId: 'chair-a',
    startMinute: start + 35 });
  assert.ok(chair.conflicts?.length, 'assistant time still blocks the chair');
});
