import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Scheda dell'appuntamento come nel desktop: ruoli degli operatori, igienista e assistente, igiene, colore,
// nuovo paziente, orario bloccato e ora di arrivo richiesta (fase 2 del piano dell'Agenda).
async function setup(context) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, { method = 'GET', body } = {}) => {
    const response = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const day = '2027-03-01';
  const nine = Math.floor(Date.parse(day + 'T09:00:00Z') / 60_000);
  const person = async (name, role) => {
    const { id } = store.availability.addProvider(name);
    const current = store.availability.providers().find(provider => provider.id === id);
    // La demo senza accessi non ha i permessi delle Tabelle: il ruolo si imposta dallo store.
    return store.availability.saveProvider({ ...current, role });
  };
  const dentist = await person('Dott. Radice', 'dentist');
  const hygienist = await person('Igienista Lucida', 'hygienist');
  const assistant = await person('Assistente Pronta', 'assistant');
  for (const provider of [dentist, hygienist]) {
    store.availability.addWindow({ kind: 'shift', providerId: provider.id, operatoryId: null, startMinute: nine, endMinute: nine + 480, reason: '', blocking: 1 });
  }
  const patient = async name => (await request('/api/patients', { method: 'POST', body: { firstName: name, lastName: 'Prova' } })).data.patient;
  const [first, second] = [await patient('Ada'), await patient('Bruno')];
  const book = (body, who = first) => request('/api/agenda', { method: 'POST',
    body: { patientId: who.id, operatoryId: 'chair-a', startMinute: nine, pattern: 'XX', ...body } });
  const patch = (appointment, body) => request('/api/agenda/' + appointment.id, { method: 'PATCH',
    body: { version: appointment.version, operatoryId: appointment.operatoryId, startMinute: appointment.startMinute, ...body } });
  return { store, request, nine, day, dentist, hygienist, assistant, first, second, book, patch };
}

test('appointment card fields are saved, returned, listed in the agenda and tracked in history', async context => {
  const { request, nine, day, dentist, hygienist, assistant, book } = await setup(context);
  const created = await book({ providerId: dentist.id, hygienistId: hygienist.id, assistantId: assistant.id, isHygiene: true,
    color: '#AA3366', isNewPatient: true, timeLocked: true, requestedArrival: nine - 15 });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const { appointment } = created.data;
  assert.deepEqual([appointment.hygienistId, appointment.assistantId, appointment.isHygiene, appointment.color, appointment.isNewPatient,
    appointment.timeLocked, appointment.requestedArrival], [hygienist.id, assistant.id, true, '#aa3366', true, true, nine - 15]);
  const [listed] = (await request('/api/agenda?date=' + day)).data.appointments;
  assert.equal(listed.hygienistId, hygienist.id);
  assert.equal(listed.timeLocked, true);

  const { events, names } = (await request('/api/agenda/' + appointment.id + '/history')).data;
  assert.deepEqual(events[0].changes.hygienistId, [null, hygienist.id]);
  assert.deepEqual(events[0].changes.isNewPatient, [null, 1]);
  assert.equal(names.assistantId[assistant.id], 'Assistente Pronta');

  // Senza i nuovi campi l'appuntamento resta come prima: nessuna chiave in più nella risposta.
  const plain = (await book({ startMinute: nine + 60 })).data.appointment;
  for (const key of ['hygienistId', 'assistantId', 'isHygiene', 'color', 'isNewPatient', 'timeLocked', 'requestedArrival']) {
    assert.equal(Object.hasOwn(plain, key), false, key);
  }
  const plainHistory = (await request('/api/agenda/' + plain.id + '/history')).data.events;
  assert.equal(Object.hasOwn(plainHistory[0].changes, 'isHygiene'), false);
});

