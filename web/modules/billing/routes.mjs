import { plainMoney } from '../agenda/public/currency.mjs';
import { translateValue } from '../agenda/public/i18n.mjs';
import { CommunicationError } from '../communications/settings.mjs';
import { BillingError, fillTemplate } from './store.mjs';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const pattern = new RegExp(`^/api/account/billing(?:/(preview|generate|send|settings|collections|prepare|billing-type|dunning|statements)(?:/(${uuid}))?)?$`);

/** Testo dell'e-mail: introduzione, un blocco per ogni membro, totali, sollecito e messaggio generale. */
export function statementText(content, { translate, studioName = '', fill, currency = 'EUR' }) {
  const money = cents => plainMoney(cents, currency);
  const day = date => date.split('-').reverse().join('/');
  const lines = [fill(translate(content.intro)), ''];
  for (const { patient, statement } of content.members) {
    lines.push(patient.firstName + ' ' + patient.lastName, translate('Saldo iniziale') + ': ' + money(statement.openingCents));
    for (const entry of statement.entries) lines.push(`${day(entry.date)} · ${translateValue(entry.label, translate)} · ${entry.kind === 'payment' ? '-' : ''}${money(entry.amountCents)}`);
    lines.push(translate('Saldo finale') + ': ' + money(statement.closingCents), '');
  }
  lines.push(translate('Saldo totale') + ': ' + money(content.closingCents));
  if (content.insuranceCents) lines.push(translate('Stima dell’assicurazione') + ': ' + money(content.insuranceCents), translate('Importo dovuto') + ': ' + money(content.dueCents));
  for (const extra of [content.messageBold, content.message, content.note, studioName]) if (extra) lines.push('', fill(extra));
  return lines.join('\n');
}

