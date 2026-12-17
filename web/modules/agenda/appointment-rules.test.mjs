import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

const startMinute = Date.parse('2026-03-02T09:00:00Z') / 60_000;
const rule = { name: 'Prevenzione', startCode: 'demo-igiene', endCode: 'DEMO-VISITA', blockDoubleBooking: true };

function open(t) {
  const store = createAgendaStore();
  t.after(() => store.close());
  return store;
}

function acceptedPlan(store, firstName, code = 'DEMO-IGIENE') {
  const patient = store.patients.create({ firstName, lastName: 'Demo', birthDate: '2008-07-14' });
  const plan = store.treatment.create(patient.id, { title: 'Piano sintetico', lines: [{ code, quantity: 1, priority: 'normal' }] });
  store.treatment.accept(patient.id, { planId: plan.id, version: plan.version });
  return { patientId: patient.id, planId: plan.id };
}

test('blocks a matching booking, move and link for the same hygienist and respects the interval boundary', t => {
  const store = open(t);
  const first = acceptedPlan(store, 'Ada');
  const second = acceptedPlan(store, 'Bea', 'DEMO-VISITA');
  const { id } = store.availability.addProvider('Igea Demo');
  store.availability.saveProvider({ ...store.availability.providers().find(person => person.id === id), role: 'hygienist' });
  const base = { status: 'scheduled', pattern: 'XXXX', patientName: 'Demo', hygienistId: id };
  store.appointmentRules.save(rule);
  const [saved] = store.appointmentRules.list();
  assert.equal(saved.startCode, 'DEMO-IGIENE');
  const source = store.save({ ...base, patientId: first.patientId, startMinute, operatoryId: 'chair-a' }, first).appointment;
  const candidate = { ...base, patientId: second.patientId, startMinute, operatoryId: 'chair-b' };
  const conflict = { status: 409, message: /«Prevenzione»/ };
  assert.throws(() => store.save(candidate, second), conflict);
  assert.deepEqual(store.listByPatient(second.patientId), []);
  const adjacent = store.save({ ...candidate, startMinute: startMinute + 20 }, second).appointment;
  assert.throws(() => store.save({ id: adjacent.id, version: adjacent.version, startMinute }), conflict);
  assert.equal(store.get(adjacent.id).startMinute, startMinute + 20);
  store.workflow.assign(adjacent.id, adjacent.version, null);
  const blank = store.save(candidate, { allowOverlap: true }).appointment;
  assert.throws(() => store.workflow.assign(blank.id, blank.version, second.planId), conflict);
  assert.equal(store.workflow.detail(blank.id).planId, null);
  assert.equal(store.get(blank.id).version, blank.version);
  store.save({ id: source.id, version: source.version, status: 'broken' });
  assert.equal(store.workflow.assign(blank.id, blank.version, second.planId).planId, second.planId);
});

test('versions and audits the rules API and discloses insurance warnings only to authorised workflow users', async t => {
  const store = open(t);
  const { patientId, planId } = acceptedPlan(store, 'Ada');
  store.carriers.save({ code: 'FONDO', name: 'Fondo sintetico' });
  store.insurance.plans.savePlan({ carrierCode: 'FONDO', name: 'Piano assicurativo', coverageBps: 10000,
    eligibilityRules: [{ code: 'DEMO-IGIENE', minAge: 18 }] });
  store.insurance.add(patientId, { sharedPlanId: store.insurance.plans.list()[0].id, validFrom: '2026-01-01' });
  const roles = { admin: ['amministratore'], clinico: ['clinico'],
    completo: ['clinico', 'contabilita', 'reception'], reception: ['reception'] };
  const server = createAgendaServer(store, { localAuth: { session: request => {
    const sub = request.headers.cookie?.slice('demo='.length);
    return { sub, name: 'Verifica', roles: roles[sub] };
  } } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function request(path, role, method = 'GET', body) {
    const response = await fetch(origin + path, { method, headers: { origin, cookie: 'demo=' + role,
      'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  }

  const table = '/api/tables/appointment-rules';
  assert.equal((await request(table, 'clinico')).status, 403);
  assert.equal((await request(table, 'clinico', 'PUT', rule)).status, 403);
  const created = await request(table, 'admin', 'PUT', rule);
  assert.equal(created.status, 200);
  const [saved] = created.data.appointmentRules;
  assert.equal((await request(table, 'admin', 'PUT', { ...saved, active: false })).data.appointmentRules[0].version, 2);
  assert.equal((await request(table, 'admin', 'PUT', saved)).status, 409);
  const audit = await request('/api/audit', 'admin');
  assert.ok(audit.data.events.some(event => event.operation === 'tables:write' && event.targetId === saved.id));

  const booking = await request('/api/agenda', 'completo', 'POST',
    { patientId, startMinute, pattern: 'XXXX', operatoryId: 'chair-a' });
  assert.equal(booking.status, 201);
  const visit = '/api/agenda/' + booking.data.appointment.id + '/treatment';
  assert.equal((await request(visit, 'reception')).status, 403);
  const assigned = await request(visit, 'clinico', 'POST', { version: 1, planId });
  assert.equal(assigned.status, 200);
  assert.equal(Object.hasOwn(assigned.data, 'insuranceWarnings'), false);
  assert.equal(Object.hasOwn((await request(visit, 'clinico')).data, 'insuranceWarnings'), false);
  const visible = await request(visit, 'completo', 'POST', { version: assigned.data.version, planId });
  assert.equal(visible.status, 200);
  assert.deepEqual(visible.data.insuranceWarnings, [
    { code: 'DEMO-IGIENE', insurer: 'Fondo sintetico', reason: 'Età fuori dai limiti della copertura.' },
  ]);
  assert.deepEqual((await request(visit, 'completo')).data.insuranceWarnings, visible.data.insuranceWarnings);

  const providerId = store.availability.addProvider('Operatore Demo').id;
  const currentRule = (await request(table, 'admin')).data.appointmentRules[0];
  assert.equal((await request(table, 'admin', 'PUT', { ...currentRule, active: true })).status, 200);
  const first = acceptedPlan(store, 'Bea');
  const second = acceptedPlan(store, 'Cleo', 'DEMO-VISITA');
  const placement = { startMinute: startMinute + 60, pattern: 'XXXX', providerId };
  store.availability.addWindow({ kind: 'shift', providerId, operatoryId: null,
    startMinute, endMinute: startMinute + 180, reason: '', blocking: 1 });
  const firstBooking = await request('/api/agenda', 'completo', 'POST', { ...placement, ...first, operatoryId: 'chair-a' });
  assert.equal(firstBooking.status, 201, firstBooking.data.error);
  const conflict = await request('/api/agenda', 'completo', 'POST', { ...placement, ...second, operatoryId: 'chair-b' });
  assert.equal(conflict.status, 409);
  assert.match(conflict.data.error, /«Prevenzione»/);
});
