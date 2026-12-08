import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { permissionsFor } from './permissions.mjs';
import { AuthHttpError, createSessionStore, expires, sessionLifetime } from './session.mjs';
import { base32Decode, totpSecretPattern, verifyTotp } from './totp.mjs';

const derive = promisify(scrypt);
const usernamePattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const hashPattern = /^([a-f0-9]{32}):([a-f0-9]{128})$/;
const passwordLimit = 256;
const attemptWindow = 5 * 60_000;
const attemptLimit = 5;
const attemptCapacity = 1024;
const scryptOptions = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };

function passwordKey(password, salt) {
  return derive(password, salt, 64, scryptOptions);
}

export async function hashLocalPassword(password) {
  if (typeof password !== 'string' || password.length < 15 || password.length > passwordLimit) {
    throw new TypeError('Usa una password di lunghezza compresa tra 15 e 256 caratteri.');
  }
  const salt = randomBytes(16);
  const key = await passwordKey(password, salt);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

function readAccounts(accounts, requireMfa) {
  if (!Array.isArray(accounts) || accounts.length === 0) {
    throw new TypeError('Il file degli account locali deve contenere almeno un account.');
  }
  const users = new Map();
  for (const account of accounts) {
    const { username, name, roles, passwordHash, totpSecret } = account ?? {};
    const hash = typeof passwordHash === 'string' && hashPattern.exec(passwordHash);
    if (typeof username !== 'string' || !usernamePattern.test(username) || users.has(username)
      || typeof name !== 'string' || !name.trim() || name.length > 255 || !hash
      || !Array.isArray(roles) || !roles.length || roles.some(role => !permissionsFor([role]).length)) {
      throw new TypeError('Il file contiene un account locale non valido o duplicato.');
    }
    if (totpSecret !== undefined && (typeof totpSecret !== 'string' || !totpSecretPattern.test(totpSecret))) {
      throw new TypeError('Il segreto TOTP dell’account ' + username + ' non è valido.');
    }
    if (requireMfa && totpSecret === undefined) {
      throw new TypeError('La verifica in due passaggi è obbligatoria: manca il segreto TOTP dell’account ' + username + '.');
    }
    users.set(username, {
      user: Object.freeze({ sub: 'local:' + username, name: name.trim(), roles: Object.freeze([...new Set(roles)]) }),
      salt: Buffer.from(hash[1], 'hex'),
      key: Buffer.from(hash[2], 'hex'),
      ...(totpSecret && { totp: base32Decode(totpSecret) }),
    });
  }
  return users;
}

export function createLocalAuth(accounts, { now = Date.now, idleTimeout, requireMfa = false } = {}) {
  const users = readAccounts(accounts, requireMfa);
  const sessions = createSessionStore({ name: 'odw-local-session', secure: false, now, idleTimeout });
  const usedSteps = new Map();
  const attempts = new Map();
  const unknownAccount = { salt: randomBytes(16), key: randomBytes(64) };
  let inFlight = 0;

  async function login(request, response, credentials) {
    const { username, password, code } = credentials ?? {};
    const normalized = typeof username === 'string' ? username.trim().toLowerCase() : '';
    const account = users.get(normalized);
    const key = usernamePattern.test(normalized) ? normalized : null;
    const startedAt = now();
    let attempt = attempts.get(key);
    if (inFlight >= 3 || (!attempt && attempts.size >= attemptCapacity)) {
      expires(attempts, startedAt);
      if (inFlight >= 3 || attempts.size >= attemptCapacity) {
        throw new AuthHttpError(429, 'Troppi tentativi di accesso. Riprova tra qualche minuto.');
      }
    }
    if (!attempt || attempt.expiresAt <= startedAt) {
      attempt = { count: 0, expiresAt: startedAt + attemptWindow };
      attempts.set(key, attempt);
    }
    if (attempt.count >= attemptLimit) {
      throw new AuthHttpError(429, 'Troppi tentativi di accesso. Riprova tra qualche minuto.');
    }
    attempt.count += 1;
    inFlight += 1;
    const record = account ?? unknownAccount;
    try {
      const validPassword = typeof password === 'string' && password.length <= passwordLimit;
      const candidate = await passwordKey(validPassword ? password : '', record.salt);
      if (!timingSafeEqual(candidate, record.key) || !validPassword || !account) {
        throw new AuthHttpError(401, 'Nome utente o password non validi.');
      }
      // Con la verifica in due passaggi la password da sola non basta; un codice già usato non vale una seconda volta.
      if (account.totp) {
        if (code === undefined || code === '') {
          throw new AuthHttpError(401, 'Inserisci il codice di verifica.', { mfaRequired: true });
        }
        const step = verifyTotp(account.totp, typeof code === 'string' ? code.trim() : '', now(), usedSteps.get(normalized));
        if (step === null) throw new AuthHttpError(401, 'Codice di verifica non valido.', { mfaRequired: true });
        usedSteps.set(normalized, step);
      }
      if (attempts.get(key) === attempt) attempts.delete(key);
      const issuedAt = now();
      sessions.start(request, response, account.user, issuedAt + sessionLifetime, issuedAt);
      response.writeHead(204).end();
      return account.user;
    } finally {
      inFlight -= 1;
    }
  }

  function logout(request, response) {
    sessions.clear(request, response);
    response.writeHead(204).end();
  }

  return { login, session: sessions.session, timing: sessions.timing, logout };
}
