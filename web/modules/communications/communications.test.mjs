import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { createReminderSender } from '../agenda/reminders.mjs';
import { addDays, today as studioToday } from '../agenda/public/studio-zone.mjs';
import { createRateLimiter } from './booking.mjs';
import { createEmailGateway, createSmsGateway } from './gateways.mjs';
import { keywordOf } from './messages.mjs';
import { runCommunications, signWebhook } from './routes.mjs';

const origin = 'https://studio.example.test';
const secret = 'synthetic-webhook-secret-0123456789abcdef';
const sessions = new Map([['reception', ['reception']], ['clinico', ['clinico']], ['admin', ['amministratore']]]
  .map(([name, roles]) => [name, { sub: name, name: 'Operatore ' + name, roles }]));
const oidc = {
  session: request => sessions.get(request.headers.cookie?.replace(/^test-session=/, '')) ?? null,
  begin() {}, callback() {}, logout() {},
};
const now = () => Math.floor(Date.now() / 60_000);

// Gateway simulati: registrano le richieste e rispondono con lo stato indicato.
function fakeGateways(store, { statusOf = () => 202 } = {}) {
  const sent = [];
  const fetchImpl = async (url, options) => {
    sent.push({ host: url.host, key: options.headers['Idempotency-Key'], auth: options.headers.Authorization, ...JSON.parse(options.body) });
    return new Response(null, { status: statusOf(sent.length) });
  };
  return { sent, gateways: {
    sms: createSmsGateway({ endpoint: 'https://sms.example.test/send', key: 'sms-key', fetchImpl }),
    email: createEmailGateway({ endpoint: 'https://mail.example.test/send', key: 'mail-key', fetchImpl, from: () => store.studio.profile.get().email }),
  } };
}

