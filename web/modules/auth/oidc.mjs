import { createHash, randomBytes } from 'node:crypto';

const pendingCookie = '__Host-odw-login';
const sessionCookie = '__Host-odw-session';
const callbackPath = '/auth/callback';
const pendingLifetime = 5 * 60_000;
const sessionLifetime = 8 * 60 * 60_000;
const pendingCapacity = 512;
const sessionCapacity = 1024;
const cookieValue = /^[A-Za-z0-9_-]{43}$/;

export class OidcHttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function httpsUrl(value, label) {
  let url;
  try {
    if (typeof value !== 'string') throw new TypeError();
    url = new URL(value);
  } catch {
    throw new TypeError(`Configurazione OIDC: ${label} non valido.`);
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new TypeError(`Configurazione OIDC: usa un URL HTTPS senza credenziali, query o frammenti per ${label}.`);
  }
  return url;
}

function readCookie(request, name) {
  let value = '';
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const cookie = part.trim();
    if (!cookie.startsWith(name + '=')) continue;
    if (value) return null;
    value = cookie.slice(name.length + 1);
    if (!cookieValue.test(value)) return null;
  }
  return value || null;
}

function setCookie(response, name, value, maxAge) {
  response.appendHeader('Set-Cookie', `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`);
}

function expires(store, now) {
  for (const [key, record] of store) {
    if (record.expiresAt <= now) store.delete(key);
  }
}

function cookieKey(request, name) {
  const value = readCookie(request, name);
  return value && hash(value);
}

function hash(value) {
  return createHash('sha256').update(value).digest('base64url');
}

function opaqueToken() {
  return randomBytes(32).toString('base64url');
}

