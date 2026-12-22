import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { createEmailGateway } from './gateways.mjs';
import { mailLimits } from './mail-files.mjs';
import { parseAddresses } from './mailbox.mjs';
import { signWebhook } from './routes.mjs';

const secret = 'segreto-di-prova-per-il-webhook-123456';
const pdf = Buffer.from('%PDF-1.4 prova');
const encoded = content => content.toString('base64');

async function setup(context, { statusOf = () => 202, gateway = true } = {}) {
  const store = createAgendaStore();
  const profile = store.studio.profile.get();
  store.studio.profile.save({ ...profile, name: 'Studio Prova', email: 'studio@example.test' });
  const sent = [];
  const email = createEmailGateway({ endpoint: 'https://mail.example.test/send', key: 'k', from: () => store.studio.profile.get().email,
    fetchImpl: async (url, options) => {
      sent.push({ key: options.headers['Idempotency-Key'], ...JSON.parse(options.body) });
      return new Response(null, { status: statusOf(sent.length) });
    } });
  const gateways = gateway ? { email } : {};
  const server = createAgendaServer(store, { gateways, webhookSecret: secret });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const api = async (path, { method = 'GET', body } = {}) => {
    const response = await fetch(origin + path, { method, headers: { Origin: origin, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
    const raw = Buffer.from(await response.arrayBuffer());
    return { status: response.status, headers: response.headers, raw, data: response.headers.get('content-type')?.includes('json') ? JSON.parse(raw) : null };
  };
  const webhook = async (body, { key = secret, timestamp = String(Math.floor(Date.now() / 1000)) } = {}) => {
    const raw = JSON.stringify(body);
    const response = await fetch(origin + '/webhooks/messages', { method: 'POST', body: raw, headers: { 'Content-Type': 'application/json', 'X-Webhook-Timestamp': timestamp, 'X-Webhook-Signature': signWebhook(key, timestamp, raw) } });
    return { status: response.status, data: await response.json() };
  };
  const patient = async (firstName, address, extra = {}) => (await api('/api/patients?include=registration', { method: 'POST', body: { firstName, lastName: 'Prova', birthDate: '1980-01-02', phone: '', email: address, ...extra } })).data.patient;
  return { store, gateways, sent, api, webhook, patient };
}

test('reads addresses in the usual forms and rejects broken ones', () => {
  assert.deepEqual(parseAddresses('Ada <ada@example.test>; bea@example.test, ADA@example.test\n', 'A'), ['ada@example.test', 'bea@example.test']);
  for (const value of ['ada', 'ada@example.test bea@example.test', '<a"b@example.test>', 5]) assert.throws(() => parseAddresses(value, 'A'), { status: 400 });
});

test('receives copies and attachments, searches, and changes read state, patient and visibility', async context => {
  const { store, api, webhook, patient } = await setup(context);
  const ada = await patient('Ada', 'ada@example.test');
  const bea = await patient('Bea', 'bea@example.test');
  const unknown = await webhook({ id: 'm1', channel: 'email', from: 'Lab <lab@example.test>', to: ['studio@example.test', 'Altro <altro@example.test>'], cc: 'collega@example.test; rotto',
    subject: 'È pronta la corona', text: 'Vedi allegato', attachments: [{ name: '../foglio.pdf', contentBase64: encoded(pdf) }, { name: 'finto.pdf', contentBase64: encoded(Buffer.from('MZ')) }, { name: 'rotto.pdf', contentBase64: '%%' }] });
  assert.deepEqual([unknown.status, unknown.data.matched], [200, false]);
  await webhook({ id: 'm2', channel: 'email', from: 'ada@example.test', subject: 'Domanda', text: 'Posso spostare 100% della visita?' });
  assert.equal((await webhook({ id: 'm3', channel: 'email', from: 'x@example.test', text: '' })).status, 400);
  assert.equal((await webhook({ id: 'm3', channel: 'email', from: 'x@example.test', attachments: [{ name: 'solo.pdf', contentBase64: encoded(pdf) }] })).status, 200);

  const list = async query => (await api('/api/mail?' + query)).data;
  const all = await list('');
  assert.deepEqual([all.messages.length, all.unread, all.failed], [3, 3, 0]);
  const lab = all.messages.find(item => item.address === 'lab@example.test');
  const own = all.messages.find(item => item.patientId === ada.id);
  assert.equal(all.messages.find(item => item.address === 'x@example.test').excerpt, '(senza testo)');
  assert.deepEqual([lab.recipients, lab.cc, lab.fileCount], ['studio@example.test, altro@example.test', 'collega@example.test', 2]);
  const ids = async query => (await list(query)).messages.map(item => item.id);
  assert.deepEqual(await ids('query=' + encodeURIComponent('è pronta')), [lab.id]);
  assert.deepEqual(await ids('query=' + encodeURIComponent('100%')), [own.id]);
  assert.deepEqual(await ids('address=COLLEGA'), [lab.id]);
  assert.deepEqual(await ids('mailbox=altro@example.test'), [lab.id]);
  assert.deepEqual(await ids('patient=' + ada.id), [own.id]);
  assert.equal((await ids('files=1')).length, 2);
  assert.equal((await ids('unmatched=1')).length, 2);
  assert.deepEqual(await ids('from=2020-01-01&to=2020-01-02'), []);
  assert.equal((await api('/api/mail?from=2026-02-30')).status, 400);
  assert.equal((await api('/api/mail?box=altro')).status, 400);

  // Lettura: aprire non cambia nulla, lo stato si cambia in entrambi i versi.
  const { message } = (await api('/api/mail/' + lab.id)).data;
  assert.deepEqual(message.files.map(file => [file.name, file.mimeType]), [['foglio.pdf', 'application/pdf'], ['finto.pdf', 'application/octet-stream']]);
  assert.match(message.body, /Allegati non conservati: rotto\.pdf/);
  const file = await api(`/api/mail/${lab.id}/files/${message.files[0].id}`);
  assert.ok(file.raw.equals(pdf));
  assert.match(file.headers.get('content-disposition'), /^attachment; .*foglio\.pdf/);
  assert.equal((await api(`/api/mail/${own.id}/files/${message.files[0].id}`)).status, 404);
  const change = (chosen, action, extra = {}) => api('/api/mail', { method: 'PATCH', body: { ids: chosen, action, ...extra } });
  assert.deepEqual((await change([lab.id, own.id], 'read')).data, { changed: 2 });
  assert.equal((await list('')).unread, 1);
  assert.equal((await list('unread=1')).messages.length, 1);
  await change([own.id], 'unread');
  assert.equal(store.messages.thread(ada.id).unread, 1);

  // Salvataggio nei documenti: solo con un paziente, una volta sola e nei formati ammessi.
  const save = index => api(`/api/mail/${lab.id}/files/${message.files[index].id}/document`, { method: 'POST', body: {} });
  assert.equal((await save(0)).status, 409);
  await change([lab.id, own.id], 'assign', { patientId: bea.id });
  assert.deepEqual([store.messages.thread(ada.id).messages.length, store.messages.thread(bea.id).messages.length], [0, 2]);
  assert.equal((await save(0)).status, 201);
  assert.equal((await save(0)).status, 409);
  assert.equal((await save(1)).status, 400);
  assert.deepEqual(store.documents.list(bea.id).map(item => item.name), ['foglio.pdf']);

  // Nascondere toglie dagli elenchi e dai conteggi; si elimina solo ciò che non riguarda un paziente. Tutto o niente.
  await change([own.id], 'hide');
  assert.deepEqual(await ids('patient=' + bea.id), [lab.id]);
  assert.equal((await ids('hidden=1&patient=' + bea.id)).length, 2);
  assert.equal(store.messages.thread(bea.id).unread, 0);
  await change([own.id], 'show');
  assert.equal((await ids('patient=' + bea.id)).length, 2);
  const stranger = (await ids('unmatched=1'))[0];
  assert.equal((await change([stranger, lab.id], 'delete')).status, 409);
  assert.equal((await ids('unmatched=1')).length, 1);
  assert.equal((await change([stranger], 'delete')).status, 200);
  assert.equal((await api('/api/mail/' + stranger)).status, 404);
  assert.equal((await change([], 'read')).status, 400);
  assert.equal((await change([lab.id], 'assign', { patientId: '00000000-0000-4000-8000-000000000000' })).status, 404);
  await change([lab.id], 'assign', { patientId: null });
  assert.equal((await api('/api/mail/' + lab.id)).data.message.patientId, null);
  const { events } = store.audit.page({});
  assert.ok(events.some(event => event.operation === 'messages:write' && event.changes?.operazione?.[1] === 'assign'));
  assert.doesNotMatch(JSON.stringify(events.filter(event => event.operation.startsWith('messages:'))), /lab@example|È pronta/);
});

test('refuses large webhook bodies without a current signature before reading them', async context => {
  const { webhook, store } = await setup(context);
  const big = { id: 'b1', channel: 'email', from: 'a@example.test', text: 'x', attachments: [{ name: 'a.pdf', contentBase64: encoded(Buffer.concat([pdf, Buffer.alloc(60_000)])) }] };
  assert.equal((await webhook(big, { timestamp: '1' })).status, 401);
  assert.equal((await webhook(big, { key: 'x'.repeat(40) })).status, 401);
  assert.equal(store.mailbox.list().messages.length, 0);
  assert.equal((await webhook(big)).status, 200);
  assert.equal((await webhook(big)).data.duplicate, true);
  const over = { ...big, id: 'b2', attachments: Array.from({ length: mailLimits.files + 1 }, (_, index) => ({ name: index + '.pdf', contentBase64: encoded(pdf) })) };
  assert.equal((await webhook(over)).status, 200);
  assert.equal(store.mailbox.list().messages[0].fileCount, mailLimits.files);
});

test('writes to several people with copies, attachments, chosen sender and forwarding', async context => {
  const { store, gateways, sent, api, webhook, patient } = await setup(context);
  const ada = await patient('Ada', 'ada@example.test');
  const document = store.documents.add(ada.id, { name: 'Piano.pdf', category: 'document', mimeType: 'application/pdf', contentBase64: encoded(pdf) });
  assert.equal((await api('/api/tables/mail/addresses', { method: 'POST', body: { address: 'amministrazione@example.test', name: 'Amministrazione' } })).status, 201);
  const compose = body => api('/api/mail', { method: 'POST', body: { subject: 'Oggetto', text: 'Testo', ...body } });
  const first = await compose({ from: 'amministrazione@example.test', to: 'ada@example.test, lab@example.test', cc: 'collega@example.test, LAB@example.test', bcc: 'archivio@example.test', patientId: ada.id,
    files: [{ name: 'nota.txt', contentBase64: encoded(Buffer.from('ciao')) }], documentIds: [document.id] });
  assert.equal(first.status, 201);
  assert.deepEqual([first.data.message.recipients, first.data.message.cc, first.data.message.deliveryState, first.data.message.kind], ['ada@example.test, lab@example.test', 'collega@example.test', 'pending', 'mail']);
  assert.equal(await store.mailbox.dispatch(gateways.email), 1);
  const { attachments, key, ...payload } = sent[0];
  assert.deepEqual(payload, { from: 'amministrazione@example.test', fromName: 'Amministrazione', to: ['ada@example.test', 'lab@example.test'], cc: ['collega@example.test'], bcc: ['archivio@example.test'], subject: 'Oggetto', text: 'Testo' });
  assert.equal(key, first.data.message.id);
  assert.deepEqual(attachments.map(({ name, mimeType }) => [name, mimeType]), [['nota.txt', 'application/octet-stream'], ['Piano.pdf', 'application/pdf']]);
  const [shown] = store.messages.thread(ada.id).messages;
  assert.deepEqual([shown.deliveryState, shown.files.length], ['sent', 2]);

  // Un solo destinatario senza copie: il gateway riceve il formato di sempre.
  await compose({ to: 'lab@example.test' });
  await store.mailbox.dispatch(gateways.email);
  assert.deepEqual(Object.keys(sent[1]).sort(), ['from', 'fromName', 'key', 'subject', 'text', 'to']);
  assert.deepEqual([sent[1].from, sent[1].to], ['studio@example.test', 'lab@example.test']);

  await webhook({ id: 'f1', channel: 'email', from: 'lab@example.test', text: 'Allego', attachments: [{ name: 'referto.pdf', contentBase64: encoded(pdf) }] });
  const [received] = store.mailbox.list().messages;
  const [file] = store.mailbox.get(received.id).files;
  assert.equal((await compose({ to: 'x@example.test', forwardOf: received.id, forwardFileIds: [file.id] })).data.message.files[0].name, 'referto.pdf');
  assert.equal((await compose({ to: 'x@example.test', forwardOf: first.data.message.id, forwardFileIds: [file.id] })).status, 404);

  const refused = [[{ to: '' }, 400], [{ to: 'x' }, 400], [{ to: 'x@example.test', from: 'falso@example.test' }, 400], [{ to: 'x@example.test', subject: '' }, 400], [{ to: 'x@example.test', text: ' ' }, 400],
    [{ to: 'x@example.test', documentIds: [document.id] }, 404], [{ to: 'x@example.test', files: [{ name: 'a.exe', contentBase64: 'AAAA' }] }, 400], [{ to: 'x@example.test', files: [{ name: 'a.pdf', contentBase64: 'AAAA' }] }, 400],
    [{ to: Array.from({ length: 51 }, (_, index) => `u${index}@example.test`).join() }, 400]];
  for (const [body, status] of refused) assert.equal((await compose(body)).status, status, JSON.stringify(body).slice(0, 80));
});

test('retries, cancels and stops messages when the consent is refused', async context => {
  const { store, gateways, sent, api, patient } = await setup(context, { statusOf: () => 500 });
  const now = Math.floor(Date.now() / 60_000);
  const ada = await patient('Ada', 'ada@example.test');
  const compose = body => api('/api/mail', { method: 'POST', body: { subject: 'Oggetto', text: 'Testo', ...body } });
  const { message } = (await compose({ to: 'lab@example.test' })).data;
  for (let turn = 0; turn < 5; turn++) await store.mailbox.dispatch(gateways.email, now + turn * 60);
  assert.equal(sent.length, 5);
  const failed = store.mailbox.get(message.id);
  assert.deepEqual([failed.deliveryState, failed.deliveryError, store.mailbox.list({ box: 'out', state: 'failed' }).failed], ['failed', 'http:500', 1]);
  const act = (action, version) => api('/api/mail/' + message.id, { method: 'PATCH', body: { action, version } });
  assert.equal((await act('retry', failed.queueVersion - 1)).status, 409);
  const retried = (await act('retry', failed.queueVersion)).data.message;
  assert.equal(retried.deliveryState, 'pending');
  assert.equal((await api('/api/mail', { method: 'PATCH', body: { ids: [message.id], action: 'delete' } })).status, 409);
  assert.equal((await act('cancel', retried.queueVersion)).data.message.deliveryState, 'cancelled');

  const waiting = (await compose({ to: 'ada@example.test' })).data.message;
  store.patientRegistry.revokeConsentWithin(ada.id, 'email', { name: 'Prova' });
  await store.mailbox.dispatch(gateways.email, now + 600);
  assert.deepEqual([store.mailbox.get(waiting.id).deliveryState, store.mailbox.get(waiting.id).deliveryError, sent.length], ['cancelled', 'consent', 5]);
  assert.equal((await compose({ to: 'lab@example.test', cc: 'ADA@example.test' })).status, 409);
  // Stesso indirizzo di un familiare che non ha negato il consenso: resta utilizzabile, ma non per chi l'ha negato.
  const bea = await patient('Bea', 'ada@example.test');
  assert.equal((await compose({ to: 'ada@example.test', patientId: bea.id })).status, 201);
  assert.equal((await compose({ to: 'ada@example.test', patientId: ada.id })).status, 409);
});

test('keeps sender addresses, signatures and templates in the tables', async context => {
  const { api, store } = await setup(context, { gateway: false });
  const settings = (path, method, body) => api('/api/tables/mail' + path, { method, body });
  const { addresses: [address] } = (await settings('/addresses', 'POST', { address: 'due@example.test', name: 'Due' })).data;
  assert.equal((await settings('/addresses', 'POST', { address: 'DUE@example.test' })).status, 409);
  assert.equal((await settings('/addresses', 'POST', { address: 'a@example.test, b@example.test' })).status, 400);
  assert.equal((await settings('/texts', 'POST', { kind: 'signature', name: 'Banco', address: 'due@example.test', body: 'Cordiali saluti' })).status, 201);
  assert.equal((await settings('/texts', 'POST', { kind: 'template', name: 'Preventivo', subject: 'Preventivo', body: 'Gentile {nome}' })).status, 201);
  assert.equal((await settings('/texts', 'POST', { kind: 'altro', name: 'X', body: 'Y' })).status, 400);
  await settings('/addresses/' + address.id, 'PATCH', { address: 'tre@example.test', name: 'Tre', version: 1 });
  const { data } = await api('/api/mail/options');
  assert.deepEqual(data.senders.map(item => item.address), ['studio@example.test', 'tre@example.test']);
  assert.deepEqual([data.sending, data.texts.find(item => item.kind === 'signature').address], [false, 'tre@example.test']);
  assert.equal((await api('/api/tables/mail/addresses/' + address.id + '?version=1', { method: 'DELETE' })).status, 409);
  assert.equal((await api('/api/tables/mail/addresses/' + address.id + '?version=2', { method: 'DELETE' })).status, 200);
  assert.equal(store.mailbox.settings.get().texts.find(item => item.kind === 'signature').address, '');
  assert.equal((await api('/api/mail', { method: 'POST', body: { to: 'x@example.test', subject: 'A', text: 'B' } })).status, 409);
});