export function createBillingRoutes({ store, json, parseBody, communications, translate }) {
  const { billing } = store;
  const fail = (status, message) => { throw new BillingError(status, message); };

  function deliver(content, permissions, actor) {
    if (content.mode === 'print') return null;
    if (!permissions.includes('messages:send')) fail(403, 'Non hai il permesso di inviare messaggi.');
    communications.requireSender(content.mode);
    const patient = store.patientRegistry.get(content.payer.id);
    const address = communications.patientAddress(patient, content.mode);
    const language = patient.preferredLanguage || 'it-IT';
    const { currency } = store.studio.settings.get();
    const money = cents => plainMoney(cents, currency);
    const fill = template => fillTemplate(template, { nome: patient.firstName + ' ' + patient.lastName, data: content.to.split('-').reverse().join('/'),
      saldo: money(content.closingCents), dovuto: money(content.dueCents) });
    const text = content.mode === 'sms' ? fill(translate(language, content.intro))
      : statementText(content, { fill, currency, translate: label => translate(language, label), studioName: store.studio.profile.get().name });
    return store.messages.sendWithin(patient.id, { kind: 'reply', channel: content.mode, address, subject: content.mode === 'email' ? fill(translate(language, content.subject)) : '', text }, actor);
  }

  return async function handle({ request, response, url, user, permissions, today }) {
    const match = pattern.exec(url.pathname);
    if (!match) return false;
    const [, resource, id] = match;
    const { method } = request;
    const actor = user?.name ?? 'Demo locale';
    const only = (...methods) => { if (!methods.includes(method)) fail(405, 'Metodo non supportato.'); };
    const param = name => url.searchParams.get(name);
    const audit = changes => { response.auditChanges = Object.fromEntries(Object.entries(changes).map(([key, value]) => [key, [null, value]])); };

    if (!resource) {
      only('GET');
      json(response, 200, { today, settings: billing.settings(), dunning: billing.dunning.list(), unsent: billing.unsent() });
    } else if (resource === 'statements' && !id) {
      only('GET');
      json(response, 200, { statements: billing.sent({ from: param('from'), to: param('to') }) });
    } else if (resource === 'statements') {
      only('GET', 'PATCH', 'DELETE');
      response.auditTarget = id;
      if (method === 'GET') json(response, 200, { statement: billing.get(id) });
      else if (method === 'PATCH') {
        const statement = billing.update(id, await parseBody(request));
        audit({ invio: statement.mode, periodo: statement.from + ' → ' + statement.to });
        json(response, 200, { statement });
      } else {
        billing.remove(id, Number(param('version')));
        json(response, 200, { removed: true });
      }
    } else if (resource === 'preview') {
      only('POST');
      json(response, 200, billing.preview(await parseBody(request)));
    } else if (resource === 'generate' || resource === 'prepare') {
      only('POST');
      const body = await parseBody(request);
      const created = resource === 'generate' ? billing.generate(body, actor) : billing.prepare(body.keys, actor);
      audit({ estratti: created.length });
      json(response, 201, { created: created.length, unsent: billing.unsent() });
    } else if (resource === 'send') {
      only('POST');
      const { items } = await parseBody(request);
      if (!Array.isArray(items) || !items.length || items.length > 1000 || items.some(item => typeof item?.id !== 'string' || !Number.isInteger(item.version))) fail(400, 'Scegli gli estratti da inviare.');
      // Ogni estratto ha la propria transazione: quelli senza recapito o già saldati restano da inviare con il motivo.
      const sent = [];
      const failed = [];
      for (const item of items) {
        try {
          sent.push(billing.send(item.id, item.version, content => deliver(content, permissions, actor), actor));
        } catch (error) {
          if (!(error instanceof BillingError || error instanceof CommunicationError)) throw error;
          failed.push({ id: item.id, error: error.message });
        }
      }
      audit({ inviati: sent.length, nonInviati: failed.length });
      json(response, 200, { sent, failed, unsent: billing.unsent() });
    } else if (resource === 'settings') {
      only('PUT');
      const before = billing.settings();
      const settings = billing.saveSettings(await parseBody(request));
      response.auditChanges = Object.fromEntries(Object.keys(settings).filter(key => key !== 'version' && JSON.stringify(before[key]) !== JSON.stringify(settings[key])).map(key => [key, [String(before[key]), String(settings[key])]]));
      json(response, 200, { settings });
    } else if (resource === 'dunning') {
      only(...id ? ['PATCH', 'DELETE'] : ['POST']);
      json(response, 200, { dunning: method === 'DELETE' ? billing.dunning.remove(id, Number(param('version'))) : billing.dunning.save(id, await parseBody(request)) });
    } else if (resource === 'collections') {
      only('GET');
      json(response, 200, billing.collections({ minAge: Number(param('minAge') ?? 0), billingTypeId: param('billingType') ?? '', query: param('query') ?? '' }));
    } else if (resource === 'billing-type') {
      only('PUT');
      // Il tipo di fatturazione è in anagrafica, sulla scheda del garante.
      if (!permissions.includes('patients:write')) fail(403, 'Non hai il permesso di modificare le anagrafiche.');
      const { patientIds, billingTypeId } = await parseBody(request);
      if (!Array.isArray(patientIds) || !patientIds.length || patientIds.length > 500 || typeof billingTypeId !== 'string') fail(400, 'Scegli almeno un conto.');
      if (billingTypeId && !store.studio.definitions.isActive('billing-type', billingTypeId)) fail(400, 'Scegli un tipo di fatturazione disponibile.');
      let changed = 0;
      const failed = [];
      for (const patientId of new Set(patientIds)) {
        const patient = store.patientRegistry.get(patientId);
        if (!patient || patient.billingTypeId === billingTypeId) continue;
        try {
          store.patientRegistry.update(patientId, patient.version, { ...patient, billingTypeId }, user);
          changed += 1;
        } catch (error) {
          if (!(error instanceof TypeError) && !error.status) throw error;
          failed.push({ name: patient.firstName + ' ' + patient.lastName, error: error.message });
        }
      }
      audit({ tipoFatturazione: billingTypeId || '-', schede: changed });
      json(response, 200, { changed, failed });
    } else fail(404, 'Risorsa non trovata.');
    return true;
  };
}
