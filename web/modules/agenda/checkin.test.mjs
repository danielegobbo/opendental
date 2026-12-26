import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';
import { localMinuteOfDay, today as studioToday, zonedMinute } from './public/studio-zone.mjs';

const minute = text => Date.parse(text) / 60_000;

function setupStore(context) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  context.after(() => store.close());
  return store;
}

function addVisit(store, { start, minutes = 20, operatoryId = 'chair-a', firstName = 'Ada', lastName = 'Fittizia', birthDate = '1990-03-07' }) {
  const patient = store.patientRegistry.register({ firstName, lastName, birthDate }, 'test');
  const { appointment } = store.save({
    patientId: patient.id, patientName: firstName + ' ' + lastName, operatoryId,
    startMinute: start, pattern: 'X'.repeat(minutes / 5), status: 'scheduled',
  });
  return { patient, appointment };
}

test('check-in code is single use, records arrival and history with the phone actor', context => {
  const store = setupStore(context);
  const start = minute('2027-03-01T09:00:00Z');
  const { appointment } = addVisit(store, { start });
  const now = start - 120;
  const code = store.checkin.create(appointment.id, { now });
  assert.equal(code.appointmentId, appointment.id);
  assert.equal(code.expiresMinute, start + 20, 'la scadenza è la fine della visita');
  assert.match(code.token, /^[A-Za-z0-9_-]{43}$/);
  assert.match(code.pin, /^\d{6}$/);
  const stored = store.checkin.list(appointment.id);
  assert.equal(stored.length, 1);
  assert.equal(Object.hasOwn(stored[0], 'token'), false);
  assert.equal(Object.hasOwn(stored[0], 'pin'), false);
  assert.equal(Object.hasOwn(stored[0], 'tokenHash'), false);

  const view = store.checkin.view({ token: code.token }, { now });
  assert.equal(view.status, 'open');
  assert.equal(view.firstName, 'Ada');
  assert.equal(Object.hasOwn(view, 'lastName'), false);
  assert.equal(Object.hasOwn(view, 'birthDate'), false);
  assert.equal(store.checkin.view({ pin: code.pin }, { now }).status, 'open');

  const wrong = store.checkin.confirm({ token: code.token, birthDate: '1991-01-01' }, { now });
  assert.deepEqual([wrong.status, wrong.attempts, wrong.attemptsLeft, wrong.locked], ['wrong', 1, 4, false]);

  const arrived = store.checkin.confirm({ token: code.token, birthDate: '1990-03-07' }, { now });
  assert.equal(arrived.status, 'arrived');
  const [decorated] = store.arrivals.decorate([store.get(appointment.id)]);
  assert.equal(decorated.arrivalStatus, 'arrived');
  assert.equal(decorated.version, appointment.version + 1);
  const history = store.appointmentHistory.list(appointment.id);
  assert.equal(history[0].actorName, 'Accettazione dal telefono');
  assert.deepEqual(history[0].changes.arrival, ['expected', 'arrived']);
  const audit = store.audit.latest().find(event => event.operation === 'agenda:checkin' && event.status === 200);
  assert.equal(audit.actor, 'Accettazione dal telefono');
  assert.equal(audit.targetId, appointment.id);

  assert.equal(store.checkin.view({ token: code.token }, { now }).status, 'used');
  assert.equal(store.checkin.confirm({ token: code.token, birthDate: '1990-03-07' }, { now }).status, 'used');
});

test('check-in code expires at the end of the visit, at most twelve hours, and only for today', context => {
  const store = setupStore(context);
  const day = '2027-03-01';
  const start = minute(day + 'T09:00:00Z');
  const { appointment } = addVisit(store, { start });
  const now = start - 120;
  const code = store.checkin.create(appointment.id, { now });
  assert.equal(store.checkin.view({ token: code.token }, { now: start + 19 }).status, 'open');
  assert.equal(store.checkin.view({ token: code.token }, { now: start + 20 }).status, 'expired');
  assert.equal(store.checkin.confirm({ token: code.token, birthDate: '1990-03-07' }, { now: start + 20 }).status, 'expired');

  const longStart = minute(day + 'T04:00:00Z');
  const { appointment: longVisit } = addVisit(store, { start: longStart, minutes: 540, operatoryId: 'chair-b', lastName: 'Lunga' });
  const midnight = minute(day + 'T00:00:00Z');
  const longCode = store.checkin.create(longVisit.id, { now: midnight });
  assert.equal(longCode.expiresMinute, midnight + 720, 'massimo 12 ore anche se la visita finisce dopo');

  const tomorrow = minute('2027-03-02T09:00:00Z');
  const { appointment: future } = addVisit(store, { start: tomorrow, lastName: 'Domani' });
  assert.throws(() => store.checkin.create(future.id, { now }), { status: 409, message: /visite di oggi/ });
});

