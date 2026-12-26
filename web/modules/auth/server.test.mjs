import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { createReminderSender } from '../agenda/reminders.mjs';
import { readExchange } from '../agenda/public/exchange.mjs';
import { OidcHttpError } from './oidc.mjs';
import { addDays, localDate, localMinuteOfDay, today as studioToday, zonedMinute } from '../agenda/public/studio-zone.mjs';

const origin = 'https://studio.example.test';
const actor = (role) => ({ sub: role + '-subject', name: 'Operatore demo', roles: [role] });
const sessions = new Map([
  ['reception', actor('reception')],
  ['clinico', actor('clinico')],
  ['admin', actor('amministratore')],
  ['billing', actor('contabilita')],
  ['export', actor('esportazione')],
  ['planner', { ...actor('clinico'), roles: ['clinico', 'reception'] }],
]);
const oidc = {
  session: request => sessions.get(request.headers.cookie?.replace(/^test-session=/, '')) ?? null,
  begin: (_, response) => response.writeHead(303, { Location: 'https://identity.example.test/start' }).end(),
  callback: (_, response, url) => {
    if (!url.searchParams.has('code')) throw new OidcHttpError(400, 'Callback non valido.');
    response.writeHead(303, { Location: '/' }).end();
    return sessions.get('reception');
  },
  logout: (_, response) => response.writeHead(303, { Location: '/' }).end(),
};