function redirect(response, location) {
  response.writeHead(303, { Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  response.end();
}

function identity(claims, clientId) {
  const shortText = value => typeof value === 'string' && value.trim() && value.length <= 255;
  if (!claims || !shortText(claims.sub) || !Number.isSafeInteger(claims.exp)) {
    throw new OidcHttpError(401, 'Identità OIDC non valida.');
  }
  const name = [claims.name, claims.preferred_username, claims.sub].find(shortText);
  const access = claims.resource_access;
  const clientRoles = access && Object.hasOwn(access, clientId) ? access[clientId]?.roles : null;
  const roles = Array.isArray(clientRoles) ? [...new Set(clientRoles.filter(shortText))].slice(0, 100) : [];
  return Object.freeze({ sub: claims.sub, name, roles: Object.freeze(roles) });
}

export async function createOidcAuth({ issuer, clientId, clientSecret, origin, requiredAcr }, { adapter, now = Date.now } = {}) {
  const provider = httpsUrl(issuer, 'l’emittente');
  const application = httpsUrl(origin, 'l’origine pubblica');
  if (provider.pathname.includes('/.well-known/')) throw new TypeError('Configurazione OIDC: indica l’emittente senza il percorso di discovery.');
  if (application.pathname !== '/') throw new TypeError('Configurazione OIDC: l’origine pubblica deve essere priva di percorso.');
  if (typeof clientId !== 'string' || !clientId.trim() || typeof clientSecret !== 'string' || !clientSecret) {
    throw new TypeError('Configurazione OIDC: ID client e segreto sono obbligatori.');
  }
  if (typeof requiredAcr !== 'string' || !requiredAcr || /\s/.test(requiredAcr)) {
    throw new TypeError('Configurazione OIDC: il livello ACR richiesto è obbligatorio.');
  }

  const client = adapter ?? await import('openid-client');
  const configuration = await client.discovery(provider, clientId, { id_token_signed_response_alg: 'RS256' },
    client.ClientSecretBasic(clientSecret), { execute: [client.enableNonRepudiationChecks] });
  const attempts = new Map();
  const sessions = new Map();
  const redirectUri = new URL(callbackPath, application).href;

  async function begin(request, response) {
    const verifier = client.randomPKCECodeVerifier();
    const challenge = await client.calculatePKCECodeChallenge(verifier);
    const state = client.randomState();
    const nonce = client.randomNonce();
    const url = client.buildAuthorizationUrl(configuration, {
      redirect_uri: redirectUri, scope: 'openid profile', response_mode: 'query',
      code_challenge_method: 'S256', code_challenge: challenge, state, nonce, acr_values: requiredAcr,
    });
    if (url.protocol !== 'https:') throw new OidcHttpError(503, 'Il provider di accesso deve usare HTTPS.');

    const startedAt = now();
    expires(attempts, startedAt);
    attempts.delete(cookieKey(request, pendingCookie));
    if (attempts.size >= pendingCapacity) throw new OidcHttpError(503, 'Troppi accessi in corso. Riprova tra qualche minuto.');
    const id = opaqueToken();
    attempts.set(hash(id), { verifier, state, nonce, used: false, expiresAt: startedAt + pendingLifetime });
    setCookie(response, pendingCookie, id, pendingLifetime / 1000);
    redirect(response, url.href);
  }

  async function callback(request, response, url) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    setCookie(response, pendingCookie, '', 0);
    const key = cookieKey(request, pendingCookie);
    const attempt = attempts.get(key);
    if (!attempt || attempt.used) throw new OidcHttpError(400, 'Richiesta di accesso non valida o scaduta. Riparti dall’accesso.');

    attempt.used = true;
    try {
      const state = url instanceof URL ? url.searchParams.getAll('state') : [];
      if (state.length !== 1 || attempt.expiresAt <= now() || url.origin !== application.origin || url.pathname !== callbackPath
        || state[0] !== attempt.state) {
        throw new OidcHttpError(400, 'Richiesta di accesso non valida o scaduta. Riparti dall’accesso.');
      }
      if (url.searchParams.has('error')) throw new OidcHttpError(401, 'Il provider non ha confermato l’accesso.');
      const code = url.searchParams.getAll('code');
      if (code.length !== 1 || !code[0]) throw new OidcHttpError(400, 'Il codice di accesso OIDC non è valido.');

      let tokens;
      try {
        tokens = await client.authorizationCodeGrant(configuration, url, {
          pkceCodeVerifier: attempt.verifier, expectedState: attempt.state,
          expectedNonce: attempt.nonce, idTokenExpected: true,
        });
      } catch {
        throw new OidcHttpError(401, 'Il provider non ha confermato l’accesso.');
      }
      if (attempts.get(key) !== attempt) throw new OidcHttpError(400, 'L’accesso è stato interrotto.');
      const claims = tokens.claims();
      if (claims?.acr !== requiredAcr) throw new OidcHttpError(401, 'Il provider non ha confermato il livello di autenticazione richiesto.');
      const user = identity(claims, clientId);
      const startedAt = now();
      const accessExpiresAt = Number.isFinite(tokens.expires_in) ? startedAt + tokens.expires_in * 1000 : Infinity;
      const expiresAt = Math.min(startedAt + sessionLifetime, claims.exp * 1000, accessExpiresAt);
      const maxAge = Math.floor((expiresAt - startedAt) / 1000);
      if (maxAge < 1) throw new OidcHttpError(401, 'L’identità OIDC è già scaduta.');

      expires(sessions, startedAt);
      sessions.delete(cookieKey(request, sessionCookie));
      if (sessions.size >= sessionCapacity) throw new OidcHttpError(503, 'Troppe sessioni attive. Riprova più tardi.');
      const id = opaqueToken();
      sessions.set(hash(id), { user, expiresAt });
      setCookie(response, sessionCookie, id, maxAge);
      redirect(response, '/');
      return user;
    } finally {
      attempts.delete(key);
    }
  }

  function session(request) {
    const key = cookieKey(request, sessionCookie);
    const record = sessions.get(key);
    if (!record) return null;
    if (record.expiresAt <= now()) {
      sessions.delete(key);
      return null;
    }
    return record.user;
  }

  function logout(request, response) {
    attempts.delete(cookieKey(request, pendingCookie));
    sessions.delete(cookieKey(request, sessionCookie));
    setCookie(response, pendingCookie, '', 0);
    setCookie(response, sessionCookie, '', 0);
    redirect(response, '/');
  }

  return { begin, callback, session, logout };
}
