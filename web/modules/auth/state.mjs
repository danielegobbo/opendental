import { DatabaseSync } from 'node:sqlite';

// Stato dell'accesso condiviso tra i processi sullo stesso archivio: limiti dei tentativi, passi TOTP già usati e
// passaggi intermedi del login OIDC. Ogni decisione è una sola transazione o istruzione, così due processi non possono
// superare il limite insieme né accettare due volte lo stesso codice. Le righe scadute si eliminano a ogni uso.
export function attachAuthState(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS auth_attempts (
      key TEXT PRIMARY KEY NOT NULL,
      count INTEGER NOT NULL CHECK (count >= 0),
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS auth_attempts_expiry ON auth_attempts (expires_at);
    CREATE TABLE IF NOT EXISTS auth_totp_steps (
      username TEXT PRIMARY KEY NOT NULL,
      step INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS auth_pending_logins (
      key TEXT PRIMARY KEY NOT NULL,
      payload TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0 CHECK (used IN (0, 1)),
      expires_at INTEGER NOT NULL
    ) STRICT;
  `);
  function atomic(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  // Prima di questa tabella i passi TOTP stavano tra le sessioni: si spostano, così un codice già usato resta usato.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'auth_sessions'").get()) {
    atomic(() => {
      db.exec(`INSERT OR IGNORE INTO auth_totp_steps (username, step, expires_at)
        SELECT key, json_extract(user, '$.step'), expires_at FROM auth_sessions
        WHERE scope = 'odw-local-totp' AND json_type(user, '$.step') = 'integer'`);
      db.exec("DELETE FROM auth_sessions WHERE scope = 'odw-local-totp'");
    });
  }

  const purgeAttempts = db.prepare('DELETE FROM auth_attempts WHERE expires_at <= ?');
  const attempt = db.prepare('SELECT count FROM auth_attempts WHERE key = ?');
  const attemptTotal = db.prepare('SELECT COUNT(*) AS total FROM auth_attempts');
  const addAttempt = db.prepare(`INSERT INTO auth_attempts (key, count, expires_at) VALUES (?, 1, ?)
    ON CONFLICT (key) DO UPDATE SET count = count + 1`);
  const clearAttempt = db.prepare('DELETE FROM auth_attempts WHERE key = ?');
  const giveBack = db.prepare('UPDATE auth_attempts SET count = MAX(0, count - 1) WHERE key = ?');
  const purgeSteps = db.prepare('DELETE FROM auth_totp_steps WHERE expires_at <= ?');
  const lastStep = db.prepare('SELECT step FROM auth_totp_steps WHERE username = ?');
  const useStep = db.prepare(`INSERT INTO auth_totp_steps (username, step, expires_at) VALUES (?, ?, ?)
    ON CONFLICT (username) DO UPDATE SET step = excluded.step, expires_at = excluded.expires_at WHERE excluded.step > step`);
  const purgePending = db.prepare('DELETE FROM auth_pending_logins WHERE expires_at <= ?');
  const pendingTotal = db.prepare('SELECT COUNT(*) AS total FROM auth_pending_logins');
  const addPending = db.prepare('INSERT INTO auth_pending_logins (key, payload, expires_at) VALUES (?, ?, ?)');
  const claimPending = db.prepare(`UPDATE auth_pending_logins SET used = 1 WHERE key = ? AND used = 0
    RETURNING payload, expires_at AS expiresAt`);
  const removePending = db.prepare('DELETE FROM auth_pending_logins WHERE key = ?');

  return {
    // Conta un tentativo per ogni chiave [chiave, limite] solo se nessuna è al limite. False se il tentativo va respinto.
    takeAttempt(entries, { now, windowMs, capacity }) {
      return atomic(() => {
        purgeAttempts.run(now);
        const counts = entries.map(([key]) => attempt.get(key)?.count ?? null);
        if (entries.some(([, limit], index) => (counts[index] ?? 0) >= limit)) return false;
        if (counts.includes(null) && attemptTotal.get().total >= capacity - 1) return false;
        for (const [key] of entries) addAttempt.run(key, now + windowMs);
        return true;
      });
    },
    // Accesso riuscito: azzera la prima chiave e restituisce il tentativo alle altre.
    settleAttempt([first, ...others]) {
      atomic(() => {
        clearAttempt.run(first);
        for (const key of others) giveBack.run(key);
      });
    },
    lastTotpStep: username => lastStep.get(username)?.step,
    // True solo per chi usa il passo per primo.
    useTotpStep(username, step, now) {
      purgeSteps.run(now);
      return useStep.run(username, step, now + 10 * 60_000).changes === 1;
    },
    pending: {
      add(key, payload, { now, lifetime, capacity, previous }) {
        return atomic(() => {
          purgePending.run(now);
          if (previous) removePending.run(previous);
          if (pendingTotal.get().total >= capacity) return false;
          addPending.run(key, JSON.stringify(payload), now + lifetime);
          return true;
        });
      },
      // Un passaggio si usa una volta sola, in un solo processo.
      claim(key) {
        const row = key ? claimPending.get(key) : undefined;
        return row ? { ...JSON.parse(row.payload), expiresAt: row.expiresAt } : null;
      },
      // True se il passaggio esisteva ancora: un'uscita nel frattempo lo ha tolto.
      finish: key => key ? removePending.run(key).changes === 1 : false,
    },
  };
}

// Archivio in memoria, per i test e per l'avvio senza database.
export const memoryAuthState = () => attachAuthState(new DatabaseSync(':memory:'));
