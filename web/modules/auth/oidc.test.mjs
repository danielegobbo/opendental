import assert from 'node:assert/strict';
import test from 'node:test';
import { createOidcAuth, OidcHttpError } from './oidc.mjs';

const config = {
  origin: 'https://agenda.example.com', issuer: 'https://identity.example.com/realms/demo',
  clientId: 'od-web', clientSecret: 'test-secret', requiredAcr: '2',
};
const emptyRequest = { headers: {} };

function response() {
  return {
    cookies: [],
    headers: {},
    appendHeader(name, value) { assert.equal(name, 'Set-Cookie'); this.cookies.push(value); },
    setHeader(name, value) { this.headers[name] = value; },
    writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers); },
    end() {},
  };
}

function asRequest(...cookies) {
  return { headers: { cookie: cookies.map(value => value.split(';')[0]).join('; '), 'x-user-role': 'admin' } };
}

async function harness() {
  let timestamp = Date.UTC(2026, 11, 4);
  let count = 0;
  const exchanges = [];
  const claims = {
    sub: 'person-1', preferred_username: 'utente-demo', exp: timestamp / 1000 + 60,
    acr: '2', resource_access: {
      'od-web': { roles: ['doctor', 'doctor', null] },
      'other-app': { roles: ['admin'] },
    },
    realm_access: { roles: ['admin'] },
  };
  const hooks = { beforeGrant: async () => {}, expiresIn: 40 };
  const adapter = {
    async discovery(provider, clientId, metadata, authentication, options) {
      assert.equal(provider.href, config.issuer);
      assert.equal(clientId, config.clientId);
      assert.equal(metadata.id_token_signed_response_alg, 'RS256');
      assert.equal(authentication, config.clientSecret);
      assert.deepEqual(options.execute, [adapter.enableNonRepudiationChecks]);
      return {};
    },
    ClientSecretBasic: secret => secret,
    enableNonRepudiationChecks() {},
    randomPKCECodeVerifier: () => 'verifier-' + ++count,
    calculatePKCECodeChallenge: async verifier => 'challenge-' + verifier,
    randomState: () => 'state-' + count,
    randomNonce: () => 'nonce-' + count,
    buildAuthorizationUrl(_, params) {
      const url = new URL(config.issuer + '/protocol/openid-connect/auth');
      url.search = new URLSearchParams(params);
      return url;
    },
    async authorizationCodeGrant(_, url, checks) {
      exchanges.push({ url, checks });
      await hooks.beforeGrant();
      return { claims: () => claims, expires_in: hooks.expiresIn };
    },
  };
  const auth = await createOidcAuth(config, { adapter, now: () => timestamp });
  return { auth, exchanges, claims, hooks, advance(ms) { timestamp += ms; } };
}

async function begin(auth, request = emptyRequest) {
  const started = response();
  await auth.begin(request, started);
  const requestUrl = new URL(started.headers.Location);
  const callback = new URL(requestUrl.searchParams.get('redirect_uri'));
  callback.searchParams.set('state', requestUrl.searchParams.get('state'));
  callback.searchParams.set('code', 'one-time-code');
  return { started, requestUrl, callback, request: asRequest(...started.cookies) };
}

function statusIs(status) {
  return error => error instanceof OidcHttpError && error.status === status;
}

test('requires a clean HTTPS origin and issuer and a single ACR value', async () => {
  for (const invalid of [
    { origin: 'http://agenda.example.com' }, { origin: 'https://agenda.example.com/subpath' },
    { issuer: 'https://user@identity.example.com' }, { issuer: 'https://identity.example.com?state=bad' },
    { issuer: 'https://identity.example.com#bad' },
    { issuer: 'https://identity.example.com/.well-known/openid-configuration' },
    { requiredAcr: '1 2' }, { requiredAcr: '' }, { clientSecret: '' },
  ]) {
    await assert.rejects(createOidcAuth({ ...config, ...invalid }, { adapter: {} }), TypeError);
  }
});

