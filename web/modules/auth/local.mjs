import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { permissionsFor } from './permissions.mjs';
import { AuthHttpError, createSessionStore, expires, memorySessions, sessionLifetime } from './session.mjs';
import { base32Decode, totpSecretPattern, verifyTotp } from './totp.mjs';

const derive = promisify(scrypt);
const usernamePattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const hashPattern = /^([a-f0-9]{32}):([a-f0-9]{128})$/;
const passwordLimit = 256;
const attemptWindow = 5 * 60_000;
// Il limite stretto vale per nome utente e indirizzo: da un altro indirizzo non si blocca l'utente legittimo.
// Il limite per il solo nome utente è più largo e frena i tentativi distribuiti.
const attemptLimit = 5;
const accountAttemptLimit = 30;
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
      // Impronta delle credenziali: cambiando password o segreto TOTP nel file, le sessioni aperte decadono.
      credential: createHash('sha256').update(passwordHash + '|' + (totpSecret ?? '')).digest('base64url').slice(0, 22),
    });
  }
  return users;
}

export function createLocalAuth(accounts, { now = Date.now, idleTimeout, requireMfa = false, sessionBackend } = {}) {
  const users = readAccounts(accounts, requireMfa);
  const backend = sessionBackend ?? memorySessions();
  const sessions = createSessionStore({ name: 'odw-local-session', secure: false, now, idleTimeout, backend });
  // Ultimo passo TOTP usato per account, nello stesso archivio delle sessioni: con SQLite vale anche dopo un riavvio.
  const totpScope = 'odw-local-totp';
  const lastStep = username => backend.get(totpScope, username)?.user?.step;
  const saveStep = (username, step, at) => {
    backend.purge(totpScope, at);
    backend.set(totpScope, username, { user: { step }, expiresAt: at + 10 * 60_000, lastSeen: at });
  };
  const attempts = new Map();
  const unknownAccount = { salt: randomBytes(16), key: randomBytes(64) };
  let inFlight = 0;

  async function login(request, response, credentials) {
    const { username, password, code } = credentials ?? {};
    const normalized = typeof username === 'string' ? username.trim().toLowerCase() : '';
    const account = users.get(normalized);
    const name = usernamePattern.test(normalized) ? normalized : null;
    const key = name + '|' + (request.socket?.remoteAddress ?? '');
    const accountKey = name + '|*';
    const startedAt = now();
    const tracked = [[key, attemptLimit], [accountKey, accountAttemptLimit]];
    if (inFlight >= 3 || (tracked.some(([item]) => !attempts.has(item)) && attempts.size >= attemptCapacity - 1)) {
      expires(attempts, startedAt);
      if (inFlight >= 3 || attempts.size >= attemptCapacity - 1) {
        throw new AuthHttpError(429, 'Troppi tentativi di accesso. Riprova tra qualche minuto.');
      }
    }
    const counters = tracked.map(([item, limit]) => {
      let counter = attempts.get(item);
      if (!counter || counter.expiresAt <= startedAt) {
        counter = { count: 0, expiresAt: startedAt + attemptWindow };
        attempts.set(item, counter);
      }
      return [item, counter, limit];
    });
    if (counters.some(([, counter, limit]) => counter.count >= limit)) {
      throw new AuthHttpError(429, 'Troppi tentativi di accesso. Riprova tra qualche minuto.');
    }
    for (const [, counter] of counters) counter.count += 1;
    const [[, attempt]] = counters;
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
        const step = verifyTotp(account.totp, typeof code === 'string' ? code.trim() : '', now(), lastStep(normalized));
        if (step === null) throw new AuthHttpError(401, 'Codice di verifica non valido.', { mfaRequired: true });
        saveStep(normalized, step, now());
      }
      if (attempts.get(key) === attempt) attempts.delete(key);
      const accountCounter = attempts.get(accountKey);
      if (accountCounter) accountCounter.count = Math.max(0, accountCounter.count - 1);
      const issuedAt = now();
      sessions.start(request, response, { ...account.user, credential: account.credential }, issuedAt + sessionLifetime, issuedAt);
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

  // La sessione salvata vale solo se l'account esiste ancora con le stesse credenziali; nome e ruoli sono quelli attuali del file.
  function session(request) {
    const saved = sessions.session(request);
    if (!saved) return null;
    const account = typeof saved.sub === 'string' && saved.sub.startsWith('local:') ? users.get(saved.sub.slice(6)) : undefined;
    if (!account || saved.credential !== account.credential) {
      sessions.drop(request);
      return null;
    }
    return account.user;
  }

  return { login, session, timing: sessions.timing, logout };
}
