import { submissionStates } from './queue.mjs';
import { FatturaPaError, requireSdiIssuer } from '../account/fatturapa.mjs';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const claimSubmissionPath = new RegExp('^/api/patients/(' + uuid + ')/insurance/claims/(' + uuid + ')/submission$');
const eligibilityPath = new RegExp('^/api/patients/(' + uuid + ')/insurance/eligibility$');
const invoiceSdiPath = new RegExp('^/api/patients/(' + uuid + ')/account/invoices/(' + uuid + ')/sdi$');

export class SubmissionRouteError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => {
  throw new SubmissionRouteError(status, message);
};

// API degli invii elettronici: pratiche e verifica della copertura (insurance), canale SdI (account).
// connectors: { claim, invoice } creati da createIntermediary; issuer(): cedente della fattura elettronica.
export function createSubmissionRoutes({ store, json, parseBody, connectors = {}, audit, auditAvailable, issuer }) {
  let running;

  // Consegne e verifiche dovute, una sola esecuzione alla volta (timer o «Verifica ora»). Ogni esito va nel registro.
  function run({ now, kind } = {}) {
    if (!auditAvailable()) return Promise.resolve();
    running ??= store.submissions.run({
      connectors, now, kind, canRun: auditAvailable,
      report: row => audit({ actor: 'intermediario', operation: (row.kind === 'claim' ? 'insurance' : 'account') + ':receive',
        targetId: row.patientId, status: ['failed', 'rejected'].includes(row.state) ? 409 : 200 }),
    }).finally(() => { running = undefined; });
    return running;
  }

  const view = (kind, state) => {
    if (state && state !== 'open' && !submissionStates.includes(state)) fail(400, 'Stato dell’invio non valido.');
    return { configured: Boolean(connectors[kind]), submissions: store.submissions.list({ kind, state }), counts: store.submissions.counts(kind),
      heldSince: store.submissions.heldSince(kind), blockedChecks: store.submissions.blockedChecks(kind),
      ...(kind === 'invoice' && { issuer: issuerStatus() }) };
  };

  // Dati fiscali del cedente per l'invio allo SdI: profilo dello studio (Gestione) o variabili d'ambiente, mai i valori dimostrativi.
  function issuerStatus() {
    try {
      const studio = requireSdiIssuer(issuer());
      return { ready: true, name: studio.name, vatNumber: studio.vatNumber, taxRegime: studio.taxRegime };
    } catch (error) {
      if (error instanceof FatturaPaError) return { ready: false, problem: error.message };
      throw error;
    }
  }

  // «Riprendi verifica»: chiede subito l'esito dell'invio indicato e restituisce la riga aggiornata.
  async function checkNow(kind, row) {
    await running;
    await run({ kind });
    return store.submissions.get(row.id);
  }
  const requireConnector = kind => connectors[kind]
    ?? fail(409, kind === 'claim' ? 'Intermediario delle pratiche non configurato.' : 'Intermediario SdI non configurato.');

  const patientOf = id => store.patients.get(id) ?? fail(404, 'Paziente non trovato.');

  // Permessi e audit della chiamata sono già applicati dal server. Restituisce true se la richiesta è stata gestita.
  async function handleStaff(context) {
    try {
      return await route(context);
    } catch (error) {
      if (error instanceof TypeError) fail(400, error.message);
      throw error;
    }
  }

  async function route({ request, response, url, user, changesOf }) {
    const { method } = request;
    const actor = user?.name ?? 'Demo locale';
    const listPath = { '/api/insurance/submissions': 'claim', '/api/account/sdi': 'invoice' }[url.pathname];
    if (listPath) {
      if (method === 'POST') {
        requireConnector(listPath);
        await run({ kind: listPath });
      } else if (method === 'PATCH') {
        const body = await parseBody(request);
        if (body.action !== 'release') fail(400, 'Azione non valida.');
        store.submissions.release(listPath, body.since);
        response.auditChanges = changesOf({ sospesiDal: body.since }, { sospesiDal: null });
      } else if (method !== 'GET') fail(405, 'Metodo non supportato.');
      json(response, 200, view(listPath, url.searchParams.get('state') ?? ''));
      return true;
    }

    const claimMatch = claimSubmissionPath.exec(url.pathname);
    if (claimMatch) {
      const [, patientId, claimId] = claimMatch;
      if (method !== 'POST') fail(405, 'Metodo non supportato.');
      patientOf(patientId);
      const body = await parseBody(request);
      const action = body?.action ?? 'submit';
      const before = store.submissions.history('claim', claimId)[0] ?? null;
      let row;
      if (action === 'submit') {
        requireConnector('claim');
        row = store.electronicClaims.submit(patientId, claimId, body, actor);
      } else {
        if (action === 'check') requireConnector('claim');
        row = store.electronicClaims.change(patientId, claimId, body, actor);
        if (action === 'check') row = await checkNow('claim', row);
      }
      response.auditChanges = changesOf({ invio: before?.state ?? null }, { invio: row.state });
      json(response, action === 'submit' ? 201 : 200, {
        submission: row, claims: decorateClaims(store.insurance.listClaims(patientId, { details: true })),
      });
      return true;
    }

    const eligibilityMatch = eligibilityPath.exec(url.pathname);
    if (eligibilityMatch) {
      const [, patientId] = eligibilityMatch;
      patientOf(patientId);
      if (method === 'POST') {
        const body = await parseBody(request);
        const state = await store.electronicClaims.checkEligibility(patientId, body, connectors.claim, actor);
        response.auditChanges = changesOf({ verifica: null }, { verifica: state });
      } else if (method !== 'GET') fail(405, 'Metodo non supportato.');
      json(response, method === 'POST' ? 201 : 200, {
        configured: Boolean(connectors.claim), checks: store.electronicClaims.eligibility(patientId),
      });
      return true;
    }

    const invoiceMatch = invoiceSdiPath.exec(url.pathname);
    if (invoiceMatch) {
      const [, patientId, invoiceId] = invoiceMatch;
      if (method !== 'POST') fail(405, 'Metodo non supportato.');
      patientOf(patientId);
      const body = await parseBody(request);
      const action = body?.action ?? 'submit';
      if (action === 'recipient') {
        const before = store.account.invoices.get(patientId, invoiceId);
        store.sdi.updateRecipient(patientId, invoiceId, body);
        const after = store.account.invoices.get(patientId, invoiceId);
        const fields = invoice => invoice && Object.fromEntries(['holderTaxCode', 'holderVatNumber', 'holderRecipientCode', 'holderPec',
          'holderStreet', 'holderPostalCode', 'holderCity', 'holderCountry'].map(key => [key, invoice[key]]));
        response.auditChanges = changesOf(fields(before), fields(after));
      } else {
        const before = store.sdi.latest(invoiceId, body?.document ?? 'invoice');
        let row;
        if (action === 'submit') {
          requireConnector('invoice');
          row = store.sdi.submit(patientId, invoiceId, body, { issuer, actor });
        } else {
          if (action === 'check') requireConnector('invoice');
          row = store.sdi.change(patientId, invoiceId, body, actor);
          if (action === 'check') row = await checkNow('invoice', row);
        }
        response.auditChanges = changesOf({ invio: before?.state ?? null, documento: null }, { invio: row.state, documento: row.document });
      }
      json(response, action === 'submit' ? 201 : 200, invoiceList(patientId));
      return true;
    }
    return false;
  }

  function invoiceList(patientId) {
    const list = store.account.invoices.list(patientId);
    return { ...list, invoices: store.sdi.decorate(list.invoices, { configured: Boolean(connectors.invoice) }) };
  }

  const decorateClaims = (claims) => store.electronicClaims.decorate(claims, { configured: Boolean(connectors.claim) });

  return { handleStaff, run, pending: () => running, invoiceList, decorateClaims };
}
