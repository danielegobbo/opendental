import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';

const origin = 'https://studio.example.test';
const dayAhead = days => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const dayMinute = date => Date.parse(date + 'T00:00:00Z') / 60_000;
const minuteOf = (date, hour) => dayMinute(date) + hour * 60;
const tokenOf = body => /\/offer\?lang=[^#\s]+#([A-Za-z0-9_-]{43})/.exec(body)?.[1];

function storeSetup(context) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  const settings = store.studio.settings.get();
  store.studio.settings.save({ ...settings, openingHours: Array(7).fill({ start: 0, end: 1440 }) });
  context.after(() => store.close());
  return store;
}

function patient(store, { firstName, phone = '', email = '', consentSms = '', consentEmail = '' }) {
  return store.patientRegistry.register({ firstName, lastName: 'Attesa', phone, email, consentSms, consentEmail }, { name: 'test' });
}

function waiting(store, { patient: person, day, hour, now }) {
  const { appointment } = store.save({
    patientId: person.id, patientName: person.firstName + ' ' + person.lastName,
    operatoryId: 'chair-b', startMinute: minuteOf(day, hour), pattern: 'XXXXXX', status: 'scheduled',
  });
  const id = store.waitlist.add({
    appointmentId: appointment.id, from: dayMinute(dayAhead(1)), to: dayMinute(dayAhead(9)), now,
  });
  return { appointment, waitlistId: id };
}