async function setup(context, { store = createAgendaStore(), reminderSender } = {}) {
  const server = createAgendaServer(store, { oidc, publicOrigin: origin, reminderSender });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  return (path, { role, method = 'GET', body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = httpRequest({
      host: '127.0.0.1', port: server.address().port, path, method,
      headers: {
        Host: new URL(origin).host,
        ...(role && { Cookie: 'test-session=' + role }),
        ...(method !== 'GET' && { Origin: origin }),
        ...(payload !== undefined && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
        ...headers,
      },
    }, async response => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        const headers = new Headers(response.headers);
        const text = Buffer.concat(chunks).toString('utf8');
        const data = headers.get('content-type')?.includes('application/json') ? JSON.parse(text) : null;
        resolve({ status: response.statusCode, headers, data, text });
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
    req.end(payload);
  });
}

test('repeats a week once and anticipates a waiting visit into an available slot', async context => {
  const request = await setup(context);
  const reference = new Date(Date.now() + 14 * 86400_000);
  reference.setUTCHours(0, 0, 0, 0);
  reference.setUTCDate(reference.getUTCDate() - ((reference.getUTCDay() + 6) % 7));
  const source = reference.toISOString().slice(0, 10);
  const day = reference.valueOf() / 60_000 + 10080;
  const destination = new Date(day * 60_000).toISOString().slice(0, 10);
  const admin = { role: 'admin', method: 'POST' };
  const reception = { role: 'reception' };
  const post = { ...reception, method: 'POST' };
  const config = '/api/tables/agenda';
  const { data: { provider } } = await request(config + '/providers', { ...admin, body: { name: 'Turni Demo' } });
  const providerId = provider.id;
  const shift = { kind: 'shift', providerId, startMinute: day - 10080 + 540, endMinute: day - 10080 + 720 };
  assert.equal((await request(config + '/windows', { ...admin, body: shift })).status, 201);
  const repeat = () => request(config + '/repeat', { ...admin, body: { date: source, count: 2 } });
  assert.equal((await repeat()).data.created, 2);
  assert.equal((await repeat()).data.created, 0);
  const block = { kind: 'block', operatoryId: 'chair-a', startMinute: day + 540, endMinute: day + 560 };
  await request(config + '/windows', { ...admin, body: block });
  const { data: { patient } } = await request('/api/patients', { ...post, body: { firstName: 'Ada', lastName: 'Demo' } });
  const booking = { patientId: patient.id, providerId, operatoryId: 'chair-a', startMinute: day + 660, pattern: 'XXXX' };
  const { data: { appointment } } = await request('/api/agenda', { ...post, body: booking });
  const repeatedWeek = await request('/api/agenda?date=' + destination + '&days=7&include=availability', reception);
  assert.equal(repeatedWeek.data.windows.length, 2);
  assert.equal(repeatedWeek.data.appointments[0].id, appointment.id);

  const waitlist = '/api/agenda/waitlist';
  const requestBody = { appointmentId: appointment.id, from: destination, to: destination };
  const waiting = await request(waitlist, { ...post, body: requestBody });
  assert.equal(waiting.status, 201);
  assert.equal((await request(waitlist, { ...post, body: requestBody })).status, 409);
  const { data: { slots } } = await request('/api/agenda/openings?' + new URLSearchParams({
    from: destination, to: destination, duration: '20', providerId, operatoryId: 'chair-a', before: day + 660,
  }), reception);
  assert.equal(slots[0].startMinute, day + 560);
  assert.ok(slots.every(slot => slot.startMinute + slot.duration <= day + 660));
  const { data: { entries: compatible } } = await request('/api/agenda/waitlist-matches?' + new URLSearchParams({
    startMinute: day + 540, operatoryId: 'chair-a', duration: 45,
  }), reception);
  assert.equal(compatible[0].id, waiting.data.id);
  assert.equal(compatible[0].slotStartMinute, day + 560);
  const move = startMinute => request('/api/agenda/' + appointment.id, {
    ...reception, method: 'PATCH', body: {
      startMinute, operatoryId: 'chair-a', providerId, version: appointment.version, waitlistId: waiting.data.id,
    },
  });
  assert.equal((await move(day + 540)).status, 409);
  assert.equal((await request(waitlist, reception)).data.entries.length, 1);
  assert.equal((await move(slots[0].startMinute)).data.appointment.id, appointment.id);
  assert.deepEqual((await request(waitlist, reception)).data.entries, []);
});

test('creates recurring availability atomically and distinguishes informational and blocking windows', async context => {
  const request = await setup(context);
  // Giorni e orari seguono il fuso dello studio (Europe/Rome), anche nei giorni del cambio d'ora.
  const firstDate = addDays(studioToday('Europe/Rome'), 14);
  const day = zonedMinute(firstDate, 0, 'Europe/Rome');
  const dateAt = minute => localDate(minute, 'Europe/Rome');
  const weekday = new Date(firstDate + 'T00:00:00Z').getUTCDay();
  const admin = { role: 'admin', method: 'POST' };
  const reception = { role: 'reception' };
  const post = { ...reception, method: 'POST' };
  const windows = '/api/tables/agenda/windows';
  const { data: { provider } } = await request('/api/tables/agenda/providers', { ...admin, body: { name: 'Equipe Demo' } });
  const dayLater = zonedMinute(addDays(firstDate, 7), 0, 'Europe/Rome');
  const recurrence = { repeatUntil: dateAt(dayLater), weekdays: [weekday] };
  const base = { startMinute: day + 540, endMinute: day + 720 };
  const shift = { ...base, ...recurrence, kind: 'shift', providerId: provider.id };
  assert.equal((await request(windows, { ...admin, body: shift })).data.created, 2);
  assert.equal((await request(windows, { ...admin, body: shift })).data.created, 0);
  const { data: { patient } } = await request('/api/patients', { ...post, body: { firstName: 'Ada', lastName: 'Demo' } });
  const visit = { patientId: patient.id, providerId: provider.id, operatoryId: 'chair-a', startMinute: dayLater + 555, pattern: 'XXXX' };
  const { data: { appointment } } = await request('/api/agenda', { ...post, body: visit });
  const block = { ...base, ...recurrence, kind: 'block', operatoryId: 'chair-a', reason: 'Audit Demo' };
  assert.equal((await request(windows, { ...admin, body: block })).status, 409);
  const firstDay = await request('/api/tables/agenda?date=' + dateAt(day), { role: 'admin' });
  assert.deepEqual(firstDay.data.windows.map(item => item.kind), ['shift']);
  assert.equal((await request(windows, { ...admin, body: { ...block, blocking: false } })).data.created, 2);

  const params = new URLSearchParams({
    from: dateAt(dayLater), to: dateAt(dayLater), duration: 30, dailyStart: 555, dailyEnd: 585,
    providerMode: 'any', operatoryId: 'chair-a', appointmentId: appointment.id,
  });
  const openings = await request('/api/agenda/openings?' + params, reception);
  assert.deepEqual(openings.data.slots, [{ startMinute: visit.startMinute, operatoryId: 'chair-a', providerId: provider.id, duration: 30 }]);
  const resized = await request('/api/agenda/' + appointment.id, {
    ...reception, method: 'PATCH', body: { ...visit, version: appointment.version, pattern: 'XXXXXX' },
  });
  assert.equal(resized.data.appointment.pattern, 'XXXXXX');
});

test('tracks arrival, seating and version conflicts in the waiting room', async context => {
  const request = await setup(context);
  const reception = { role: 'reception' };
  const post = { ...reception, method: 'POST' };
  const { data: { patient } } = await request('/api/patients', { ...post, body: { firstName: 'Ada', lastName: 'Demo' } });
  const start = Date.UTC(2026, 11, 7, 9) / 60_000;
  const { data: { appointment } } = await request('/api/agenda', {
    ...post, body: { patientId: patient.id, operatoryId: 'chair-a', startMinute: start, pattern: 'XXXX' },
  });
  const change = (status, version, role = 'reception') => request('/api/agenda/' + appointment.id + '/arrival', {
    role, method: 'PATCH', body: { status, version },
  });
  assert.equal((await change('arrived', 1, 'billing')).status, 403);
  assert.equal((await change('seated', 1)).status, 409);
  assert.equal((await change('arrived', 1)).data.version, 2);
  assert.equal((await change('seated', 1)).status, 409);
  assert.equal((await change('seated', 2)).data.status, 'seated');
  const queue = await request('/api/agenda/arrivals?date=2026-12-07', { role: 'clinico' });
  assert.equal(queue.data.entries[0].arrivalStatus, 'seated');
  assert.ok(queue.data.entries[0].arrivedAt && queue.data.entries[0].seatedAt);
  assert.equal((await request('/api/agenda/' + appointment.id, {
    ...reception, method: 'PATCH', body: { version: 3, startMinute: start + 35, operatoryId: 'chair-b' },
  })).status, 200);
  assert.deepEqual((await request('/api/agenda/arrivals?date=2026-12-07', reception)).data.entries, []);
});

test('stores named agenda views per account and requires agenda write permission for changes', async context => {
  const request = await setup(context);
  const path = '/api/agenda/views';
  const body = { name: 'Settimana Demo', view: 'week', operatoryId: 'chair-b', status: 'arrived' };
  const post = { role: 'reception', method: 'POST', body };
  assert.equal((await request(path, { ...post, role: 'billing' })).status, 403);
  const created = await request(path, post);
  assert.equal(created.status, 201);
  const view = created.data.view;
  assert.equal((await request(path, post)).status, 409);
  assert.deepEqual((await request(path, { role: 'reception' })).data.views, [view]);
  assert.deepEqual((await request(path, { role: 'planner' })).data.views, []);
  assert.equal((await request(path + '/' + view.id, { role: 'planner', method: 'DELETE' })).status, 404);
  assert.equal((await request(path + '/' + view.id, { role: 'reception', method: 'DELETE' })).status, 200);
});

test('queues an authorized SMS, retries through a fake gateway and accepts patient confirmation', async context => {
  const store = createAgendaStore();
  const sent = [];
  const sender = createReminderSender({
    endpoint: 'https://gateway.example.test/send', key: 'synthetic-key', publicOrigin: origin,
    async fetchImpl(url, options) {
      assert.equal(url.host, 'gateway.example.test');
      sent.push({ ...JSON.parse(options.body), key: options.headers['Idempotency-Key'] });
      return new Response(null, { status: sent.length === 1 ? 503 : 202 });
    },
  });
  const request = await setup(context, { store, reminderSender: sender });
  const reception = { role: 'reception', method: 'POST' };
  const { data: { patient } } = await request('/api/patients', {
    ...reception, body: { firstName: 'Ada', lastName: 'Demo', phone: '+12025550123' },
  });
  const now = Math.floor(Date.now() / 60_000);
  const { data: { appointment } } = await request('/api/agenda', {
    ...reception, body: { patientId: patient.id, operatoryId: 'chair-a', startMinute: now + 90, pattern: 'XXXX' },
  });
  const path = '/api/agenda/' + appointment.id;
  const config = (body, role = 'reception') => request(path + '/reminder', { role, method: 'PUT', body });
  assert.equal((await config({ leadHours: 1 })).status, 400);
  assert.equal((await config({ leadHours: 1, consent: true }, 'clinico')).status, 403);
  assert.equal((await config({ leadHours: 1, consent: true })).data.state, 'pending');
  await store.reminders.deliver(sender, now + 29);
  assert.equal(sent.length, 0);
  await store.reminders.deliver(sender, now + 30);
  await store.reminders.deliver(sender, now + 34);
  assert.equal(sent.length, 1);
  await store.reminders.deliver(sender, now + 35);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].key, sent[0].key);
  assert.equal(sent[1].to, '+12025550123');
  // L'orario del promemoria è nel fuso dello studio (predefinito Europe/Rome), senza riferimento all'UTC.
  const local = new Intl.DateTimeFormat('it-IT', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Rome' })
    .format((now + 90) * 60_000);
  assert.ok(sent[1].text.includes(local), sent[1].text);
  assert.doesNotMatch(sent[1].text, /UTC/);
  assert.throws(() => createReminderSender({ endpoint: 'https://gateway.example.test/send', key: 'k', publicOrigin: origin,
    timeZone: 'Marte/Base' }), /fuso orario/);
  const token = new URL(sent[1].text.split(' ').at(-1)).hash.slice(1);
  assert.equal((await request('/confirm-appointment')).status, 200);
  const confirm = () => request('/confirm-appointment', { method: 'POST', body: { token } });
  assert.equal((await confirm()).status, 200);
  assert.equal((await confirm()).status, 200);
  assert.equal(store.confirmations.detail(appointment.id).events.length, 1);
  assert.equal(store.confirmations.detail(appointment.id).appointment.confirmationStatus, 'confirmed');
  const moved = await request(path, { role: 'reception', method: 'PATCH', body: {
    startMinute: now + 120, operatoryId: 'chair-a', version: appointment.version + 1,
  } });
  assert.equal(moved.status, 200);
  assert.equal((await confirm()).status, 404);
  assert.equal(store.reminders.status(appointment.id).state, 'off');
  assert.equal((await config({ leadHours: 2, consent: true, keepOnMove: true })).data.keepOnMove, true);
  await store.reminders.deliver(sender, now + 36);
  const intermediateToken = sent.at(-1).key;
  const reschedule = await request(path, { role: 'reception', method: 'PATCH', body: {
    startMinute: now + 150, operatoryId: 'chair-a', version: moved.data.appointment.version,
  } });
  assert.equal(reschedule.status, 200);
  assert.equal(store.reminders.status(appointment.id).state, 'pending');
  assert.equal((await request('/confirm-appointment', { method: 'POST', body: { token: intermediateToken } })).status, 404);
  await store.reminders.deliver(sender, now + 37);
  const newToken = sent.at(-1).key;
  assert.notEqual(newToken, intermediateToken);
  assert.equal((await request('/confirm-appointment', { method: 'POST', body: { token: newToken } })).status, 200);
  // Giorno dello studio, non UTC: in tarda serata sono diversi.
  const day = localDate(now + 150, 'Europe/Rome');
  const dashboard = await request('/api/agenda/confirmations?from=' + day + '&to=' + day + '&sms=confirmed', { role: 'reception' });
  assert.equal(dashboard.data.appointments[0].id, appointment.id);
});

test('enforces dated shifts and provider and chair blocks when booking or moving', async context => {
  const request = await setup(context);
  const config = '/api/tables/agenda';
  const agenda = '/api/agenda';
  const date = '2026-12-07';
  const day = Date.parse(date + 'T00:00:00Z') / 60_000;
  const admin = { role: 'admin' };
  const reception = { role: 'reception' };
  const post = (path, role, body) => request(path, { ...role, method: 'POST', body });
  const providerName = { name: 'Professionista Demo' };
  assert.equal((await post(config + '/providers', reception, providerName)).status, 403);
  const added = await post(config + '/providers', admin, providerName);
  assert.equal(added.status, 201);
  const { id: providerId } = added.data.provider;
  const patient = await post('/api/patients', reception, { firstName: 'Ada', lastName: 'Demo' });
  const body = { patientId: patient.data.patient.id, operatoryId: 'chair-a', startMinute: day + 540, pattern: 'XXXX', providerId };
  assert.equal((await post(agenda, reception, body)).data.error, 'L’appuntamento deve rientrare nel turno dell’operatore.');

  const addWindow = (kind, target, start, end) => post(config + '/windows', admin, {
    kind, ...target, startMinute: day + start, endMinute: day + end,
  });
  const shift = await addWindow('shift', { providerId }, 540, 550);
  assert.equal(shift.status, 201);
  assert.equal((await addWindow('shift', { providerId }, 550, 630)).status, 201);
  const first = await post(agenda, reception, body);
  assert.equal(first.status, 201);
  const { id, version } = first.data.appointment;
  assert.equal(first.data.appointment.providerId, providerId);
  assert.equal((await post(agenda, reception, { ...body, operatoryId: 'chair-b' })).data.error,
    'L’operatore è già occupato in questa fascia.');
  assert.equal((await addWindow('block', { providerId }, 550, 570)).status, 409);
  assert.equal((await addWindow('block', { providerId }, 560, 580)).status, 201);
  assert.equal((await addWindow('block', { operatoryId: 'chair-b' }, 580, 600)).status, 201);
  const move = (operatoryId, start) => request(agenda + '/' + id, {
    ...reception, method: 'PATCH', body: { operatoryId, startMinute: day + start, version },
  });
  assert.equal((await move('chair-b', 560)).data.error, 'L’operatore ha un blocco in questa fascia.');
  assert.equal((await move('chair-b', 580)).data.error, 'La poltrona ha un blocco in questa fascia.');
  assert.equal((await post(agenda, reception, { ...body, providerId: null, operatoryId: 'chair-b', startMinute: day + 580 })).status, 409);
  const deleteShift = () => request(config + '/windows/' + shift.data.window.id + '?version=' + shift.data.window.version, { ...admin, method: 'DELETE' });
  assert.equal((await deleteShift()).status, 409);
  assert.equal((await move('chair-b', 600)).status, 200);
  assert.equal((await deleteShift()).status, 200);

  const list = await request(agenda + '?date=' + date + '&include=confirmations,availability', reception);
  assert.equal(list.status, 200);
  assert.equal(list.data.appointments[0].providerId, providerId);
  assert.equal(list.data.appointments[0].startMinute, day + 600);
  assert.equal(list.data.providers[0].name, providerName.name);
  assert.equal(list.data.windows.length, 3);
  const next = await request(agenda + '?date=2026-12-08&include=availability', reception);
  assert.deepEqual(next.data.windows, []);
});

test('edits dated availability atomically and preserves bookings and newer edits', async context => {
  const request = await setup(context);
  const endpoint = '/api/tables/agenda/windows';
  const post = { role: 'admin', method: 'POST' };
  const { data: { provider } } = await request('/api/tables/agenda/providers', { ...post, body: { name: 'Operatore Demo' } });
  const day = Date.UTC(2026, 11, 7) / 60_000;
  const shift = { kind: 'shift', providerId: provider.id, startMinute: day + 540, endMinute: day + 660 };
  const { data: { window: savedShift } } = await request(endpoint, { ...post, body: shift });
  const reception = { role: 'reception', method: 'POST' };
  const { data: { patient } } = await request('/api/patients', { ...reception, body: { firstName: 'Ada', lastName: 'Demo' } });
  assert.equal((await request('/api/agenda', { ...reception, body: {
    patientId: patient.id, providerId: provider.id, operatoryId: 'chair-a', startMinute: day + 580, pattern: 'XXXX',
  } })).status, 201);

  const edit = (id, body, role = 'admin') => request(endpoint + '/' + id, { role, method: 'PATCH', body });
  const shrink = { ...shift, endMinute: day + 590, version: savedShift.version };
  assert.equal((await edit(savedShift.id, shrink, 'reception')).status, 403);
  assert.equal((await edit(savedShift.id, shrink)).status, 409);
  const valid = await edit(savedShift.id, { ...shift, startMinute: day + 570, version: savedShift.version });
  assert.equal(valid.status, 200);
  assert.equal(valid.data.window.version, savedShift.version + 1);
  assert.equal((await edit(savedShift.id, { ...shift, version: savedShift.version })).data.error,
    'La fascia è cambiata. Ricarica e riprova.');
  assert.equal((await request(endpoint + '/' + savedShift.id + '?version=' + savedShift.version, {
    role: 'admin', method: 'DELETE',
  })).status, 409);

  const block = { kind: 'block', operatoryId: 'chair-a', startMinute: day + 610, endMinute: day + 630, reason: ' Manutenzione ' };
  const created = await request(endpoint, { ...post, body: block });
  assert.equal(created.data.window.reason, 'Manutenzione');
  const { id, version } = created.data.window;
  const conflicting = await edit(id, { ...block, startMinute: day + 590, reason: 'Riunione', version });
  assert.equal(conflicting.data.error, 'La fascia contiene già un appuntamento.');
  assert.equal((await edit(id, { ...block, reason: 'x'.repeat(121), version })).status, 400);
  assert.equal((await edit(id, { ...block, reason: 'Riunione', version })).status, 200);
  const dayView = await request('/api/agenda?date=2026-12-07&include=availability', { role: 'reception' });
  assert.equal(dayView.data.windows.find(window => window.id === id).reason, 'Riunione');
  assert.equal(dayView.data.windows.find(window => window.id === savedShift.id).endMinute, day + 660);
});

test('updates patient registrations, prevents stale edits and revokes queued reminders when a contact changes', async context => {
  const store = createAgendaStore();
  const request = await setup(context, { store, reminderSender: async () => {} });
  const reception = { role: 'reception' };
  const post = { ...reception, method: 'POST' };
  const patch = { ...reception, method: 'PATCH' };
  const base = '/api/patients';
  const registration = { firstName: 'Élia', lastName: 'Demo', birthDate: '2000-02-29',
    phone: '+12025550123', email: 'elia@example.test', reference: 'F-001', preferredLanguage: 'pt-AO' };
  const created = await request(base + '?include=registration', { ...post, body: registration });
  assert.equal(created.status, 201);
  const patient = created.data.patient;
  assert.equal(patient.version, 1);
  const path = base + '/' + patient.id;
  const query = await request(base + '?q=F-001&include=registration', reception);
  assert.equal(query.data.patients[0].id, patient.id);
  assert.equal((await request(base + '?q=2025550123', reception)).data.patients[0].id, patient.id);
  assert.equal((await request(base + '?q=elia%40example.test', reception)).data.patients[0].id, patient.id);
  assert.equal((await request(base, { ...post, body: { ...registration, firstName: 'Ada', reference: 'f-001' } })).status, 409);
  assert.deepEqual((await request(base + '?q=Ada', reception)).data.patients, []);
  assert.equal((await request(path, { ...patch, role: 'clinico', body: { version: 1, city: 'Luanda' } })).status, 403);

  const startMinute = Math.floor(Date.now() / 60_000) + 60;
  const { data: { appointment } } = await request('/api/agenda', { ...post, body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute, pattern: 'XXXX',
  } });
  const reminder = '/api/agenda/' + appointment.id + '/reminder';
  assert.equal((await request(reminder, { ...reception, method: 'PUT', body: { leadHours: 1, consent: true } })).status, 200);
  const queued = [];
  await store.reminders.deliver(async item => queued.push(item));
  assert.equal(queued[0].language, 'pt-AO');
  const edited = await request(path, { ...patch, body: { version: 1, firstName: 'Elisa', city: 'Luanda', phone: '+12025550124' } });
  assert.equal(edited.status, 200);
  assert.equal(edited.data.patient.version, 2);
  assert.equal((await request(reminder, reception)).data.state, 'off');
  assert.equal((await request(path, { ...patch, body: { version: 1, city: 'Porto' } })).status, 409);
  const profile = await request(path + '?include=registration', reception);
  assert.equal(profile.data.appointments[0].patientName, 'Elisa Demo');
  assert.deepEqual(profile.data.changes[0].fields.sort(), ['city', 'firstName', 'phone']);
  const viewer = await request(path + '?include=registration', { role: 'clinico' });
  assert.equal(viewer.data.patient.city, 'Luanda');
  assert.equal(Object.hasOwn(viewer.data, 'changes'), false);
});