test('a new code cancels the previous one and five wrong birth dates lock the code', context => {
  const store = setupStore(context);
  const start = minute('2027-03-01T09:00:00Z');
  const { appointment } = addVisit(store, { start });
  const now = start - 60;
  const first = store.checkin.create(appointment.id, { now });
  const second = store.checkin.create(appointment.id, { now: now + 1 });
  assert.notEqual(first.token, second.token);
  assert.equal(store.checkin.view({ token: first.token }, { now }), null);
  assert.equal(store.checkin.view({ pin: first.pin }, { now }), null);
  assert.equal(store.checkin.confirm({ token: first.token, birthDate: '1990-03-07' }, { now }).status, 'missing');
  assert.equal(store.checkin.view({ token: second.token }, { now }).status, 'open');
  assert.equal(store.checkin.list(appointment.id).filter(row => row.invalidatedAt === null).length, 1);

  for (let attempt = 1; attempt <= 5; attempt++) {
    const result = store.checkin.confirm({ pin: second.pin, birthDate: '1992-02-02' }, { now });
    assert.equal(result.status, 'wrong');
    assert.equal(result.attempts, attempt);
    assert.equal(result.attemptsLeft, 5 - attempt);
    assert.equal(result.locked, attempt === 5);
  }
  assert.equal(store.checkin.view({ pin: second.pin }, { now }).status, 'locked');
  assert.equal(store.checkin.confirm({ pin: second.pin, birthDate: '1990-03-07' }, { now }).status, 'locked');
});

// API con accesso OIDC simulato: i permessi arrivano dal gruppo e la pagina pubblica non ha sessione.
const origin = 'https://studio.example.test';
const sessions = new Map([
  ['reception', { sub: 'reception-subject', name: 'Reception demo', roles: ['reception'] }],
  ['contabilita', { sub: 'contabilita-subject', name: 'Contabilità demo', roles: ['contabilita'] }],
  ['admin', { sub: 'admin-subject', name: 'Amministratore demo', roles: ['amministratore'] }],
]);
const oidc = {
  session: request => sessions.get(request.headers.cookie?.replace(/^test-session=/, '')) ?? null,
  begin() {}, callback() {}, logout() {},
};

async function setupApi(context) {
  const store = createAgendaStore();
  store.studio.profile.save({ ...store.studio.profile.get(), name: 'Studio Fittizio', version: store.studio.profile.get().version });
  const server = createAgendaServer(store, { oidc, publicOrigin: origin });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const request = (path, { role, method = 'GET', body } = {}) => new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const call = httpRequest({
      host: '127.0.0.1', port: server.address().port, path, method,
      headers: {
        Host: 'studio.example.test',
        ...(role && { Cookie: 'test-session=' + role }),
        ...(method !== 'GET' && { Origin: origin }),
        ...(payload !== undefined && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
      },
    }, async response => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: response.statusCode, text, data: response.headers['content-type']?.includes('json') ? JSON.parse(text) : null });
      } catch (error) {
        reject(error);
      }
    });
    call.on('error', reject);
    call.end(payload);
  });
  return { store, request };
}

