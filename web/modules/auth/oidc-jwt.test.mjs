import assert from 'node:assert/strict';
import * as actual from 'openid-client';
import test from 'node:test';
import { createOidcAuth, OidcHttpError } from './oidc.mjs';

test('openid-client verifies issuer discovery, PKCE and RS256 signatures', async () => {
  const origin = 'https://agenda.example.com';
  const issuer = 'https://id.example.com/realms/demo';
  const clientId = 'od-web';
  const makeResponse = () => ({
    headers: {}, cookies: [],
    writeHead(status, headers) { this.status = status; Object.assign(this.headers, headers); },
    setHeader(name, value) { this.headers[name] = value; },
    appendHeader(name, value) { this.cookies.push(value); },
    end() {},
  });
  const { publicKey, privateKey } = await crypto.subtle.generateKey({
    name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]),
  }, true, ['sign', 'verify']);
  const jwk = { ...await crypto.subtle.exportKey('jwk', publicKey), kid: 'mock-key', alg: 'RS256', use: 'sig' };
  const json = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  let nonce;
  let corrupt = false;
  let challenge;
  async function mockFetch(url, options) {
    const name = new URL(url).pathname.split('/').at(-1);
    if (name === 'openid-configuration') {
      return json({
        issuer, authorization_endpoint: issuer + '/auth', token_endpoint: issuer + '/token', jwks_uri: issuer + '/jwks',
        response_types_supported: ['code'], id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic'], subject_types_supported: ['public'],
      });
    }
    if (name === 'jwks') return json({ keys: [jwk] });
    if (name === 'token') {
      const headers = new Headers(options.headers);
      const [scheme, credentials] = headers.get('authorization').split(' ');
      assert.equal(scheme, 'Basic');
      assert.deepEqual(Buffer.from(credentials, 'base64').toString().split(':').map(decodeURIComponent), ['od-web', 'demo-secret']);
      const tokenBody = new URLSearchParams(options.body);
      assert.equal(tokenBody.get('redirect_uri'), origin + '/auth/callback');
      assert.equal(await actual.calculatePKCECodeChallenge(tokenBody.get('code_verifier')), challenge);
      const now = Math.floor(Date.now() / 1000);
      const message = encode({ alg: 'RS256', kid: 'mock-key' }) + '.' + encode({
        iss: issuer, sub: 'synthetic', aud: clientId, iat: now, exp: now + 60, nonce, acr: '2',
        resource_access: { 'od-web': { roles: ['clinico'] } },
      });
      const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, Buffer.from(message)));
      if (corrupt) signature[0] ^= 0xff;
      return json({ access_token: 'unused-access-token', token_type: 'Bearer', expires_in: 30, id_token: message + '.' + Buffer.from(signature).toString('base64url') });
    }
    assert.fail('Unexpected endpoint: ' + name);
  }
  const adapter = {
    ...actual,
    discovery(server, id, metadata, authentication, options) {
      return actual.discovery(server, id, metadata, authentication, { ...options, [actual.customFetch]: mockFetch });
    },

  };
  const oidc = await createOidcAuth({ origin, issuer, clientId, clientSecret: 'demo-secret', requiredAcr: '2' }, { adapter });
  async function attempt() {
    const first = makeResponse();
    await oidc.begin({ headers: {} }, first);
    const authorization = new URL(first.headers.Location);
    nonce = authorization.searchParams.get('nonce');
    challenge = authorization.searchParams.get('code_challenge');
    const callback = new URL(authorization.searchParams.get('redirect_uri'));
    callback.searchParams.set('code', 'fake-auth-code');
    callback.searchParams.set('state', authorization.searchParams.get('state'));
    return oidc.callback({ headers: { cookie: first.cookies[0].split(';')[0] } }, makeResponse(), callback);
  }
  assert.deepEqual(await attempt(), { sub: 'synthetic', name: 'synthetic', roles: ['clinico'] });
  corrupt = true;
  await assert.rejects(attempt, error => error instanceof OidcHttpError && error.status === 401);
});
