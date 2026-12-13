import {
  AuthHttpError as OidcHttpError, cookieKey, createSessionStore, defaultIdleTimeout, hash, memorySessions, opaqueToken, sessionLifetime, setCookie,
} from './session.mjs';

const pendingCookie = '__Host-odw-login';
const sessionCookie = '__Host-odw-session';
const callbackPath = '/auth/callback';
const pendingLifetime = 5 * 60_000;
const pendingCapacity = 512;
export { OidcHttpError };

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

export async function createOidcAuth({ issuer, clientId, clientSecret, origin, requiredAcr }, { adapter, now = Date.now, idleTimeout = defaultIdleTimeout, sessionBackend = memorySessions(), onIdentity } = {}) {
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
  // Passaggi in corso nello stato condiviso: il ritorno dal provider può arrivare a un altro processo.
  const { pending } = sessionBackend.state;
  const sessions = createSessionStore({ name: sessionCookie, now, idleTimeout, backend: sessionBackend });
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
    const id = opaqueToken();
    if (!pending.add(hash(id), { verifier, state, nonce }, {
      now: startedAt, lifetime: pendingLifetime, capacity: pendingCapacity, previous: cookieKey(request, pendingCookie),
    })) throw new OidcHttpError(503, 'Troppi accessi in corso. Riprova tra qualche minuto.');
    setCookie(response, pendingCookie, id, pendingLifetime / 1000);
    redirect(response, url.href);
  }

  async function callback(request, response, url) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    setCookie(response, pendingCookie, '', 0);
    const key = cookieKey(request, pendingCookie);
    const attempt = pending.claim(key);
    if (!attempt) throw new OidcHttpError(400, 'Richiesta di accesso non valida o scaduta. Riparti dall’accesso.');

    let open = true;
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
      open = false;
      if (!pending.finish(key)) throw new OidcHttpError(400, 'L’accesso è stato interrotto.');
      const claims = tokens.claims();
      if (claims?.acr !== requiredAcr) throw new OidcHttpError(401, 'Il provider non ha confermato il livello di autenticazione richiesto.');
      const user = identity(claims, clientId);
      const startedAt = now();
      const accessExpiresAt = Number.isFinite(tokens.expires_in) ? startedAt + tokens.expires_in * 1000 : Infinity;
      const expiresAt = Math.min(startedAt + sessionLifetime, claims.exp * 1000, accessExpiresAt);
      const maxAge = Math.floor((expiresAt - startedAt) / 1000);
      if (maxAge < 1) throw new OidcHttpError(401, 'L’identità OIDC è già scaduta.');

      // Registra la persona e respinge chi è stato bloccato dall'applicazione.
      onIdentity?.(user);
      sessions.start(request, response, user, expiresAt, startedAt);
      redirect(response, '/');
      return user;
    } finally {
      if (open) pending.finish(key);
    }
  }

  function logout(request, response) {
    pending.finish(cookieKey(request, pendingCookie));
    setCookie(response, pendingCookie, '', 0);
    sessions.clear(request, response);
    redirect(response, '/');
  }

  return { begin, callback, session: sessions.session, timing: sessions.timing, logout, sessionScope: sessionCookie, idleTimeout };
}
