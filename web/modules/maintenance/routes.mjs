import { BackupError } from './copies.mjs';

const pattern = /^\/api\/maintenance\/backups(?:\/(restore)|\/([A-Za-z0-9][A-Za-z0-9._-]{0,100}\.sqlite)(?:\/(check|restore))?)?$/;

/** Copie di sicurezza (Backup del desktop). Senza un archivio su disco la pagina riceve solo `available: false`. */
export function createBackupRoutes({ backups, json, parseBody, audit }) {
  const fail = (status, message) => { throw new BackupError(status, message); };
  return async function handle({ request, response, url, user }) {
    const match = pattern.exec(url.pathname);
    if (!match) return false;
    const [, pending, name, action] = match;
    const { method } = request;
    const only = (...methods) => { if (!methods.includes(method)) fail(405, 'Metodo non supportato.'); };
    const actor = user?.name ?? 'Demo locale';
    const record = (operation, copy) => { response.auditChanges = { [operation]: [null, copy] }; };
    if (!backups) {
      if (method === 'GET' && !name && !pending) json(response, 200, { available: false });
      else fail(409, 'Le copie richiedono un archivio su disco.');
      return true;
    }
    if (pending) {
      only('DELETE');
      record('ripristino annullato', (await backups.cancelRestore()).name);
    } else if (!name) {
      only('GET', 'POST');
      if (method === 'POST') {
        await parseBody(request, 1024);
        record('copia', (await backups.create(actor)).name);
      }
    } else if (action) {
      only('POST');
      await parseBody(request, 1024);
      record(action === 'check' ? 'controllo' : 'ripristino richiesto', name);
      const counts = action === 'check' ? await backups.check(name) : await backups.requestRestore(name, actor);
      json(response, 200, { ...await backups.list(), checked: { name, ...counts } });
      return true;
    } else {
      only('GET', 'DELETE');
      if (method === 'GET') {
        // Registrato prima dell'invio: anche uno scaricamento interrotto resta nel registro.
        await backups.send(name, response, () => {
          response.auditSilent = true;
          audit({ actor: user?.sub ?? 'demo', operation: 'backup:download', targetId: null, status: 200, changes: { scaricamento: [null, name] } });
        });
        return true;
      }
      record('eliminazione', (await backups.remove(name)).name);
    }
    json(response, method === 'POST' ? 201 : 200, await backups.list());
    return true;
  };
}
