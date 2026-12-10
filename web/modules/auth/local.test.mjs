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

test('local accounts with TOTP need a fresh code and sessions expire after inactivity', async context => {
  const { generateTotpSecret, base32Decode, totpCode } = await import('./totp.mjs');
  const password = 'Synthetic test password';
  const secret = generateTotpSecret();
  const accounts = [{
    username: 'clinico-demo', name: 'Clinico demo', roles: ['clinico'],
    passwordHash: await hashLocalPassword(password), totpSecret: secret,
  }];
  const plain = { ...accounts[0], username: 'reception-demo', totpSecret: undefined };
  assert.throws(() => createLocalAuth([plain], { requireMfa: true }), /obbligatoria/);
  assert.throws(() => createLocalAuth([{ ...accounts[0], totpSecret: 'corto' }]), /TOTP/);
  let time = 1_800_000_000_000;
  const store = createAgendaStore();
  const localAuth = createLocalAuth(accounts, { now: () => time, idleTimeout: 10 * 60_000, requireMfa: true });
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const code = () => totpCode(base32Decode(secret), Math.floor(time / 30_000));
  const login = body => fetch(origin + '/auth/login', {
    method: 'POST', redirect: 'manual',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'clinico-demo', password, ...body }),
  });

  const missing = await login({});
  assert.equal(missing.status, 401);
  assert.deepEqual(await missing.json(), { error: 'Inserisci il codice di verifica.', mfaRequired: true });
  assert.equal((await login({ password: 'wrong password value', code: code() })).status, 401);
  const wrong = await login({ code: String((Number(code()) + 1) % 1_000_000).padStart(6, '0') });
  assert.equal((await wrong.json()).error, 'Codice di verifica non valido.');
  const accepted = await login({ code: code() });
  assert.equal(accepted.status, 204);
  assert.equal((await login({ code: code() })).status, 401, 'a used code cannot be replayed');
  const cookie = accepted.headers.get('set-cookie').split(';')[0];
  const session = () => fetch(origin + '/api/session', { headers: { Cookie: cookie } });

  time += 9 * 60_000;
  const active = await session();
  assert.equal(active.status, 200);
  const { session: timing } = await active.json();
  assert.equal(timing.idleTimeoutSeconds, 600);
  assert.equal(Date.parse(timing.idleExpiresAt), time + 600_000);
  assert.equal(Date.parse(timing.expiresAt), 1_800_000_000_000 + 8 * 60 * 60_000);
  time += 9 * 60_000;
  assert.equal((await session()).status, 200, 'each request renews the idle deadline');
  time += 10 * 60_000;
  assert.equal((await session()).status, 401);
});

test('idleTimeoutFrom reads the inactivity limit in minutes within safe bounds', async () => {
  const { idleTimeoutFrom } = await import('./session.mjs');
  assert.equal(idleTimeoutFrom(undefined), 15 * 60_000);
  assert.equal(idleTimeoutFrom('30'), 30 * 60_000);
  for (const value of ['4', '241', 'abc', '7.5']) assert.throws(() => idleTimeoutFrom(value), /tra 5 e 240/);
});

test('local sessions stored in the database survive a server restart', async context => {
  const password = 'Synthetic test password';
  const accounts = [{ username: 'reception-demo', name: 'Reception demo', roles: ['reception'], passwordHash: await hashLocalPassword(password) }];
  const store = createAgendaStore();
  context.after(() => store.close());
  const start = async () => {
    const server = createAgendaServer(store, { localAuth: createLocalAuth(accounts, { sessionBackend: store.sessions }) });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return { server, origin: 'http://127.0.0.1:' + server.address().port };
  };
  const first = await start();
  const signedIn = await fetch(first.origin + '/auth/login', { method: 'POST',
    headers: { Origin: first.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'reception-demo', password }) });
  assert.equal(signedIn.status, 204);
  const cookie = signedIn.headers.get('set-cookie').split(';')[0];
  await new Promise(resolve => first.server.close(resolve));

  // Nuova istanza dell'accesso locale sullo stesso archivio, come dopo un riavvio.
  const second = await start();
  context.after(() => new Promise(resolve => second.server.close(resolve)));
  const session = await fetch(second.origin + '/api/session', { headers: { Cookie: cookie } });
  assert.equal(session.status, 200);
  assert.equal((await session.json()).user.name, 'Reception demo');
  const logout = await fetch(second.origin + '/auth/logout', { method: 'POST', headers: { Cookie: cookie, Origin: second.origin } });
  assert.equal(logout.status, 204);
  assert.equal((await fetch(second.origin + '/api/session', { headers: { Cookie: cookie } })).status, 401);
});
