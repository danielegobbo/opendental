import { TaskError } from './error.mjs';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const pattern = new RegExp(`^/api/(?:tasks(?:/(?:(options)|(lists)(?:/(${uuid})(?:/(subscription))?)?|(${uuid})(?:/(notes|copy|read|files)(?:/(${uuid}))?)?))?|(staff-messages)(?:/(options)|/(${uuid}))?|(staff-alerts))$`);
// Allegato di 10 MiB in Base64 con il suo nome.
const maxFileBody = 14 * 1024 * 1024 + 4096;

// Attività, elenchi, messaggi interni e avvisi. Permesso, origine e audit sono già controllati dal server.
export function createTaskRoutes({ store, mode, json, parseBody, backups }) {
  const fail = (status, message) => { throw new TaskError(status, message); };

  // Persone a cui assegnare un'attività o scrivere: account attivi con il permesso, più chi è collegato.
  function peopleWith(permission, me) {
    const others = store.access.users.list(mode === 'demo' ? 'local' : mode)
      .filter(person => person.active && person.sub !== me.sub && mode !== 'demo'
        && store.access.resolve({ sub: person.sub, roles: person.groups }, mode).permissions.includes(permission));
    return [me, ...others.map(({ sub, name }) => ({ sub, name }))].map(({ sub, name }) => ({ id: sub, name }));
  }

  return async function handle({ request, response, url, user, permissions, today }) {
    const match = pattern.exec(url.pathname);
    if (!match) return false;
    const [, options, lists, listId, subscription, taskId, action, fileId, messages, messageOptions, messageId, alerts] = match;
    const { method } = request;
    const only = (...methods) => { if (!methods.includes(method)) fail(405, 'Metodo non supportato.'); };
    const me = { sub: user?.sub ?? 'demo', name: user?.name ?? 'Demo locale' };
    const context = { people: () => peopleWith('tasks:read', me), today };
    const param = name => url.searchParams.get(name) || null;
    const versionOf = () => Number(param('version'));

    if (alerts) {
      only('GET');
      // Controllo periodico della pagina: non riempie il registro.
      response.auditSilent = true;
      const canTasks = permissions.includes('tasks:read');
      const fresh = canTasks ? store.tasks.fresh(me.sub, today) : [];
      json(response, 200, {
        ...(canTasks && { tasks: { ...store.tasks.counts(today), fresh: fresh.length },
          freshTasks: fresh.slice(0, 20).map(({ id, title, activity, dueDate, repeat, patientName, createdBy, assignee, status, doneBy, noteCount }) =>
            ({ id, title, activity, dueDate, repeat, patientName, createdBy, assignee, status, doneBy, noteCount })) }),
        ...(permissions.includes('timeclock:use') && { clock: store.timeclock.status(me.sub).state }),
        ...(permissions.includes('intercom:read') && { messages: store.intercom.waiting(me.sub, (param('stations') ?? '').split(',').filter(Boolean).slice(0, 60)),
          lastConfirmation: store.intercom.lastConfirmation(me.sub) }),
        ...(backups && permissions.includes('backup:create') && { backupOverdue: await backups.overdue() }),
      });
      return true;
    }

    if (messages) {
      if (messageOptions) {
        only('GET');
        json(response, 200, { me: me.sub, people: peopleWith('intercom:read', me) });
      } else if (messageId) {
        only('PATCH');
        await parseBody(request, 1024);
        json(response, 200, { message: store.intercom.ack(messageId, me) });
      } else if (method === 'POST') {
        const message = store.intercom.send(await parseBody(request), me, peopleWith('intercom:read', me));
        response.auditTarget = message.id;
        json(response, 201, { message });
      } else {
        only('GET');
        json(response, 200, { messages: store.intercom.list({ me: me.sub, person: param('person'), days: Number(param('days') ?? 1), acked: param('acked') === '1' }) });
      }
      return true;
    }

    if (options) {
      only('GET');
      json(response, 200, { me: me.sub, people: context.people(), lists: store.tasks.lists.all(me.sub) });
      return true;
    }
    if (lists) {
      if (!listId) {
        only('POST');
        const list = store.tasks.lists.create(await parseBody(request));
        response.auditTarget = list.id;
        response.auditChanges = { elenco: [null, list.name] };
      } else if (subscription) {
        only('PUT');
        store.tasks.lists.subscribe(listId, me.sub, (await parseBody(request)).subscribed);
      } else if (method === 'DELETE') {
        response.auditChanges = { elenco: [store.tasks.lists.remove(listId, versionOf()).name, null] };
      } else {
        only('PATCH');
        const before = store.tasks.lists.get(listId);
        const after = store.tasks.lists.update(listId, await parseBody(request));
        response.auditChanges = Object.fromEntries(['name', 'parentId', 'archived'].filter(key => before[key] !== after[key]).map(key => [key, [before[key], after[key]]]));
      }
      json(response, 200, { lists: store.tasks.lists.all(me.sub) });
      return true;
    }

    if (!taskId) {
      if (method === 'POST') {
        const task = store.tasks.create(await parseBody(request), me, context);
        response.auditTarget = task.patientId ?? task.id;
        json(response, 201, { task });
        return true;
      }
      only('GET');
      const status = param('status') ?? 'open';
      const flag = name => param(name) === '1';
      json(response, 200, {
        tasks: store.tasks.list({
          status: status === 'all' ? null : status, me: me.sub, today, mine: flag('mine'), fresh: flag('fresh'), created: flag('created'),
          patientId: param('patientId'), appointmentId: param('appointmentId'), documentId: param('documentId'), assigneeId: param('assigneeId'),
          listId: param('listId'), priorityId: param('priorityId'), from: param('from'), to: param('to'), q: param('q') ?? '',
        }),
        counts: { ...store.tasks.counts(today), fresh: store.tasks.fresh(me.sub, today).length },
      });
      return true;
    }

    const target = store.tasks.get(taskId);
    if (!target) fail(404, 'Attività non trovata.');
    response.auditTarget = target.patientId ?? taskId;
    if (!action) {
      if (method === 'DELETE') {
        store.tasks.remove(taskId, versionOf());
        response.auditChanges = { attività: [taskId, null] };
        json(response, 200, { removed: true });
      } else if (method === 'PATCH') {
        const task = store.tasks.update(taskId, await parseBody(request), me, context);
        response.auditTarget = task.patientId ?? taskId;
        json(response, 200, { task });
      } else {
        only('GET');
        json(response, 200, store.tasks.detail(taskId, { me: me.sub, today }));
      }
    } else if (action === 'files' && fileId) {
      only('GET', 'DELETE');
      if (method === 'DELETE') {
        json(response, 200, { task: store.tasks.removeFile(taskId, fileId, me) });
        return true;
      }
      const file = store.tasks.file(taskId, fileId);
      if (!file) fail(404, 'Allegato non trovato.');
      // Si scarica sempre: il file di un collega non si apre nella pagina.
      response.writeHead(200, { 'Content-Type': file.mimeType, 'Content-Length': file.content.length,
        'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(file.name.toWellFormed()).replace(/['()*]/g, character =>
          '%' + character.charCodeAt(0).toString(16).toUpperCase()) });
      response.end(file.content);
    } else {
      if (fileId) fail(404, 'Risorsa non trovata.');
      only('POST');
      const body = await parseBody(request, action === 'files' ? maxFileBody : undefined);
      if (action === 'read') {
        store.tasks.read(taskId, me, today);
        json(response, 200, { read: true });
      } else {
        const task = action === 'notes' ? store.tasks.addNote(taskId, body, me, context)
          : action === 'copy' ? store.tasks.copy(taskId, me, today) : store.tasks.addFile(taskId, body, me, today);
        json(response, 201, { task });
      }
    }
    return true;
  };
}