test('operator roles: assistants are not visit operators, hygienist and assistant need the matching role', async context => {
  const { store, dentist, hygienist, assistant, book } = await setup(context);
  const asOperator = await book({ providerId: assistant.id });
  assert.equal(asOperator.status, 409);
  assert.match(asOperator.data.error, /assistente/);
  assert.equal((await book({ hygienistId: dentist.id })).status, 409);
  assert.equal((await book({ assistantId: hygienist.id })).status, 409);
  assert.equal((await book({ color: 'rosso' })).status, 400);
  assert.equal((await book({ isHygiene: 'sì' })).status, 400);
  // Un igienista può essere l'operatore della visita.
  assert.equal((await book({ providerId: hygienist.id })).status, 201);

  // Chi ha visite come operatore o igienista non può diventare assistente.
  const current = store.availability.providers().find(provider => provider.id === hygienist.id);
  assert.throws(() => store.availability.saveProvider({ ...current, role: 'assistant' }), { status: 409 });
  assert.throws(() => store.availability.saveProvider({ ...current, role: 'chirurgo' }), { status: 400 });
  assert.equal(store.availability.providers().find(provider => provider.id === dentist.id).role, 'dentist');
});

test('the hygienist cannot be in two visits on overlapping X slots, as for the operator', async context => {
  const { nine, dentist, hygienist, second, book } = await setup(context);
  assert.equal((await book({ hygienistId: hygienist.id, pattern: 'XX//' })).status, 201);
  const clash = await book({ hygienistId: hygienist.id, operatoryId: 'chair-b', startMinute: nine + 5 }, second);
  assert.equal(clash.status, 409);
  assert.match(clash.data.error, /igienista/);
  // Gli slot «/» della prima visita non impegnano l'igienista.
  assert.equal((await book({ hygienistId: hygienist.id, operatoryId: 'chair-b', startMinute: nine + 10 }, second)).status, 201);
  // L'igienista impegnato come tale non può essere operatore di un'altra visita nella stessa fascia.
  const asOperator = await book({ providerId: hygienist.id, operatoryId: 'chair-c', startMinute: nine }, second);
  assert.equal(asOperator.status, 409);
  // Il dentista non è toccato dalle visite dell'igienista.
  assert.equal((await book({ providerId: dentist.id, operatoryId: 'chair-c', startMinute: nine + 60 }, second)).status, 201);
});

test('a time-locked visit refuses moves and duration changes until it is unlocked', async context => {
  const { nine, book, patch } = await setup(context);
  const { appointment } = (await book({ timeLocked: true, requestedArrival: nine - 10 })).data;
  const moved = await patch(appointment, { startMinute: nine + 30 });
  assert.equal(moved.status, 409);
  assert.match(moved.data.error, /bloccato/);
  assert.equal((await patch(appointment, { pattern: 'XXX' })).status, 409);
  // Cambiare poltrona o nota resta possibile.
  const chair = await patch(appointment, { operatoryId: 'chair-b', note: 'Lato sinistro' });
  assert.equal(chair.status, 200);
  // Sbloccando nella stessa richiesta lo spostamento è accettato e l'arrivo richiesto lo segue.
  const unlocked = await patch(chair.data.appointment, { timeLocked: false, startMinute: nine + 30 });
  assert.equal(unlocked.status, 200);
  assert.equal(unlocked.data.appointment.timeLocked, undefined);
  assert.equal(unlocked.data.appointment.requestedArrival, nine + 20);
});

test('the requested arrival must precede the start by at most twelve hours and can be cleared', async context => {
  const { nine, book, patch } = await setup(context);
  assert.equal((await book({ requestedArrival: nine + 5 })).status, 400);
  assert.equal((await book({ requestedArrival: nine - 721 })).status, 400);
  assert.equal((await book({ requestedArrival: '08:45' })).status, 400);
  const { appointment } = (await book({ requestedArrival: nine - 20 })).data;
  const cleared = await patch(appointment, { requestedArrival: null, color: null });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.data.appointment.requestedArrival, undefined);
});

test('details cannot be sent together with a cancellation', async context => {
  const { book, request } = await setup(context);
  const { appointment } = (await book({})).data;
  const mixed = await request('/api/agenda/' + appointment.id, { method: 'PATCH',
    body: { version: appointment.version, status: 'broken', timeLocked: true } });
  assert.equal(mixed.status, 400);
});
