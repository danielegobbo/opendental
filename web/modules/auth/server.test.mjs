import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { OidcHttpError } from './oidc.mjs';

const origin = 'https://studio.example.test';
const actor = (role) => ({ sub: role + '-subject', name: 'Operatore demo', roles: [role] });
const sessions = new Map([
  ['reception', actor('reception')],
  ['clinico', actor('clinico')],
  ['admin', actor('amministratore')],
  ['billing', actor('contabilita')],
  ['export', actor('esportazione')],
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

async function setup(context) {
  const store = createAgendaStore();
  const server = createAgendaServer(store, { oidc, publicOrigin: origin });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  return (path, { role, method = 'GET', body, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = httpRequest({
      host: '127.0.0.1', port: server.address().port, path, method,
      headers: {
        Host: new URL(origin).host,
        ...(role && { Cookie: 'test-session=' + role }),
        ...(method !== 'GET' && { Origin: origin }),
        ...(body && { 'Content-Type': 'application/json' }),
        ...headers,
      },
    }, async response => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        const headers = new Headers(response.headers);
        const data = headers.get('content-type')?.includes('application/json')
          ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
        resolve({ status: response.statusCode, headers, data });
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
}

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
  assert.equal((await request('/api/agenda', { role: 'clinico', method: 'POST', body: appointment })).status, 403);
  assert.equal((await request(path + '/exchange.json', { role: 'clinico' })).status, 403);
  assert.equal((await request(path + '/exchange.json', { role: 'export' })).status, 200);
  assert.deepEqual((await request(path, { role: 'billing' })).data.appointments, []);
  assert.equal((await request('/api/audit', { role: 'clinico' })).status, 403);
  assert.equal((await request('/api/new-feature', { role: 'admin' })).status, 403);
  const audit = (await request('/api/audit', { role: 'admin' })).data.events;
  assert.ok(audit.some(entry => entry.actor === 'reception-subject' && entry.operation === 'clinical:read' && entry.status === 403));
  assert.ok(audit.some(entry => entry.actor === 'clinico-subject' && entry.operation === 'clinical:read' && entry.status === 200));
  assert.ok(audit.some(entry => entry.actor === 'esportazione-subject' && entry.operation === 'exchange:read' && entry.status === 200));
  assert.doesNotMatch(JSON.stringify(audit), /Ada|Demo|X-Roles/);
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