test('reviews duplicate patients and archives them with a reversible link to the primary record', async context => {
  const request = await setup(context);
  const reception = { role: 'reception' };
  const post = { ...reception, method: 'POST' };
  const patch = { ...reception, method: 'PATCH' };
  const path = '/api/patients';
  const body = { firstName: 'Élia', lastName: 'Demo', birthDate: '2000-02-29' };
  const first = await request(path, { ...post, body });
  const id = first.data.patient.id;
  const similar = { ...body, firstName: 'Elia' };
  const blocked = await request(path, { ...post, body: similar });
  assert.equal(blocked.status, 409);
  assert.deepEqual(blocked.data.duplicates.map(item => item.id), [id]);
  const second = await request(path, { ...post, body: { ...similar, duplicateIds: [id] } });
  const duplicate = second.data.patient.id;
  const link = () => request(path + '/' + duplicate + '/duplicates', { ...patch, body: { version: 1, primaryId: id } });
  const now = Math.floor(Date.now() / 60_000);
  const visit = { patientId: duplicate, operatoryId: 'chair-a', startMinute: now + 60, pattern: 'XXXX' };
  const appointment = await request('/api/agenda', { ...post, body: visit });
  assert.equal(appointment.status, 201);
  assert.equal((await link()).status, 409);
  await request('/api/agenda/' + appointment.data.appointment.id, { ...patch, body: { status: 'broken', version: 1 } });
  assert.equal((await link()).data.patient.duplicateOf, id);
  const archived = await request(path + '?status=archived&include=registration', reception);
  assert.deepEqual(archived.data.patients.map(item => item.id), [duplicate]);
  assert.equal((await request('/api/agenda', { ...post, body: visit })).status, 409);
  const info = await request(path + '/' + duplicate + '?include=registration', reception);
  assert.equal(info.data.primaryPatient.id, id);
  assert.equal(info.data.appointments[0].status, 'broken');
  assert.equal(info.data.changes[0].action, 'duplicate-linked');
  assert.equal((await request(path + '/' + id + '/registration-status', { ...patch, body: { archived: true, version: 1 } })).status, 409);
  const restored = await request(path + '/' + duplicate + '/registration-status', { ...patch, body: { archived: false, version: 2 } });
  assert.equal(restored.data.patient.archivedAt, null);
  assert.equal(restored.data.patient.duplicateOf, null);
  assert.equal((await request('/api/agenda', { ...post, body: visit })).status, 201);
});

test('manages family, guardian and external contacts without allowing cycles or cross-patient edits', async context => {
  const request = await setup(context);
  const reception = { role: 'reception' };
  const post = { ...reception, method: 'POST' };
  const patch = { ...reception, method: 'PATCH' };
  const path = '/api/patients';
  const add = async firstName => (await request(path, { ...post, body: { firstName, lastName: 'Demo' } })).data.patient.id;
  const [patient, guardian, other] = [await add('Ada'), await add('Leo'), await add('Lia')];
  const endpoint = id => path + '/' + id + '/relationships';
  const relate = (id, relatedId, kind) => request(endpoint(id), { ...post, body: { relatedId, kind } });
  assert.equal((await relate(patient, guardian, 'family')).status, 201);
  assert.equal((await relate(guardian, patient, 'family')).status, 409);
  assert.equal((await relate(patient, guardian, 'guardian')).status, 201);
  assert.equal((await relate(guardian, other, 'guardian')).status, 201);
  assert.equal((await relate(other, patient, 'guardian')).status, 409);
  assert.equal((await relate(patient, patient, 'family')).status, 400);
  const guardianProfile = await request(path + '/' + guardian + '?include=registration', reception);
  assert.ok(guardianProfile.data.relationships.some(item => item.patientId === patient && item.kind === 'guardian' && item.direction === 'incoming'));
  const added = await request(endpoint(patient), { ...post, body: {
    kind: 'emergency', name: 'Rita Demo', phone: '+12025550123', email: 'rita@example.test',
  } });
  const contact = added.data.relationship;
  assert.equal(contact.patientId, null);
  assert.equal((await request(endpoint(other) + '/' + contact.id, { ...patch, body: { ...contact } })).status, 404);
  const changed = await request(endpoint(patient) + '/' + contact.id, { ...patch, body: { ...contact, phone: '+12025550124' } });
  assert.equal(changed.data.relationship.version, 2);
  assert.equal((await request(endpoint(patient) + '/' + contact.id, { ...reception, method: 'DELETE', body: { version: 1 } })).status, 409);
  assert.equal((await request(endpoint(patient) + '/' + contact.id, { ...reception, method: 'DELETE', body: { version: 2 } })).status, 200);
});

test('requires a valid household representative and prevents concurrent or conflicting membership edits', async context => {
  const request = await setup(context);
  const reception = { role: 'reception' };
  const post = { ...reception, method: 'POST' };
  const patch = { ...reception, method: 'PATCH' };
  const path = '/api/patients';
  const add = async firstName => (await request(path, { ...post, body: { firstName, lastName: 'Demo' } })).data.patient.id;
  const [patient, relative, other] = [await add('Ada'), await add('Leo'), await add('Lia')];
  const endpoint = id => path + '/' + id + '/household';
  const create = await request(endpoint(patient), post);
  assert.equal(create.status, 201);
  assert.equal(create.data.household.contactId, patient);
  assert.equal((await request(endpoint(other), post)).status, 201);
  const update = (id, version, action, memberId, role = 'reception') =>
    request(endpoint(id), { ...patch, role, body: { version, action, memberId } });
  assert.equal((await update(patient, 1, 'add', relative, 'clinico')).status, 403);
  assert.equal((await update(patient, 1, 'add', other)).status, 409);
  assert.equal((await update(patient, 1, 'add', relative)).data.household.version, 2);
  assert.equal((await update(patient, 1, 'contact', relative)).status, 409);
  assert.equal((await update(relative, 2, 'remove', patient)).status, 409);
  const archive = () => request(path + '/' + patient + '/registration-status', { ...patch, body: { version: 1, archived: true } });
  assert.equal((await archive()).status, 409);
  assert.equal((await update(patient, 2, 'contact', relative)).data.household.contactId, relative);
  const profile = await request(path + '/' + relative + '?include=registration', { role: 'clinico' });
  assert.equal(profile.data.household.members.length, 2);
  assert.equal((await archive()).status, 200);
  assert.equal((await update(relative, 3, 'remove', patient)).data.household.members.length, 1);
  assert.equal((await update(relative, 4, 'remove', relative)).data.household, null);
});

