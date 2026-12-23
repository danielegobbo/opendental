import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { usernamePattern } from './access.mjs';
import { defaultGroups } from './permissions.mjs';
import { AuthHttpError, createSessionStore, defaultIdleTimeout, memorySessions, sessionLifetime } from './session.mjs';
import { base32Decode, generateTotpSecret, totpSecretPattern, totpUri, verifyTotp } from './totp.mjs';

const derive = promisify(scrypt);
const hashPattern = /^([a-f0-9]{32}):([a-f0-9]{128})$/;
const passwordLimit = 256;
const attemptWindow = 5 * 60_000;
// Il limite stretto vale per nome utente e indirizzo: da un altro indirizzo non si blocca l'utente legittimo.
// Il limite per il solo nome utente è più largo e frena i tentativi distribuiti.
const attemptLimit = 5;
const accountAttemptLimit = 30;
const attemptCapacity = 1024;
const pendingTotpLifetime = 10 * 60_000;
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

// Password scelta nell'applicazione: oltre alla lunghezza, non può essere banale né contenere il nome utente.
export async function hashChosenPassword(password, username) {
  if (typeof password === 'string' && password.length >= 15 && (new Set(password).size < 5
    || (username.length >= 4 && password.toLowerCase().includes(username)))) {
    throw new TypeError('Scegli una password con almeno 5 caratteri diversi e senza il nome utente.');
  }
  return hashLocalPassword(password);
}

async function matches(password, passwordHash) {
  const [, salt, key] = hashPattern.exec(passwordHash);
  const valid = typeof password === 'string' && password.length <= passwordLimit;
  return timingSafeEqual(await passwordKey(valid ? password : '', Buffer.from(salt, 'hex')), Buffer.from(key, 'hex')) && valid;
}

// Controlla il contenuto del file degli account: solo gruppi predefiniti, nomi utente distinti e hash validi.
export function readAccounts(accounts, { requireMfa = false } = {}) {
  if (!Array.isArray(accounts) || accounts.length === 0) {
    throw new TypeError('Il file degli account locali deve contenere almeno un account.');
  }
  const usernames = new Set();
  return accounts.map(account => {
    const { username, name, roles, passwordHash, totpSecret } = account ?? {};
    if (typeof username !== 'string' || !usernamePattern.test(username) || usernames.has(username)
      || typeof name !== 'string' || !name.trim() || name.length > 255 || typeof passwordHash !== 'string' || !hashPattern.test(passwordHash)
      || !Array.isArray(roles) || !roles.length || roles.some(role => !defaultGroups.has(role))) {
      throw new TypeError('Il file contiene un account locale non valido o duplicato.');
    }
    if (totpSecret !== undefined && (typeof totpSecret !== 'string' || !totpSecretPattern.test(totpSecret))) {
      throw new TypeError('Il segreto TOTP dell’account ' + username + ' non è valido.');
    }
    if (requireMfa && totpSecret === undefined) {
      throw new TypeError('La verifica in due passaggi è obbligatoria: manca il segreto TOTP dell’account ' + username + '.');
    }
    usernames.add(username);
    return { username, name: name.trim(), roles: [...new Set(roles)], passwordHash, totpSecret: totpSecret ?? null };
  });
}

// Elenco fisso di account, senza archivio: per le prove e per l'accesso senza gestione degli utenti.
function fixedDirectory(accounts) {
  const users = new Map(accounts.map(account => [account.username, { ...account, sub: 'local:' + account.username, active: true, mustChange: false, epoch: 0 }]));
  return { managed: false, find: username => users.get(username) ?? null, loggedIn() {} };
}

// Impronta delle credenziali salvata nella sessione: cambiando password, segreto TOTP o revocando, la sessione decade.
const credentialOf = ({ passwordHash, totpSecret, epoch }) => createHash('sha256')
  .update(passwordHash + '|' + (totpSecret ?? '') + (epoch ? '|' + epoch : '')).digest('base64url').slice(0, 22);

