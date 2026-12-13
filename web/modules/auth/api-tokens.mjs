import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

// Token per i sistemi esterni: l'archivio conserva solo l'impronta SHA-256, il valore si mostra una volta alla creazione.
// I gruppi ammessi li indica il chiamante; l'amministrazione resta riservata agli utenti.
export const apiTokenRoles = ['reception', 'clinico', 'contabilita', 'esportazione'];
export const apiTokenPattern = /^odw_[A-Za-z0-9_-]{43}$/;
const digest = token => createHash('sha256').update(token).digest('hex');

export class ApiTokenError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function attachApiTokens(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS api_tokens (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    token_sha256 TEXT NOT NULL UNIQUE,
    roles TEXT NOT NULL,
    created_at TEXT NOT NULL,
    created_by TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    last_used_at TEXT
  ) STRICT`);
  const columns = `id, name, roles, created_at AS createdAt, created_by AS createdBy, expires_at AS expiresAt,
    revoked_at AS revokedAt, last_used_at AS lastUsedAt`;
  const all = db.prepare(`SELECT ${columns} FROM api_tokens ORDER BY created_at DESC, rowid DESC LIMIT 200`);
  const byDigest = db.prepare(`SELECT ${columns}, token_sha256 AS tokenSha256 FROM api_tokens WHERE token_sha256 = ?`);
  const insert = db.prepare(`INSERT INTO api_tokens (id, name, token_sha256, roles, created_at, created_by, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const revoke = db.prepare('UPDATE api_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL');
  const used = db.prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?');
  const activeCount = db.prepare('SELECT COUNT(*) AS total FROM api_tokens WHERE revoked_at IS NULL AND expires_at > ?');
  const publicRow = ({ roles, ...row }) => ({ ...row, roles: JSON.parse(roles) });

  return {
    list: () => all.all().map(publicRow),
    create({ name, roles, days = 90 } = {}, actor, allowed = apiTokenRoles) {
      if (typeof name !== 'string' || !name.trim() || name.trim().length > 60 || /\p{Cc}/u.test(name)) {
        throw new TypeError('Indica il nome del sistema esterno, fino a 60 caratteri.');
      }
      if (!Array.isArray(roles) || !roles.length || roles.some(role => !allowed.includes(role)) || new Set(roles).size !== roles.length) {
        throw new TypeError('Scegli almeno un gruppo senza permessi di amministrazione.');
      }
      if (!Number.isSafeInteger(days) || days < 1 || days > 365) throw new TypeError('La validità va da 1 a 365 giorni.');
      const now = new Date();
      if (activeCount.get(now.toISOString()).total >= 20) throw new ApiTokenError(409, 'Sono già attivi 20 token: revocane uno.');
      const token = 'odw_' + randomBytes(32).toString('base64url');
      const id = randomUUID();
      const expiresAt = new Date(now.getTime() + days * 86_400_000).toISOString();
      insert.run(id, name.trim(), digest(token), JSON.stringify(roles), now.toISOString(), actor?.name ?? actor?.sub ?? 'amministratore', expiresAt);
      return { token, id, expiresAt };
    },
    revoke(id) {
      if (typeof id !== 'string' || !revoke.run(new Date().toISOString(), id).changes) throw new ApiTokenError(404, 'Token non trovato o già revocato.');
    },
    // Restituisce l'utente tecnico del token valido, altrimenti null.
    authenticate(token, now = new Date()) {
      if (!apiTokenPattern.test(token)) return null;
      const hash = digest(token);
      const row = byDigest.get(hash);
      if (!row || !timingSafeEqual(Buffer.from(row.tokenSha256), Buffer.from(hash))) return null;
      if (row.revokedAt || row.expiresAt <= now.toISOString()) return null;
      used.run(now.toISOString(), row.id);
      return { sub: 'api:' + row.id, name: 'API · ' + row.name, roles: JSON.parse(row.roles), api: true };
    },
  };
}
