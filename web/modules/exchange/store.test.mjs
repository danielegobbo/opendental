import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';
import { ExchangeError } from './store.mjs';

const operatoryIds = ['chair-a', 'chair-b', 'chair-c'];
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function open(t) {
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const other = store.patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  const options = { operatoryIds, findProcedure: code => store.account.findActiveProcedure(code), patientName: 'Ana Demo' };
  return { store, patient, other, options };
}

const file = (patient, extra = {}) => ({
  schema: 'opendental-web.patient-exchange', version: 1, exportedAt: '2026-06-01T08:00:00.000Z', subjectId: patient,
  appointments: [
    { id: id(1), beginsAt: '2026-06-02T09:00:00.000Z', durationMinutes: 30, operatoryId: 'chair-a', status: 'scheduled' },
    { id: id(2), beginsAt: '2026-05-02T09:00:00.000Z', durationMinutes: 60, operatoryId: 'chair-b', status: 'completed' },
  ],
  procedures: [{ id: id(3), code: 'DEMO-VISITA', tooth: '', date: '2026-05-02' }, { id: id(4), code: 'DEMO-RESTAURO', tooth: '36', date: '2026-05-02' }],
  ...extra,
});

test('previews, imports atomically and stays idempotent on a second import', t => {
  const { store, patient, options } = open(t);
  const preview = store.exchange.preview(patient, file(patient), options);
  assert.equal(preview.ok, true);
  assert.deepEqual(preview.summary, { createAppointments: 2, createProcedures: 2, existingAppointments: 0, existingProcedures: 0 });
  assert.deepEqual(preview.warnings, []);
  assert.equal(store.listByPatient(patient).length, 0, 'preview must not write');

  assert.deepEqual(store.exchange.apply(patient, file(patient), options).createAppointments, 2);
  const exported = store.exchange.get(patient);
  assert.deepEqual(exported.appointments.map(item => [item.id, item.status, item.durationMinutes]),
    [[id(2), 'completed', 60], [id(1), 'scheduled', 30]]);
  assert.deepEqual(exported.procedures.map(item => item.id), [id(3), id(4)]);
  assert.equal(store.clinical.get(patient).procedures.find(item => item.id === id(4)).label, 'Restauro');

  const again = store.exchange.preview(patient, file(patient), options);
  assert.deepEqual(again.summary, { createAppointments: 0, createProcedures: 0, existingAppointments: 2, existingProcedures: 2 });
  store.exchange.apply(patient, file(patient), options);
  assert.equal(store.exchange.get(patient).appointments.length, 2);
});

test('reports every invalid record and conflict, and writes nothing when any is present', t => {
  const { store, patient, other, options } = open(t);
  store.exchange.apply(other, file(other, { procedures: [] }), options);
  const bad = file(patient, {
    subjectId: other,
    appointments: [
      { id: id(1), beginsAt: '2026-06-02T09:00:00.000Z', durationMinutes: 30, operatoryId: 'chair-a', status: 'scheduled' },
      { id: id(5), beginsAt: '2026-06-02T09:15:00.000Z', durationMinutes: 30, operatoryId: 'chair-a', status: 'scheduled' },
      { id: id(6), beginsAt: '2026-06-02T09:03:00.000Z', durationMinutes: 7, operatoryId: 'chair-z', status: 'boh' },
      { id: id(7), beginsAt: '2026-06-03T09:00:00.000Z', durationMinutes: 30, operatoryId: 'chair-z', status: 'scheduled' },
      { id: id(7), beginsAt: '2026-06-03T10:00:00.000Z', durationMinutes: 30, operatoryId: 'chair-c', status: 'scheduled' },
    ],
    procedures: [{ id: id(8), code: 'NON-ESISTE', tooth: '', date: '2026-05-02' }, { id: id(9), code: 'DEMO-VISITA', tooth: '99', date: '2026-02-30' }],
  });
  const preview = store.exchange.preview(patient, bad, options);
  assert.equal(preview.ok, false);
  assert.equal(preview.warnings.length, 1);
  const text = preview.errors.join('\n');
  for (const expected of [/già con dati diversi o per un altro paziente/, /si sovrappone/, /inizio UTC non valido/, /durata non valida/,
    /stato non valido/, /poltrona chair-z inesistente/, /identificativo ripetuto/, /assente dal listino/, /dente FDI non valido/, /data non valida/]) {
    assert.match(text, expected);
  }
  assert.throws(() => store.exchange.apply(patient, bad, options), error => error instanceof ExchangeError && error.errors.length > 5);
  assert.equal(store.exchange.get(patient).appointments.length, 0);
  assert.throws(() => store.exchange.preview(patient, { schema: 'altro', version: 1 }, options), ExchangeError);
  assert.throws(() => store.exchange.preview(patient, { ...file(patient), version: 2 }, options), ExchangeError);
});

test('exports plans and pending recalls on request and lists the agenda by range', t => {
  const { store, patient, options } = open(t);
  store.treatment.create(patient, { title: 'Piano', lines: [{ code: 'DEMO-IGIENE', priority: 'normal', quantity: 1, unitCents: 6000 }] });
  store.recalls.addRecall(patient, { title: 'Igiene semestrale', dueDate: '2026-12-01' });
  const basic = store.exchange.get(patient);
  assert.equal('treatmentPlans' in basic, false);
  const full = store.exchange.get(patient, { include: ['plans', 'recalls'] });
  assert.deepEqual(full.treatmentPlans[0].lines, [{ code: 'DEMO-IGIENE', tooth: '', quantity: 1 }]);
  assert.equal(full.recalls[0].dueDate, '2026-12-01');
  assert.equal('title' in full.recalls[0], false);
  store.exchange.apply(patient, file(patient), options);
  const start = Date.parse('2026-06-02T00:00:00Z') / 60_000;
  assert.deepEqual(store.exchange.agenda(start, start + 1440).map(row => [row.id, row.patientId]), [[id(1), patient]]);
});