// `source` è l'elenco degli utenti dell'archivio (access.directory) oppure un array di account.
export function createLocalAuth(source, { now = Date.now, idleTimeout = defaultIdleTimeout, requireMfa = false, sessionBackend = memorySessions() } = {}) {
  const directory = Array.isArray(source) ? fixedDirectory(readAccounts(source, { requireMfa })) : source;
  const shared = sessionBackend.state;
  const sessionScope = 'odw-local-session';
  const sessions = createSessionStore({ name: sessionScope, secure: false, now, idleTimeout, backend: sessionBackend });
  // Un utente inesistente o disattivato costa lo stesso tempo di uno attivo.
  const unknownHash = randomBytes(16).toString('hex') + ':' + randomBytes(64).toString('hex');
  let inFlight = 0;

  // Limite dei tentativi condiviso tra i processi; il numero di verifiche contemporanee riguarda solo la CPU di questo processo.
  async function limited(keys, operation) {
    if (inFlight >= 3 || !shared.takeAttempt(keys, { now: now(), windowMs: attemptWindow, capacity: attemptCapacity })) {
      throw new AuthHttpError(429, 'Troppi tentativi di accesso. Riprova tra qualche minuto.');
    }
    inFlight += 1;
    try {
      const result = await operation();
      shared.settleAttempt(keys.map(([key]) => key));
      return result;
    } finally {
      inFlight -= 1;
    }
  }

  // Un codice già usato non vale una seconda volta, nemmeno in un altro processo. Restituisce il passo accettato, oppure null.
  function acceptCode(key, secret, code) {
    const step = verifyTotp(base32Decode(secret), typeof code === 'string' ? code.trim() : '', now(), shared.lastTotpStep(key));
    return step !== null && shared.useTotpStep(key, step, now()) ? step : null;
  }

  // Primo accesso da completare: password provvisoria da cambiare, poi verifica in due passaggi se obbligatoria.
  const setupOf = account => account.mustChange ? 'password' : requireMfa && !account.totpSecret ? 'mfa' : null;
  function publicUser(account) {
    const setup = setupOf(account);
    return Object.freeze({ sub: account.sub, name: account.name, roles: Object.freeze([...account.roles]), ...(setup && { setup }) });
  }

  async function login(request, response, credentials) {
    const { username, password, code } = credentials ?? {};
    const normalized = typeof username === 'string' ? username.trim().toLowerCase() : '';
    const name = usernamePattern.test(normalized) ? normalized : null;
    return limited([[(name ?? '') + '|' + (request.socket?.remoteAddress ?? ''), attemptLimit], [(name ?? '') + '|*', accountAttemptLimit]], async () => {
      const account = name && directory.find(name);
      const valid = await matches(password, account?.passwordHash ?? unknownHash);
      if (!valid || !account?.active) throw new AuthHttpError(401, 'Nome utente o password non validi.');
      // Con la verifica in due passaggi la password da sola non basta.
      if (account.totpSecret) {
        if (code === undefined || code === '') throw new AuthHttpError(401, 'Inserisci il codice di verifica.', { mfaRequired: true });
        if (acceptCode(account.username, account.totpSecret, code) === null) throw new AuthHttpError(401, 'Codice di verifica non valido.', { mfaRequired: true });
      }
      const issuedAt = now();
      sessions.start(request, response, { sub: account.sub, name: account.name, roles: account.roles, credential: credentialOf(account) },
        issuedAt + sessionLifetime, issuedAt);
      directory.loggedIn(account, issuedAt);
      response.writeHead(204).end();
      return publicUser(account);
    });
  }

  function logout(request, response) {
    sessions.clear(request, response);
    response.writeHead(204).end();
  }

  // La sessione salvata vale solo se l'account esiste, è attivo e ha ancora le stesse credenziali; nome e gruppi sono quelli attuali.
  function current(request, options) {
    const saved = sessions.session(request, options);
    if (!saved) return null;
    const account = typeof saved.sub === 'string' && saved.sub.startsWith('local:') ? directory.find(saved.sub.slice(6)) : null;
    if (!account?.active || saved.credential !== credentialOf(account)) {
      sessions.drop(request);
      return null;
    }
    return account;
  }

  function session(request, options) {
    const account = current(request, options);
    return account && publicUser(account);
  }

  // ---- Profilo: password e verifica in due passaggi dell'utente collegato ---------------------------------------------

  function signedIn(request) {
    const account = directory.managed && current(request);
    if (!account) throw new AuthHttpError(401, 'Accedi per continuare.');
    return account;
  }

  // Conferma l'identità con la password attuale (e il codice, se attivo), con un limite di tentativi proprio.
  async function confirm(account, { currentPassword, code }, { withCode = true } = {}) {
    await limited([['profile:' + account.username, attemptLimit]], async () => {
      if (!await matches(currentPassword, account.passwordHash)) throw new AuthHttpError(403, 'La password attuale non è corretta.');
      if (withCode && account.totpSecret && acceptCode(account.username, account.totpSecret, code) === null) throw new AuthHttpError(403, 'Codice di verifica non valido.');
    });
  }

  // Le credenziali sono cambiate: le altre sessioni decadono e quella corrente riceve un nuovo identificativo, con la stessa scadenza.
  function renew(request, response, username) {
    const timing = sessions.timing(request);
    if (!timing) throw new AuthHttpError(401, 'Accedi per continuare.');
    const account = directory.find(username);
    sessions.revokeOthers(request, account.sub);
    sessions.start(request, response, { sub: account.sub, name: account.name, roles: account.roles, credential: credentialOf(account) },
      timing.expiresAt, now());
    return profileOf(account);
  }

  const changed = saved => {
    if (!saved) throw new AuthHttpError(409, 'Le credenziali sono cambiate. Accedi di nuovo e riprova.');
  };
  const profileOf = account => ({
    username: account.username, name: account.name, totp: Boolean(account.totpSecret), totpRequired: requireMfa, setup: setupOf(account),
  });

  const profile = directory.managed ? {
    get: request => profileOf(signedIn(request)),
    async changePassword(request, response, body) {
      const account = signedIn(request);
      // Con la verifica attiva serve anche il codice. Fa eccezione la password provvisoria: il codice è appena servito per entrare
      // e quella sessione permette solo di completare l'accesso.
      await confirm(account, body, { withCode: !account.mustChange });
      if (body.newPassword === body.currentPassword) throw new TypeError('La nuova password deve essere diversa da quella attuale.');
      const passwordHash = await hashChosenPassword(body.newPassword, account.username);
      changed(directory.changePassword(account, passwordHash));
      return renew(request, response, account.username);
    },
    // Primo passaggio: il nuovo segreto resta in attesa finché non arriva un codice valido. Con una verifica già attiva serve
    // anche il codice attuale, così una password rubata non basta a spostarla su un altro telefono.
    async startTotp(request, body) {
      const account = signedIn(request);
      if (account.mustChange) throw new AuthHttpError(409, 'Cambia prima la password provvisoria.');
      await confirm(account, body);
      const secret = generateTotpSecret();
      changed(directory.startTotp(account, secret, now() + pendingTotpLifetime));
      return { secret, uri: totpUri({ secret, account: account.username }) };
    },
    async confirmTotp(request, response, body) {
      const account = signedIn(request);
      if (!account.totpPending || account.totpPendingUntil <= now()) throw new AuthHttpError(409, 'L’attivazione è scaduta. Ricomincia.');
      const step = await limited([['profile-code:' + account.username, attemptLimit]], async () => {
        // Il nuovo segreto ha un proprio contatore: il codice del telefono precedente non consuma il passo.
        // La chiave del contatore è un'impronta: il segreto non finisce nella tabella dei codici usati.
        const key = account.username + '|' + createHash('sha256').update(account.totpPending).digest('hex');
        const accepted = acceptCode(key, account.totpPending, body.code);
        if (accepted === null) throw new AuthHttpError(403, 'Codice di verifica non valido.');
        return accepted;
      });
      // Il codice usato per attivare la verifica non vale poi per accedere.
      changed(directory.saveTotp(account, account.totpPending, { now: now(), recordStep: () => shared.useTotpStep(account.username, step, now()) }));
      return renew(request, response, account.username);
    },
    async disableTotp(request, response, body) {
      const account = signedIn(request);
      if (requireMfa) throw new AuthHttpError(409, 'La verifica in due passaggi è obbligatoria in questo studio.');
      if (!account.totpSecret) throw new AuthHttpError(409, 'La verifica in due passaggi non è attiva.');
      await confirm(account, body);
      changed(directory.saveTotp(account, null));
      return renew(request, response, account.username);
    },
    closeOtherSessions(request) {
      const account = signedIn(request);
      sessions.revokeOthers(request, account.sub);
      return profileOf(account);
    },
  } : null;

  return { login, session, timing: sessions.timing, logout, profile, managed: directory.managed, sessionScope, idleTimeout };
}
