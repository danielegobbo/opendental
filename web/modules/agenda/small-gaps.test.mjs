import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createSmsGateway } from '../communications/gateways.mjs';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Interventi piccoli dopo la seconda verifica 1 a 1: ricerca del posto libero per tipo (A15) e SMS alla lista d'attesa (D06).
const dayAhead = days => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const minuteOf = (date, hour) => Math.floor(Date.parse(date + 'T00:00:00Z') / 60_000) + hour * 60;

async function setup(context, options = {}) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  // Tutti i giorni aperti dalle 8 alle 18, così la data scelta non cade in un giorno chiuso.
  const settings = store.studio.settings.get();
  store.studio.settings.save({ ...settings, openingHours: Array(7).fill({ start: 480, end: 1080 }) });
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: 'demo-' + sent.length }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const gateways = options.noGateway ? {} : { sms: createSmsGateway({ endpoint: 'https://sms.example.test/send', key: 'sms-key', fetchImpl }) };
  const server = createAgendaServer(store, { gateways });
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
  return { store, request, sent };
}

test('the free-slot search follows the block types: allowed appointment types and the type of a moved visit', async context => {
  const { store, request } = await setup(context);
  const day = dayAhead(3);
  const nine = minuteOf(day, 9);
  const hygiene = store.studio.appointmentTypes.save({ name: 'Igiene', minutes: 30, color: '#2f6f9f' });
  const surgery = store.studio.appointmentTypes.save({ name: 'Chirurgia', minutes: 30, color: '#a44938' });
  const onlyHygiene = store.studio.definitions.save('block-type', { name: 'Solo igiene', position: 3, color: '#267758',
    noSchedule: false, allowedTypes: [hygiene] });
  store.availability.addWindow({ kind: 'block', providerId: null, operatoryId: 'chair-a', startMinute: nine, endMinute: nine + 60,
    reason: '', blocking: 0, blockType: onlyHygiene });
  const search = async extra => (await request('/api/agenda/openings?' + new URLSearchParams({
    from: day, to: day, operatoryId: 'chair-a', duration: '30', dailyStart: '540', dailyEnd: '600', ...extra }))).data;
  assert.deepEqual((await search({ typeId: hygiene })).slots.map(slot => slot.startMinute).slice(0, 1), [nine]);
  assert.deepEqual((await search({ typeId: surgery })).slots, [], 'the block refuses other types');
  assert.deepEqual((await search({})).slots, [], 'a visit without a type is refused like in booking');
  assert.equal((await request('/api/agenda/openings?' + new URLSearchParams({ from: day, to: day, duration: '30', typeId: 'missing' }))).status, 400);

  // Spostamento: vale il tipo della visita, anche senza indicarlo.
  const { patient } = (await request('/api/patients', { method: 'POST', body: { firstName: 'Ida', lastName: 'Igiene' } })).data;
  const later = (await request('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-b', startMinute: minuteOf(day, 15), pattern: 'XXXXXX', typeId: hygiene } })).data.appointment;
  assert.deepEqual((await search({ appointmentId: later.id })).slots.map(slot => slot.startMinute).slice(0, 1), [nine]);
});

async function waitingPatient(store, request, { firstName, phone, consentSms }) {
  const { patient } = (await request('/api/patients', { method: 'POST', body: { firstName, lastName: 'Attesa', phone } })).data;
  if (consentSms) {
    const registry = store.patientRegistry.get(patient.id);
    store.patientRegistry.update(patient.id, registry.version, { consentSms }, 'test');
  }
  const visitDay = dayAhead(6);
  const visit = (await request('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-b', startMinute: minuteOf(visitDay, 10 + Number(firstName.length % 5)), pattern: 'XXXXXX' } })).data.appointment;
  const added = await request('/api/agenda/waitlist', { method: 'POST', body: { appointmentId: visit.id, from: dayAhead(1), to: visitDay } });
  assert.equal(added.status, 201, JSON.stringify(added.data));
  return patient;
}

test('a freed slot can be offered by SMS to the compatible waiting patients, respecting consent', async context => {
  const { store, request, sent } = await setup(context);
  const willing = await waitingPatient(store, request, { firstName: 'Ugo', phone: '+39 333 000 0001' });
  const refused = await waitingPatient(store, request, { firstName: 'Nora', phone: '+39 333 000 0002', consentSms: 'no' });
  const slot = { operatoryId: 'chair-a', startMinute: minuteOf(dayAhead(3), 9), duration: 30 };
  const { entries } = (await request('/api/agenda/waitlist-matches?' + new URLSearchParams(slot))).data;
  assert.equal(entries.length, 2);

  const offer = await request('/api/agenda/waitlist-offers', { method: 'POST', body: { ...slot, entryIds: entries.map(entry => entry.id) } });
  assert.equal(offer.status, 201, JSON.stringify(offer.data));
  assert.deepEqual(offer.data.sent, ['Ugo Attesa']);
  assert.deepEqual(offer.data.skipped.map(item => item.name), ['Nora Attesa']);
  assert.match(offer.data.skipped[0].reason, /consenso/);
  // Il messaggio è in coda e nella conversazione del paziente.
  const [queued] = store.outbox.list('pending');
  assert.deepEqual([queued.patientId, queued.channel, queued.address], [willing.id, 'sms', '+393330000001']);
  assert.match(queued.body, /si è liberato un posto/);
  assert.equal(store.messages.thread(willing.id).messages.length, 1);
  assert.equal(store.messages.thread(refused.id).messages.length, 0);
  assert.deepEqual(sent, [], 'delivery happens later through the outbox');

  // Pazienti non più compatibili, richiesta incompleta.
  const stale = await request('/api/agenda/waitlist-offers', { method: 'POST', body: { ...slot, startMinute: slot.startMinute + 7 * 1440 * 10, entryIds: [entries[0].id] } });
  assert.equal(stale.status, 409);
  assert.equal((await request('/api/agenda/waitlist-offers', { method: 'POST', body: { ...slot, entryIds: [] } })).status, 400);
});

test('without an SMS gateway the waitlist offer is refused', async context => {
  const { store, request } = await setup(context, { noGateway: true });
  await waitingPatient(store, request, { firstName: 'Ugo', phone: '+39 333 000 0001' });
  const slot = { operatoryId: 'chair-a', startMinute: minuteOf(dayAhead(3), 9), duration: 30 };
  const { entries } = (await request('/api/agenda/waitlist-matches?' + new URLSearchParams(slot))).data;
  const offer = await request('/api/agenda/waitlist-offers', { method: 'POST', body: { ...slot, entryIds: entries.map(entry => entry.id) } });
  assert.deepEqual([offer.status, offer.data.error], [409, 'Gateway SMS non configurato.']);
});