test('the API creates the staff code, keeps the public page private and confirms the arrival', async context => {
  const { store, request } = await setupApi(context);
  const post = { role: 'reception', method: 'POST' };
  const { data: { patient } } = await request('/api/patients?include=registration', { ...post,
    body: { firstName: 'Ada', lastName: 'Fittizia', birthDate: '1990-03-07' } });
  const day = studioToday('Europe/Rome');
  const nowMinute = Math.floor(Date.now() / 60_000);
  const localNow = localMinuteOfDay(nowMinute, 'Europe/Rome');
  const startMinute = zonedMinute(day, Math.max(0, localNow - 5), 'Europe/Rome');
  const { data: { appointment } } = await request('/api/agenda', { ...post,
    body: { patientId: patient.id, operatoryId: 'chair-a', startMinute, pattern: 'X'.repeat(12) } });

  const denied = await request('/api/agenda/' + appointment.id + '/checkin-code', { role: 'contabilita', method: 'POST', body: {} });
  assert.equal(denied.status, 403);
  const created = await request('/api/agenda/' + appointment.id + '/checkin-code', { ...post, body: { version: appointment.version } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.match(created.data.url, /^https:\/\/studio\.example\.test\/checkin\?lang=it-IT#[A-Za-z0-9_-]{43}$/);
  assert.match(created.data.pin, /^\d{6}$/);
  const token = created.data.url.split('#')[1];

  const publicView = await request('/checkin/view', { method: 'POST', body: { token } });
  assert.equal(publicView.status, 200);
  assert.equal(publicView.data.firstName, 'Ada');
  assert.equal(publicView.data.studio, 'Studio Fittizio');
  assert.equal(publicView.data.status, 'open');
  assert.equal(Object.hasOwn(publicView.data, 'lastName'), false);
  assert.equal(Object.hasOwn(publicView.data, 'birthDate'), false);
  assert.equal((await request('/checkin/view', { method: 'POST', body: { pin: created.data.pin } })).data.status, 'open');

  const wrong = await request('/checkin/confirm', { method: 'POST', body: { token, birthDate: '1991-01-01' } });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.data.attemptsLeft, 4);
  const arrived = await request('/checkin/confirm', { method: 'POST', body: { token, birthDate: '1990-03-07' } });
  assert.equal(arrived.status, 200, JSON.stringify(arrived.data));
  assert.equal(arrived.data.arrived, true);
  assert.equal((await request('/checkin/confirm', { method: 'POST', body: { token, birthDate: '1990-03-07' } })).status, 409);

  const agenda = await request('/api/agenda?date=' + day + '&include=arrivals', { role: 'reception' });
  const visit = agenda.data.appointments.find(item => item.id === appointment.id);
  assert.equal(visit.arrivalStatus, 'arrived');
  assert.equal(visit.version, appointment.version + 1);
  const history = await request('/api/agenda/' + appointment.id + '/history', { role: 'reception' });
  assert.equal(history.data.events[0].actorName, 'Accettazione dal telefono');
  assert.deepEqual(history.data.events[0].changes.arrival, ['expected', 'arrived']);
  const audit = store.audit.latest().find(event => event.operation === 'agenda:checkin' && event.status === 200);
  assert.equal(audit.actor, 'Accettazione dal telefono');
});

test('the public API blocks a code after five wrong dates, replaces old codes and rejects other days', async context => {
  const { request } = await setupApi(context);
  const post = { role: 'reception', method: 'POST' };
  const { data: { patient } } = await request('/api/patients?include=registration', { ...post,
    body: { firstName: 'Bruno', lastName: 'Fittizia', birthDate: '1985-05-20' } });
  const day = studioToday('Europe/Rome');
  const nowMinute = Math.floor(Date.now() / 60_000);
  const localNow = localMinuteOfDay(nowMinute, 'Europe/Rome');
  const startMinute = zonedMinute(day, Math.max(0, localNow - 5), 'Europe/Rome');
  const { data: { appointment } } = await request('/api/agenda', { ...post,
    body: { patientId: patient.id, operatoryId: 'chair-a', startMinute, pattern: 'X'.repeat(12) } });
  const tomorrow = new Date(Date.parse(day + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10);
  const { data: { appointment: otherDay } } = await request('/api/agenda', { ...post,
    body: { patientId: patient.id, operatoryId: 'chair-a', startMinute: zonedMinute(tomorrow, 9 * 60, 'Europe/Rome'), pattern: 'XXXX' } });
  const tomorrowDenied = await request('/api/agenda/' + otherDay.id + '/checkin-code', { ...post, body: {} });
  assert.equal(tomorrowDenied.status, 409);
  assert.match(tomorrowDenied.data.error, /visite di oggi/);

  const first = await request('/api/agenda/' + appointment.id + '/checkin-code', { ...post, body: {} });
  const second = await request('/api/agenda/' + appointment.id + '/checkin-code', { ...post, body: {} });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  const firstToken = first.data.url.split('#')[1];
  assert.equal((await request('/checkin/view', { method: 'POST', body: { token: firstToken } })).status, 404);
  assert.equal((await request('/checkin/view', { method: 'POST', body: { pin: first.data.pin } })).status, 404);
  assert.equal((await request('/checkin/view', { method: 'POST', body: { pin: second.data.pin } })).status, 200);

  for (let attempt = 1; attempt <= 5; attempt++) {
    const response = await request('/checkin/confirm', { method: 'POST', body: { pin: second.data.pin, birthDate: '2000-01-01' } });
    assert.equal(response.status, 400);
    assert.equal(response.data.attemptsLeft, 5 - attempt);
    assert.equal(Boolean(response.data.locked), attempt === 5);
  }
  const locked = await request('/checkin/confirm', { method: 'POST', body: { pin: second.data.pin, birthDate: '1985-05-20' } });
  assert.equal(locked.status, 409);
  assert.match(locked.data.error, /bloccato/);
  assert.equal((await request('/checkin/view', { method: 'POST', body: { pin: second.data.pin } })).data.status, 'locked');
});
