import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { createLocalAuth, hashLocalPassword } from './local.mjs';

test('local login protects the agenda, limits attempts and revokes sessions', async context => {
  const password = 'Synthetic test password';
  const accounts = [{
    username: 'reception-demo', name: 'Reception demo', roles: ['reception'],
    passwordHash: await hashLocalPassword(password),
  }];
  let time = Date.now();
  const store = createAgendaStore();
  const localAuth = createLocalAuth(accounts, { now: () => time });
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const request = (path, options) => fetch(origin + path, { redirect: 'manual', ...options });
  const login = (value, requestOrigin = origin) => request('/auth/login', {
    method: 'POST',
    headers: { Origin: requestOrigin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'Reception-Demo', password: value }),
  });

  assert.equal((await request('/')).headers.get('location'), '/login');
  assert.match(await (await request('/login')).text(), /autocomplete="current-password"/);
  assert.equal((await request('/api/patients')).status, 401);
  assert.equal((await login(password, 'http://example.test')).status, 403);
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.equal((await login('wrong password')).status, 401);
  }
  assert.equal((await login(password)).status, 429);

  time += 5 * 60_000;
  const signedIn = await login(password);
  assert.equal(signedIn.status, 204);
  const cookie = signedIn.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly; SameSite=Lax/);
  const headers = { Cookie: cookie.split(';')[0] };
  const session = await (await request('/api/session', { headers })).json();
  assert.equal(session.mode, 'local');
  assert.deepEqual(session.user.roles, ['reception']);
  assert.equal((await request('/api/patients', { headers })).status, 200);
  assert.equal((await request('/api/audit', { headers })).status, 403);
  assert.ok(store.audit.latest().some(event => event.operation === 'auth:login'
    && event.actor === 'local:reception-demo' && event.status === 204));

  const logout = await request('/auth/logout', { method: 'POST', headers: { ...headers, Origin: origin } });
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await request('/api/session', { headers })).status, 401);

  const renewed = await login(password);
  time += 8 * 60 * 60_000;
  const expiredCookie = renewed.headers.get('set-cookie').split(';')[0];
  assert.equal((await request('/api/session', { headers: { Cookie: expiredCookie } })).status, 401);
});