test('requires every duplicate batch including candidates created between reviews', async context => {
  const store = createAgendaStore();
  const request = await setup(context, { store });
  const body = { firstName: 'Ada', lastName: 'Demo multiplo', birthDate: '2000-01-01' };
  for (let index = 0; index < 13; index++) store.patients.create(body);
  const create = duplicateIds => request('/api/patients', { role: 'reception', method: 'POST', body: { ...body, duplicateIds } });
  const first = await create([]);
  assert.equal(first.status, 409);
  assert.equal(first.data.duplicates.length, 12);
  const reviewed = first.data.duplicates.map(patient => patient.id);
  const inserted = store.patients.create(body);
  const second = await create(reviewed);
  assert.equal(second.status, 409);
  assert.equal(second.data.duplicates.length, 2);
  assert.ok(second.data.duplicates.some(patient => patient.id === inserted.id));
  assert.ok(second.data.duplicates.every(patient => !reviewed.includes(patient.id)));
  assert.equal((await create([...reviewed, ...second.data.duplicates.map(patient => patient.id)])).status, 201);
});

test('scopes document edits and visit links to the patient and detects stale edits', async context => {
  const store = createAgendaStore();
  const request = await setup(context, { store });
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Demo' });
  const other = store.patients.create({ firstName: 'Bea', lastName: 'Demo' });
  const slot = person => store.save({ patientId: person.id, patientName: person.firstName, operatoryId: 'chair-a',
    startMinute: Date.UTC(2027, 0, person.id === patient.id ? 4 : 5, 9) / 60_000, pattern: 'XX', status: 'scheduled' }).appointment;
  const visit = slot(patient);
  const unrelated = slot(other);
  const path = '/api/patients/' + patient.id + '/documents';
  const contentBase64 = Buffer.from('%PDF-1.3 demo').toString('base64');
  const upload = await request(path + '?include=edit', { role: 'clinico', method: 'POST',
    body: { name: 'originale.pdf', mimeType: 'application/pdf', category: 'document', contentBase64 } });
  const document = upload.data.documents[0];
  const edit = changes => request(path + '/' + document.id, { role: 'clinico', method: 'PATCH',
    body: { version: document.version, name: 'visita.pdf', ...changes } });
  assert.equal((await edit({ appointmentId: unrelated.id })).status, 400);
  const linked = await edit({ appointmentId: visit.id });
  assert.equal(linked.status, 200);
  assert.equal(linked.data.documents[0].name, 'visita.pdf');
  assert.equal(linked.data.documents[0].appointmentId, visit.id);
  assert.equal((await edit({ appointmentId: null })).status, 409);
  store.remove(visit.id, visit.version);
  assert.equal((await request(path + '?include=edit', { role: 'clinico' })).data.documents[0].appointmentId, null);
});

test('isolates clinical note template configuration by role and leaves patient notes untouched', async context => {
  const store = createAgendaStore();
  const request = await setup(context, { store });
  const patient = store.patients.create({ firstName: 'Lia', lastName: 'Demo' }).id;
  const path = '/api/clinical/note-templates';
  const body = { name: 'Modello demo', text: 'Controllo: [[Riscontro]]' };
  assert.equal((await request(path, { role: 'reception' })).status, 403);
  assert.equal((await request(path, { role: 'admin', method: 'POST', body })).status, 403);
  const created = await request(path, { role: 'clinico', method: 'POST', body });
  assert.equal(created.status, 201);
  const [template] = created.data.templates;
  assert.deepEqual(template.prompts, ['Riscontro']);
  const update = { ...body, active: false, version: 1 };
  assert.equal((await request(`${path}/${template.id}`, { role: 'clinico', method: 'PUT', body: update })).status, 200);
  assert.equal((await request(`${path}/${template.id}`, { role: 'clinico', method: 'PUT', body: update })).status, 409);
  const list = await request(path, { role: 'clinico' });
  assert.equal(list.data.templates[0].active, false);
  assert.deepEqual(store.clinical.get(patient).notes, []);
});

test('filters and paginates ordered audit events without duplication', async context => {
  const store = createAgendaStore();
  const request = await setup(context, { store });
  for (let index = 0; index < 52; index++) store.audit.add({ actor: 'demo', operation: 'test:filter', status: 200 });
  const path = '/api/audit?page=1&actor=demo&operation=test%3Afilter';
  assert.equal((await request(path, { role: 'reception' })).status, 403);
  const first = await request(path, { role: 'admin' });
  assert.equal(first.data.events.length, 50);
  const second = await request(path + '&before=' + first.data.next, { role: 'admin' });
  assert.equal(second.data.events.length, 2);
  assert.equal(second.data.next, null);
  assert.equal(new Set([...first.data.events, ...second.data.events].map(event => event.sequence)).size, 52);
});

test('allocates advances within one account and reports current unpaid debits in the correct period', async context => {
  const store = createAgendaStore();
  const request = await setup(context, { store });
  const first = store.patients.create({ firstName: 'Ada', lastName: 'Demo' }).id;
  const other = store.patients.create({ firstName: 'Bea', lastName: 'Demo' }).id;
  const movement = (id, kind, amountCents, date) => store.account.add(id, { kind, amountCents, date, label: 'Demo' });
  const paymentId = movement(first, 'payment', 8500, '2026-07-14').id;
  const debitId = movement(first, 'debit', 12000, '2026-07-15').id;
  const unrelated = movement(other, 'debit', 12000, '2026-07-16').id;
  const path = '/api/patients/' + first + '/account/allocations';
  const apply = body => request(path, { role: 'billing', method: 'PUT',
    body: { paymentId, debitId, amountCents: 5000, expectedCents: 0, ...body } });
  assert.equal((await apply({ debitId: unrelated })).status, 404);
  assert.equal((await apply({ amountCents: 8501 })).status, 409);
  const saved = await apply();
  assert.equal(saved.data.allocations[0].amountCents, 5000);
  assert.equal(saved.data.balanceCents, 3500);
  assert.equal((await apply()).data.allocations.length, 1);
  assert.equal((await apply({ amountCents: 6000 })).status, 409);
  const report = await request('/api/reports?from=2026-07-15&to=2026-07-15&include=outstanding', { role: 'billing' });
  assert.equal(report.data.totals.outstandingCents, '7000');
  assert.equal(report.data.totals.receivedCents, '0');
  assert.equal((await apply({ amountCents: 0, expectedCents: 5000 })).data.allocations.length, 0);
});

test('preserves authenticated clinical validation on the original patient note', async context => {
  const store = createAgendaStore();
  const request = await setup(context, { store });
  const first = store.patients.create({ firstName: 'Ada', lastName: 'Demo' }).id;
  const other = store.patients.create({ firstName: 'Bea', lastName: 'Demo' }).id;
  const note = store.clinical.addNote(first, { text: 'Nota sintetica' });
  const path = id => '/api/patients/' + id + '/clinical/notes/' + note.id + '/validation';
  const post = { role: 'clinico', method: 'POST', body: {} };
  assert.equal((await request(path(other), post)).status, 404);
  assert.equal((await request(path(first), { ...post, role: 'reception' })).status, 403);
  const signed = await request(path(first), post);
  assert.equal(signed.data.notes[0].validatedBy, 'Operatore demo');
  assert.ok(signed.data.notes[0].validatedAt);
  assert.deepEqual((await request(path(first), post)).data.notes[0], signed.data.notes[0]);
});

test('supports insurance revisions, rescheduling recalls and restoring an inactive catalog item', async context => {
  const store = createAgendaStore();
  const request = await setup(context, { store });
  const id = store.patients.create({ firstName: 'Ada', lastName: 'Demo' }).id;
  const base = '/api/patients/' + id;
  const coverage = store.insurance.add(id, { insurer: 'Demo', validFrom: '2026-01-01', coverageBps: 7000 });
  const edit = { role: 'billing', method: 'PATCH', body: {
    ...coverage, version: 1, coverageBps: 7500,
  } };
  const coveragePath = base + '/insurance/' + coverage.id + '?include=edit';
  assert.equal((await request(coveragePath, { ...edit, role: 'reception' })).status, 403);
  const changed = await request(coveragePath, edit);
  assert.equal(changed.data.coverages[0].coverageBps, 7500);
  assert.equal(changed.data.coverages[0].version, 2);
  assert.equal((await request(coveragePath, edit)).status, 409);

  const recall = store.recalls.addRecall(id, { title: 'Demo', dueDate: '2026-12-10' });
  const recallPath = base + '/recalls/' + recall.id;
  const postpone = { role: 'reception', method: 'PATCH', body: { dueDate: '2026-12-20', version: 1 } };
  assert.equal((await request(recallPath, postpone)).data.recalls[0].dueDate, '2026-12-20');
  assert.equal((await request(recallPath, postpone)).status, 409);

  store.account.createProcedure({ code: 'DEMO-RIPRISTINO', label: 'Demo', priceCents: 5000 });
  store.account.removeProcedure('DEMO-RIPRISTINO', 1);
  const catalog = '/api/tables/procedures/DEMO-RIPRISTINO?include=inactive';
  const restore = await request(catalog, { role: 'admin', method: 'PUT', body: { version: 2 } });
  const restored = restore.data.procedures.find(item => item.code === 'DEMO-RIPRISTINO');
  assert.equal(restored.active, true);
  assert.equal(restored.priceCents, 5000);
  assert.equal(restored.version, 3);
});

