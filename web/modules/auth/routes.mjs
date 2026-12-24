import { AccessError, groupChanges } from './access.mjs';
import { hashChosenPassword } from './local.mjs';
import { groupsPath, profilePath, providerGroupsPath, usersPath } from './permissions.mjs';

const fail = (status, message) => { throw new AccessError(status, message); };

async function input(operation) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof TypeError) fail(400, error.message);
    throw error;
  }
}

// API di Gestione › Utenti e gruppi e del Profilo. Permesso, origine e audit sono già controllati dal server.
export function createAccessRoutes({ store, auth, mode, json, parseBody }) {
  const { access } = store;
  const scope = auth?.sessionScope ?? '';
  const managed = mode === 'oidc' || Boolean(auth?.managed);

  function view(user) {
    const now = Date.now();
    const open = store.sessions.countBySub(scope, now, now - (auth.idleTimeout ?? 0));
    return {
      mode, managed, catalog: access.catalog, limitedPermissions: access.limitedPermissions,
      users: managed ? access.users.list(mode).map(({ sub, ...row }) => ({ ...row, self: sub === user.sub, sessions: open.get(sub) ?? 0 })) : [],
      groups: access.groups.list(),
      ...(mode === 'oidc' && { providerGroups: access.providerGroups.list() }),
      providers: store.availability.providers().map(({ id, name, active }) => ({ id, name, active })),
    };
  }

  // Prima e dopo per l'audit: solo dati visibili, con i nomi dei gruppi. Le password non passano mai da qui.
  function userChanges({ before, after }) {
    const names = new Map(access.groups.list().map(group => [group.id, group.name]));
    const shown = row => row && {
      username: row.username, name: row.name, active: row.active, groups: row.groups.map(id => names.get(id) ?? id).join(', '),
      providerId: row.providerId, totp: row.totp, mustChangePassword: row.mustChangePassword,
    };
    const [was, now] = [shown(before), shown(after)];
    return Object.fromEntries(Object.keys(now).map(key => [key, [was?.[key] ?? null, now[key] ?? null]]).filter(([, [a, b]]) => a !== b));
  }

  async function users({ request, response, user }, [, id, action]) {
    const { method } = request;
    const context = { actor: user, source: mode, scope };
    if (method === 'GET' && !id) return 200;
    if (!managed) fail(409, 'Gli utenti di questa istanza non sono gestiti dall’applicazione.');
    if (mode === 'oidc' && (!id || action === 'password' || action === 'totp-reset')) {
      fail(409, 'Utenti, password e verifica in due passaggi si gestiscono nel provider di accesso.');
    }
    const allowed = !id || action ? 'POST' : 'PATCH';
    if (method !== allowed) fail(405, 'Metodo non supportato.');
    const body = await parseBody(request);
    if (id) response.auditTarget = id;
    if (!id) {
      const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
      const passwordHash = await hashChosenPassword(body.password, username);
      const result = access.users.create(body, passwordHash, context);
      response.auditTarget = result.after.id;
      response.auditChanges = userChanges(result);
      return 201;
    }
    if (!action) response.auditChanges = userChanges(access.users.update(id, body, context));
    else if (action === 'sessions') {
      access.users.revokeSessions(id, context);
      response.auditChanges = { sessioni: [null, 'chiuse'] };
    } else if (action === 'totp-reset') response.auditChanges = userChanges(access.users.resetTotp(id, body.version, context));
    else {
      const target = access.users.get(id);
      if (!target) fail(404, 'Utente non trovato.');
      const result = access.users.resetPassword(id, body.version, await hashChosenPassword(body.password, target.username), context);
      response.auditChanges = { ...userChanges(result), password: [null, 'reimpostata'] };
    }
    return 200;
  }

  async function groups({ request, response, user }, [, id, action]) {
    const { method } = request;
    const context = { actor: user, source: mode, scope };
    if (method === 'GET' && !id) return 200;
    const body = await parseBody(request, 16_384);
    let result;
    if (!id && method === 'POST') result = access.groups.create(body, context);
    else if (id && action && method === 'POST') result = access.groups.restore(id, body.version, context);
    else if (id && !action && method === 'PATCH') result = access.groups.update(id, body, context);
    else if (id && !action && method === 'DELETE') result = access.groups.remove(id, body.version, context);
    else fail(405, 'Metodo non supportato.');
    response.auditTarget = (result.after ?? result.before).id;
    response.auditChanges = groupChanges(result.before, result.after);
    return id ? 200 : 201;
  }

  async function providerGroups({ request, response, user }) {
    if (mode !== 'oidc') fail(409, 'I gruppi del provider servono solo con l’accesso OpenID Connect.');
    if (request.method === 'GET') return 200;
    if (request.method !== 'PUT') fail(405, 'Metodo non supportato.');
    const { before, after } = access.providerGroups.save(await parseBody(request, 16_384), { actor: user, source: mode, scope });
    response.auditChanges = { provider: [before?.name ?? null, after?.name ?? null],
      groups: [before?.groups.join(', ') ?? null, after?.groups.join(', ') ?? null] };
    return 200;
  }

  async function profile({ request, response }, [, area]) {
    const { method } = request;
    if (!area) {
      if (method !== 'GET') fail(405, 'Metodo non supportato.');
      return auth.profile.get(request);
    }
    if (area === 'sessions') {
      if (method !== 'DELETE') fail(405, 'Metodo non supportato.');
      response.auditChanges = { sessioni: [null, 'chiuse'] };
      return auth.profile.closeOtherSessions(request);
    }
    if (method !== 'POST') fail(405, 'Metodo non supportato.');
    const body = await parseBody(request);
    if (area === 'password') {
      const result = await auth.profile.changePassword(request, response, body);
      response.auditChanges = { password: [null, 'cambiata'] };
      return result;
    }
    if (body.action === 'start') return auth.profile.startTotp(request, body);
    if (body.action !== 'confirm' && body.action !== 'disable') fail(400, 'Azione non valida.');
    const enabled = body.action === 'confirm';
    const result = enabled ? await auth.profile.confirmTotp(request, response, body) : await auth.profile.disableTotp(request, response, body);
    response.auditChanges = { totp: [!enabled, enabled] };
    return result;
  }

  // True se la richiesta riguarda accessi o profilo ed è stata gestita.
  async function handle(context) {
    const { response, url, user } = context;
    const own = profilePath.exec(url.pathname);
    if (own) {
      json(response, 200, await input(() => profile(context, own)));
      return true;
    }
    for (const [pattern, operation] of [[usersPath, users], [groupsPath, groups], [providerGroupsPath, providerGroups]]) {
      const match = pattern.exec(url.pathname);
      if (!match) continue;
      if (!auth) fail(403, 'Operazione non consentita per il tuo ruolo.');
      const status = await input(() => operation(context, match));
      json(response, status, view(user));
      return true;
    }
    return false;
  }

  return { handle };
}