test('uses PKCE, state and nonce, issues a host-only session and honours token expiry', async () => {
  const { auth, exchanges, advance } = await harness();
  const { started, requestUrl, request, callback } = await begin(auth);
  assert.equal(started.status, 303);
  assert.equal(started.headers['Cache-Control'], 'no-store');
  assert.match(started.cookies[0], /^__Host-odw-login=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=300; HttpOnly; Secure; SameSite=Lax$/);
  assert.equal(requestUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(requestUrl.searchParams.get('code_challenge'), 'challenge-verifier-1');
  assert.equal(requestUrl.searchParams.get('nonce'), 'nonce-1');
  assert.equal(requestUrl.searchParams.get('acr_values'), '2');
  assert.equal(requestUrl.searchParams.get('redirect_uri'), config.origin + '/auth/callback');

  const completed = response();
  const user = await auth.callback(request, completed, callback);
  assert.deepEqual(exchanges, [{
    url: callback, checks: { expectedState: 'state-1', expectedNonce: 'nonce-1', idTokenExpected: true, pkceCodeVerifier: 'verifier-1' },
  }]);
  assert.equal(completed.status, 303);
  assert.equal(completed.headers.Location, '/');
  assert.equal(completed.headers['Referrer-Policy'], 'no-referrer');
  assert.match(completed.cookies[0], /^__Host-odw-login=; Path=\/; Max-Age=0;/);
  assert.match(completed.cookies[1], /^__Host-odw-session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=40; HttpOnly; Secure; SameSite=Lax$/);
  assert.deepEqual(user, { sub: 'person-1', name: 'utente-demo', roles: ['doctor'] });
  const authenticated = asRequest(completed.cookies[1]);
  assert.deepEqual(auth.session(authenticated), user);
  assert.equal(auth.session(asRequest(completed.cookies[1], completed.cookies[1])), null);
  advance(40_000);
  assert.equal(auth.session(authenticated), null);
});

test('binds state to the login browser and rejects invalid, expired or replayed callbacks', async () => {
  const { auth, exchanges, advance } = await harness();
  const flow = await begin(auth);
  await assert.rejects(auth.callback(emptyRequest, response(), flow.callback), statusIs(400));
  const duplicated = new URL(flow.callback);
  duplicated.searchParams.append('state', duplicated.searchParams.get('state'));
  await assert.rejects(auth.callback(flow.request, response(), duplicated), statusIs(400));
  await assert.rejects(auth.callback(flow.request, response(), flow.callback), statusIs(400));
  const timedOut = await begin(auth);
  advance(300_000);
  await assert.rejects(auth.callback(timedOut.request, response(), timedOut.callback), statusIs(400));
  assert.deepEqual(exchanges, []);
});

test('rejects weaker authentication and a verified but expired ID token', async () => {
  const { auth, claims } = await harness();
  for (const acr of ['1', undefined, '2']) {
    claims.acr = acr;
    if (acr === '2') claims.exp = 1;
    const flow = await begin(auth);
    const denied = response();
    await assert.rejects(auth.callback(flow.request, denied, flow.callback), statusIs(401));
    assert.equal(denied.cookies.length, 1);
    assert.match(denied.cookies[0], /^__Host-odw-login=; Path=\/; Max-Age=0;/);
  }
});

test('rotates the session cookie on login and revokes pending login and sessions on logout', async () => {
  const { auth, hooks } = await harness();
  const first = await begin(auth);
  const firstResponse = response();
  await auth.callback(first.request, firstResponse, first.callback);
  const previouslySignedIn = asRequest(firstResponse.cookies[1]);
  const second = await begin(auth, previouslySignedIn);
  const both = asRequest(firstResponse.cookies[1], second.started.cookies[0]);
  const next = response();
  await auth.callback(both, next, second.callback);
  assert.equal(auth.session(previouslySignedIn), null);
  assert.ok(auth.session(asRequest(next.cookies[1])));
  await assert.rejects(auth.callback(both, response(), second.callback), statusIs(400));

  const pending = await begin(auth);
  let finish;
  let called;
  const calledGrant = new Promise(resolve => { called = resolve; });
  hooks.beforeGrant = () => new Promise(resolve => { finish = resolve; called(); });
  const inFlight = auth.callback(pending.request, response(), pending.callback);
  await calledGrant;
  const signedOut = response();
  auth.logout(asRequest(next.cookies[1], pending.started.cookies[0]), signedOut);
  assert.ok(signedOut.cookies.every(cookie => cookie.includes('; Max-Age=0;')));
  assert.equal(auth.session(asRequest(next.cookies[1])), null);
  finish();
  await assert.rejects(inFlight, statusIs(400));
});
