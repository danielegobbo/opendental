import { randomUUID } from 'node:crypto';
import { plainMoney } from '../agenda/public/currency.mjs';
import { normalizeAddress } from '../communications/address.mjs';
import { textPdf } from '../documents/letters.mjs';
import { DepositError } from './store.mjs';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const pattern = new RegExp(`^/api/account/deposits(?:/(candidates)|/(${uuid})(?:([.]pdf)|/(email))?)?$`);
const originLabels = { claim: 'pratica assicurativa', carrier: 'compagnia', refund: 'rimborso' };

/** Righe di testo della distinta, uguali nel PDF e nell'e-mail. */
export function depositLines(slip, { translate, studioName, methodName, currency = 'EUR' }) {
  const money = cents => plainMoney(cents, currency);
  const day = date => date.split('-').reverse().join('/');
  const totals = new Map();
  for (const item of slip.items) totals.set(item.method, (totals.get(item.method) ?? 0) + item.amountCents);
  return [
    studioName, `${translate('Data')}: ${day(slip.date)}`,
    slip.bankAccount && `${translate('Conto bancario')}: ${slip.bankAccount}`, slip.batch && `${translate('Numero del lotto')}: ${slip.batch}`,
  ].filter(Boolean).concat('', slip.items.map(item => [day(item.date), item.name, originLabels[item.origin] && translate(originLabels[item.origin]),
    methodName(item.method), item.reference, money(item.amountCents)].filter(Boolean).join(' · ')), '',
  [...totals].map(([method, cents]) => `${methodName(method)}: ${money(cents)}`), `${translate('Totale del versamento')}: ${money(slip.totalCents)}`,
  slip.note ? ['', slip.note] : []).map(line => line.replace(/\s*[\r\n]+\s*/g, ' '));
}

export function createDepositRoutes({ store, json, parseBody, communications, gateways }) {
  const { deposits } = store;
  const fail = (status, message) => { throw new DepositError(status, message); };
  const summary = slip => ({ numero: slip.number, data: slip.date, totale: slip.totalCents, incassi: slip.itemCount });

  return async function handle({ request, response, url, user, translate }) {
    const match = pattern.exec(url.pathname);
    if (!match) return false;
    const [, candidates, id, pdf, email] = match;
    const { method } = request;
    const actor = user?.name ?? 'Demo locale';
    const only = (...methods) => { if (!methods.includes(method)) fail(405, 'Metodo non supportato.'); };
    const param = name => url.searchParams.get(name) ?? '';
    const audit = changes => { response.auditChanges = Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, [null, value]])); };
    const lines = slip => {
      const names = new Map(store.studio.definitions.list('payment-method', { includeInactive: true }).map(item => [item.id, item.name]));
      return depositLines(slip, { currency: store.studio.settings.get().currency, translate, studioName: store.studio.profile.get().name, methodName: value => value ? translate(names.get(value) ?? value) : translate('Metodo non indicato') });
    };
    const title = slip => `${translate('Distinta di versamento')} ${slip.number}`;

    if (candidates) {
      only('GET');
      json(response, 200, deposits.candidates({ from: param('from'), to: param('to'), methods: url.searchParams.getAll('method'), origin: param('origin'), query: param('query'), depositId: param('deposit') }));
      return true;
    }
    if (!id) {
      only('GET', 'POST');
      if (method === 'GET') json(response, 200, { ...deposits.options(), ...deposits.list({ from: param('from'), to: param('to') }) });
      else {
        const slip = deposits.create(await parseBody(request, 131_072), actor);
        response.auditTarget = slip.id;
        audit(summary(slip));
        json(response, 201, { slip });
      }
      return true;
    }
    response.auditTarget = id;
    if (pdf) {
      only('GET');
      const slip = deposits.get(id);
      const content = textPdf(title(slip), lines(slip));
      response.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': content.length, 'Content-Disposition': `attachment; filename="distinta-${slip.number}.pdf"` });
      response.end(content);
    } else if (email) {
      only('POST');
      const body = await parseBody(request);
      const address = normalizeAddress('email', body?.address);
      if (!address || address.length > 160) fail(400, 'Inserisci un indirizzo e-mail valido.');
      const slip = deposits.get(id);
      communications.requireSender('email');
      try {
        await gateways.email.send({ to: address, subject: [title(slip), store.studio.profile.get().name].filter(Boolean).join(' · '), text: lines(slip).join('\n'), key: randomUUID() });
      } catch {
        fail(502, 'Il gateway e-mail non ha accettato il messaggio. Riprova più tardi.');
      }
      deposits.recordEmail(id, address, actor);
      audit({ invio: address });
      json(response, 200, { slip: deposits.get(id) });
    } else {
      only('GET', 'PATCH', 'DELETE');
      if (method === 'GET') json(response, 200, { slip: deposits.get(id) });
      else if (method === 'PATCH') {
        const before = summary(deposits.get(id));
        const slip = deposits.update(id, await parseBody(request, 131_072));
        const after = summary(slip);
        response.auditChanges = Object.fromEntries(Object.keys(after).filter(key => before[key] !== after[key]).map(key => [key, [before[key], after[key]]]));
        json(response, 200, { slip });
      } else {
        const removed = summary(deposits.remove(id, Number(param('version'))));
        response.auditChanges = Object.fromEntries(Object.entries(removed).map(([key, value]) => [key, [value, null]]));
        json(response, 200, { removed: true });
      }
    }
    return true;
  };
}