test('validates versioned exchange files locally and rejects repeated operational IDs', context => {
  const store = createAgendaStore();
  context.after(() => store.close());
  const id = store.patients.create({ firstName: 'Ada', lastName: 'Demo' }).id;
  store.save({ patientId: id, patientName: 'Ada Demo', operatoryId: 'chair-a', startMinute: 30_000_000,
    pattern: 'XX', status: 'scheduled' });
  const data = store.exchange.get(id);
  assert.deepEqual(readExchange(JSON.stringify(data)), { subjectId: id, appointments: 1, procedures: 0 });
  assert.throws(() => readExchange(JSON.stringify({ ...data, appointments: [...data.appointments, ...data.appointments] })), /duplicati/);
  assert.deepEqual(readExchange(JSON.stringify(store.exchange.get(id, { version: 2 }))),
    { subjectId: id, appointments: 1, procedures: 0 });
  assert.throws(() => readExchange(JSON.stringify({ ...data, version: 3 })), /Formato/);
});

test('protects the app and every API, isolates roles and audits direct denials and reads', async context => {
  const request = await setup(context);
  const api = '/api/patients';
  assert.equal((await request('/')).headers.get('location'), '/login');
  assert.equal((await request('/login')).status, 200);
  assert.equal((await request('/api/session')).status, 401);
  assert.equal((await request(api, { headers: { 'X-Roles': 'amministratore,clinico' } })).status, 401);
  assert.equal((await request(api, { role: 'reception', headers: { Host: 'wrong.example.test' } })).status, 403);
  const session = await request('/api/session', { role: 'reception' });
  assert.equal(session.data.mode, 'oidc');
  assert.ok(session.data.permissions.includes('agenda:write'));
  assert.ok(!session.data.permissions.includes('clinical:read'));

  const body = { firstName: 'Ada', lastName: 'Demo' };
  const created = await request(api, { role: 'reception', method: 'POST', body });
  assert.equal(created.status, 201);
  const path = api + '/' + created.data.patient.id;
  const appointment = {
    patientId: created.data.patient.id, operatoryId: 'chair-a', startMinute: Date.parse('2027-01-11T09:00:00Z') / 60000,
    pattern: 'XXXX',
  };
  assert.equal((await request('/api/agenda', { role: 'reception', method: 'POST', body: appointment })).status, 201);
  assert.equal((await request(path + '/clinical', { role: 'reception' })).status, 403);
  assert.equal((await request(path + '/clinical', { role: 'admin' })).status, 403);
  assert.equal((await request(path + '/clinical', { role: 'clinico' })).status, 200);
  assert.equal((await request('/api/agenda', { role: 'billing', method: 'POST', body: appointment })).status, 403);
  assert.equal((await request(path + '/exchange.json', { role: 'clinico' })).status, 403);
  // Il file completo contiene appuntamenti e prestazioni: il solo ruolo di esportazione non basta.
  assert.equal((await request(path + '/exchange.json', { role: 'export' })).status, 403);
  const fhir = await request(path + '/exchange.fhir.json', { role: 'export' });
  assert.equal(fhir.status, 200);
  assert.deepEqual(fhir.data.entry.map(item => item.resource.resourceType), ['Patient']);
  assert.deepEqual((await request(path, { role: 'billing' })).data.appointments, []);
  assert.equal((await request('/api/audit', { role: 'clinico' })).status, 403);
  assert.equal((await request('/api/new-feature', { role: 'admin' })).status, 403);
  const audit = (await request('/api/audit', { role: 'admin' })).data.events;
  assert.ok(audit.some(entry => entry.actor === 'reception-subject' && entry.operation === 'clinical:read' && entry.status === 403));
  assert.ok(audit.some(entry => entry.actor === 'clinico-subject' && entry.operation === 'clinical:read' && entry.status === 200));
  assert.ok(audit.some(entry => entry.actor === 'esportazione-subject' && entry.operation === 'exchange:read' && entry.status === 403));
  assert.doesNotMatch(JSON.stringify(audit), /Ada|Demo|X-Roles/);
});

test('a refused provider login is a translated page in the browser and JSON elsewhere', async context => {
  const request = await setup(context);
  const page = await request('/auth/callback', { headers: { Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'it' } });
  assert.equal(page.status, 400);
  assert.match(page.headers.get('content-type'), /^text\/html/);
  assert.match(page.text, /<h1>Accesso non riuscito<\/h1>/);
  assert.match(page.text, /role="alert">Callback non valido\.<\/p>/);
  assert.match(page.text, /href="\/auth\/login">Riprova<\/a>/);
  assert.match(page.text, /action="\/login"/);
  const portuguese = await request('/auth/callback', { headers: { Accept: 'text/html', 'Accept-Language': 'pt-AO' } });
  assert.match(portuguese.text, /<html lang="pt-AO">[\s\S]*Não foi possível iniciar sessão[\s\S]*Tentar novamente/);
  assert.doesNotMatch(portuguese.text, /Accesso non riuscito|avvisa/);
  assert.deepEqual((await request('/auth/callback')).data, { error: 'Callback non valido.' });
  // Le altre pagine e le API restano come prima.
  assert.equal((await request('/api/patients', { headers: { Accept: 'text/html' } })).data.error, 'Accedi per continuare.');
});

test('enforces exact same-origin writes and audits local login and logout outcomes', async context => {
  const request = await setup(context);
  const options = { role: 'reception', method: 'POST', body: { firstName: 'Ada', lastName: 'Demo' } };
  assert.equal((await request('/api/patients', { ...options, headers: { Origin: '' } })).status, 403);
  assert.equal((await request('/api/patients', { ...options, headers: { Origin: 'https://other.example.test' } })).status, 403);
  assert.equal((await request('/auth/logout', { role: 'reception', method: 'POST', headers: { Origin: '' } })).status, 403);
  assert.equal((await request('/auth/login')).headers.get('location'), 'https://identity.example.test/start');
  assert.equal((await request('/auth/callback')).status, 400);
  assert.equal((await request('/auth/callback?code=not-in-audit')).status, 303);
  assert.equal((await request('/auth/logout', { role: 'reception', method: 'POST' })).status, 303);
  const audit = (await request('/api/audit', { role: 'admin' })).data.events;
  assert.ok(audit.some(entry => entry.actor === 'reception-subject' && entry.operation === 'auth:login' && entry.status === 303));
  assert.ok(audit.some(entry => !entry.actor && entry.operation === 'auth:login' && entry.status === 400));
  assert.ok(audit.some(entry => entry.actor === 'reception-subject' && entry.operation === 'auth:logout' && entry.status === 303));
  assert.doesNotMatch(JSON.stringify(audit), /not-in-audit/);
});

test('restricts catalog management to administrators and keeps charge snapshots after edits and removal', async context => {
  const request = await setup(context);
  const path = '/api/tables/procedures';
  const admin = { role: 'admin' };
  const body = { code: 'demo-test', label: 'Prestazione di prova', priceCents: 3500 };
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, { role: 'billing' })).status, 403);
  assert.equal((await request(path, { role: 'billing', method: 'POST', body })).status, 403);

  const created = await request(path, { ...admin, method: 'POST', body });
  assert.equal(created.status, 201);
  const code = 'DEMO-TEST';
  assert.equal(created.data.procedures.find(item => item.code === code).version, 1);
  assert.equal((await request(path, { ...admin, method: 'POST', body })).status, 409);

  const patient = await request('/api/patients', {
    role: 'reception', method: 'POST', body: { firstName: 'Ada', lastName: 'Demo' },
  });
  const account = '/api/patients/' + patient.data.patient.id + '/account';
  const billing = { role: 'billing' };
  const debit = { procedureCode: code, kind: 'debit', date: '2024-01-15', amountCents: 3500 };
  assert.equal((await request(account, { ...billing, method: 'POST', body: debit })).status, 201);

  const entryPath = path + '/' + code;
  const update = { ...admin, method: 'PATCH', body: { version: 1, label: 'Nuova descrizione', priceCents: 4500 } };
  const updated = await request(entryPath, update);
  assert.equal(updated.status, 200);
  assert.equal(updated.data.procedures.find(item => item.code === code).version, 2);
  assert.equal((await request(entryPath, update)).status, 409);
  const catalog = await request(account + '?include=procedures', billing);
  assert.equal(catalog.data.procedures.find(item => item.code === code).priceCents, 4500);
  assert.equal((await request(account, { ...billing, method: 'POST', body: debit })).status, 409);

  const removed = await request(entryPath, { ...admin, method: 'DELETE', body: { version: 2 } });
  assert.equal(removed.status, 200);
  assert.ok(!removed.data.procedures.some(item => item.code === code));
  assert.equal((await request(path, { ...admin, method: 'POST', body })).status, 409);
  assert.equal((await request(account, { ...billing, method: 'POST', body: { ...debit, amountCents: 4500 } })).status, 400);
  const recorded = (await request(account, billing)).data.entries;
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].label, body.label);
  assert.equal(recorded[0].amountCents, body.priceCents);
  const audit = (await request('/api/audit', admin)).data.events;
  assert.ok(audit.some(entry => entry.actor === 'amministratore-subject' && entry.operation === 'tables:write'));
});

