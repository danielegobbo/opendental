import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';
import { createAgendaServer } from '../agenda/server.mjs';

// C07: scheda ortodontica con colonne dello studio e righe per data, aperta anche dalla visita.
test('configures ortho chart columns, records rows by visit date and keeps values of inactive columns', async t => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  t.after(() => store.close());
  const server = createAgendaServer(store, { localAuth: { session: request => {
    const role = request.headers.cookie.slice(5);
    return { sub: role, name: 'Verifica ' + role, roles: role.split('+') };
  } } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, role, method = 'GET', body) => {
    const response = await fetch(origin + path, { method,
      headers: { origin, cookie: 'demo=' + role, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const columns = '/api/tables/ortho-columns';
  assert.equal((await request(columns, 'clinico', 'POST', { name: 'Arco', kind: 'text' })).status, 403);
  assert.equal((await request(columns, 'amministratore', 'POST', { name: 'Arco', kind: 'colore' })).status, 400);
  const arch = (await request(columns, 'amministratore', 'POST', { name: 'Arco superiore', kind: 'text' })).data.column;
  const elastics = (await request(columns, 'amministratore', 'POST', { name: 'Elastici (ore)', kind: 'number' })).data.column;
  const brackets = (await request(columns, 'amministratore', 'POST', { name: 'Attacchi controllati', kind: 'boolean' })).data.column;
  assert.equal((await request(columns, 'amministratore', 'POST', { name: 'Arco superiore', kind: 'text' })).status, 409);
  assert.deepEqual([arch.position, elastics.position, brackets.position], [1, 2, 3]);

  const patientId = store.patients.create({ firstName: 'Olga', lastName: 'Orto' }).id;
  const other = store.patients.create({ firstName: 'Altro', lastName: 'Paziente' }).id;
  const visit = store.save({ patientId: other, operatoryId: 'chair-a', startMinute: 29_000_000, status: 'scheduled', pattern: 'XX' }).appointment;
  const path = '/api/patients/' + patientId + '/ortho-chart';
  const cells = { [arch.id]: ' 0.014 NiTi ', [elastics.id]: 12, [brackets.id]: true };
  assert.equal((await request(path, 'reception', 'POST', { visitDate: '2027-03-01', cells })).status, 403);
  assert.equal((await request(path, 'clinico', 'POST', { visitDate: '2027-02-30', cells })).status, 400);
  assert.equal((await request(path, 'clinico', 'POST', { visitDate: '2027-03-01', cells: { [elastics.id]: 'dodici' } })).status, 400);
  assert.equal((await request(path, 'clinico', 'POST', { visitDate: '2027-03-01', appointmentId: visit.id, cells })).status, 400, 'visit of another patient');
  const created = await request(path, 'clinico', 'POST', { visitDate: '2027-03-01', cells });
  assert.equal(created.status, 201);
  const { row } = created.data;
  assert.deepEqual(row.cells, { [arch.id]: '0.014 NiTi', [elastics.id]: 12, [brackets.id]: true });
  assert.equal(row.createdBy, 'Verifica clinico');

  // Colonna disattivata: il valore resta, ma non si modifica più.
  await request(columns + '/' + elastics.id, 'amministratore', 'PATCH', { name: elastics.name, active: false, version: 1 });
  assert.equal((await request(path + '/' + row.id, 'clinico', 'PATCH', { version: 1, cells: { [elastics.id]: 8 } })).status, 409);
  const updated = await request(path + '/' + row.id, 'clinico', 'PATCH', { version: 1, cells: { [arch.id]: '0.016 NiTi', [brackets.id]: false } });
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.data.row.cells, { [arch.id]: '0.016 NiTi', [elastics.id]: 12 });
  assert.equal((await request(path + '/' + row.id, 'clinico', 'PATCH', { version: 1, cells: {} })).status, 409);
  const chart = (await request(path, 'clinico')).data;
  assert.deepEqual(chart.columns.map(column => [column.name, column.active]), [['Arco superiore', true], ['Elastici (ore)', false], ['Attacchi controllati', true]]);
  assert.equal(chart.rows.length, 1);
  assert.equal((await request('/api/patients/' + other + '/ortho-chart/' + row.id, 'clinico', 'PATCH', { version: 2, cells: {} })).status, 404);
});
