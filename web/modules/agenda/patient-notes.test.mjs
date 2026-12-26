import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaStore } from './store.mjs';
import { createAgendaServer } from './server.mjs';
import { addDays, today, zonedMinute } from './public/studio-zone.mjs';

// E01: note del paziente in agenda, che non occupano la poltrona.
test('adds a patient note to the day, marks it done, reopens and removes it without blocking bookings', async t => {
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
  let date = addDays(today('UTC'), 1);
  while (new Date(date).getUTCDay() % 6 === 0) date = addDays(date, 1);
  const start = zonedMinute(date, 9 * 60, 'UTC');
  const patientId = store.patients.create({ firstName: 'Nora', lastName: 'Nota' }).id;
  const body = { patientId, operatoryId: 'chair-a', startMinute: start, duration: 30, text: '  Richiamare per la radiografia  ' };

  assert.equal((await request('/api/agenda/notes', 'contabilita', 'POST', body)).status, 403);
  for (const wrong of [{ duration: 7 }, { text: ' ' }, { text: 'x'.repeat(501) }, { operatoryId: 'nessuna' }, { pattern: 'XX' }, { patientId: 'nessuno' }]) {
    assert.equal((await request('/api/agenda/notes', 'reception', 'POST', { ...body, ...wrong })).status, 400, JSON.stringify(wrong));
  }
  const created = await request('/api/agenda/notes', 'reception', 'POST', body);
  assert.equal(created.status, 201);
  const { note } = created.data;
  assert.deepEqual([note.text, note.patientName, note.duration, note.createdBy, note.doneAt], ['Richiamare per la radiografia', 'Nora Nota', 30, 'Verifica reception', undefined]);

  // Solo con include=notes; la stessa fascia resta prenotabile.
  assert.equal((await request('/api/agenda?date=' + date, 'clinico')).data.patientNotes, undefined);
  assert.deepEqual((await request('/api/agenda?date=' + date + '&include=notes', 'clinico')).data.patientNotes.map(item => item.id), [note.id]);
  assert.ok(store.save({ patientId, operatoryId: 'chair-a', startMinute: start, status: 'scheduled', pattern: 'XXXXXX' }).appointment);

  const path = '/api/agenda/notes/' + note.id;
  assert.equal((await request(path, 'contabilita', 'PATCH', { version: 1, done: true })).status, 403);
  assert.equal((await request(path, 'reception', 'PATCH', { version: 1, done: 'sì' })).status, 400);
  const done = await request(path, 'reception', 'PATCH', { version: 1, done: true, text: 'Radiografia richiesta' });
  assert.equal(done.status, 200);
  assert.deepEqual([done.data.note.text, done.data.note.doneBy, Boolean(done.data.note.doneAt), done.data.note.version],
    ['Radiografia richiesta', 'Verifica reception', true, 2]);
  assert.equal((await request(path, 'reception', 'PATCH', { version: 1, done: false })).status, 409);
  const reopened = await request(path, 'reception', 'PATCH', { version: 2, done: false });
  assert.equal(reopened.data.note.doneAt, undefined);
  assert.equal((await request(path, 'reception', 'PATCH', { version: 3, removed: true })).status, 200);
  assert.deepEqual(store.patientNotes.list(start - 60, start + 60), []);
  assert.equal((await request(path, 'reception', 'PATCH', { version: 4, done: true })).status, 404);
});