test('carries agreed procedures from the shared catalog to a completed visit and bills each line once', async context => {
  const request = await setup(context);
  const admin = { role: 'admin' };
  const clinician = { role: 'clinico' };
  const billing = { role: 'billing' };
  const catalog = '/api/tables/procedures';
  const custom = { code: 'DEMO-PONTE', label: 'Prestazione sintetica', priceCents: 4555 };
  assert.equal((await request(catalog, { ...admin, method: 'POST', body: custom })).status, 201);

  const patient = await request('/api/patients', {
    role: 'reception', method: 'POST', body: { firstName: 'Ada', lastName: 'Demo' },
  });
  const patientId = patient.data.patient.id;
  const profile = '/api/patients/' + patientId;
  for (const resource of ['clinical', 'treatment']) {
    const response = await request(profile + '/' + resource + '?include=catalog', clinician);
    assert.ok(response.data.catalog.some(item => item.code === custom.code && item.priceCents === 4555));
  }
  const proposal = await request(profile + '/treatment', { ...clinician, method: 'POST', body: {
    title: 'Piano sintetico',
    lines: [
      { code: custom.code, tooth: '11', quantity: 2, priority: 'normal' },
      { code: 'DEMO-IGIENE', quantity: 1, priority: 'normal' },
    ],
  } });
  assert.equal(proposal.status, 201);
  const { plan } = proposal.data;
  assert.equal(plan.lines[0].unitCents, 4555);

  const day = '2024-01-15';
  const appointment = await request('/api/agenda', { role: 'reception', method: 'POST', body: {
    patientId, operatoryId: 'chair-a', startMinute: Date.parse(day + 'T09:00:00Z') / 60000, pattern: 'XXXX',
  } });
  assert.equal(appointment.status, 201);
  const visit = '/api/agenda/' + appointment.data.appointment.id;
  const assignment = { method: 'POST', body: { version: 1, planId: plan.id } };
  assert.equal((await request(visit + '/treatment', { role: 'reception', ...assignment })).status, 403);
  assert.equal((await request(visit + '/treatment', { ...clinician, ...assignment })).status, 409);

  assert.equal((await request(profile + '/treatment', { ...clinician, method: 'PATCH',
    body: { planId: plan.id, version: plan.version },
  })).status, 200);
  assert.equal((await request(catalog + '/' + custom.code, { ...admin, method: 'PATCH',
    body: { label: 'Prezzo modificato', priceCents: 9000, version: 1 },
  })).status, 200);
  const assigned = await request(visit + '/treatment', { ...clinician, ...assignment });
  assert.equal(assigned.status, 200);
  assert.equal(assigned.data.plans[0].lines[0].unitCents, 4555);

  const completion = { ...clinician, method: 'POST', body: { version: assigned.data.version, positions: [0] } };
  assert.equal((await request(visit + '/treatment/complete', completion)).data.status, 'completed');
  assert.equal((await request(visit + '/treatment/complete', completion)).status, 409);
  const chart = (await request(profile + '/clinical', clinician)).data;
  assert.equal(chart.procedures.length, 1);
  assert.equal(chart.procedures[0].label, custom.label);
  assert.equal(chart.procedures[0].quantity, 2);

  const next = await request('/api/agenda', { role: 'reception', method: 'POST', body: {
    patientId, operatoryId: 'chair-b', startMinute: Date.parse(day + 'T10:00:00Z') / 60000, pattern: 'XXXX',
  } });
  const nextVisit = '/api/agenda/' + next.data.appointment.id + '/treatment';
  assert.deepEqual((await request(nextVisit, clinician)).data.plans[0].lines.map(line => line.position), [1]);

  const account = profile + '/account';
  const { entries, pendingCharges } = (await request(account + '?include=procedures', billing)).data;
  assert.equal(entries.length, 0);
  assert.equal(pendingCharges.length, 1);
  const charge = { ...billing, method: 'POST', body: { id: pendingCharges[0].id } };
  assert.equal((await request(account + '/charge-completed', { ...charge, role: 'clinico' })).status, 403);
  const results = await Promise.all([request(account + '/charge-completed', charge), request(account + '/charge-completed', charge)]);
  assert.ok(results.every(result => result.status === 200 && result.data.balanceCents === 9110));
  const final = (await request(account + '?include=procedures', billing)).data;
  assert.deepEqual(final.pendingCharges, []);
  assert.equal(final.entries.length, 1);
  assert.equal(final.entries[0].label, custom.label);
  assert.equal(final.entries[0].amountCents, 9110);
});

test('lets a clinician book from a plan and move visits, without cancelling, deleting or online requests', async context => {
  const request = await setup(context);
  const patient = (await request('/api/patients', { role: 'reception', method: 'POST', body: { firstName: 'Ada', lastName: 'Demo' } })).data.patient;
  const role = 'clinico';
  const treatment = '/api/patients/' + patient.id + '/treatment';
  const { plan } = (await request(treatment, { role, method: 'POST', body: {
    title: 'Piano del clinico', lines: [{ code: 'DEMO-VISITA', quantity: 1, priority: 'normal' }],
  } })).data;
  await request(treatment, { role, method: 'PATCH', body: { planId: plan.id, version: plan.version } });
  const startMinute = Date.parse('2024-01-15T09:00:00Z') / 60_000;
  const booked = await request('/api/agenda', { role, method: 'POST',
    body: { patientId: patient.id, planId: plan.id, startMinute, operatoryId: 'chair-a', pattern: 'XXXX' } });
  assert.equal(booked.status, 201);
  const path = '/api/agenda/' + booked.data.appointment.id;
  assert.equal((await request(path + '/treatment', { role })).data.planId, plan.id);
  const moved = await request(path, { role, method: 'PATCH',
    body: { version: booked.data.appointment.version, startMinute: startMinute + 60, operatoryId: 'chair-b' } });
  assert.equal(moved.status, 200);
  const { version } = moved.data.appointment;
  assert.equal((await request(path, { role, method: 'PATCH', body: { status: 'broken', version } })).status, 403);
  assert.equal((await request(path, { role, method: 'DELETE', body: { version } })).status, 403);
  assert.equal((await request('/api/agenda/online-requests/' + booked.data.appointment.id, { role, method: 'PATCH', body: {} })).status, 403);
});

test('books from an eligible plan atomically and releases it after cancellation', async context => {
  const request = await setup(context);
  const role = 'planner';
  const addPatient = firstName => request('/api/patients', {
    role, method: 'POST', body: { firstName, lastName: 'Demo' },
  });
  const patient = (await addPatient('Ada')).data.patient;
  const other = (await addPatient('Eva')).data.patient;
  const treatment = '/api/patients/' + patient.id + '/treatment';
  const { plan } = (await request(treatment, { role, method: 'POST', body: {
    title: 'Piano prenotabile', lines: [{ code: 'DEMO-VISITA', quantity: 1, priority: 'normal' }],
  } })).data;

  const date = '2024-01-15';
  const startMinute = Date.parse(date + 'T09:00:00Z') / 60_000;
  const booking = { patientId: patient.id, planId: plan.id, startMinute, operatoryId: 'chair-a', pattern: 'XXXX' };
  const submit = (body, as = role) => request('/api/agenda', { role: as, method: 'POST', body });
  const listBookings = async () => (await request('/api/agenda?date=' + date, { role })).data.appointments;
  assert.equal((await submit(booking)).status, 409);
  assert.deepEqual(await listBookings(), []);

  const accepted = await request(treatment + '?include=booking', { role, method: 'PATCH',
    body: { planId: plan.id, version: plan.version },
  });
  assert.deepEqual(accepted.data.bookablePlanIds, [plan.id]);
  assert.equal((await submit({ ...booking, patientId: other.id })).status, 409);
  assert.equal((await submit(booking, 'reception')).status, 403);
  assert.equal((await submit(booking, 'billing')).status, 403);
  assert.deepEqual(await listBookings(), []);

  // La poltrona A è occupata da un altro paziente: lo stesso paziente non può avere visite sovrapposte.
  const { planId, ...ordinary } = booking;
  assert.equal((await submit({ ...ordinary, patientId: other.id })).status, 201);
  assert.equal((await submit(booking)).status, 409);
  assert.deepEqual((await request(treatment + '?include=catalog', { role })).data.bookablePlanIds, [plan.id]);

  const options = ['chair-b', 'chair-c'].map(operatoryId => submit({ ...booking, operatoryId }));
  const results = await Promise.all(options);
  assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
  const booked = results.find(result => result.status === 201).data.appointment;
  assert.equal((await listBookings()).length, 2);
  const path = '/api/agenda/' + booked.id;
  assert.equal((await request(path + '/treatment', { role })).data.planId, plan.id);
  assert.deepEqual((await request(treatment + '?include=catalog', { role })).data.bookablePlanIds, []);
  assert.equal((await request(path, { role, method: 'PATCH',
    body: { status: 'broken', version: booked.version },
  })).status, 200);
  assert.deepEqual((await request(treatment + '?include=catalog', { role })).data.bookablePlanIds, [plan.id]);
});

test('filters appointment confirmations and records manual outcomes and time changes', async context => {
  const request = await setup(context);
  const reception = { role: 'reception' };
  const clinician = { role: 'clinico' };
  const patient = await request('/api/patients', {
    ...reception, method: 'POST', body: { firstName: 'Ana', lastName: 'Demo' },
  });
  const day = '2024-01-15';
  const startMinute = Date.parse(day + 'T09:00:00Z') / 60_000;
  const created = await request('/api/agenda', { ...reception, method: 'POST', body: {
    patientId: patient.data.patient.id, operatoryId: 'chair-a', startMinute, pattern: 'XXXX',
  } });
  const { id } = created.data.appointment;
  const path = '/api/agenda/' + id;
  const confirmation = path + '/confirmation';
  const list = '/api/agenda/confirmations?from=' + day + '&to=' + day;
  const update = (version, status, actor = reception) => request(confirmation, {
    ...actor, method: 'PATCH', body: { version, status },
  });

  assert.equal((await request(list + '&status=pending&operatoryId=chair-a', reception)).data.appointments[0].id, id);
  assert.deepEqual((await request(list + '&operatoryId=chair-b', reception)).data.appointments, []);
  assert.equal((await request(list + '&status=bad', reception)).status, 400);
  assert.equal((await update(1, 'confirmed', { role: 'billing' })).status, 403);
  const noAnswer = await update(1, 'no-answer');
  assert.equal(noAnswer.data.appointment.version, 2);
  assert.equal((await update(1, 'no-answer')).status, 409);
  const repeated = await update(2, 'no-answer');
  assert.equal(repeated.data.events.length, 2);
  const confirmed = await update(3, 'confirmed');
  assert.equal(confirmed.data.events[0].actor, 'reception-subject');
  assert.ok(Number.isFinite(Date.parse(confirmed.data.events[0].occurredAt)));
  const grid = await request('/api/agenda?date=' + day + '&include=confirmations', clinician);
  assert.equal(grid.data.appointments[0].confirmationStatus, 'confirmed');

  const move = (version, minute) => request(path, { ...reception, method: 'PATCH',
    body: { version, startMinute: minute, operatoryId: 'chair-b' },
  });
  assert.equal((await move(4, startMinute)).status, 200);
  assert.equal((await request(confirmation, reception)).data.appointment.confirmationStatus, 'confirmed');
  const moved = await move(5, startMinute + 60);
  assert.equal(moved.status, 200);
  const reset = (await request(confirmation, reception)).data;
  assert.equal(moved.data.appointment.version, reset.appointment.version);
  assert.equal(reset.appointment.confirmationStatus, 'pending');
  assert.equal(reset.events[0].source, 'rescheduled');
  assert.equal(reset.events[0].actor, 'reception-subject');
  assert.equal(reset.events[1].status, 'confirmed');
  assert.deepEqual((await request(list + '&status=confirmed', reception)).data.appointments, []);
  assert.equal((await request(list + '&status=pending&operatoryId=chair-b', reception)).data.appointments.length, 1);
  // La versione restituita dopo lo spostamento di una visita confermata vale per la modifica successiva.
  assert.equal((await move(moved.data.appointment.version, startMinute + 120)).status, 200);
});

