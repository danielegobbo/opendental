import { randomUUID } from 'node:crypto';
import {
  allPermissions, defaultGroups, limitedPermissions, permissionCatalog, personalPermissions, reservedPermissions, withDefinitions,
} from './permissions.mjs';
import { AuthHttpError } from './session.mjs';

// Utenti, gruppi e corrispondenze con i gruppi del provider, nell'archivio dell'applicazione (Gestione › Utenti e gruppi).
// Permessi e stato si rileggono a ogni richiesta: una modifica vale subito anche per le sessioni aperte.
export class AccessError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const usernamePattern = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const managerPermission = 'users:manage';
// L'amministratore conserva sempre l'accesso a questa pagina: serve anche al recupero da file.
const lockedPermissions = new Map([['amministratore', [managerPermission, 'tables:read']]]);
const maximumGroups = 40;
const maximumUsers = 500;

function nameFrom(value, label, maximum) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maximum || /[\p{Cc}\p{Bidi_Control}]/u.test(value)) {
    throw new TypeError(label + ': inserisci un testo di massimo ' + maximum + ' caratteri senza caratteri di controllo.');
  }
  return value.trim();
}

function requireVersion(version) {
  if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('Versione non valida. Aggiorna e riprova.');
}

export function attachAccess(db, write, { sessions } = {}) {
  write(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS auth_groups (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        granted TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(granted)),
        revoked TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(revoked)),
        limits TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(limits)),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS auth_users (
        id TEXT PRIMARY KEY NOT NULL,
        source TEXT NOT NULL CHECK (source IN ('local', 'oidc')),
        sub TEXT NOT NULL,
        username TEXT,
        name TEXT NOT NULL,
        groups TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(groups)),
        password_hash TEXT,
        must_change INTEGER NOT NULL DEFAULT 0 CHECK (must_change IN (0, 1)),
        totp_secret TEXT,
        totp_pending TEXT,
        totp_pending_until INTEGER,
        provider_id TEXT REFERENCES agenda_providers(id),
        active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
        epoch INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        last_login_at TEXT,
        version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
        UNIQUE (source, sub),
        CHECK (source = 'oidc' OR (username IS NOT NULL AND password_hash IS NOT NULL))
      ) STRICT;
      CREATE TABLE IF NOT EXISTS auth_provider_groups (
        name TEXT PRIMARY KEY NOT NULL,
        groups TEXT NOT NULL CHECK (json_valid(groups)),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS auth_settings (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL
      ) STRICT;
    `);
    // Dei gruppi predefiniti si salvano solo le differenze dal codice: un permesso aggiunto in una versione futura
    // arriva anche ai gruppi già modificati.
    const seed = db.prepare('INSERT INTO auth_groups (id, name) VALUES (?, ?) ON CONFLICT DO NOTHING');
    for (const [id, { name }] of defaultGroups) seed.run(id, name);
    // Acquisizione ed esportazione dei documenti sono diventate permessi propri: una sola volta, i gruppi dello studio
    // che già modificavano o consultavano i documenti li ricevono, così nessuno perde quello che poteva fare.
    const once = db.prepare("INSERT INTO auth_settings (key, value) VALUES (?, '1') ON CONFLICT DO NOTHING");
    const grant = db.prepare(`UPDATE auth_groups SET granted = json_insert(granted, '$[#]', $added)
      WHERE EXISTS (SELECT 1 FROM json_each(granted) WHERE value = $held) AND NOT EXISTS (SELECT 1 FROM json_each(granted) WHERE value = $added)`);
    if (once.run('documents-permissions').changes) {
      grant.run({ $added: 'documents:create', $held: 'documents:write' });
      grant.run({ $added: 'documents:export', $held: 'documents:read' });
    }
    // Stessa regola per i report: chi li leggeva continua a vedere tutti gli operatori e a comporre i propri.
    if (once.run('reports-permissions').changes) {
      for (const $added of ['reports:all-providers', 'reports:build']) grant.run({ $added, $held: 'reports:read' });
    }
  });

  const groupRows = db.prepare('SELECT id, name, granted, revoked, limits, version FROM auth_groups ORDER BY rowid');
  const insertGroup = db.prepare('INSERT INTO auth_groups (id, name, granted, limits) VALUES (?, ?, ?, ?)');
  const updateGroup = db.prepare('UPDATE auth_groups SET name = ?, granted = ?, revoked = ?, limits = ?, version = version + 1 WHERE id = ?');
  const deleteGroup = db.prepare('DELETE FROM auth_groups WHERE id = ?');
  const userColumns = `id, source, sub, username, name, groups, password_hash AS passwordHash, must_change AS mustChange,
    totp_secret AS totpSecret, totp_pending AS totpPending, totp_pending_until AS totpPendingUntil, provider_id AS providerId,
    active, epoch, created_at AS createdAt, last_login_at AS lastLoginAt, version`;
  const userRows = db.prepare(`SELECT ${userColumns} FROM auth_users WHERE source = ? ORDER BY name COLLATE NOCASE, sub`);
  const userById = db.prepare(`SELECT ${userColumns} FROM auth_users WHERE id = ?`);
  const userBySub = db.prepare(`SELECT ${userColumns} FROM auth_users WHERE source = ? AND sub = ?`);
  const userTotal = db.prepare('SELECT COUNT(*) AS total FROM auth_users WHERE source = ?');
  const insertUser = db.prepare(`INSERT INTO auth_users (id, source, sub, username, name, groups, password_hash, must_change, totp_secret,
    provider_id, created_at) VALUES (?, 'local', ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateUser = db.prepare('UPDATE auth_users SET name = ?, groups = ?, provider_id = ?, active = ?, version = version + 1 WHERE id = ?');
  const closeSessions = db.prepare('UPDATE auth_users SET epoch = epoch + 1 WHERE id = ?');
  const setPassword = db.prepare(`UPDATE auth_users SET password_hash = ?, must_change = ?, epoch = epoch + 1, version = version + 1 WHERE id = ?`);
  const setTotp = db.prepare(`UPDATE auth_users SET totp_secret = ?, totp_pending = NULL, totp_pending_until = NULL,
    epoch = epoch + 1, version = version + 1 WHERE id = ?`);
  const setPendingTotp = db.prepare('UPDATE auth_users SET totp_pending = ?, totp_pending_until = ? WHERE id = ?');
  const loggedIn = db.prepare('UPDATE auth_users SET last_login_at = ? WHERE id = ?');
  const seen = db.prepare(`INSERT INTO auth_users (id, source, sub, name, groups, created_at, last_login_at) VALUES (?, 'oidc', ?, ?, ?, ?, ?)
    ON CONFLICT (source, sub) DO UPDATE SET name = excluded.name, groups = excluded.groups, last_login_at = excluded.last_login_at`);
  const provider = db.prepare('SELECT id FROM agenda_providers WHERE id = ?');
  const mappingRows = db.prepare('SELECT name, groups, version FROM auth_provider_groups ORDER BY name');
  const saveMapping = db.prepare(`INSERT INTO auth_provider_groups (name, groups) VALUES (?, ?)
    ON CONFLICT (name) DO UPDATE SET groups = excluded.groups, version = version + 1`);
  const deleteMapping = db.prepare('DELETE FROM auth_provider_groups WHERE name = ?');
  const setting = db.prepare('SELECT value FROM auth_settings WHERE key = ?');
  const saveSetting = db.prepare('INSERT INTO auth_settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value');
  const tokenGroups = db.prepare(`SELECT 1 FROM api_tokens, json_each(api_tokens.roles) AS role
    WHERE role.value = ? AND revoked_at IS NULL AND expires_at > ? LIMIT 1`);

  // ---- Gruppi -------------------------------------------------------------------------------------------------------

  function readGroups() {
    return new Map(groupRows.all().map(row => {
      const defaults = defaultGroups.get(row.id)?.permissions ?? [];
      const revoked = JSON.parse(row.revoked);
      const permissions = [...new Set([...defaults, ...JSON.parse(row.granted)])].filter(id => !revoked.includes(id) && allPermissions.includes(id));
      const limits = JSON.parse(row.limits);
      return [row.id, {
        id: row.id, name: row.name, builtin: defaultGroups.has(row.id), permissions, limits, version: row.version,
        customized: defaultGroups.has(row.id) && (row.granted !== '[]' || row.revoked !== '[]' || row.limits !== '{}'),
      }];
    }));
  }

  // Permessi sommati dei gruppi; per i permessi con limite vale il gruppo che concede più giorni.
  function grantsOf(groupIds, { api = false, groups = readGroups() } = {}) {
    const held = groupIds.map(id => groups.get(id)).filter(Boolean);
    const permissions = [...new Set(held.flatMap(group => group.permissions))].filter(id => !api || !(reservedPermissions.includes(id) || personalPermissions.includes(id)));
    const limits = {};
    for (const permission of limitedPermissions) {
      const days = held.filter(group => group.permissions.includes(permission)).map(group => group.limits[permission] ?? Infinity);
      if (days.length && Number.isFinite(Math.max(...days))) limits[permission] = Math.max(...days);
    }
    return { permissions: withDefinitions(permissions), limits };
  }

  // Gruppi dell'applicazione da quelli del provider: la corrispondenza salvata, altrimenti i soli nomi predefiniti.
  function mappedGroups(names) {
    const mappings = new Map(mappingRows.all().map(row => [row.name, JSON.parse(row.groups)]));
    return [...new Set(names.flatMap(name => mappings.get(name) ?? (defaultGroups.has(name) ? [name] : [])))];
  }

  const groupsOf = (source, names) => source === 'oidc' ? mappedGroups(names) : names;

  // Gruppi e permessi attuali dell'utente di una richiesta. Una persona bloccata non ha più accesso.
  function resolve(user, source) {
    if (user.api) return { active: true, groups: user.roles, ...grantsOf(user.roles, { api: true }) };
    const row = userBySub.get(source, user.sub);
    const groups = groupsOf(source, user.roles);
    return { active: !row || row.active === 1, groups, providerId: row?.providerId ?? null, ...grantsOf(groups) };
  }

  function groupIds(value, groups) {
    if (!Array.isArray(value) || value.length > maximumGroups || new Set(value).size !== value.length
      || value.some(id => typeof id !== 'string' || !groups.has(id))) throw new TypeError('Scegli gruppi esistenti, senza ripetizioni.');
    return [...value];
  }

  // Ogni modifica passa da qui. Nella stessa transazione si controlla che resti almeno una persona attiva che può
  // gestire gli accessi e che chi modifica non aumenti i propri permessi (o i giorni concessi).
  function guarded({ actor, source }, operation) {
    return write(() => {
      const current = () => {
        const row = userBySub.get(source, actor.sub);
        if (row && row.active !== 1) return { permissions: [], limits: {} };
        return grantsOf(groupsOf(source, row?.source === 'local' ? JSON.parse(row.groups) : actor.roles));
      };
      const before = current();
      if (!before.permissions.includes(managerPermission)) throw new AccessError(403, 'Operazione non consentita per il tuo ruolo.');
      const result = operation();
      const after = current();
      const wider = limitedPermissions.some(id => before.permissions.includes(id) && after.permissions.includes(id)
        && (after.limits[id] ?? Infinity) > (before.limits[id] ?? Infinity));
      if (wider || after.permissions.some(id => !before.permissions.includes(id))) {
        throw new AccessError(403, 'Non puoi aumentare i tuoi permessi: chiedi a un altro amministratore.');
      }
      const groups = readGroups();
      const remaining = after.permissions.includes(managerPermission) || userRows.all(source).some(row => row.active === 1
        && grantsOf(groupsOf(source, JSON.parse(row.groups)), { groups }).permissions.includes(managerPermission));
      if (!remaining) throw new AccessError(409, 'Deve restare almeno un utente attivo che può gestire utenti e gruppi.');
      return result;
    });
  }

  function unique(operation, message) {
    try {
      return operation();
    } catch (error) {
      if (error.errcode === 2067 || error.errcode === 1555) throw new AccessError(409, message);
      throw error;
    }
  }

  function permissionValues(id, { permissions, limits = {} }) {
    if (!Array.isArray(permissions) || new Set(permissions).size !== permissions.length
      || permissions.some(permission => !allPermissions.includes(permission))) throw new TypeError('Scegli permessi validi, senza ripetizioni.');
    if (!limits || typeof limits !== 'object' || Array.isArray(limits)
      || Object.entries(limits).some(([permission, days]) => !limitedPermissions.includes(permission)
        || (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)))) {
      throw new TypeError('Il limite va da 1 a 3650 giorni.');
    }
    if (permissions.includes(managerPermission) && !permissions.includes('tables:read')) {
      throw new TypeError('Per gestire utenti e gruppi serve anche la consultazione di Gestione.');
    }
    if (lockedPermissions.get(id)?.some(permission => !permissions.includes(permission))) {
      throw new AccessError(409, 'Il gruppo Amministratore deve poter gestire utenti e gruppi.');
    }
    return {
      permissions,
      limits: Object.fromEntries(Object.entries(limits).filter(([permission, days]) => days !== null && permissions.includes(permission))),
    };
  }

  function currentGroup(id, version) {
    requireVersion(version);
    const group = readGroups().get(id);
    if (!group) throw new AccessError(404, 'Gruppo non trovato.');
    if (group.version !== version) throw new AccessError(409, 'Il gruppo è cambiato. Aggiorna l’elenco e riprova.');
    return group;
  }

  const groups = {
    list: () => [...readGroups().values()],
    create(body, context) {
      const name = nameFrom(body.name, 'Nome del gruppo', 60);
      const { permissions, limits } = permissionValues(null, body);
      return guarded(context, () => {
        if (readGroups().size >= maximumGroups) throw new AccessError(409, 'Puoi configurare al massimo 40 gruppi.');
        const id = randomUUID();
        unique(() => insertGroup.run(id, name, JSON.stringify(permissions), JSON.stringify(limits)), 'Esiste già un gruppo con questo nome.');
        return { before: null, after: readGroups().get(id) };
      });
    },
    update(id, body, context) {
      return guarded(context, () => {
        const before = currentGroup(id, body.version);
        // Il nome dei gruppi predefiniti è fisso: serve a riconoscerli nei documenti e nel provider.
        const name = before.builtin ? before.name : nameFrom(body.name, 'Nome del gruppo', 60);
        const { permissions, limits } = permissionValues(id, body);
        const defaults = defaultGroups.get(id)?.permissions ?? [];
        unique(() => updateGroup.run(name, JSON.stringify(permissions.filter(item => !defaults.includes(item))),
          JSON.stringify(defaults.filter(item => !permissions.includes(item))), JSON.stringify(limits), id), 'Esiste già un gruppo con questo nome.');
        return { before, after: readGroups().get(id) };
      });
    },
    restore(id, version, context) {
      return guarded(context, () => {
        const before = currentGroup(id, version);
        if (!before.builtin) throw new AccessError(409, 'Solo i gruppi predefiniti si possono ripristinare.');
        updateGroup.run(before.name, '[]', '[]', '{}', id);
        return { before, after: readGroups().get(id) };
      });
    },
    remove(id, version, context) {
      return guarded(context, () => {
        const before = currentGroup(id, version);
        if (before.builtin) throw new AccessError(409, 'Un gruppo predefinito non si può eliminare.');
        if (userRows.all('local').some(row => JSON.parse(row.groups).includes(id))
          || mappingRows.all().some(row => JSON.parse(row.groups).includes(id)) || tokenGroups.get(id, new Date().toISOString())) {
          throw new AccessError(409, 'Il gruppo è assegnato a utenti, token o gruppi del provider: toglilo prima di eliminarlo.');
        }
        deleteGroup.run(id);
        return { before, after: null };
      });
    },
  };

  // ---- Gruppi del provider OIDC -------------------------------------------------------------------------------------

  const providerGroups = {
    list: () => mappingRows.all().map(row => ({ ...row, groups: JSON.parse(row.groups) })),
    // Salva la corrispondenza (anche vuota: quel gruppo del provider non dà accesso) oppure la toglie con groups null.
    save({ name: requested, groups: selected, version = null }, context) {
      const name = nameFrom(requested, 'Gruppo del provider', 255);
      return guarded(context, () => {
        const before = providerGroups.list().find(row => row.name === name) ?? null;
        if ((before?.version ?? null) !== version) throw new AccessError(409, 'La corrispondenza è cambiata. Aggiorna l’elenco e riprova.');
        if (selected === null) deleteMapping.run(name);
        else {
          if (!before && mappingRows.all().length >= 100) throw new AccessError(409, 'Puoi configurare al massimo 100 corrispondenze.');
          saveMapping.run(name, JSON.stringify(groupIds(selected, readGroups())));
        }
        return { before, after: providerGroups.list().find(row => row.name === name) ?? null };
      });
    },
  };

  // ---- Utenti -------------------------------------------------------------------------------------------------------

  const publicUser = row => ({
    id: row.id, name: row.name, active: row.active === 1, providerId: row.providerId, lastLoginAt: row.lastLoginAt, version: row.version,
    sub: row.sub,
    ...(row.source === 'local' ? { username: row.username, groups: JSON.parse(row.groups), totp: row.totpSecret !== null, mustChangePassword: row.mustChange === 1 }
      : { providerGroups: JSON.parse(row.groups), groups: mappedGroups(JSON.parse(row.groups)) }),
  });

  function providerFrom(value) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || !provider.get(value)) throw new TypeError('Scegli un operatore dell’agenda esistente.');
    return value;
  }

  function currentUser(id, version, source) {
    requireVersion(version);
    const row = userById.get(id);
    if (!row || row.source !== source) throw new AccessError(404, 'Utente non trovato.');
    if (row.version !== version) throw new AccessError(409, 'L’utente è cambiato. Aggiorna l’elenco e riprova.');
    return row;
  }

  function endSessions(row, scope, except = null) {
    closeSessions.run(row.id);
    sessions?.revoke(scope, row.sub, except);
  }

  // Password e verifica in due passaggi proprie si cambiano dal profilo, dove serve la password attuale.
  function otherUser(row, { actor }) {
    if (row.sub === actor.sub) throw new AccessError(403, 'Per il tuo account usa il Profilo.');
    return row;
  }

  const users = {
    list: source => userRows.all(source).map(publicUser),
    get: id => { const row = userById.get(id); return row ? publicUser(row) : null; },
    create(body, passwordHash, context) {
      const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
      if (!usernamePattern.test(username)) {
        throw new TypeError('Nome utente: da 1 a 64 caratteri tra lettere minuscole, cifre, punto, trattino e trattino basso.');
      }
      const name = nameFrom(body.name, 'Nome visualizzato', 120);
      return guarded(context, () => {
        if (userTotal.get('local').total >= maximumUsers) throw new AccessError(409, 'Puoi configurare al massimo 500 utenti.');
        const id = randomUUID();
        unique(() => insertUser.run(id, 'local:' + username, username, name, JSON.stringify(groupIds(body.groups, readGroups())), passwordHash, 1, null,
          providerFrom(body.providerId), new Date().toISOString()), 'Il nome utente è già in uso.');
        return { before: null, after: users.get(id) };
      });
    },
    update(id, body, context) {
      return guarded(context, () => {
        const row = currentUser(id, body.version, context.source);
        const before = publicUser(row);
        if (typeof body.active !== 'boolean') throw new TypeError('Indica se l’utente è attivo.');
        if (!body.active && row.sub === context.actor.sub) throw new AccessError(403, 'Non puoi disattivare il tuo account.');
        // Con un provider esterno nome e gruppi arrivano dal provider: qui si cambiano solo stato e operatore.
        const local = row.source === 'local';
        updateUser.run(local ? nameFrom(body.name, 'Nome visualizzato', 120) : row.name,
          local ? JSON.stringify(groupIds(body.groups, readGroups())) : row.groups, providerFrom(body.providerId), Number(body.active), id);
        if (!body.active) endSessions(row, context.scope);
        return { before, after: users.get(id) };
      });
    },
    resetPassword(id, version, passwordHash, context) {
      return guarded(context, () => {
        const row = otherUser(currentUser(id, version, 'local'), context);
        setPassword.run(passwordHash, 1, id);
        endSessions(row, context.scope);
        return { before: publicUser(row), after: users.get(id) };
      });
    },
    resetTotp(id, version, context) {
      return guarded(context, () => {
        const row = otherUser(currentUser(id, version, 'local'), context);
        setTotp.run(null, id);
        endSessions(row, context.scope);
        return { before: publicUser(row), after: users.get(id) };
      });
    },
    revokeSessions(id, context) {
      return guarded(context, () => {
        const row = userById.get(id);
        if (!row || row.source !== context.source) throw new AccessError(404, 'Utente non trovato.');
        endSessions(row, context.scope);
        return users.get(id);
      });
    },
  };

  // ---- Accesso locale -----------------------------------------------------------------------------------------------

  // Elenco degli account usato da auth/local.mjs. `credentials` è la versione delle credenziali: se cambia, le sessioni decadono.
  const directory = {
    managed: true,
    find(username) {
      const row = userBySub.get('local', 'local:' + username);
      return row ? { ...row, active: row.active === 1, mustChange: row.mustChange === 1, roles: JSON.parse(row.groups) } : null;
    },
    loggedIn: (account, now) => { loggedIn.run(new Date(now).toISOString(), account.id); },
    // Le modifiche dal profilo valgono solo se le credenziali sono ancora quelle verificate (epoch).
    changePassword: (account, passwordHash) => write(() => userById.get(account.id)?.epoch === account.epoch
      && setPassword.run(passwordHash, 0, account.id).changes === 1),
    startTotp: (account, secret, until) => write(() => userById.get(account.id)?.epoch === account.epoch
      && setPendingTotp.run(secret, until, account.id).changes === 1),
    // Un nuovo segreto si salva solo se è ancora quello in attesa e non è scaduto; `recordStep` segna usato il codice di conferma.
    saveTotp: (account, secret, { now, recordStep } = {}) => write(() => {
      const current = userById.get(account.id);
      if (current?.epoch !== account.epoch) return false;
      if (secret !== null && (current.totpPending !== secret || current.totpPendingUntil <= now)) return false;
      if (setTotp.run(secret, account.id).changes !== 1) return false;
      recordStep?.();
      return true;
    }),
  };

  // Prima apertura: gli account del file entrano nell'archivio una volta sola, anche con due processi insieme.
  // Da quel momento vale l'archivio: il file non riattiva utenti e non riporta password precedenti.
  function importAccounts(accounts) {
    return write(() => {
      if (setting.get('local-import') || userTotal.get('local').total) {
        return { imported: 0, ignored: accounts.filter(item => !userBySub.get('local', 'local:' + item.username)).map(item => item.username) };
      }
      const now = new Date().toISOString();
      for (const { username, name, roles, passwordHash, totpSecret } of accounts) {
        insertUser.run(randomUUID(), 'local:' + username, username, name, JSON.stringify(roles), passwordHash, 0, totpSecret ?? null, null, now);
      }
      saveSetting.run('local-import', now);
      return { imported: accounts.length, ignored: [] };
    });
  }

  // Recupero esplicito di un account dal file (recover-account.mjs): riattiva l'utente con password e verifica del file,
  // aggiunge i gruppi del file e chiude le sessioni. La password del file va cambiata al primo accesso.
  function recoverAccount({ username, name, roles, passwordHash, totpSecret }, scope = 'odw-local-session') {
    return write(() => {
      const row = userBySub.get('local', 'local:' + username);
      if (!row) {
        const id = randomUUID();
        insertUser.run(id, 'local:' + username, username, name, JSON.stringify(roles), passwordHash, 1, totpSecret ?? null, null, new Date().toISOString());
        return { before: null, after: users.get(id) };
      }
      const before = publicUser(row);
      setPassword.run(passwordHash, 1, row.id);
      setTotp.run(totpSecret ?? null, row.id);
      updateUser.run(row.name, JSON.stringify([...new Set([...JSON.parse(row.groups), ...roles])]), row.providerId, 1, row.id);
      endSessions(row, scope);
      return { before, after: users.get(row.id) };
    });
  }

  // Persona autenticata dal provider: entra nell'elenco; se è stata bloccata in Gestione non riceve una sessione.
  function recordPerson({ sub, name, roles }) {
    const now = new Date().toISOString();
    write(() => seen.run(randomUUID(), sub, name, JSON.stringify(roles), now, now));
    if (userBySub.get('oidc', sub).active !== 1) throw new AuthHttpError(403, 'Accesso sospeso. Rivolgiti all’amministratore.');
  }

  return {
    catalog: permissionCatalog, limitedPermissions, groups, providerGroups, users, directory, resolve, grantsOf,
    importAccounts, recoverAccount, recordPerson, hasLocalUsers: () => userTotal.get('local').total > 0,
    // Gruppi assegnabili a un token: quelli senza permessi di amministrazione.
    tokenGroups: () => groups.list().filter(group => !group.permissions.some(id => reservedPermissions.includes(id))),
  };
}

// Prima e dopo per l'audit: una voce per modulo con i permessi concessi, così l'elenco resta leggibile e completo.
export function groupChanges(before, after) {
  const changes = {};
  for (const { id, permissions } of permissionCatalog) {
    const held = group => permissions.map(item => item.id).filter(item => group?.permissions.includes(item))
      .map(item => item.slice(id.length + 1) + (group.limits[item] ? ' (' + group.limits[item] + ' giorni)' : '')).join(', ');
    if (held(before) !== held(after)) changes[id] = [held(before), held(after)];
  }
  if (before?.name !== after?.name) changes.gruppo = [before?.name ?? null, after?.name ?? null];
  return changes;
}
