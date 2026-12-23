import { ClaimError } from './store.mjs';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const pattern = new RegExp(`^/api/insurance/(?:claims/(status|print|labels|work|batch)|payments(?:/(candidates)|/(${uuid})(?:/(attach|detach|files)(?:/(${uuid}))?)?)?)$`);
// Documento di 10 MiB in Base64 con il suo nome.
const maxFileBody = 14 * 1024 * 1024 + 4096;

/** Pagamenti delle compagnie e operazioni su più pratiche. I permessi sono già controllati dal server. */
export function createInsuranceRoutes({ store, json, parseBody }) {
  const { payments, tools, claimWork } = store.insurance;
  const fail = (status, message) => { throw new ClaimError(status, message); };
  return async function handle(context) {
    try {
      return await run(context);
    } catch (error) {
      // I controlli sui dati assicurativi segnalano i valori non validi con TypeError.
      if (error instanceof TypeError) fail(400, error.message);
      throw error;
    }
  };

  async function run({ request, response, url, user, permissions, translateError, auditClaim }) {
    const match = pattern.exec(url.pathname);
    if (!match) return false;
    const [, claimsAction, candidates, id, action, fileId] = match;
    const { method } = request;
    const actor = user?.name ?? 'Demo locale';
    const only = (...methods) => { if (!methods.includes(method)) fail(405, 'Metodo non supportato.'); };
    const param = name => url.searchParams.get(name) ?? '';
    const audit = changes => { response.auditChanges = Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, [null, value]])); };
    // I pagamenti diventano incassi del paziente: serve anche la scrittura in Contabilità.
    const requireAccount = () => { if (!permissions.includes('account:write')) fail(403, 'Operazione non consentita per il tuo ruolo.'); };

    if (claimsAction) {
      only(claimsAction === 'work' ? 'PUT' : 'POST');
      const body = await parseBody(request, claimsAction === 'batch' ? 350_000 : 65_536);
      if (claimsAction === 'print') json(response, 200, { claims: tools.printable(body?.ids) });
      else if (claimsAction === 'labels') json(response, 200, tools.labels(body?.ids));
      else if (claimsAction === 'work') {
        const changed = claimWork.update(body, (before, after) => {
          auditClaim(after.id, Object.fromEntries(['assigneeId', 'statusId'].filter(key => before[key] !== after[key])
            .map(key => [key, [before[key], after[key]]])));
        });
        audit({ pratiche: changed.length });
        json(response, 200, { changed });
      } else if (claimsAction === 'batch') {
        const results = claimWork.createBatch(body, (id, patientId) => auditClaim(id, { paziente: [null, patientId] }));
        audit({ pazienti: results.length, pratiche: results.reduce((sum, result) => sum + (result.claimIds?.length ?? 0), 0) });
        json(response, 200, { results: results.map(result => result.error ? { ...result, error: translateError(result.error) } : result) });
      } else {
        const { changed, failed } = tools.changeMany(body, actor);
        audit({ operazione: body.action, pratiche: changed.length, nonCambiate: failed.length });
        json(response, 200, { changed, failed: failed.map(item => ({ ...item, error: translateError(item.error) })) });
      }
      return true;
    }
    if (candidates) {
      only('GET');
      json(response, 200, payments.candidates({ carrier: param('carrier'), name: param('name'), number: param('number'), includePaid: param('includePaid') === '1' }));
      return true;
    }
    if (!id) {
      only('GET', 'POST');
      if (method === 'GET') {
        json(response, 200, { payments: payments.list({ from: param('from'), to: param('to'), carrier: param('carrier'), groupId: param('groupId'), state: param('state') || 'all' }) });
        return true;
      }
      const body = await parseBody(request, 65_536);
      if (body?.claims?.length) requireAccount();
      const payment = payments.create(body, actor);
      response.auditTarget = payment.id;
      audit({ compagnia: payment.carrierName, importo: payment.amountCents, pratiche: payment.claimCount });
      json(response, 201, { payment });
      return true;
    }
    response.auditTarget = id;
    if (action === 'files' && fileId) {
      only('GET', 'DELETE');
      if (method === 'DELETE') {
        const { name, payment } = payments.removeFile(id, fileId);
        response.auditChanges = { documento: [name, null] };
        json(response, 200, { payment });
        return true;
      }
      const file = payments.file(id, fileId);
      response.writeHead(200, { 'Content-Type': file.mimeType, 'Content-Length': file.content.length,
        'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(file.name.toWellFormed()).replace(/['()*]/g, character =>
          '%' + character.charCodeAt(0).toString(16).toUpperCase()) });
      response.end(file.content);
      return true;
    }
    if (fileId) fail(404, 'Risorsa non trovata.');
    if (action) {
      only('POST');
      const body = await parseBody(request, action === 'files' ? maxFileBody : 65_536);
      if (action === 'files') {
        const payment = payments.addFile(id, body, actor);
        audit({ documento: body.name });
        json(response, 201, { payment });
        return true;
      }
      if (action === 'attach' || body?.reopen) requireAccount();
      const payment = payments[action](id, body, actor);
      audit({ [action === 'attach' ? 'collegate' : body.reopen ? 'riaperte' : 'scollegate']: body.claims.length, daQuadrare: payment.differenceCents });
      json(response, 200, { payment });
      return true;
    }
    only('GET', 'PATCH', 'DELETE');
    if (method === 'GET') json(response, 200, { payment: payments.get(id) });
    else if (method === 'PATCH') {
      const before = payments.get(id);
      const payment = payments.update(id, await parseBody(request));
      response.auditChanges = Object.fromEntries(['carrierName', 'amountCents', 'receivedOn', 'issuedOn', 'method', 'reference', 'bankBranch', 'groupId', 'note']
        .filter(key => before[key] !== payment[key]).map(key => [key, [before[key], payment[key]]]));
      json(response, 200, { payment });
    } else {
      const removed = payments.remove(id, Number(param('version')));
      response.auditChanges = { compagnia: [removed.carrierName, null], importo: [removed.amountCents, null] };
      json(response, 200, { removed: true });
    }
    return true;
  }
}
