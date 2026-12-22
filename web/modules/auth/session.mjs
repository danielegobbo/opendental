import { createHash, randomBytes } from 'node:crypto';
import { attachAuthState, memoryAuthState } from './state.mjs';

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

export function hash(value) {
  return createHash('sha256').update(value).digest('base64url');
}

export function opaqueToken() {
  return randomBytes(32).toString('base64url');
}

// Archivio delle sessioni in memoria: valido per i test e per l'avvio senza database.
export function memorySessions() {
  const sessions = new Map();
  return {
    state: memoryAuthState(),
    get: (scope, key) => sessions.get(scope + ':' + key) ?? null,
    set: (scope, key, record) => { sessions.set(scope + ':' + key, { ...record }); },
    touch: (scope, key, lastSeen) => { const record = sessions.get(scope + ':' + key); if (record) record.lastSeen = lastSeen; },
    delete: (scope, key) => { sessions.delete(scope + ':' + key); },
    purge: (scope, now) => {
      for (const [id, record] of sessions) if (id.startsWith(scope + ':') && record.expiresAt <= now) sessions.delete(id);
    },
    count: scope => [...sessions.keys()].filter(id => id.startsWith(scope + ':')).length,
    revoke: (scope, sub, except = null) => {
      for (const [id, { user }] of sessions) {
        if (id.startsWith(scope + ':') && user?.sub === sub && id !== scope + ':' + except) sessions.delete(id);
      }
    },
  };
}

// Archivio persistente in SQLite: le sessioni sopravvivono al riavvio e sono condivise tra processi sullo stesso file.
// Si salva l'impronta SHA-256 del cookie, mai il valore.
export function sqliteSessions(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS auth_sessions (
    scope TEXT NOT NULL,
    key TEXT NOT NULL,
    user TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    last_seen INTEGER NOT NULL,
    PRIMARY KEY (scope, key)
  ) STRICT`);
  const read = db.prepare('SELECT user, expires_at AS expiresAt, last_seen AS lastSeen FROM auth_sessions WHERE scope = ? AND key = ?');
  const insert = db.prepare(`INSERT INTO auth_sessions (scope, key, user, expires_at, last_seen) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT (scope, key) DO UPDATE SET user = excluded.user, expires_at = excluded.expires_at, last_seen = excluded.last_seen`);
  const touch = db.prepare('UPDATE auth_sessions SET last_seen = ? WHERE scope = ? AND key = ? AND last_seen < ?');
  const remove = db.prepare('DELETE FROM auth_sessions WHERE scope = ? AND key = ?');
  const purge = db.prepare('DELETE FROM auth_sessions WHERE scope = ? AND expires_at <= ?');
  const count = db.prepare('SELECT COUNT(*) AS total FROM auth_sessions WHERE scope = ?');
  const bySub = db.prepare(`SELECT json_extract(user, '$.sub') AS sub, COUNT(*) AS total FROM auth_sessions
    WHERE scope = ? AND expires_at > ? AND last_seen > ? GROUP BY 1`);
  const revoke = db.prepare("DELETE FROM auth_sessions WHERE scope = ? AND json_extract(user, '$.sub') = ? AND key IS NOT ?");
  return {
    // Tentativi di accesso, codici TOTP usati e passaggi intermedi del login stanno accanto alle sessioni.
    state: attachAuthState(db),
    get(scope, key) {
      const row = read.get(scope, key);
      return row ? { user: JSON.parse(row.user), expiresAt: row.expiresAt, lastSeen: row.lastSeen } : null;
    },
    set: (scope, key, { user, expiresAt, lastSeen }) => { insert.run(scope, key, JSON.stringify(user), expiresAt, lastSeen); },
    touch: (scope, key, lastSeen) => { touch.run(lastSeen, scope, key, lastSeen); },
    delete: (scope, key) => { remove.run(scope, key); },
    purge: (scope, now) => { purge.run(scope, now); },
    count: scope => count.get(scope).total,
    // Sessioni aperte per persona: non scadute e attive dopo l'istante indicato.
    countBySub: (scope, now, activeSince) => new Map(bySub.all(scope, now, activeSince).map(row => [row.sub, row.total])),
    // Chiude le sessioni di una persona, tranne quella indicata.
    revoke: (scope, sub, except = null) => revoke.run(scope, sub, except).changes,
  };
}

export function createSessionStore({ name, secure = true, now, idleTimeout = defaultIdleTimeout, backend = memorySessions() }) {
  function start(request, response, user, expiresAt, startedAt) {
    backend.purge(name, startedAt);
    const previous = cookieKey(request, name);
    if (previous) backend.delete(name, previous);
    if (backend.count(name) >= sessionCapacity) throw new AuthHttpError(503, 'Troppe sessioni attive. Riprova più tardi.');
    const id = opaqueToken();
    backend.set(name, hash(id), { user, expiresAt, lastSeen: startedAt });
    setCookie(response, name, id, Math.floor((expiresAt - startedAt) / 1000), secure);
  }

  // Ogni richiesta autenticata rinnova la scadenza per inattività, entro il limite assoluto della sessione.
  // Con «passive» la legge soltanto: il controllo periodico degli avvisi non tiene aperta una sessione abbandonata.
  function session(request, { passive = false } = {}) {
    const key = cookieKey(request, name);
    const record = key && backend.get(name, key);
    if (!record) return null;
    const current = now();
    if (record.expiresAt <= current || current - record.lastSeen >= idleTimeout) {
      backend.delete(name, key);
      return null;
    }
    if (!passive) backend.touch(name, key, current);
    return record.user;
  }

  function timing(request) {
    const key = cookieKey(request, name);
    const record = key && backend.get(name, key);
    if (!record) return null;
    return { expiresAt: record.expiresAt, idleExpiresAt: Math.min(record.expiresAt, record.lastSeen + idleTimeout), idleTimeout };
  }

  // Chiude la sessione senza risposta: account rimosso o credenziali cambiate.
  function drop(request) {
    const key = cookieKey(request, name);
    if (key) backend.delete(name, key);
  }

  function clear(request, response) {
    const key = cookieKey(request, name);
    if (key) backend.delete(name, key);
    setCookie(response, name, '', 0, secure);
  }

  // Chiude le altre sessioni della stessa persona.
  const revokeOthers = (request, sub) => backend.revoke(name, sub, cookieKey(request, name));

  return { start, session, clear, drop, timing, revokeOthers };
}
