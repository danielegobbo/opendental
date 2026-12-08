import { createHash, randomBytes } from 'node:crypto';

const cookieValue = /^[A-Za-z0-9_-]{43}$/;
const sessionCapacity = 1024;
export const sessionLifetime = 8 * 60 * 60_000;
export const defaultIdleTimeout = 15 * 60_000;

export class AuthHttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    if (details) this.details = details;
  }
}

// Minuti di inattività prima della scadenza della sessione: da 5 a 240, 15 se non indicati.
export function idleTimeoutFrom(value) {
  if (value === undefined || value === '') return defaultIdleTimeout;
  const minutes = Number(value);
  if (!Number.isInteger(minutes) || minutes < 5 || minutes > 240) {
    throw new TypeError('OPENDENTAL_SESSION_IDLE_MINUTES deve essere un intero tra 5 e 240.');
  }
  return minutes * 60_000;
}

export function cookieKey(request, name) {
  let value;
  for (const part of (request.headers.cookie ?? '').split(';')) {
    const cookie = part.trim();
    if (!cookie.startsWith(name + '=')) continue;
    if (value) return null;
    value = cookie.slice(name.length + 1);
    if (!cookieValue.test(value)) return null;
  }
  return value ? hash(value) : null;
}

export function setCookie(response, name, value, maxAge, secure = true) {
  response.appendHeader('Set-Cookie',
    `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly${secure ? '; Secure' : ''}; SameSite=Lax`);
}

export function expires(store, now) {
  for (const [key, record] of store) {
    if (record.expiresAt <= now) store.delete(key);
  }
}

export function hash(value) {
  return createHash('sha256').update(value).digest('base64url');
}

export function opaqueToken() {
  return randomBytes(32).toString('base64url');
}

export function createSessionStore({ name, secure = true, now, idleTimeout = defaultIdleTimeout }) {
  const sessions = new Map();

  function start(request, response, user, expiresAt, startedAt) {
    expires(sessions, startedAt);
    sessions.delete(cookieKey(request, name));
    if (sessions.size >= sessionCapacity) throw new AuthHttpError(503, 'Troppe sessioni attive. Riprova più tardi.');
    const id = opaqueToken();
    sessions.set(hash(id), { user, expiresAt, lastSeen: startedAt });
    setCookie(response, name, id, Math.floor((expiresAt - startedAt) / 1000), secure);
  }

  // Ogni richiesta autenticata rinnova la scadenza per inattività, entro il limite assoluto della sessione.
  function session(request) {
    const key = cookieKey(request, name);
    const record = sessions.get(key);
    if (!record) return null;
    const current = now();
    if (record.expiresAt <= current || current - record.lastSeen >= idleTimeout) {
      sessions.delete(key);
      return null;
    }
    record.lastSeen = current;
    return record.user;
  }

  function timing(request) {
    const record = sessions.get(cookieKey(request, name));
    if (!record) return null;
    return { expiresAt: record.expiresAt, idleExpiresAt: Math.min(record.expiresAt, record.lastSeen + idleTimeout), idleTimeout };
  }

  function clear(request, response) {
    sessions.delete(cookieKey(request, name));
    setCookie(response, name, '', 0, secure);
  }

  return { start, session, clear, timing };
}
