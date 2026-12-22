import { maxMailBody } from './mail-files.mjs';
import { CommunicationError } from './settings.mjs';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const mailPattern = new RegExp(`^/api/mail(?:/(options)|/(${uuid})(?:/files/(${uuid})(?:/(document))?)?)?$`);
const settingsPattern = new RegExp(`^/api/tables/mail(?:/(addresses|texts)(?:/(${uuid}))?)?$`);

/** Posta: elenco, lettura, composizione, allegati e, nelle Tabelle, indirizzi, firme e modelli. */
export function createMailRoutes({ store, gateways, json, parseBody, changesOf }) {
  const { mailbox } = store;
  const fail = (status, message) => { throw new CommunicationError(status, message); };

  async function settingsRoute({ request, response, url }, [, part, id]) {
    const { method } = request;
    const only = (...methods) => { if (!methods.includes(method)) fail(405, 'Metodo non supportato.'); };
    if (!part) {
      only('GET');
      json(response, 200, mailbox.settings.get());
      return;
    }
    if (!id) {
      only('POST');
      const created = mailbox.settings.create(part, await parseBody(request, 65_536));
      response.auditTarget = created.id;
      response.auditChanges = changesOf({}, created);
    } else {
      only('PATCH', 'DELETE');
      response.auditTarget = id;
      if (method === 'PATCH') {
        const { before, after } = mailbox.settings.update(part, id, await parseBody(request, 65_536));
        response.auditChanges = changesOf(before, after);
      } else response.auditChanges = changesOf(mailbox.settings.remove(part, id, Number(url.searchParams.get('version'))), {});
    }
    json(response, id ? 200 : 201, mailbox.settings.get());
  }

  return async function handle(context) {
    const { request, response, url, user } = context;
    const settings = settingsPattern.exec(url.pathname);
    if (settings) {
      await settingsRoute(context, settings);
      return true;
    }
    const match = mailPattern.exec(url.pathname);
    if (!match) return false;
    const [, options, id, fileId, document] = match;
    const { method } = request;
    const only = (...methods) => { if (!methods.includes(method)) fail(405, 'Metodo non supportato.'); };
    const param = name => url.searchParams.get(name) ?? '';
    // Il registro riporta operazione e numero di destinatari, mai indirizzi, nomi o testo.
    const record = changes => { response.auditChanges = Object.fromEntries(Object.entries(changes).filter(([, value]) => value).map(([key, value]) => [key, [null, value]])); };

    if (options) {
      only('GET');
      json(response, 200, { ...mailbox.options(), sending: Boolean(gateways.email) });
    } else if (document) {
      only('POST');
      const saved = mailbox.saveToDocuments(id, fileId);
      response.auditTarget = mailbox.get(id).patientId;
      record({ documento: saved.id });
      json(response, 201, { document: saved });
    } else if (fileId) {
      only('GET');
      const { name, mimeType, content } = mailbox.file(id, fileId);
      const encoded = encodeURIComponent(name).replace(/[!'()*]/g, character => '%' + character.charCodeAt(0).toString(16).toUpperCase());
      response.writeHead(200, { 'Content-Type': mimeType, 'Content-Length': content.length,
        'Content-Disposition': `attachment; filename="allegato"; filename*=UTF-8''${encoded}` });
      response.end(content);
    } else if (id) {
      only('GET', 'PATCH');
      if (method === 'PATCH') {
        const { before, after } = mailbox.changeDelivery(id, await parseBody(request, 4096));
        record({ invio: before.deliveryState + ' → ' + after.deliveryState });
      }
      json(response, 200, { message: mailbox.get(id) });
    } else {
      only('GET', 'POST', 'PATCH');
      if (method === 'GET') {
        const flag = name => param(name) === '1';
        json(response, 200, mailbox.list({ box: param('box') || 'in', channel: param('channel'), patientId: param('patient'), unmatched: flag('unmatched'), unread: flag('unread'), hidden: flag('hidden'),
          withFiles: flag('files'), state: param('state'), from: param('from'), to: param('to'), mailbox: param('mailbox'), address: param('address'), query: param('query'), page: Number(param('page') || 0) }));
      } else if (method === 'POST') {
        if (!gateways.email) fail(409, 'Gateway e-mail non configurato.');
        const message = mailbox.compose(await parseBody(request, maxMailBody), user?.name ?? 'Demo locale');
        response.auditTarget = message.patientId ?? message.id;
        const count = [message.recipients, message.cc, message.bcc].join(',').split(',').filter(part => part.trim()).length;
        record({ destinatari: count, allegati: message.files.length });
        json(response, 201, { message });
      } else {
        const body = await parseBody(request, 16_384);
        const result = mailbox.changeMany(body);
        if (body.ids.length === 1) response.auditTarget = body.ids[0];
        record({ operazione: body.action, messaggi: result.changed, paziente: body.action === 'assign' && (body.patientId ?? 'nessuno') });
        json(response, 200, result);
      }
    }
    return true;
  };
}