test('chains audit hashes, detects tampering, filters by outcome, summarizes and exports CSV', async context => {
  const store = createAgendaStore();
  const request = await setup(context, { store });
  store.audit.add({ actor: 'demo', operation: 'test:ok', status: 200 });
  store.audit.add({ actor: 'intruso', operation: 'test:denied', status: 403 });
  store.audit.add({ actor: '=cmd', operation: 'test:error', status: 500 });
  const verified = await request('/api/audit/verify', { role: 'admin' });
  assert.equal(verified.data.ok, true);
  assert.ok(verified.data.checked >= 3);
  assert.equal((await request('/api/audit/verify', { role: 'reception' })).status, 403);

  const denied = await request('/api/audit?outcome=denied&operation=test%3Adenied', { role: 'admin' });
  assert.deepEqual(denied.data.events.map(event => event.actor), ['intruso']);
  assert.equal((await request('/api/audit?outcome=boh', { role: 'admin' })).status, 400);

  const summary = await request('/api/audit/summary', { role: 'admin' });
  assert.ok(summary.data.deniedActors.some(entry => entry.actor === 'intruso' && entry.denied === 1));
  assert.ok(summary.data.operations.some(entry => entry.operation === 'test:error' && entry.errors === 1));

  const csv = await request('/api/audit.csv?operation=test%3Aerror', { role: 'admin' });
  assert.equal(csv.status, 200);
  assert.match(csv.text, /^sequence,occurredAt,actor,operation,targetId,status,changes,category,categoryLabel\r\n\d+,[^,]+,'=cmd,test:error,,500,,other,Altre operazioni\r\n$/);

});

test('scopes audit events, CSV and period summaries to an existing patient or appointment reference', async context => {
  const store = createAgendaStore();
  const request = await setup(context, { store });
  const patient = store.patients.create({ firstName: 'Lia', lastName: 'Demo' }).id;
  const other = store.patients.create({ firstName: 'Mia', lastName: 'Demo' }).id;
  const appointment = '1fad1234-0000-0000-0000-000000000001';
  assert.equal((await request(`/api/patients/${patient}/clinical`, { role: 'clinico' })).status, 200);
  assert.equal((await request(`/api/patients/${patient}/clinical`, { role: 'reception' })).status, 403);
  assert.equal((await request(`/api/patients/${other}/clinical`, { role: 'reception' })).status, 403);
  store.audit.add({ actor: 'demo', operation: 'agenda:write', targetId: appointment, status: 201 });
  const admin = { role: 'admin' };
  const query = '?targetId=' + patient.toUpperCase();
  assert.equal((await request('/api/audit' + query, { role: 'reception' })).status, 403);
  assert.equal((await request('/api/audit?targetId=' + patient.slice(0, 8), admin)).status, 400);
  const { events, next } = (await request('/api/audit' + query, admin)).data;
  assert.equal(next, null);
  assert.deepEqual(events.map(event => [event.targetId, event.status]), [[patient, 403], [patient, 200]]);
  assert.deepEqual((await request('/api/audit?targetId=' + appointment, admin)).data.events.map(event => event.status), [201]);
  const { operations, deniedActors } = (await request('/api/audit/summary' + query, admin)).data;
  assert.deepEqual(operations, [{ operation: 'clinical:read', total: 2, denied: 1, errors: 0, category: 'clinical-view' }]);
  assert.deepEqual(deniedActors.map(({ actor, denied }) => [actor, denied]), [['reception-subject', 1]]);
  const csv = await request('/api/audit.csv' + query + '&outcome=denied', admin);
  assert.equal(csv.status, 200);
  assert.equal(csv.text.split('\r\n').length, 3);
  assert.ok(csv.text.includes(`,clinical:read,${patient},403,,clinical-view,Consultazione cartella clinica\r\n`));
  assert.ok(!csv.text.includes(other));
  assert.equal((await request('/api/audit/verify', admin)).data.ok, true);
});

test('detects edited or deleted audit events in the hash chain', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { attachAuditStore } = await import('./audit.mjs');
  const db = new DatabaseSync(':memory:');
  const audit = attachAuditStore(db);
  for (const status of [200, 403, 200]) audit.add({ actor: 'demo', operation: 'test:chain', status });
  assert.deepEqual(audit.verify(), { ok: true, checked: 3, brokenAt: null });
  db.exec("UPDATE access_audit SET status = 200 WHERE sequence = 2");
  assert.deepEqual(audit.verify(), { ok: false, checked: 1, brokenAt: 2 });
  db.exec("UPDATE access_audit SET status = 403 WHERE sequence = 2");
  db.exec('DELETE FROM access_audit WHERE sequence = 2');
  assert.equal(audit.verify().brokenAt, 3);
  db.close();
});

test('previews and applies a rounded percentage change to the price list and exports it as CSV', async context => {
  const store = createAgendaStore();
  const request = await setup(context, { store });
  const before = store.account.listProcedures({ includeVersion: true });
  const body = { percentBps: 1000, roundCents: 100 };
  assert.equal((await request('/api/tables/price-tools/preview', { role: 'reception', method: 'POST', body })).status, 403);
  const preview = await request('/api/tables/price-tools/preview', { role: 'admin', method: 'POST', body });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.items.length, before.length);
  for (const item of preview.data.items) {
    assert.equal(item.newCents % 100, 0);
    assert.ok(Math.abs(item.newCents - item.oldCents * 1.1) <= 50);
  }
  assert.deepEqual(store.account.listProcedures(), before.map(({ version, ...item }) => item), 'preview writes nothing');
  const stale = await request('/api/tables/price-tools/apply', { role: 'admin', method: 'POST', body: { ...body, versions: [] } });
  assert.equal(stale.status, 409);
  const versions = preview.data.items.map(({ code, version }) => ({ code, version }));
  const applied = await request('/api/tables/price-tools/apply', { role: 'admin', method: 'POST', body: { ...body, versions } });
  assert.equal(applied.status, 200);
  assert.deepEqual(store.account.listProcedures().map(item => item.priceCents), preview.data.items.map(item => item.newCents));
  assert.equal((await request('/api/tables/price-tools/preview', { role: 'admin', method: 'POST', body: { percentBps: 0 } })).status, 400);
  const csv = await request('/api/tables/procedures.csv', { role: 'admin' });
  assert.equal(csv.status, 200);
  assert.match(csv.text, /^﻿Codice;Descrizione;Prezzo \(EUR\);Attiva\r\nDEMO-/);
});

test('manages recall rules from Tables for administrators only', async context => {
  const store = createAgendaStore();
  const request = await setup(context, { store });
  const body = { code: 'DEMO-IGIENE', title: 'Igiene', intervalMonths: 6 };
  assert.equal((await request('/api/tables/recall-rules', { role: 'reception', method: 'PUT', body })).status, 403);
  const saved = await request('/api/tables/recall-rules', { role: 'admin', method: 'PUT', body });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.rules, [{ ...body, version: 1 }]);
  assert.equal((await request('/api/tables/recall-rules', { role: 'admin', method: 'PUT', body: { ...body, version: 5 } })).status, 409);
  const removed = await request('/api/tables/recall-rules/DEMO-IGIENE', { role: 'admin', method: 'DELETE', body: { version: 1 } });
  assert.deepEqual(removed.data.rules, []);
});

test('flags actors opening many records in one hour, off-hours activity and repeated denials', async () => {
  const { attachAuditStore } = await import('./audit.mjs');
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const audit = attachAuditStore(db);
  for (let index = 0; index < 20; index++) audit.add({ actor: 'curioso', operation: 'patients:read', targetId: 'p' + index, status: 200 });
  for (let index = 0; index < 5; index++) audit.add({ actor: 'intruso', operation: 'audit:read', status: 403 });
  audit.add({ actor: 'notturno', operation: 'patients:read', targetId: 'p1', status: 200 });
  db.prepare("UPDATE access_audit SET occurred_at = '2026-12-01T23:30:00.000Z' WHERE actor = 'notturno'").run();
  const kinds = audit.alerts().map(alert => alert.kind + ':' + alert.actor);
  assert.ok(kinds.includes('many-targets:curioso'));
  assert.ok(kinds.includes('denied:intruso'));
  assert.ok(kinds.includes('off-hours:notturno'));
  assert.equal(audit.alerts({ from: '2026-12-02T00:00:00.000Z', to: '2026-12-02T01:00:00.000Z' }).length, 0);
  db.close();
});

test('refuses FatturaPA with the fictitious studio data when the server is authenticated', async context => {
  const request = await setup(context);
  const { data: { patient } } = await request('/api/patients', { role: 'reception', method: 'POST',
    body: { firstName: 'Ana', lastName: 'Demo' } });
  const account = '/api/patients/' + patient.id + '/account';
  const charge = await request(account, { role: 'billing', method: 'POST',
    body: { kind: 'debit', amountCents: 9000, date: '2026-03-01', label: 'Corona' } });
  assert.equal(charge.status, 201);
  const issued = await request(account + '/invoices', { role: 'billing', method: 'POST',
    body: { entryIds: [charge.data.entries[0].id], date: '2026-03-02', holderTaxCode: 'DMOANA90A01F205X' } });
  assert.equal(issued.status, 201);
  const xml = await request(account + '/invoices/' + issued.data.invoices[0].id + '/fatturapa.xml', { role: 'billing' });
  assert.equal(xml.status, 409);
  assert.match(xml.data.error, /Configura i dati dello studio/);
});