test('store: ASAP offers pick channels, expire, cancel and let only the first acceptance win', context => {
  const store = storeSetup(context);
  const baseNow = dayMinute(dayAhead(1)) + 600;
  const ada = patient(store, { firstName: 'Ada', phone: '+39 333 000 0101', consentSms: 'yes' });
  const bruno = patient(store, { firstName: 'Bruno', phone: '+39 333 000 0102', consentSms: 'no', email: 'bruno@example.test', consentEmail: 'yes' });
  const carlo = patient(store, { firstName: 'Carlo' });
  const adaWaiting = waiting(store, { patient: ada, day: dayAhead(5), hour: 10, now: baseNow });
  const brunoWaiting = waiting(store, { patient: bruno, day: dayAhead(6), hour: 10, now: baseNow });
  waiting(store, { patient: carlo, day: dayAhead(7), hour: 10, now: baseNow });

  const created = store.asapOffers.create({
    operatoryId: 'chair-a', startMinute: minuteOf(dayAhead(3), 9), duration: 30,
    actor: 'Tester', origin, language: 'it-IT', now: baseNow,
  });
  assert.equal(created.offer.status, 'open');
  assert.equal(created.offer.expiresMinute, baseNow + 1440);
  assert.equal(created.offer.recipients.length, 3);
  assert.deepEqual(created.sent, ['Ada Attesa', 'Bruno Attesa']);
  assert.deepEqual(created.skipped.map(item => item.name), ['Carlo Attesa']);
  const channels = Object.fromEntries(created.offer.recipients.map(item => [item.patientName, [item.channel, item.state]]));
  assert.deepEqual(channels['Ada Attesa'], ['sms', 'pending']);
  assert.deepEqual(channels['Bruno Attesa'], ['email', 'pending']);
  assert.deepEqual(channels['Carlo Attesa'], [null, 'skipped']);

  const pending = store.outbox.list('pending');
  assert.equal(pending.length, 2);
  const bodyOf = patientId => store.outbox.get(pending.find(item => item.patientId === patientId).id).body;
  const currentBody = patientId => {
    const item = store.outbox.list('pending').find(entry => entry.patientId === patientId);
    return item ? store.outbox.get(item.id).body : '';
  };
  const adaToken = tokenOf(bodyOf(ada.id));
  const brunoToken = tokenOf(bodyOf(bruno.id));
  assert.ok(adaToken && brunoToken);
  assert.match(bodyOf(ada.id), /https:\/\/studio\.example\.test\/offer\?lang=it-IT#/);
  assert.equal(store.messages.thread(ada.id).messages[0].body.includes(adaToken), false, 'the link is not shown in the conversation');
  assert.equal(JSON.stringify(store.asapOffers.list()).includes(adaToken), false, 'tokens are stored only as hashes');

  assert.equal(store.asapOffers.view('not-a-valid-token', { now: baseNow }), null);
  const viewed = store.asapOffers.view(adaToken, { now: baseNow + 1 });
  assert.equal(viewed.status, 'open');
  assert.equal(viewed.firstName, 'Ada');
  const afterView = store.asapOffers.get(created.offer.id, baseNow + 1);
  assert.equal(afterView.recipients[0].opened, true);
  assert.equal(afterView.recipients[0].openCount, 1);

  const accepted = store.asapOffers.accept(adaToken, { now: baseNow + 2, actor: 'Public' });
  assert.equal(accepted.accepted, true);
  assert.equal(accepted.appointment.id, adaWaiting.appointment.id);
  assert.equal(accepted.appointment.startMinute, minuteOf(dayAhead(3), 9));
  assert.equal(accepted.appointment.operatoryId, 'chair-a');
  assert.deepEqual(store.waitlist.list(baseNow).map(entry => entry.patientId).includes(ada.id), false);
  assert.equal(store.get(adaWaiting.appointment.id).startMinute, accepted.appointment.startMinute);
  const assigned = store.asapOffers.get(created.offer.id, baseNow + 2);
  assert.equal(assigned.status, 'assigned');
  assert.equal(assigned.assignedPatientId, ada.id);
  assert.equal(assigned.recipients.find(item => item.patientId === ada.id).response, 'accepted');
  assert.equal(assigned.recipients.find(item => item.patientId === bruno.id).response, null);

  const second = store.asapOffers.accept(brunoToken, { now: baseNow + 3, actor: 'Public' });
  assert.equal(second.assigned, true);
  assert.equal(store.asapOffers.view(brunoToken, { now: baseNow + 3 }).status, 'assigned');
  assert.equal(store.get(brunoWaiting.appointment.id).startMinute, minuteOf(dayAhead(6), 10), 'the second waiting visit did not move');

  // Annullamento: la coda dei messaggi non ancora inviati viene fermata.
  const secondOffer = store.asapOffers.create({
    operatoryId: 'chair-a', startMinute: minuteOf(dayAhead(4), 9), duration: 30,
    actor: 'Tester', origin, language: 'it-IT', now: baseNow,
  });
  assert.throws(() => store.asapOffers.cancel(secondOffer.offer.id, 99, { now: baseNow }), error => error.status === 409);
  const secondToken = tokenOf(currentBody(bruno.id));
  const cancelled = store.asapOffers.cancel(secondOffer.offer.id, secondOffer.offer.version, { now: baseNow + 1 });
  assert.equal(cancelled.status, 'cancelled');
  const secondBody = currentBody(bruno.id);
  assert.equal(secondBody, '', 'cancelling the offer stops queued messages');
  assert.equal(store.asapOffers.view(secondToken, { now: baseNow + 2 }).status, 'cancelled');
  assert.equal(store.asapOffers.accept(secondToken, { now: baseNow + 2 }).cancelled, true);
  assert.throws(() => store.asapOffers.cancel(secondOffer.offer.id, secondOffer.offer.version, { now: baseNow + 2 }), error => error.status === 409);

  // Scadenza scelta e limite all'inizio della fascia.
  const expiredOffer = store.asapOffers.create({
    operatoryId: 'chair-a', startMinute: minuteOf(dayAhead(5), 9), duration: 30, expiresInMinutes: 30,
    actor: 'Tester', origin, language: 'it-IT', now: baseNow,
  });
  assert.equal(expiredOffer.offer.expiresMinute, baseNow + 30);
  const expiredToken = tokenOf(currentBody(bruno.id));
  assert.equal(store.asapOffers.view(expiredToken, { now: baseNow + 31 }).status, 'expired');
  assert.equal(store.asapOffers.accept(expiredToken, { now: baseNow + 31 }).expired, true);
  assert.throws(() => store.asapOffers.cancel(expiredOffer.offer.id, expiredOffer.offer.version, { now: baseNow + 31 }), error => error.status === 409);
  const nearStart = minuteOf(dayAhead(6), 9) - 60;
  const cappedOffer = store.asapOffers.create({
    operatoryId: 'chair-a', startMinute: minuteOf(dayAhead(6), 9), duration: 30, expiresInMinutes: 24 * 60,
    actor: 'Tester', origin, language: 'it-IT', now: nearStart,
  });
  assert.equal(cappedOffer.offer.expiresMinute, minuteOf(dayAhead(6), 9));
});

test('store: accepting checks the slot again and leaves the offer open on a booking conflict', context => {
  const store = storeSetup(context);
  const baseNow = dayMinute(dayAhead(1)) + 600;
  const bruno = patient(store, { firstName: 'Bea', email: 'bea@example.test', consentEmail: 'yes' });
  const waitingVisit = waiting(store, { patient: bruno, day: dayAhead(6), hour: 11, now: baseNow });
  const offer = store.asapOffers.create({
    operatoryId: 'chair-a', startMinute: minuteOf(dayAhead(6), 8), duration: 30,
    actor: 'Tester', origin, language: 'it-IT', now: baseNow,
  });
  const token = tokenOf(store.outbox.get(store.outbox.list('pending')[0].id).body);
  const other = patient(store, { firstName: 'Altro' });
  store.save({ patientId: other.id, patientName: 'Altro Paziente', operatoryId: 'chair-a',
    startMinute: minuteOf(dayAhead(6), 8), pattern: 'XXXXXX', status: 'scheduled' });
  const result = store.asapOffers.accept(token, { now: baseNow + 1 });
  assert.ok(result.conflicts?.length);
  assert.equal(store.asapOffers.get(offer.offer.id, baseNow + 1).status, 'open');
  assert.equal(store.get(waitingVisit.appointment.id).startMinute, minuteOf(dayAhead(6), 11));
  assert.ok(store.waitlist.list(baseNow).some(entry => entry.patientId === bruno.id));
});

async function apiSetup(context) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  const settings = store.studio.settings.get();
  store.studio.settings.save({ ...settings, openingHours: Array(7).fill({ start: 0, end: 1440 }) });
  const sessions = new Map([
    ['reception', { sub: 'reception', name: 'Reception', roles: ['reception'] }],
    ['clinico', { sub: 'clinico', name: 'Clinico', roles: ['clinico'] }],
  ]);
  const oidc = {
    session: request => sessions.get(request.headers.cookie?.replace(/^test-session=/, '')) ?? null,
    begin() {}, callback() {}, logout() {},
  };
  const server = createAgendaServer(store, { oidc, publicOrigin: origin });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const request = (path, { role = null, method = 'GET', body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const call = httpRequest({
      host: '127.0.0.1', port: server.address().port, path, method,
      headers: {
        Host: 'studio.example.test', ...(role && { Cookie: 'test-session=' + role }),
        ...(method !== 'GET' && { Origin: origin }),
        ...(payload !== undefined && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
        ...headers,
      },
    }, async response => {
      const chunks = [];
      for await (const chunk of response) chunks.push(chunk);
      const text = Buffer.concat(chunks).toString('utf8');
      resolve({ status: response.statusCode, text, data: response.headers['content-type']?.includes('json') ? JSON.parse(text) : null });
    });
    call.on('error', reject);
    call.end(payload);
  });
  return { store, request };
}

test('API: permissions, public token page, first acceptance wins and cancellation are exposed over HTTP', async context => {
  const { store, request } = await apiSetup(context);
  const baseNow = dayMinute(dayAhead(1)) + 600;
  const ada = patient(store, { firstName: 'Ada', phone: '+39 333 000 0201', consentSms: 'yes' });
  const bruno = patient(store, { firstName: 'Bruno', email: 'bruno.api@example.test', consentEmail: 'yes' });
  waiting(store, { patient: ada, day: dayAhead(5), hour: 10, now: baseNow });
  waiting(store, { patient: bruno, day: dayAhead(6), hour: 10, now: baseNow });
  const slot = { operatoryId: 'chair-a', startMinute: minuteOf(dayAhead(3), 9), duration: 30, expiresInMinutes: 60 };
  const body = { ...slot };

  assert.equal((await request('/api/agenda/asap-offers', { role: 'clinico', method: 'POST', body })).status, 403);
  const created = await request('/api/agenda/asap-offers', { role: 'reception', method: 'POST', body });
  assert.equal(created.status, 201, created.text);
  const offer = created.data.offer;
  assert.equal(offer.recipients.length, 2);
  assert.deepEqual(created.data.sent, ['Ada Attesa', 'Bruno Attesa']);
  assert.ok(offer.expiresMinute > Math.floor(Date.now() / 60_000));
  assert.ok(offer.expiresMinute <= slot.startMinute);

  const history = await request('/api/agenda/asap-offers', { role: 'clinico' });
  assert.equal(history.status, 200);
  assert.equal(history.data.offers[0].id, offer.id);
  assert.equal((await request('/api/agenda/asap-offers')).status, 401);

  const pending = store.outbox.list('pending');
  const tokenFor = patientId => tokenOf(store.outbox.get(pending.find(item => item.patientId === patientId).id).body);
  const adaToken = tokenFor(ada.id);
  const brunoToken = tokenFor(bruno.id);
  const publicCall = (path, payload, extra = {}) => request(path, { method: 'POST', body: payload, ...extra });
  assert.equal((await publicCall('/offer/view', { token: 'sbagliato' })).status, 404);
  assert.equal((await publicCall('/offer/view', { token: adaToken }, { headers: { Origin: 'https://evil.example.test' } })).status, 403);
  const view = await publicCall('/offer/view', { token: adaToken });
  assert.equal(view.status, 200);
  assert.equal(view.data.status, 'open');
  assert.equal(view.data.startMinute, slot.startMinute);

  const accepted = await publicCall('/offer/accept', { token: adaToken });
  assert.equal(accepted.status, 200, accepted.text);
  assert.equal(accepted.data.accepted, true);
  assert.equal(accepted.data.appointment.startMinute, slot.startMinute);
  const second = await publicCall('/offer/accept', { token: brunoToken });
  assert.equal(second.status, 409);
  assert.equal(second.data.error, 'Posto già assegnato.');
  const secondView = await publicCall('/offer/view', { token: brunoToken });
  assert.equal(secondView.data.status, 'assigned');
  assert.equal(secondView.data.accepted, false);

  const rest = await request('/api/agenda/asap-offers', { role: 'reception' });
  assert.equal(rest.data.offers[0].status, 'assigned');
  assert.equal(rest.data.offers[0].recipients.find(item => item.patientId === ada.id).response, 'accepted');
  assert.equal(rest.data.offers[0].recipients.find(item => item.patientId === bruno.id).opened, true);

  // Seconda offerta annullata dallo staff, con controllo di versione.
  const secondOffer = await request('/api/agenda/asap-offers', { role: 'reception', method: 'POST', body: {
    operatoryId: 'chair-a', startMinute: minuteOf(dayAhead(4), 9), duration: 30,
  } });
  assert.equal(secondOffer.status, 201, secondOffer.text);
  const offerId = secondOffer.data.offer.id;
  assert.equal((await request('/api/agenda/asap-offers/' + offerId, { role: 'reception', method: 'PATCH', body: { version: 99 } })).status, 409);
  const cancelled = await request('/api/agenda/asap-offers/' + offerId, { role: 'reception', method: 'PATCH',
    body: { version: secondOffer.data.offer.version } });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.offer.status, 'cancelled');
  assert.equal((await request('/api/agenda/asap-offers/' + offerId, { role: 'clinico', method: 'PATCH', body: { version: 2 } })).status, 403);

  // Pagina pubblica servita senza accesso.
  const page = await request('/offer');
  assert.equal(page.status, 200);
  assert.match(page.text, /Offerta per un posto libero/);
  assert.equal((await request('/offer.mjs')).status, 200);
});
