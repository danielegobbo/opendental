import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { apiRule, permissionsFor } from '../auth/permissions.mjs';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';

// Elenco attività (C06, E19): attività dello studio collegate facoltativamente a paziente e appuntamento.
function open(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Attività' }).id;
  const visit = store.save({ patientId: patient, patientName: 'Ada Attività', status: 'scheduled', pattern: 'XXXX', operatoryId: 'chair-a',
    startMinute: Date.parse('2026-03-02T09:00:00Z') / 60_000 }).appointment;
  return { store, patient, visit };
}

test('tasks link to a visit and its patient, close with author and reopen', t => {
  const { store, patient, visit } = open(t);
  const linked = store.tasks.create({ title: 'Richiamare per il preventivo', dueDate: '2026-03-01', appointmentId: visit.id }, 'Reception');
  assert.deepEqual([linked.patientId, linked.patientName, linked.appointmentStart, linked.status, linked.createdBy],
    [patient, 'Ada Attività', visit.startMinute, 'open', 'Reception']);
  const general = store.tasks.create({ title: 'Ordinare guanti', description: 'Taglia M\nscatola da 100' }, 'Reception');
  assert.equal(general.patientId, null);

  assert.deepEqual(store.tasks.list().map(task => task.title), ['Richiamare per il preventivo', 'Ordinare guanti'], 'due first');
  assert.deepEqual(store.tasks.list({ appointmentId: visit.id }).map(task => task.id), [linked.id]);
  assert.deepEqual(store.tasks.counts('2026-03-01'), { open: 2, due: 1 });

  const done = store.tasks.update(linked.id, { version: linked.version, status: 'done' }, 'Dott. Rossi');
  assert.deepEqual([done.status, done.doneBy, typeof done.doneAt], ['done', 'Dott. Rossi', 'string']);
  assert.throws(() => store.tasks.update(linked.id, { version: linked.version, status: 'open' }, 'X'), { status: 409 });
  assert.deepEqual(store.tasks.list({ status: 'done' }).map(task => task.id), [linked.id]);
  const reopened = store.tasks.update(linked.id, { version: done.version, status: 'open' }, 'X');
  assert.deepEqual([reopened.status, reopened.doneBy, reopened.doneAt], ['open', null, null]);

  for (const body of [{ title: '' }, { title: 'x'.repeat(121) }, { title: 'Ok', dueDate: '2026-02-30' }, { title: 'Ok', appointmentId: 'missing' },
    { title: 'Ok', patientId: 'missing' }]) {
    assert.throws(() => store.tasks.create(body, 'X'), { name: 'TaskError' }, JSON.stringify(body));
  }
  const other = store.patients.create({ firstName: 'Bea', lastName: 'Altra' }).id;
  assert.throws(() => store.tasks.create({ title: 'Ok', appointmentId: visit.id, patientId: other }, 'X'), /altro paziente/);

  // Eliminando la visita l'attività resta, senza collegamento all'appuntamento.
  store.remove(visit.id, visit.version);
  assert.equal(store.tasks.get(linked.id).appointmentId, null);
});

test('the tasks API needs the tasks permissions given to reception and clinical roles', async t => {
  const { store, visit } = open(t);
  assert.equal(apiRule('/api/tasks', 'GET').permission, 'tasks:read');
  assert.equal(apiRule('/api/tasks', 'POST').permission, 'tasks:write');
  assert.equal(apiRule('/api/tasks/00000000-0000-4000-8000-000000000000', 'PATCH').permission, 'tasks:write');
  for (const role of ['reception', 'clinico']) assert.ok(permissionsFor([role]).includes('tasks:write'), role);
  assert.equal(permissionsFor(['contabilita']).includes('tasks:read'), false);

  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (path, method = 'GET', body) => {
    const response = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const created = await call('/api/tasks', 'POST', { title: 'Inviare radiografie', appointmentId: visit.id });
  assert.equal(created.status, 201);
  assert.equal((await call('/api/tasks', 'POST', { title: '' })).status, 400);
  const listed = await call('/api/tasks?appointmentId=' + visit.id);
  assert.deepEqual([listed.data.tasks.length, listed.data.counts.open], [1, 1]);
  const closed = await call('/api/tasks/' + created.data.task.id, 'PATCH', { version: 1, status: 'done' });
  assert.equal(closed.data.task.status, 'done');
  assert.equal((await call('/api/tasks?status=all')).data.tasks.length, 1);
  assert.equal((await call('/api/tasks?status=bogus')).status, 400);
});