test('configures chairs, appointment types, studio zone and accounting lock date from the tables', async context => {
  const request = await setup(context);
  const admin = { role: 'admin', method: 'PUT' };
  assert.equal((await request('/api/tables/operatories', { role: 'reception' })).status, 403);
  assert.equal((await request('/api/tables/studio', { role: 'reception', method: 'PUT', body: {} })).status, 403);
  const created = await request('/api/tables/operatories', { ...admin, body: { name: 'Chirurgia', position: 4 } });
  assert.equal(created.status, 200);
  const chair = created.data.operatories.find(item => item.name === 'Chirurgia');
  assert.equal(chair.active, true);
  const types = await request('/api/tables/appointment-types', { ...admin, body: { name: 'Igiene', minutes: 45, color: '#3a7bd5' } });
  const [type] = types.data.appointmentTypes;
  assert.equal((await request('/api/tables/appointment-types', { ...admin, body: { name: 'igiene', minutes: 30, color: '#000000' } })).status, 409);

  const { data: { settings } } = await request('/api/tables/studio', { role: 'admin' });
  assert.equal(settings.timeZone, 'Europe/Rome');
  assert.equal((await request('/api/tables/studio', { ...admin, body: { timeZone: 'Mars/Base', version: settings.version } })).status, 400);
  const date = addDays(studioToday('Europe/Rome'), 21);
  const startMinute = zonedMinute(date, 9 * 60, 'Europe/Rome');
  const post = { role: 'reception', method: 'POST' };
  const { data: { patient } } = await request('/api/patients', { ...post, body: { firstName: 'Lia', lastName: 'Demo' } });
  const visit = { patientId: patient.id, operatoryId: chair.id, startMinute, pattern: 'X'.repeat(9), typeId: type.id };
  const booked = await request('/api/agenda', { ...post, body: visit });
  assert.equal(booked.status, 201);
  assert.equal(booked.data.appointment.typeId, type.id);
  assert.equal((await request('/api/agenda', { ...post, body: { ...visit, startMinute: startMinute + 60, typeId: 'missing' } })).status, 400);
  const day = await request('/api/agenda?date=' + date, { role: 'reception' });
  assert.equal(day.data.timeZone, 'Europe/Rome');
  assert.ok(day.data.operatories.some(item => item.id === chair.id && item.name === 'Chirurgia'));
  assert.deepEqual(day.data.appointmentTypes.map(item => item.id), [type.id]);
  assert.deepEqual(day.data.appointments.map(item => item.id), [booked.data.appointment.id]);
  const deactivate = { id: chair.id, name: 'Chirurgia', position: 4, active: false, version: chair.version };
  assert.equal((await request('/api/tables/operatories', { ...admin, body: deactivate })).status, 409);
  assert.equal((await request('/api/session', { role: 'reception' })).data.studio.timeZone, 'Europe/Rome');

  // Con il fuso UTC lo stesso giorno locale inizia un'ora dopo: la visita delle 09:00 di Roma diventa le 08:00.
  const utc = await request('/api/tables/studio', { ...admin, body: { timeZone: 'UTC', version: settings.version } });
  assert.equal(utc.data.settings.timeZone, 'UTC');
  assert.equal((await request('/api/agenda?date=' + date, { role: 'reception' })).data.timeZone, 'UTC');

  const lockDate = addDays(studioToday('UTC'), -1);
  const locked = await request('/api/tables/studio', { ...admin, body: { timeZone: 'UTC', lockDate, version: utc.data.settings.version } });
  assert.equal(locked.data.settings.lockDate, lockDate);
  assert.equal((await request('/api/tables/studio', { ...admin, body: { timeZone: 'UTC', lockDate: studioToday('UTC'), version: locked.data.settings.version } })).status, 400);
  const account = '/api/patients/' + patient.id + '/account';
  const refused = await request(account, { role: 'billing', method: 'POST', body: { kind: 'debit', amountCents: 5000, date: lockDate, label: 'Visita' } });
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /periodo contabile è chiuso/);
  const accepted = await request(account, { role: 'billing', method: 'POST', body: { kind: 'debit', amountCents: 5000, date: studioToday('UTC'), label: 'Visita' } });
  assert.equal(accepted.status, 201);
});

test('keeps studio local days for windows and copied weeks, inactive types and chairs, and the lock on invoices and allocations', async context => {
  const store = createAgendaStore();
  const request = await setup(context, { store });
  const admin = { role: 'admin', method: 'POST' };
  const zone = 'Europe/Rome';
  const { data: { provider } } = await request('/api/tables/agenda/providers', { ...admin, body: { name: 'Turni Roma' } });
  // Blocco di giornata intera a Roma: inizia il giorno UTC precedente e finisce alla mezzanotte locale.
  const day = '2027-03-23';
  const fullDay = { kind: 'block', operatoryId: 'chair-a', startMinute: zonedMinute(day, 0, zone), endMinute: zonedMinute(addDays(day, 1), 0, zone) };
  assert.equal((await request('/api/tables/agenda/windows', { ...admin, body: fullDay })).status, 201);
  const overnight = { ...fullDay, endMinute: zonedMinute(addDays(day, 1), 60, zone) };
  assert.equal((await request('/api/tables/agenda/windows', { ...admin, body: overnight })).status, 400);
  // Copia della settimana prima del cambio d'ora del 28 marzo 2027: il turno resta alle 09:00 locali.
  const shift = { kind: 'shift', providerId: provider.id, startMinute: zonedMinute('2027-03-22', 540, zone), endMinute: zonedMinute('2027-03-22', 780, zone) };
  assert.equal((await request('/api/tables/agenda/windows', { ...admin, body: shift })).status, 201);
  assert.equal((await request('/api/tables/agenda/repeat', { ...admin, body: { date: '2027-03-22', count: 1 } })).data.created, 1);
  const copied = await request('/api/agenda?date=2027-03-29&include=availability', { role: 'reception' });
  const [moved] = copied.data.windows.filter(window => window.kind === 'shift');
  assert.equal(localMinuteOfDay(moved.startMinute, zone), 540);
  assert.equal(localMinuteOfDay(moved.endMinute, zone), 780);

  // Un tipo disattivato resta nell'agenda per gli appuntamenti che lo usano.
  const types = await request('/api/tables/appointment-types', { role: 'admin', method: 'PUT', body: { name: 'Igiene', minutes: 30, color: '#3a7bd5' } });
  const [type] = types.data.appointmentTypes;
  const post = { role: 'reception', method: 'POST' };
  const { data: { patient } } = await request('/api/patients', { ...post, body: { firstName: 'Ivo', lastName: 'Demo' } });
  const visitDay = addDays(studioToday(zone), 30);
  const created = await request('/api/tables/operatories', { role: 'admin', method: 'PUT', body: { name: 'Esterna', position: 9 } });
  const chair = created.data.operatories.find(item => item.name === 'Esterna');
  const booked = await request('/api/agenda', { ...post, body: {
    patientId: patient.id, operatoryId: chair.id, startMinute: zonedMinute(visitDay, 600, zone), pattern: 'XXXXXX', typeId: type.id } });
  assert.equal(booked.status, 201);
  await request('/api/tables/appointment-types', { role: 'admin', method: 'PUT', body: { ...type, active: false } });
  const agenda = await request('/api/agenda?date=' + visitDay, { role: 'reception' });
  assert.equal(agenda.data.appointmentTypes.find(item => item.id === type.id).active, false);
  // Una poltrona disattivata con appuntamenti (qui spostati nel passato) resta visibile nel giorno della visita.
  const pastDay = addDays(studioToday(zone), -3);
  const past = await request('/api/agenda', { ...post, body: {
    patientId: patient.id, operatoryId: 'chair-b', startMinute: zonedMinute(pastDay, 600, zone), pattern: 'XXXX' } });
  assert.equal(past.status, 201);
  await request('/api/agenda/' + booked.data.appointment.id, { role: 'reception', method: 'PATCH',
    body: { operatoryId: 'chair-a', startMinute: booked.data.appointment.startMinute, version: booked.data.appointment.version } });
  const operatories = (await request('/api/tables/operatories', { role: 'admin' })).data.operatories;
  const chairB = operatories.find(item => item.id === 'chair-b');
  assert.equal((await request('/api/tables/operatories', { role: 'admin', method: 'PUT',
    body: { id: 'chair-b', name: '', position: chairB.position, active: false, version: chairB.version } })).status, 200);
  const history = await request('/api/agenda?date=' + pastDay, { role: 'reception' });
  assert.deepEqual(history.data.operatories.filter(item => item.inactive).map(item => item.id), ['chair-b']);

  // Data di blocco: niente fatture né modifiche alle imputazioni dei pagamenti nel periodo chiuso.
  const account = '/api/patients/' + patient.id + '/account';
  const billing = { role: 'billing', method: 'POST' };
  const debit = await request(account, { ...billing, body: { kind: 'debit', amountCents: 9000, date: '2026-03-01', label: 'Visita' } });
  const payment = await request(account, { ...billing, body: { kind: 'payment', amountCents: 5000, date: '2026-03-02', label: 'Contanti' } });
  const debitId = debit.data.entries.find(entry => entry.kind === 'debit').id;
  const paymentId = payment.data.entries.find(entry => entry.kind === 'payment').id;
  const settings = (await request('/api/tables/studio', { role: 'admin' })).data.settings;
  assert.equal((await request('/api/tables/studio', { role: 'admin', method: 'PUT',
    body: { timeZone: zone, lockDate: '2026-03-31', version: settings.version } })).status, 200);
  const invoice = await request(account + '/invoices', { ...billing, body: { entryIds: [debitId], date: '2026-03-15', holderTaxCode: 'DMOIVO90A01F205X' } });
  assert.equal(invoice.status, 409);
  const allocation = await request(account + '/allocations', { role: 'billing', method: 'PUT',
    body: { paymentId, debitId, amountCents: 5000, expectedCents: 0 } });
  assert.equal(allocation.status, 409);
  assert.match(allocation.data.error, /periodo contabile chiuso fino al 2026-03-31/);
  const later = await request(account, { ...billing, body: { kind: 'payment', amountCents: 1000, date: studioToday(zone), label: 'Carta' } });
  const laterId = later.data.entries.find(entry => entry.kind === 'payment' && entry.amountCents === 1000).id;
  assert.equal((await request(account + '/allocations', { role: 'billing', method: 'PUT',
    body: { paymentId: laterId, debitId, amountCents: 1000, expectedCents: 0 } })).status, 200);
});
