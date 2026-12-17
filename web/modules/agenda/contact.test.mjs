import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { apiRule } from '../auth/permissions.mjs';
import { createSmsGateway } from '../communications/gateways.mjs';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Contatto dalla scheda dell'appuntamento (C05): chiamata con esito, SMS libero e SMS di conferma con risposta «C».
const minuteOf = (date, hour) => Math.floor(Date.parse(date + 'T00:00:00Z') / 60_000) + hour * 60;
const dayAhead = days => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

async function setup(context, { gateway = true } = {}) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  store.studio.settings.save({ ...store.studio.settings.get(), openingHours: Array(7).fill({ start: 480, end: 1080 }) });
  const fetchImpl = async () => new Response('{"id":"demo"}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  const gateways = gateway ? { sms: createSmsGateway({ endpoint: 'https://sms.example.test/send', key: 'sms-key', fetchImpl }) } : {};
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
  const book = async (patient, hour = 9) => (await request('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: minuteOf(dayAhead(2), hour), pattern: 'XXXXXX' } })).data.appointment;
  return { store, request, book };
}

test('the contact dialog logs calls, queues free and confirmation SMS and confirms on a C reply', async context => {
  const { store, request, book } = await setup(context);
  const { patient } = (await request('/api/patients', { method: 'POST', body: { firstName: 'Carla', lastName: 'Chiama', phone: '+39 333 111 2222' } })).data;
  const visit = await book(patient);
  const path = '/api/agenda/' + visit.id + '/contact';

  let state = (await request(path)).data;
  assert.equal(state.patientName, 'Carla Chiama');
  assert.equal(state.dial, '+393331112222');
  assert.equal(state.smsBlocked, null);
  assert.match(state.texts.confirmation, /Risponda C per confermare/);
  assert.deepEqual(state.history, []);

  // Chiamata: esito nello storico dei contatti del paziente (lo stesso dei Richiami), con nota predefinita.
  assert.equal((await request(path, { method: 'POST', body: { action: 'call', outcome: 'bogus' } })).status, 400);
  state = (await request(path, { method: 'POST', body: { action: 'call', outcome: 'no-response' } })).data;
  assert.deepEqual([state.history[0].channel, state.history[0].outcome], ['phone', 'no-response']);
  assert.match(state.history[0].note, /Chiamata per l’appuntamento/);
  assert.equal(store.recalls.get(patient.id).communications.length, 1);

  // SMS libero e SMS di conferma vanno in coda e nella conversazione del paziente.
  assert.equal((await request(path, { method: 'POST', body: { action: 'sms', text: '  ' } })).status, 400);
  await request(path, { method: 'POST', body: { action: 'sms', text: 'Porti la radiografia, grazie.' } });
  state = (await request(path, { method: 'POST', body: { action: 'confirmation' } })).data;
  assert.deepEqual(store.outbox.list().map(item => item.body).sort(), ['Porti la radiografia, grazie.', state.texts.confirmation].sort());
  assert.equal(state.history.filter(entry => entry.type === 'message').length, 2);

  // La risposta «C» conferma la visita, come per i promemoria.
  store.messages.receive({ providerId: 'reply-1', channel: 'sms', from: '+393331112222', text: 'C' });
  assert.equal(store.confirmations.statusOf(visit.id), 'confirmed');

  // Su una visita annullata non si scrive più.
  const cancelled = await book(patient, 11);
  await request('/api/agenda/' + cancelled.id, { method: 'PATCH', body: { version: cancelled.version, status: 'broken' } });
  assert.equal((await request('/api/agenda/' + cancelled.id + '/contact', { method: 'POST', body: { action: 'call', outcome: 'reached' } })).status, 409);
  assert.equal((await request('/api/agenda/00000000-0000-4000-8000-000000000000/contact')).status, 404);
});

test('SMS is blocked without consent or gateway, and sending needs the messages permission', async context => {
  const { request, book } = await setup(context, { gateway: false });
  const { patient } = (await request('/api/patients', { method: 'POST', body: { firstName: 'Nino', lastName: 'Nessuno', phone: '0423 123456' } })).data;
  const visit = await book(patient);
  const state = (await request('/api/agenda/' + visit.id + '/contact')).data;
  assert.equal(state.dial, '0423123456', 'a local number can still be dialled');
  assert.ok(state.smsBlocked);
  assert.equal((await request('/api/agenda/' + visit.id + '/contact', { method: 'POST', body: { action: 'confirmation' } })).status, 400);

  const path = '/api/agenda/' + visit.id + '/contact';
  assert.equal(apiRule(path, 'GET').permission, 'agenda:read');
  const rule = apiRule(path, 'POST');
  assert.equal(rule.permission, 'agenda:write');
  assert.deepEqual(rule.requirements({ action: 'call' }), []);
  assert.deepEqual(rule.requirements({ action: 'sms' }), ['messages:send']);
  assert.deepEqual(rule.requirements({ action: 'confirmation' }), ['messages:send']);
});