async function setup(context, options = {}) {
  const store = createAgendaStore();
  const { sent, gateways } = fakeGateways(store, options);
  const reminderSender = createReminderSender({ ...gateways, publicOrigin: origin, studioName: () => store.studio.profile.get().name });
  const server = createAgendaServer(store, { oidc, publicOrigin: origin, reminderSender, gateways, webhookSecret: secret, ...options.server });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const request = (path, { role = 'reception', method = 'GET', body, raw, headers = {} } = {}) => new Promise((resolve, reject) => {
    const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body));
    const call = httpRequest({
      host: '127.0.0.1', port: server.address().port, path, method,
      headers: {
        Host: 'studio.example.test', ...(role && { Cookie: 'test-session=' + role }), ...(method !== 'GET' && { Origin: origin }),
        ...(payload !== undefined && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }), ...headers,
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
  const webhook = (body, { key = secret, timestamp = String(Math.floor(Date.now() / 1000)) } = {}) => {
    const raw = JSON.stringify(body);
    return request('/webhooks/messages', { role: null, method: 'POST', raw, headers: {
      Origin: '', 'X-Webhook-Timestamp': timestamp, 'X-Webhook-Signature': signWebhook(key, timestamp, raw),
    } });
  };
  const patient = async (extra = {}) => (await request('/api/patients?include=registration', { method: 'POST', body: {
    firstName: 'Ada', lastName: 'Prova', phone: '+39 333 000 0001', email: 'ada@example.test', ...extra } })).data.patient;
  const visit = (patient, startMinute, operatoryId = 'chair-a') => store.save({ patientId: patient.id,
    patientName: 'x', operatoryId, startMinute, pattern: 'XXXX', status: 'scheduled' }).appointment;
  const profile = () => store.studio.profile.save({ name: 'Studio Prova', email: 'studio@example.test', phone: '', version: store.studio.profile.get().version });
  return { store, sent, gateways, reminderSender, request, webhook, patient, visit, profile };
}

test('gateways require HTTPS, a key and a studio sender, and report short error codes', async () => {
  assert.equal(createSmsGateway({}), undefined);
  assert.throws(() => createSmsGateway({ endpoint: 'http://sms.example.test', key: 'k' }), /AGENDA_SMS_ENDPOINT/);
  assert.throws(() => createEmailGateway({ endpoint: 'https://mail.example.test' }), /AGENDA_EMAIL_KEY_FILE/);
  const refused = createSmsGateway({ endpoint: 'https://sms.example.test', key: 'k', fetchImpl: async () => new Response(null, { status: 503 }) });
  await assert.rejects(refused.send({ to: '+391', text: 'x', key: '1' }), { code: 'http:503' });
  const offline = createSmsGateway({ endpoint: 'https://sms.example.test', key: 'k', fetchImpl: async () => { throw new TypeError('offline'); } });
  await assert.rejects(offline.send({ to: '+391', text: 'x', key: '1' }), { code: 'network' });
  const anonymous = createEmailGateway({ endpoint: 'https://mail.example.test', key: 'k', from: () => '', fetchImpl: async () => assert.fail() });
  await assert.rejects(anonymous.send({ to: 'a@example.test', subject: '', text: 'x', key: '1' }), { code: 'sender-missing' });
});

test('a live recall campaign queues messages, retries with the same key and records the contact on delivery', async context => {
  const { store, sent, gateways, request, patient, profile } = await setup(context, { statusOf: count => count === 1 ? 503 : 202 });
  const recall = (id, title) => request('/api/patients/' + id + '/recalls', { method: 'POST', body: { title, dueDate: '2026-01-10' } });
  const ada = await patient();
  const bea = await patient({ firstName: 'Bea', phone: '+393330000002', email: 'bea@example.test', preferredRecallChannel: 'email' });
  const ciro = await patient({ firstName: 'Ciro', phone: '12345', email: '' });
  const dora = await patient({ firstName: 'Dora', phone: '+393330000004', consentSms: 'no' });
  for (const { id } of [ada, bea, ciro, dora]) await recall(id, 'Igiene');
  const campaign = () => request('/api/recalls/campaign', { method: 'POST', body: { through: '2026-12-31', channel: 'sms' } });
  const missing = await campaign();
  assert.equal(missing.status, 409);
  assert.match(missing.data.error, /e-mail dello studio/);
  assert.equal(store.outbox.list().length, 0);
  profile();
  const { status, data } = await campaign();
  assert.equal(status, 201);
  assert.deepEqual([data.queued, data.simulated], [2, 0]);
  assert.deepEqual(data.skipped.map(item => [item.name, item.reason]).sort(), [['Ciro Prova', 'invalid-address'], ['Dora Prova', 'no-consent']]);
  // Finché i messaggi sono in coda una seconda campagna non li duplica e lo storico non registra contatti.
  assert.equal((await campaign()).status, 409);
  assert.equal(store.recalls.get(ada.id).communications.length, 0);

  const start = now();
  await store.outbox.dispatch(gateways, start);
  assert.equal(sent.length, 2);
  const [first, second] = sent;
  assert.equal(store.outbox.counts().pending, 1);
  assert.equal(store.outbox.list('pending')[0].lastError, 'http:503');
  await store.outbox.dispatch(gateways, start + 4);
  assert.equal(sent.length, 2, 'backoff: five minutes before the second attempt');
  await store.outbox.dispatch(gateways, start + 5);
  assert.equal(sent.length, 3);
  assert.equal(sent[2].key, first.key);
  assert.notEqual(second.key, first.key);
  const mail = sent.find(item => item.host === 'mail.example.test');
  assert.deepEqual([mail.from, mail.to, mail.subject, mail.auth], ['studio@example.test', 'bea@example.test', 'Igiene · Studio Prova', 'Bearer mail-key']);
  assert.equal(sent.find(item => item.host === 'sms.example.test').to, '+393330000001');
  assert.deepEqual(store.outbox.counts(), { sent: 2 });
  for (const [person, channel] of [[ada, 'sms'], [bea, 'email']]) {
    const [entry] = store.recalls.get(person.id).communications;
    assert.deepEqual([entry.channel, entry.outcome, Boolean(entry.recallId)], [channel, 'message-left', true]);
  }
  assert.equal((await campaign()).status, 409, 'recent contacts are skipped');
});

test('the queue gives up after five attempts, recovers expired leases and lets the staff retry or cancel', async context => {
  const { store, sent, gateways, request, patient } = await setup(context, { statusOf: count => count <= 5 ? 500 : 202 });
  const ada = await patient();
  assert.equal((await request('/api/patients/' + ada.id + '/messages', { method: 'POST', body: { channel: 'sms', text: 'Ciao' } })).status, 201);
  const start = now();
  for (let minute = 0; minute <= 60; minute++) await store.outbox.dispatch(gateways, start + minute);
  assert.equal(sent.length, 5);
  const { data } = await request('/api/communications/outbox?state=failed');
  const [failed] = data.messages;
  assert.deepEqual([failed.state, failed.attempts, failed.lastError, data.counts.failed], ['failed', 5, 'http:500', 1]);
  const path = '/api/communications/outbox/' + failed.id;
  assert.equal((await request(path, { method: 'PATCH', body: { action: 'retry', version: failed.version - 1 } })).status, 409);
  assert.equal((await request(path, { method: 'PATCH', body: { action: 'boh', version: failed.version } })).status, 400);
  assert.equal((await request(path, { role: 'clinico', method: 'PATCH', body: { action: 'retry', version: failed.version } })).status, 403);
  assert.equal((await request(path, { method: 'PATCH', body: { action: 'retry', version: failed.version } })).status, 200);

  // Un processo interrotto durante l'invio: allo scadere del lease il messaggio riparte con la stessa chiave.
  const stuck = store.outbox.dispatch({ sms: { send: () => new Promise(() => {}) } }, start + 100);
  void stuck;
  assert.equal(store.outbox.get(failed.id).state, 'sending');
  await store.outbox.dispatch(gateways, start + 101);
  assert.equal(sent.length, 5);
  await store.outbox.dispatch(gateways, start + 102);
  assert.equal(store.outbox.get(failed.id).state, 'sent');
  assert.equal(sent.at(-1).key, failed.id);

  // Consenso negato dopo l'accodamento: il messaggio si ferma da solo.
  await request('/api/patients/' + ada.id + '/messages', { method: 'POST', body: { channel: 'sms', text: 'Seconda' } });
  store.patientRegistry.update(ada.id, ada.version, { consentSms: 'no' }, { name: 'x' });
  const count = sent.length;
  await store.outbox.dispatch(gateways, start + 103);
  assert.equal(sent.length, count);
  assert.equal(store.outbox.list('cancelled')[0].lastError, 'consent');
});

test('a changed contact cancels queued messages and a history error never sends twice', async context => {
  const { store, sent, gateways, patient } = await setup(context);
  context.mock.method(console, 'error', () => {});
  const ada = await patient();
  const queue = (kind, address = '+393330000001') => store.messages.send(ada.id, { kind, channel: 'sms', address, text: 'Prova' }, 'Banco');
  const old = queue('reply');
  const current = store.patientRegistry.get(ada.id);
  store.patientRegistry.update(ada.id, current.version, { phone: '+393330000009' });
  assert.deepEqual([store.outbox.get(old).state, store.outbox.get(old).lastError], ['cancelled', 'address']);
  assert.equal(store.outbox.change(old, store.outbox.get(old).version, 'retry'), 'stale');
  await store.outbox.dispatch(gateways, now());
  assert.equal(sent.length, 0);

  const next = queue('reply', '+393330000009');
  const add = store.recalls.addCommunication;
  store.recalls.addCommunication = () => { throw new Error('storico'); };
  assert.equal(await store.outbox.dispatch(gateways, now()), 1);
  store.recalls.addCommunication = add;
  await store.outbox.dispatch(gateways, now() + 60);
  assert.deepEqual([sent.length, store.outbox.get(next).state], [1, 'sent']);
});

test('the studio rule queues first and second reminders only with consent and keeps manual choices', async context => {
  const { store, sent, gateways, reminderSender, request, patient, visit, profile } = await setup(context);
  profile();
  const base = now();
  const ada = await patient({ consentSms: 'yes' });
  const bea = await patient({ firstName: 'Bea', phone: '+393330000002', email: 'bea@example.test', consentEmail: 'yes', preferredConfirmationChannel: 'email' });
  const ciro = await patient({ firstName: 'Ciro', phone: '+393330000003', email: '' });
  const dora = await patient({ firstName: 'Dora', phone: '+393330000004', consentSms: 'yes', preferredContactChannel: 'phone' });
  const enzo = await patient({ firstName: 'Enzo', phone: '+393330000005', consentSms: 'yes' });
  const visits = [ada, bea, ciro, dora, enzo].map((person, index) => visit(person, base + 48 * 60 + index * 30));
  const reminder = index => '/api/agenda/' + visits[index].id + '/reminder';
  assert.equal((await request(reminder(4), { method: 'PUT', body: { leadHours: null } })).data.disabled, true);

  const path = '/api/tables/communications';
  assert.equal((await request(path)).status, 403);
  const { settings } = (await request(path, { role: 'admin' })).data;
  const save = body => request(path, { role: 'admin', method: 'PUT', body });
  assert.equal((await save({ reminderEnabled: true, reminderLeadHours: 24, reminderSecondHours: 24, version: settings.version })).status, 400);
  const saved = await save({ reminderEnabled: true, reminderChannel: 'preferred', reminderLeadHours: 24, reminderSecondHours: 2, version: settings.version });
  assert.equal(saved.status, 200);
  assert.equal((await save({ reminderEnabled: false, version: settings.version })).status, 409);
  assert.deepEqual(visits.map(({ id }) => { const { state, channel } = store.reminders.status(id); return channel ? [state, channel] : state; }),
    [['pending', 'sms'], ['pending', 'email'], 'off', 'off', 'off']);

  const tick = minute => runCommunications(store, { reminderSender, gateways }, minute);
  await tick(base + 23 * 60);
  assert.equal(sent.length, 0);
  await tick(base + 25 * 60);
  assert.deepEqual(sent.map(item => item.to), ['+393330000001', 'bea@example.test']);
  assert.equal(sent[1].subject, 'Promemoria appuntamento · Studio Prova');
  const link = new URL(sent[1].text.split(' ').at(-1));
  assert.equal(link.origin, origin);
  assert.equal(store.reminders.status(visits[0].id).firstSent, true);
  // La conferma dal link ferma il secondo promemoria.
  assert.equal((await request('/confirm-appointment', { role: null, method: 'POST', body: { token: link.hash.slice(1) } })).status, 200);
  await tick(base + 47 * 60);
  assert.equal(sent.length, 3);
  assert.deepEqual([sent[2].to, sent[2].key], ['+393330000001', sent[0].key + '.2']);
  assert.equal(store.reminders.status(visits[0].id).state, 'sent');
});

test('a rule moved to another channel stops the second reminder planned on the previous one', async context => {
  const { store, sent, gateways, reminderSender, request, patient, visit, profile } = await setup(context);
  profile();
  const base = now();
  const ada = await patient({ consentSms: 'yes', consentEmail: 'yes' });
  const { id } = visit(ada, base + 48 * 60);
  const path = '/api/tables/communications';
  const save = async body => request(path, { role: 'admin', method: 'PUT', body: { ...body, version: (await request(path, { role: 'admin' })).data.settings.version } });
  assert.equal((await save({ reminderEnabled: true, reminderChannel: 'sms', reminderLeadHours: 24, reminderSecondHours: 2 })).status, 200);
  const tick = minute => runCommunications(store, { reminderSender, gateways }, minute);
  await tick(base + 25 * 60);
  assert.equal(sent.length, 1);
  assert.equal((await save({ reminderChannel: 'email' })).status, 200);
  await tick(base + 47 * 60);
  assert.equal(sent.length, 1, 'nessun secondo SMS dopo il passaggio all’e-mail');
  assert.equal(store.reminders.status(id).state, 'sent');

  const audit = await request('/api/agenda/' + id + '/reminder', { method: 'PUT', body: { leadHours: 12, consent: true, channel: 'sms' } });
  assert.equal(audit.status, 200);
  const entry = store.audit.latest().find(item => item.operation === 'agenda:write' && item.targetId === id);
  assert.equal(entry.changes.consentAttested[1], true);
});

test('rule reminders follow moved visits and withdrawn consent; e-mail reminders can be set by hand', async context => {
  const { store, sent, gateways, reminderSender, request, patient, visit, profile } = await setup(context);
  const base = now();
  const ada = await patient({ consentSms: 'yes' });
  const moved = visit(ada, base + 600);
  store.communicationSettings.save({ reminderEnabled: true, reminderLeadHours: 1, version: 1 });
  await runCommunications(store, { reminderSender, gateways }, base);
  assert.equal(store.reminders.status(moved.id).source, 'rule');
  store.save({ id: moved.id, version: moved.version, startMinute: base + 900, operatoryId: 'chair-a' });
  assert.equal(store.reminders.status(moved.id).state, 'off');
  await runCommunications(store, { reminderSender, gateways }, base);
  assert.equal(store.reminders.status(moved.id).dueMinute, base + 840);
  store.patientRegistry.update(ada.id, ada.version, { consentSms: '' }, { name: 'x' });
  await runCommunications(store, { reminderSender, gateways }, base + 850);
  assert.equal(sent.length, 0, 'the automatic rule needs an explicit consent');

  const path = '/api/agenda/' + moved.id + '/reminder';
  const body = { leadHours: 12, secondLeadHours: 2, consent: true, channel: 'email' };
  assert.equal((await request(path, { method: 'PUT', body })).status, 409, 'the studio sender is missing');
  profile();
  assert.equal((await request(path, { method: 'PUT', body: { ...body, secondLeadHours: 12 } })).status, 400);
  const { data } = await request(path, { method: 'PUT', body });
  assert.deepEqual([data.channel, data.source, data.secondLeadMinutes, data.channels], ['email', 'manual', 120, ['sms', 'email']]);
  // Cambiare l'indirizzo annulla i promemoria e-mail in coda.
  const current = store.patientRegistry.get(ada.id);
  store.patientRegistry.update(ada.id, current.version, { email: 'nuova@example.test' }, { name: 'x' });
  assert.equal(store.reminders.status(moved.id).state, 'off');
});

test('without a public origin reminders are sent without the confirmation link', async () => {
  const texts = [];
  const sms = { send: async ({ text }) => texts.push(text) };
  const item = { token: 'x'.repeat(43), channel: 'sms', address: '+391', language: 'it-IT', startMinute: 30_000_000 };
  await createReminderSender({ sms })(item);
  await createReminderSender({ sms, replyHint: true })(item);
  assert.doesNotMatch(texts[0], /http|confirm/);
  assert.match(texts[1], /Rispondi C per confermare\.$/);
});

test('upgrades reminder tables from archives with phone-only reminders', context => {
  const folder = mkdtempSync(join(tmpdir(), 'odw-communications-'));
  context.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, 'agenda.sqlite');
  const first = createAgendaStore(file);
  const person = first.patients.create({ firstName: 'Ada', lastName: 'Prova', birthDate: '', phone: '+393330000001' });
  const visit = first.save({ patientId: person.id, patientName: 'Ada Prova', operatoryId: 'chair-a', startMinute: now() + 600, pattern: 'XX', status: 'scheduled' }).appointment;
  first.close();
  const db = new DatabaseSync(file);
  db.exec(`DROP TABLE agenda_reminders;
    CREATE TABLE agenda_reminders (appointment_id TEXT PRIMARY KEY NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE, start_minute INTEGER NOT NULL, lead_minutes INTEGER NOT NULL, phone TEXT NOT NULL, language TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('pending', 'sending', 'sent', 'confirmed', 'failed')),
      attempts INTEGER NOT NULL DEFAULT 0, retry_minute INTEGER NOT NULL DEFAULT 0) STRICT;`);
  db.prepare(`INSERT INTO agenda_reminders (appointment_id, token, start_minute, lead_minutes, phone, language, state)
    VALUES (?, 't', ?, 60, '+393330000001', 'it-IT', 'pending')`).run(visit.id, visit.startMinute);
  db.close();
  for (let pass = 0; pass < 2; pass++) {
    const store = createAgendaStore(file);
    const { state, channel, source } = store.reminders.status(visit.id);
    assert.deepEqual([state, channel, source], ['pending', 'sms', 'manual']);
    store.close();
  }
});

test('keywords count only when they are the whole reply', () => {
  for (const text of ['C', ' c. ', 'Confermo!', 'CONFERMO grazie', 'Confirmo', 'C\n\nIl giorno 1 gennaio Studio ha scritto:\n> STOP']) assert.equal(keywordOf(text), 'confirm', text);
  for (const text of ['STOP', 'stop.']) assert.equal(keywordOf(text), 'stop', text);
  for (const text of ['Si può spostare?', 'Confermo ma arrivo tardi', 'Annulla', 'OK?', 'OK.', 'Sì.', 'Sim', '', 'C’è posto?']) assert.equal(keywordOf(text), null, text);
});

test('the webhook authenticates, deduplicates, matches the patient and applies C and STOP', async context => {
  const { store, webhook, request, patient, visit } = await setup(context);
  const ada = await patient({ consentSms: 'yes' });
  const appointment = visit(ada, now() + 600);
  const message = { id: 'sms-1', channel: 'sms', from: '+393330000001', text: 'Buongiorno, posso arrivare prima?' };
  assert.equal((await webhook(message, { key: 'wrong-secret-wrong-secret-wrong-secret' })).status, 401);
  assert.equal((await webhook(message, { timestamp: String(Math.floor(Date.now() / 1000) - 3600) })).status, 401);
  assert.equal((await request('/webhooks/messages', { role: 'reception', method: 'POST', body: message })).status, 401);
  assert.equal(store.messages.unread().length, 0);
  assert.equal((await webhook({ ...message, channel: 'fax' })).status, 400);
  assert.deepEqual((await webhook(message)).data, { received: true, matched: true });
  assert.equal((await webhook(message)).data.duplicate, true);
  const path = '/api/patients/' + ada.id + '/messages';
  const thread = (await request(path)).data;
  assert.deepEqual([thread.messages.length, thread.unread, thread.receiving], [1, 1, true]);
  assert.equal((await request('/api/communications/inbox')).data.unread[0].patientId, ada.id);
  assert.equal((await request(path, { role: 'clinico' })).status, 403);
  assert.equal((await request(path, { method: 'PATCH', body: {} })).data.unread, 0);

  store.reminders.configure(appointment.id, 60, 'it-IT', now());
  await webhook({ ...message, id: 'sms-2', text: 'C' });
  const { events } = store.confirmations.detail(appointment.id);
  assert.deepEqual([events[0].status, events[0].actor], ['confirmed', 'patient-message']);
  assert.equal(store.reminders.status(appointment.id).state, 'confirmed');
  await webhook({ ...message, id: 'sms-3', text: 'confermo' });
  assert.deepEqual(store.messages.thread(ada.id).messages.map(item => item.action), ['', 'confirmed', 'already-confirmed']);

  await webhook({ ...message, id: 'sms-4', text: 'STOP' });
  assert.equal(store.patientRegistry.get(ada.id).consentSms, 'no');
  const refused = await request(path, { method: 'POST', body: { channel: 'sms', text: 'Ancora una cosa' } });
  assert.equal(refused.status, 409);
  const audit = store.audit.page({ before: null, actor: 'message-gateway', operation: null, targetId: null, from: null, to: null, outcome: null });
  assert.ok(audit.events.some(event => event.status === 401) && audit.events.some(event => event.targetId === ada.id));
});

test('shared or unknown addresses stay unmatched until the staff assigns them', async context => {
  const { store, webhook, request, patient } = await setup(context);
  const ada = await patient({ consentSms: 'yes' });
  const bea = await patient({ firstName: 'Bea', email: 'bea@example.test', consentSms: 'yes' });
  assert.equal((await webhook({ id: '1', channel: 'sms', from: '+393330000001', text: 'C' })).data.matched, false);
  assert.equal((await webhook({ id: '2', channel: 'email', from: 'Bea <BEA@example.test>', subject: 'Ciao', text: 'Salve' })).data.matched, true);
  assert.equal((await webhook({ id: '3', channel: 'email', from: 'ignoto@example.test', text: 'Salve' })).data.matched, false);
  const { unmatched } = (await request('/api/communications/inbox')).data;
  assert.equal(unmatched.length, 2);
  const path = id => '/api/communications/inbox/' + id;
  const sms = unmatched.find(item => item.channel === 'sms');
  const mail = unmatched.find(item => item.channel === 'email');
  assert.equal((await request(path(sms.id), { method: 'PATCH', body: { patientId: ada.id } })).status, 200);
  assert.equal((await request(path(sms.id), { method: 'PATCH', body: { patientId: bea.id } })).status, 409);
  assert.equal((await request(path(mail.id), { method: 'PATCH', body: {} })).data.unmatched.length, 0);
  assert.equal(store.messages.thread(ada.id).messages.length, 1);
  // STOP vale per tutte le schede con quel numero.
  await webhook({ id: '4', channel: 'sms', from: '+393330000001', text: 'Stop' });
  assert.deepEqual([ada, bea].map(item => store.patientRegistry.get(item.id).consentSms), ['no', 'no']);
});

test('incoming SMS require the complete international number before applying a reply', async context => {
  const { store, webhook, patient, visit } = await setup(context);
  const ada = await patient({ phone: '0039 (333) 000-0001', consentSms: 'yes' });
  const bea = await patient({ firstName: 'Bea', phone: '333000009', consentSms: 'yes' });
  const appointment = visit(bea, now() + 600);
  const sms = { channel: 'sms', from: '+393330000009' };
  assert.equal((await webhook({ ...sms, id: 'suffix-c', text: 'C' })).data.matched, false);
  assert.equal((await webhook({ ...sms, id: 'suffix-stop', text: 'STOP' })).data.matched, false);
  assert.equal(store.confirmations.statusOf(appointment.id), 'pending');
  assert.equal(store.patientRegistry.get(bea.id).consentSms, 'yes');
  const canonical = { id: 'exact', channel: 'sms', from: '+39 333 000 0001', text: 'STOP' };
  assert.equal((await webhook(canonical)).data.matched, true);
  assert.equal(store.patientRegistry.get(ada.id).consentSms, 'no');
});

test('the webhook is absent without a secret and weak secrets are refused', async context => {
  const { webhook } = await setup(context, { server: { webhookSecret: undefined } });
  assert.equal((await webhook({ id: '1', channel: 'sms', from: '+391', text: 'x' })).status, 404);
  const store = createAgendaStore();
  assert.throws(() => createAgendaServer(store, { webhookSecret: 'short' }), /32 caratteri/);
  store.close();
});

async function enableBooking({ store, request }, extra = {}) {
  store.studio.appointmentTypes.save({ name: 'Igiene', minutes: 30, color: '#267758' });
  const [type] = store.studio.appointmentTypes.list();
  const { version } = store.communicationSettings.get();
  const saved = await request('/api/tables/communications', { role: 'admin', method: 'PUT',
    body: { bookingEnabled: true, bookingTypeIds: [type.id], bookingDaysAhead: 10, version, ...extra } });
  assert.equal(saved.status, 200);
  return type;
}

test('a patient books through a personal link and the staff approves it in the agenda', async context => {
  const app = await setup(context);
  const { store, sent, gateways, request, patient } = app;
  const book = (path, body) => request('/book/' + path, { role: null, method: 'POST', body });
  const ada = await patient();
  const linkPath = '/api/patients/' + ada.id + '/booking-link';
  assert.equal((await request(linkPath, { method: 'POST', body: {} })).status, 409);
  const type = await enableBooking(app);
  assert.equal((await request(linkPath, { role: 'clinico', method: 'POST', body: {} })).status, 403);
  assert.equal((await request('/book', { role: null })).status, 200);
  const created = await request(linkPath, { method: 'POST', body: { channel: 'sms' } });
  assert.equal(created.status, 201);
  assert.equal(created.data.url, undefined);
  await store.outbox.dispatch(gateways);
  const token = new URL(sent[0].text.split(' ').at(-1)).hash.slice(1);
  assert.equal(JSON.stringify((await request('/api/communications/outbox')).data).includes(token), false);
  assert.equal(JSON.stringify(store.messages.thread(ada.id)).includes(token), false);

  assert.equal((await book('start', { token: 'x'.repeat(43) })).status, 404);
  assert.equal((await book('start', {})).status, 404, 'the general link is off');
  const start = await book('start', { token });
  assert.deepEqual(Object.keys(start.data).sort(), ['firstName', 'from', 'general', 'studio', 'timeZone', 'to', 'types']);
  const date = addDays(studioToday('Europe/Rome'), 2);
  const { slots } = (await book('slots', { token, typeId: type.id, date })).data;
  assert.ok(slots.length > 12);
  assert.equal(new Set(slots).size, slots.length);
  assert.equal((await book('slots', { token, typeId: type.id, date: addDays(date, 30) })).status, 400);
  assert.equal((await book('request', { token, typeId: type.id, startMinute: slots[0] + 1 })).status, 409);
  const asked = await book('request', { token, typeId: type.id, startMinute: slots[0], note: 'Preferisco il mattino' });
  assert.equal(asked.status, 201);
  assert.equal(store.listByPatient(ada.id).length, 0, 'nothing is booked before the approval');

  const path = '/api/agenda/online-requests';
  assert.equal((await request(path, { role: null })).status, 401);
  const { requests } = (await request(path, { role: 'clinico' })).data;
  assert.deepEqual([requests[0].patientFirstName, requests[0].typeName, requests[0].fromLink], ['Ada', 'Igiene', true]);
  const decide = (body, role = 'reception') => request(path + '/' + requests[0].id, { role, method: 'PATCH', body });
  assert.equal((await decide({ action: 'approve', version: 1 }, 'clinico')).status, 403);
  const approved = await decide({ action: 'approve', version: 1 });
  assert.deepEqual([approved.status, approved.data.pending, approved.data.notified], [200, 0, true]);
  assert.equal((await decide({ action: 'approve', version: 1 })).status, 409);
  const [visit] = store.listByPatient(ada.id);
  assert.deepEqual([visit.startMinute, visit.typeId, visit.pattern.length, visit.note], [slots[0], type.id, 6, 'Preferisco il mattino']);
  await store.outbox.dispatch(gateways);
  assert.match(sent.at(-1).text, /^Appuntamento confermato/);
});

test('general bookings need contact data, hold the slot, and create a visit only for a chosen patient', async context => {
  const app = await setup(context);
  const { store, request, patient, visit } = app;
  const type = await enableBooking(app, { bookingGeneral: true });
  const book = (path, body, headers) => request('/book/' + path, { role: null, method: 'POST', body, headers });
  const date = addDays(studioToday('Europe/Rome'), 3);
  const [first] = (await book('slots', { typeId: type.id, date })).data.slots;
  const person = { firstName: 'Nina', lastName: 'Nuova', phone: '0039 333 000 0009' };
  assert.equal((await book('request', { typeId: type.id, startMinute: first, firstName: 'Nina', lastName: 'Nuova' })).status, 400);
  assert.equal((await book('request', { typeId: type.id, startMinute: first, ...person }, { Origin: 'https://evil.example.test' })).status, 403);
  for (let index = 0; index < 3; index++) {
    assert.equal((await book('request', { typeId: type.id, startMinute: first, ...person })).status, 201, 'three chairs, three requests');
  }
  const after = (await book('slots', { typeId: type.id, date })).data.slots;
  assert.equal(after.includes(first), false, 'requested chairs are held');
  assert.equal((await book('request', { typeId: type.id, startMinute: after.at(-1), ...person })).status, 429);

  const [one, two] = store.onlineBooking.list();
  const path = id => '/api/agenda/online-requests/' + id;
  assert.equal(one.phone, '+393330000009');
  assert.equal((await request(path(one.id), { method: 'PATCH', body: { action: 'approve', version: 1 } })).status, 400);
  const nina = await patient({ firstName: 'Nina', lastName: 'Nuova', phone: '+393330000009', email: '' });
  const other = await patient({ firstName: 'Altro', phone: '+393330000008', email: '' });
  visit(other, one.startMinute, one.operatoryId);
  const conflict = await request(path(one.id), { method: 'PATCH', body: { action: 'approve', version: 1, patientId: nina.id } });
  assert.equal(conflict.status, 409);
  assert.equal(store.onlineBooking.get(one.id).state, 'pending');
  assert.equal((await request(path(two.id), { method: 'PATCH', body: { action: 'approve', version: 1, patientId: nina.id } })).status, 200);
  assert.equal(store.listByPatient(nina.id).length, 1);
  const rejected = await request(path(one.id), { method: 'PATCH', body: { action: 'reject', version: 1, reason: 'Posto occupato' } });
  assert.equal(rejected.status, 200);
  assert.equal(store.onlineBooking.list('rejected')[0].reason, 'Posto occupato');
});

test('limits public booking calls per client', async context => {
  let time = 0;
  const limiter = createRateLimiter({ limit: 2, windowMs: 100, clock: () => time });
  assert.deepEqual([limiter('a'), limiter('a'), limiter('a'), limiter('b')], [true, true, false, true]);
  time = 100;
  assert.equal(limiter('a'), true);
  const { request } = await setup(context, { server: { rateLimits: { calls: 2, requests: 1, total: 100 } } });
  const call = client => request('/book/start', { role: null, method: 'POST', body: {}, headers: { 'X-Forwarded-For': '10.0.0.9, ' + client } });
  assert.deepEqual([(await call('1.1.1.1')).status, (await call('1.1.1.1')).status, (await call('1.1.1.1')).status, (await call('2.2.2.2')).status],
    [404, 404, 429, 404]);
});
