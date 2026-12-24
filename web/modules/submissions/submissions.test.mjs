import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { italianVatValid, recipientInput, requireSdiIssuer, sdiBlock, studioFromEnv } from '../account/fatturapa.mjs';
import { backupDatabase } from '../maintenance/backup.mjs';
import { restoreDatabase } from '../maintenance/restore.mjs';
import { claimsHelp, createIntermediary, IntermediaryError } from './connector.mjs';

// Intermediario simulato: risponde secondo la funzione answer(corpo) e registra le richieste ricevute.
function fakeIntermediary(answer) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), headers: init.headers, body });
    const result = await answer(body, calls.length);
    if (result instanceof Error) throw result;
    const [status, data] = Array.isArray(result) ? result : [200, result];
    return new Response(typeof data === 'string' ? data : JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  };
  return { calls, fetchImpl };
}

async function app(context, intermediaries = {}, file = ':memory:') {
  const store = createAgendaStore(file);
  const server = createAgendaServer(store, { intermediaries });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const tokens = Object.fromEntries(['contabilita', 'reception', 'clinico'].map(role => [role,
    store.apiTokens.create({ name: role, roles: [role], days: 1 }).token]));
  const call = async (path, { role = 'contabilita', method = 'GET', body } = {}) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + path, { method,
      headers: { Authorization: 'Bearer ' + tokens[role], ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  };
  return { store, server, call };
}

function insured(store, { payerId = 'MDEMO01', firstName = 'Ada' } = {}) {
  const patient = store.patientRegistry.register({ firstName, lastName: 'Rossi', birthDate: '1980-05-06', phone: '333 1234567',
    address: 'Via Clinica 3', postalCode: '20100', city: 'Milano', country: 'IT' });
  if (!store.carriers.list().some(carrier => carrier.code === 'MUTUA')) {
    assert.equal(store.carriers.save({ code: 'MUTUA', name: 'Mutua Demo', payerId }), 'saved');
  }
  const coverage = store.insurance.add(patient.id, { insurer: 'Mutua Demo', policy: 'POL-77', coverageBps: 8000, validFrom: '2026-01-01' });
  const coded = store.account.add(patient.id, { kind: 'debit', amountCents: 4000, date: '2026-03-10', procedureCode: 'DEMO-VISITA' });
  return { patient, coverage, coded };
}

test('the HTTPS JSON connector sends key and Idempotency-Key and classifies errors', async () => {
  assert.equal(createIntermediary({ help: claimsHelp }), undefined);
  assert.throws(() => createIntermediary({ endpoint: 'http://intermediario.example/api', key: 'k', help: claimsHelp }), { message: claimsHelp });
  assert.throws(() => createIntermediary({ endpoint: 'https://u:p@intermediario.example/api', key: 'k', help: claimsHelp }), TypeError);
  assert.throws(() => createIntermediary({ endpoint: 'https://intermediario.example/api', help: claimsHelp }), TypeError);
  const answers = [[200, { status: 'received', id: 'R1' }], [503, {}], [422, {}], [429, {}], [200, 'non json'], new TypeError('fetch failed')];
  const fake = fakeIntermediary((body, index) => answers[index - 1]);
  const connector = createIntermediary({ endpoint: 'https://intermediario.example/api', key: 'chiave-di-prova', help: claimsHelp, fetchImpl: fake.fetchImpl });
  assert.deepEqual(await connector.call({ type: 'claim.submit' }, 'id-1'), { status: 'received', id: 'R1' });
  assert.equal(fake.calls[0].headers.Authorization, 'Bearer chiave-di-prova');
  assert.equal(fake.calls[0].headers['Idempotency-Key'], 'id-1');
  for (const [code, permanent] of [['http:503', false], ['http:422', true], ['http:429', false], ['response', false], ['network', false]]) {
    await assert.rejects(connector.call({}, 'x'), error => error instanceof IntermediaryError && error.code === code && error.permanent === permanent);
  }
  let cancelled = false;
  const oversized = new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(256 * 1024 + 1)); },
    cancel() { cancelled = true; },
  });
  const bounded = createIntermediary({ endpoint: 'https://intermediario.example/api', key: 'test', help: claimsHelp,
    fetchImpl: async () => new Response(oversized) });
  await assert.rejects(bounded.call({}, 'big'), { code: 'response' });
  assert.equal(cancelled, true);
});

test('a verification from the SDI screen runs only the invoice queue', async context => {
  const fake = fakeIntermediary(() => ({ status: 'received', id: 'TEST' }));
  const connector = createIntermediary({ endpoint: 'https://intermediario.example/api', key: 'test', help: claimsHelp, fetchImpl: fake.fetchImpl });
  const { store, call } = await app(context, { invoice: connector, claim: connector });
  const { patient } = insured(store);
  const common = { patientId: patient.id, actor: 'Prova' };
  const claim = store.submissions.enqueueWithin({ ...common, kind: 'claim', subjectId: 'claim', document: 'claim', payload: {} });
  store.submissions.enqueueWithin({ ...common, kind: 'invoice', subjectId: 'invoice', document: 'invoice', payload: { fileName: 'prova.xml', xmlBase64: 'eA==' } });
  assert.equal((await call('/api/account/sdi', { method: 'POST' })).status, 200);
  assert.deepEqual(fake.calls.map(event => event.body.type), ['invoice.submit']);
  assert.equal(store.submissions.get(claim.id).state, 'pending');
});

test('submits claims electronically with minimal data, links outcomes to claim states and blocks manual changes', async context => {
  const replies = { submit: [], status: [] };
  const fake = fakeIntermediary(body => (body.type === 'claim.submit' ? replies.submit : replies.status).shift() ?? [500, {}]);
  const claim = createIntermediary({ endpoint: 'https://pratiche.example/v1', key: 'k', help: claimsHelp, fetchImpl: fake.fetchImpl });
  const { store, server, call } = await app(context, { claim });
  const { patient, coverage, coded } = insured(store);
  const base = '/api/patients/' + patient.id + '/insurance/claims';
  const created = await call(base, { method: 'POST', body: { coverageId: coverage.id, entryIds: [coded.id] } });
  assert.equal(created.status, 201);
  let [draft] = created.data.claims;
  assert.deepEqual(draft.electronic, { payerId: 'MDEMO01' });
  // Ruolo senza permesso sulle assicurazioni.
  assert.equal((await call(base + '/' + draft.id + '/submission', { role: 'clinico', method: 'POST', body: { version: draft.version } })).status, 403);
  const queued = await call(base + '/' + draft.id + '/submission', { method: 'POST', body: { version: draft.version } });
  assert.equal(queued.status, 201);
  assert.equal(queued.data.submission.state, 'pending');
  [draft] = queued.data.claims;
  assert.equal(draft.status, 'draft');
  const blocked = await call(base + '/' + draft.id, { method: 'PATCH', body: { action: 'send', version: draft.version } });
  assert.equal(blocked.status, 409);
  assert.match(blocked.data.error, /invio elettronico in corso/);
  assert.equal((await call(base + '/' + draft.id + '/submission', { method: 'POST', body: { version: draft.version } })).status, 409);

  replies.submit.push([200, { status: 'received', id: 'INT-1' }]);
  await server.runSubmissions();
  const [request] = fake.calls;
  assert.deepEqual(request.body, {
    type: 'claim.submit', submission: queued.data.submission.id, payerId: 'MDEMO01',
    member: { policy: 'POL-77', ordinal: 1, lastName: 'Rossi', firstName: 'Ada', birthDate: '1980-05-06' },
    claim: { reference: draft.id, serviceDate: '2026-03-10', totalCents: 4000, lines: [{ code: 'DEMO-VISITA', date: '2026-03-10', amountCents: 4000 }] },
  });
  assert.equal(request.headers['Idempotency-Key'], queued.data.submission.id);
  let [sent] = store.insurance.listClaims(patient.id);
  assert.equal(sent.status, 'sent');
  // Il contenuto inviato non resta nella coda dopo la consegna.
  assert.equal(store.submissions.get(queued.data.submission.id).state, 'submitted');

  // In attesa: nessun cambio; poi rifiuto con motivo → pratica respinta.
  replies.status.push({ status: 'pending' });
  await server.runSubmissions();
  assert.equal(fake.calls.length, 1, 'la verifica aspetta il proprio turno');
  await store.submissions.run({ connectors: { claim }, now: Date.now() + 120_000 });
  assert.equal(fake.calls.at(-1).body.type, 'claim.status');
  assert.equal(fake.calls.at(-1).body.id, 'INT-1');
  replies.status.push({ status: 'rejected', reason: 'Polizza non attiva alla data della prestazione' });
  await store.submissions.run({ connectors: { claim }, now: Date.now() + 3_600_000 });
  [sent] = store.insurance.listClaims(patient.id);
  assert.equal(sent.status, 'denied');
  assert.equal(sent.denialReason, 'Respinta dall’intermediario: Polizza non attiva alla data della prestazione');
  const receipts = store.audit.latest().filter(event => event.operation === 'insurance:receive');
  assert.deepEqual(receipts.map(event => [event.actor, event.targetId]), [['intermediario', patient.id]]);

  // Ripresentazione e nuovo invio accettato.
  const resubmitted = await call(base + '/' + sent.id, { method: 'PATCH', body: { action: 'resubmit', version: sent.version } });
  const fresh = resubmitted.data.claims.find(item => item.status === 'draft');
  await call(base + '/' + fresh.id + '/submission', { method: 'POST', body: { version: fresh.version } });
  replies.submit.push({ status: 'accepted', id: 'INT-2', message: 'Presa in carico' });
  await server.runSubmissions();
  const listed = await call(base);
  const accepted = listed.data.claims.find(item => item.id === fresh.id);
  assert.equal(accepted.status, 'sent');
  assert.equal(accepted.electronic.submission.state, 'accepted');
  assert.equal(accepted.electronic.submission.message, 'Presa in carico');
  // Il pagamento resta registrabile per una pratica accettata.
  const paid = await call(base + '/' + fresh.id, { method: 'PATCH', body: { action: 'pay', version: accepted.version, paidCents: 3200, date: '2026-04-01' } });
  assert.equal(paid.status, 200);
});

test('retries temporary errors, stops on permanent ones and lets staff retry or cancel', async context => {
  const replies = [];
  const fake = fakeIntermediary(() => replies.shift() ?? [503, {}]);
  const claim = createIntermediary({ endpoint: 'https://pratiche.example/v1', key: 'k', help: claimsHelp, fetchImpl: fake.fetchImpl });
  const { store, server, call } = await app(context, { claim });
  const { patient, coverage, coded } = insured(store);
  const base = '/api/patients/' + patient.id + '/insurance/claims';
  const [draft] = (await call(base, { method: 'POST', body: { coverageId: coverage.id, entryIds: [coded.id] } })).data.claims;
  const { submission } = (await call(base + '/' + draft.id + '/submission', { method: 'POST', body: { version: draft.version } })).data;
  await server.runSubmissions();
  let row = store.submissions.get(submission.id);
  assert.deepEqual([row.state, row.attempts, row.lastError], ['pending', 1, 'http:503']);
  assert.ok(Date.parse(row.nextAt) > Date.now());
  replies.push([400, {}]);
  await store.submissions.run({ connectors: { claim }, now: Date.now() + 120_000 });
  row = store.submissions.get(submission.id);
  assert.deepEqual([row.state, row.lastError], ['failed', 'http:400']);
  assert.equal(store.insurance.listClaims(patient.id)[0].status, 'draft');
  // Stale version, then retry and cancel.
  const path = base + '/' + draft.id + '/submission';
  assert.equal((await call(path, { method: 'POST', body: { action: 'retry', submissionId: row.id, version: row.version - 1 } })).status, 409);
  const retried = await call(path, { method: 'POST', body: { action: 'retry', submissionId: row.id, version: row.version } });
  assert.equal(retried.data.submission.state, 'pending');
  const cancelled = await call(path, { method: 'POST', body: { action: 'cancel', submissionId: row.id, version: retried.data.submission.version } });
  assert.equal(cancelled.data.submission.state, 'cancelled');
  assert.equal(cancelled.data.claims[0].electronic.submission.state, 'cancelled');
  const manual = await call(base + '/' + draft.id, { method: 'PATCH', body: { action: 'send', version: cancelled.data.claims[0].version } });
  assert.equal(manual.status, 200);
  // Lease scaduto: una consegna interrotta torna in coda.
  const { patient: other, coverage: otherCoverage, coded: otherCharge } = insured(store, { firstName: 'Bea' });
  const [second] = (await call('/api/patients/' + other.id + '/insurance/claims', { method: 'POST',
    body: { coverageId: otherCoverage.id, entryIds: [otherCharge.id] } })).data.claims;
  const queued = store.electronicClaims.submit(other.id, second.id, { version: second.version }, 'Prova');
  replies.push(new Promise(() => {}));
  const hanging = store.submissions.run({ connectors: { claim } });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(store.submissions.get(queued.id).state, 'sending');
  replies.length = 0;
  replies.push({ status: 'received', id: 'INT-9' });
  await store.submissions.run({ connectors: { claim: createIntermediary({ endpoint: 'https://pratiche.example/v1', key: 'k', help: claimsHelp,
    fetchImpl: fake.fetchImpl }) }, now: Date.now() + 10 * 60_000 });
  assert.equal(store.submissions.get(queued.id).state, 'submitted');
  void hanging;
});

test('only carriers with an electronic identifier can receive claims and eligibility checks', async context => {
  const replies = [];
  const fake = fakeIntermediary(() => replies.shift() ?? new TypeError('fetch failed'));
  const claim = createIntermediary({ endpoint: 'https://pratiche.example/v1', key: 'k', help: claimsHelp, fetchImpl: fake.fetchImpl });
  const { store, call } = await app(context, { claim });
  const { patient, coverage, coded } = insured(store, { payerId: '' });
  const base = '/api/patients/' + patient.id + '/insurance';
  const [draft] = (await call(base + '/claims', { method: 'POST', body: { coverageId: coverage.id, entryIds: [coded.id] } })).data.claims;
  assert.equal(draft.electronic.blocked, 'La compagnia non ha un identificativo per l’invio elettronico.');
  const refused = await call(base + '/claims/' + draft.id + '/submission', { method: 'POST', body: { version: draft.version } });
  assert.equal(refused.status, 409);
  assert.equal((await call(base + '/eligibility', { method: 'POST', body: { coverageId: coverage.id } })).status, 409);
  const unknown = store.insurance.add(patient.id, { insurer: 'Compagnia sconosciuta', policy: 'X', coverageBps: 5000, validFrom: '2026-01-01' });
  assert.match((await call(base + '/eligibility', { method: 'POST', body: { coverageId: unknown.id } })).data.error, /non è in anagrafica/);

  store.carriers.save({ code: 'MUTUA', name: 'Mutua Demo', payerId: 'MDEMO01', version: 1 });
  assert.equal((await call(base + '/eligibility', { method: 'POST', body: { coverageId: coverage.id, date: '2026-02-31' } })).status, 400);
  assert.equal(fake.calls.length, 0);
  replies.push({ status: 'active', message: 'Copertura attiva', coveredUntil: '2026-12-31', id: 'E-1' });
  const checked = await call(base + '/eligibility', { method: 'POST', body: { coverageId: coverage.id, date: '2026-12-13' } });
  assert.equal(checked.status, 201);
  assert.deepEqual(fake.calls[0].body, { type: 'eligibility.check', check: fake.calls[0].headers['Idempotency-Key'], payerId: 'MDEMO01',
    member: { policy: 'POL-77', ordinal: 1, lastName: 'Rossi', firstName: 'Ada', birthDate: '1980-05-06' }, date: '2026-12-13' });
  const failed = await call(base + '/eligibility', { method: 'POST', body: { coverageId: coverage.id } });
  const [latest, first] = failed.data.checks;
  assert.deepEqual([latest.state, latest.message], ['error', 'network']);
  assert.deepEqual([first.state, first.message, first.coveredUntil, first.insurer, first.requestedBy], ['active', 'Copertura attiva', '2026-12-31', 'Mutua Demo', 'API · contabilita']);
  const audited = store.audit.latest().find(event => event.operation === 'insurance:write' && event.changes?.verifica);
  assert.deepEqual(audited.changes.verifica, [null, 'error']);
  assert.equal((await call(base + '/eligibility', { role: 'reception' })).status, 403);
  // Pratica della compagnia ora abilitata: l'altra copertura senza compagnia resta bloccata.
  const listed = (await call(base + '/claims')).data.claims[0];
  assert.deepEqual(listed.electronic, { payerId: 'MDEMO01' });
});

test('validates the electronic billing data of the invoice recipient', () => {
  assert.equal(italianVatValid('12345678903'), true);
  assert.equal(italianVatValid('12345678901'), false);
  assert.deepEqual(recipientInput({}), { kind: 'person', vatNumber: '', recipientCode: '', pec: '' });
  assert.deepEqual(recipientInput({ holderKind: 'company', holderVatNumber: 'IT 12345678903', holderRecipientCode: 'abc1234' }),
    { kind: 'company', vatNumber: '12345678903', recipientCode: 'ABC1234', pec: '' });
  assert.deepEqual(recipientInput({ holderKind: 'company', holderVatNumber: 'DE123456789', holderCountry: 'DE' }).vatNumber, '123456789');
  assert.deepEqual(recipientInput({ holderKind: 'entity' }, '80012345678').kind, 'entity');
  assert.match(sdiBlock({ holderKind: 'person', holderVatNumber: '12345678903' }), /persona fisica/);
  assert.throws(() => requireSdiIssuer(studioFromEnv({ OPENDENTAL_STUDIO_PIVA: '12345678903' }, { demoDefaults: false })),
    /completa i dati fiscali e l’indirizzo/);
  for (const [body, pattern] of [
    [{ holderKind: 'company' }, /partita IVA/], [{ holderKind: 'company', holderVatNumber: '12345678901' }, /non valida/],
    [{ holderKind: 'entity' }, /codice fiscale numerico/], [{ holderRecipientCode: 'ABC1234' }, /solo per società/],
    [{ holderKind: 'company', holderVatNumber: '12345678903', holderRecipientCode: 'UFF123' }, /7 caratteri/],
    [{ holderKind: 'company', holderVatNumber: '12345678903', holderPec: 'non-pec' }, /PEC/], [{ holderKind: 'persona' }, /Tipo/],
  ]) assert.throws(() => recipientInput(body), pattern);
});

test('sends invoices to companies through the SDI channel, never to natural persons, with discards, resend and credit notes', async context => {
  const replies = { submit: [], status: [] };
  const fake = fakeIntermediary(body => (body.type === 'invoice.submit' ? replies.submit : replies.status).shift() ?? [503, {}]);
  const invoice = createIntermediary({ endpoint: 'https://sdi.example/v1', key: 'k', help: claimsHelp, fetchImpl: fake.fetchImpl });
  const { store, server, call } = await app(context, { invoice });
  const { patient } = insured(store);
  const charge = (date) => store.account.add(patient.id, { kind: 'debit', amountCents: 9000, date, label: 'Estrazione 36' });
  const base = '/api/patients/' + patient.id + '/account/invoices';
  const first = charge('2026-03-01');
  const personal = await call(base, { method: 'POST', body: { entryIds: [first.id], date: '2026-03-02', holderTaxCode: 'RSSDAA80E46F205X' } });
  assert.equal(personal.status, 201);
  const [toPatient] = personal.data.invoices;
  assert.match(toPatient.sdi.blocked, /Sistema Tessera Sanitaria/);
  const refused = await call(base + '/' + toPatient.id + '/sdi', { method: 'POST', body: { version: toPatient.version } });
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /vieta di trasmetterla al Sistema di Interscambio/);
  assert.equal((await call(base, { method: 'POST', body: { entryIds: [charge('2026-03-03').id], date: '2026-03-04', holderKind: 'company' } })).status, 400);

  const second = charge('2026-03-05');
  const company = await call(base, { method: 'POST', body: {
    entryIds: [second.id], date: '2026-03-06', holderKind: 'company', holderName: 'Azienda Demo Srl', holderVatNumber: '12345678903',
    holderRecipientCode: 'ABC1234', holderStreet: 'Via Industria 9', holderPostalCode: '20100', holderCity: 'Milano', note: 'Diagnosi da non trasmettere',
  } });
  let target = company.data.invoices.find(item => item.holderKind === 'company');
  assert.deepEqual([target.holderVatNumber, target.holderRecipientCode, target.sdi.blocked], ['12345678903', 'ABC1234', undefined]);
  // Dati del cedente fittizi: l'invio richiede i dati reali dello studio.
  const demo = await call(base + '/' + target.id + '/sdi', { method: 'POST', body: { version: target.version } });
  assert.equal(demo.status, 409);
  assert.match(demo.data.error, /Configura i dati dello studio/);
  store.studio.profile.save({ vatNumber: '12345678903', version: store.studio.profile.get().version });
  const incomplete = await call(base + '/' + target.id + '/sdi', { method: 'POST', body: { version: target.version } });
  assert.equal(incomplete.status, 409);
  assert.match(incomplete.data.error, /completa i dati fiscali e l’indirizzo/);
  store.studio.profile.save({ name: 'Studio Prova', street: 'Via Studio 1', postalCode: '00100', city: 'Roma', province: 'RM',
    vatNumber: '12345678903', taxRegime: 'RF01', version: store.studio.profile.get().version });
  assert.equal((await call(base + '/' + target.id + '/sdi', { role: 'clinico', method: 'POST', body: { version: target.version } })).status, 403);
  const queued = await call(base + '/' + target.id + '/sdi', { method: 'POST', body: { version: target.version } });
  assert.equal(queued.status, 201);
  target = queued.data.invoices.find(item => item.id === target.id);
  assert.equal(target.sdi.invoice.state, 'pending');
  const voidWhileSending = await call(base + '/' + target.id, { method: 'PATCH', body: { reason: 'Errore', version: target.version } });
  assert.equal(voidWhileSending.status, 409);

  replies.submit.push({ status: 'received', id: 'SDI-REQ-1' });
  await server.runSubmissions();
  const sent = fake.calls[0].body;
  assert.equal(sent.type, 'invoice.submit');
  const firstName = sent.fileName;
  const xml = Buffer.from(sent.xml, 'base64').toString();
  for (const fragment of ['<CodiceDestinatario>ABC1234</CodiceDestinatario>', '<IdFiscaleIVA><IdPaese>IT</IdPaese><IdCodice>12345678903</IdCodice></IdFiscaleIVA>',
    '<Descrizione>Prestazione sanitaria odontoiatrica</Descrizione>', '<Denominazione>Azienda Demo Srl</Denominazione>']) {
    assert.ok(xml.includes(fragment), fragment);
  }
  assert.equal(xml.includes('Estrazione'), false);
  assert.equal(xml.includes('Rossi'), false);
  assert.doesNotMatch(xml, /Diagnosi|<Causale>/);
  assert.equal(target.note, 'Diagnosi da non trasmettere');
  assert.match(firstName, /^IT12345678903_[0-9A-Z]{5}\.xml$/);

  // Scarto con errori: la fattura si può correggere e reinviare con un nuovo progressivo.
  replies.status.push({ status: 'discarded', errors: [{ code: '00305', description: 'IdFiscaleIVA del cessionario non valido' }] });
  await server.runSubmissions({ now: Date.now() + 120_000 });
  let listed = (await call(base)).data.invoices.find(item => item.id === target.id);
  assert.deepEqual([listed.sdi.invoice.state, listed.sdi.invoice.errors], ['rejected', [{ code: '00305', description: 'IdFiscaleIVA del cessionario non valido' }]]);
  const corrected = await call(base + '/' + target.id + '/sdi', { method: 'POST', body: { action: 'recipient', version: listed.version,
    holderVatNumber: '12345678903', holderRecipientCode: '', holderPec: 'amministrazione@pec.example', holderStreet: 'Via Industria 9',
    holderPostalCode: '20100', holderCity: 'Milano', holderCountry: 'IT' } });
  assert.equal(corrected.status, 200);
  listed = corrected.data.invoices.find(item => item.id === target.id);
  assert.deepEqual([listed.holderRecipientCode, listed.holderPec], ['', 'amministrazione@pec.example']);
  const audit = store.audit.latest().find(event => event.operation === 'account:write' && event.changes?.holderPec);
  assert.deepEqual(audit.changes.holderPec, ['', 'amministrazione@pec.example']);
  await call(base + '/' + target.id + '/sdi', { method: 'POST', body: { version: listed.version } });
  replies.submit.push({ status: 'received', id: 'SDI-REQ-2' });
  await server.runSubmissions();
  const resent = fake.calls.at(-1).body;
  assert.notEqual(resent.fileName, firstName);
  assert.equal(resent.fileName, 'IT12345678903_ZQ0AO.xml');
  const resentXml = Buffer.from(resent.xml, 'base64').toString();
  assert.ok(resentXml.includes('<ProgressivoInvio>ZQ0AO</ProgressivoInvio>'));
  assert.ok(resentXml.includes('<CodiceDestinatario>0000000</CodiceDestinatario><PECDestinatario>amministrazione@pec.example</PECDestinatario>'));
  replies.status.push({ status: 'delivered', sdiId: '987654321', message: 'Consegnata' });
  await server.runSubmissions({ now: Date.now() + 120_000 });
  listed = (await call(base)).data.invoices.find(item => item.id === target.id);
  assert.deepEqual([listed.sdi.invoice.state, listed.sdi.invoice.sdiId], ['accepted', '987654321']);
  assert.equal((await call(base + '/' + target.id + '/sdi', { method: 'POST', body: { version: listed.version } })).status, 409);
  assert.equal((await call(base + '/' + target.id + '/sdi', { method: 'POST', body: { action: 'recipient', version: listed.version } })).status, 409);

  // Nota di credito dopo l'annullamento di una fattura trasmessa.
  assert.equal((await call(base + '/' + target.id + '/sdi', { method: 'POST', body: { document: 'credit', version: listed.version } })).status, 409);
  assert.equal((await call(base + '/' + target.id, { method: 'PATCH', body: { reason: 'Diagnosi da mantenere interna', version: listed.version } })).status, 200);
  listed = (await call(base)).data.invoices.find(item => item.id === target.id);
  const credit = await call(base + '/' + target.id + '/sdi', { method: 'POST', body: { document: 'credit', version: listed.version } });
  assert.equal(credit.status, 201);
  replies.submit.push({ status: 'received', id: 'SDI-REQ-3' });
  await server.runSubmissions();
  const creditXml = Buffer.from(fake.calls.at(-1).body.xml, 'base64').toString();
  assert.match(creditXml, /<TipoDocumento>TD04<\/TipoDocumento>/);
  assert.match(creditXml, /<Causale>Storno della fattura F-2026-\d{5}<\/Causale>/);
  assert.doesNotMatch(creditXml, /Diagnosi/);
  replies.status.push({ status: 'not-delivered', sdiId: '987654322', message: 'Recapito non riuscito: disponibile nell’area riservata' });
  await server.runSubmissions({ now: Date.now() + 120_000 });
  const overview = await call('/api/account/sdi');
  assert.equal(overview.data.configured, true);
  assert.deepEqual(overview.data.counts, { accepted: 1, rejected: 1, undelivered: 1 });
  assert.deepEqual(overview.data.submissions.map(row => [row.document, row.state, row.lastName]),
    [['credit', 'undelivered', 'Rossi'], ['invoice', 'accepted', 'Rossi'], ['invoice', 'rejected', 'Rossi']]);
  const receipts = store.audit.latest().filter(event => event.operation === 'account:receive');
  assert.deepEqual(receipts.map(event => event.status), [200, 200, 200, 200, 409, 200], 'esiti dal più recente');
});

test('patient merge keeps electronic submissions and eligibility history with the surviving record', async context => {
  const fake = fakeIntermediary(() => ({ status: 'inactive', message: 'Polizza scaduta' }));
  const claim = createIntermediary({ endpoint: 'https://pratiche.example/v1', key: 'k', help: claimsHelp, fetchImpl: fake.fetchImpl });
  const { store, call } = await app(context, { claim });
  const { patient, coverage, coded } = insured(store);
  const survivor = store.patientRegistry.register({ firstName: 'Ada', lastName: 'Rossi', birthDate: '1980-05-06', duplicateIds: [patient.id] });
  await call('/api/patients/' + patient.id + '/insurance/eligibility', { method: 'POST', body: { coverageId: coverage.id } });
  const [draft] = (await call('/api/patients/' + patient.id + '/insurance/claims', { method: 'POST',
    body: { coverageId: coverage.id, entryIds: [coded.id] } })).data.claims;
  store.electronicClaims.submit(patient.id, draft.id, { version: draft.version }, 'Prova');
  store.patientMerge.merge(patient.id, store.patientRegistry.get(patient.id).version, survivor.id, survivor.version);
  assert.equal(store.electronicClaims.eligibility(survivor.id)[0].state, 'inactive');
  assert.equal(store.submissions.list({ kind: 'claim' })[0].patientId, survivor.id);
});

test('electronic outcomes enter the claim history and bulk or undo changes follow the same rules', async context => {
  const replies = [];
  const fake = fakeIntermediary(() => replies.shift() ?? [503, {}]);
  const claim = createIntermediary({ endpoint: 'https://pratiche.example/v1', key: 'k', help: claimsHelp, fetchImpl: fake.fetchImpl });
  const { store, server, call } = await app(context, { claim });
  const { patient, coverage, coded } = insured(store);
  const base = '/api/patients/' + patient.id + '/insurance/claims';
  const [draft] = (await call(base, { method: 'POST', body: { coverageId: coverage.id, entryIds: [coded.id] } })).data.claims;
  const queued = await call(base + '/' + draft.id + '/submission', { method: 'POST', body: { version: draft.version } });
  // Le risposte agli invii hanno gli stessi dettagli dell'elenco.
  assert.deepEqual(queued.data.claims[0].history.map(event => [event.action, event.actor]), [['e-queue', 'API · contabilita']]);
  assert.ok(Array.isArray(queued.data.claims[0].missing));
  const bulk = async action => {
    const [{ id, version }] = store.insurance.listClaims(patient.id);
    return (await call('/api/insurance/claims/status', { method: 'POST', body: { action, items: [{ id, version }], force: true } })).data;
  };
  for (const action of ['send', 'cancel']) {
    const { changed, failed } = await bulk(action);
    assert.deepEqual(changed, []);
    assert.match(failed[0].error, /invio elettronico in corso/);
  }
  replies.push({ status: 'received', id: 'INT-1' });
  await server.runSubmissions();
  for (const action of ['undo-send', 'deny']) assert.match((await bulk(action)).failed[0].error, /invio elettronico in corso/);
  replies.push({ status: 'accepted', message: 'Presa in carico' });
  await server.runSubmissions({ now: Date.now() + 120_000 });
  assert.match((await bulk('undo-send')).failed[0].error, /ha accettato la pratica/);
  const [accepted] = store.insurance.listClaims(patient.id, { details: true });
  assert.equal(accepted.status, 'sent');
  assert.deepEqual(accepted.history.map(event => [event.action, event.actor, event.note]),
    [['e-queue', 'API · contabilita', ''], ['e-send', '', ''], ['e-accept', '', 'Presa in carico']]);
  // Dopo l'accettazione una risposta negativa della compagnia si registra a mano.
  assert.equal((await bulk('deny')).changed.length, 1);
});

test('an electronic claim waits for procedures over several visits and needs policy and birth date', async context => {
  const fake = fakeIntermediary(() => ({ status: 'accepted', id: 'INT-1' }));
  const claim = createIntermediary({ endpoint: 'https://pratiche.example/v1', key: 'k', help: claimsHelp, fetchImpl: fake.fetchImpl });
  const { store, server } = await app(context, { claim });
  const { patient, coverage } = insured(store);
  const staff = { sub: 'prova', name: 'Prova' };
  const procedure = change => store.clinical.addProcedure(patient.id, { code: 'DEMO-RESTAURO', date: '2026-05-04', note: '', tooth: '16', ...change }).id;
  const [prep, seat] = [procedure({}), procedure({ status: 'planned' })];
  store.clinical.changeLinks(patient.id, { action: 'group-visits', ids: [prep, seat] }, staff);
  store.workflow.charge(patient.id, prep);
  const entry = store.account.get(patient.id).entries.find(item => item.kind === 'debit' && item.date === '2026-05-04');
  const claimId = store.insurance.createClaim(patient.id, { coverageId: coverage.id, entryIds: [entry.id] });
  const submit = () => store.electronicClaims.submit(patient.id, claimId,
    { version: store.insurance.listClaims(patient.id).find(item => item.id === claimId).version }, 'Prova');
  assert.throws(submit, /Prestazioni in corso su più visite/);
  assert.equal(store.submissions.list({ kind: 'claim' }).length, 0);
  store.clinical.completeProcedure(patient.id, seat, { date: '2026-05-20' }, staff);
  submit();
  await server.runSubmissions();
  assert.deepEqual([fake.calls[0].body.claim.serviceDate, fake.calls[0].body.claim.lines.map(line => line.date)], ['2026-05-20', ['2026-05-20']]);

  const unnamed = store.patients.create({ firstName: 'Senza', lastName: 'Dati' }).id;
  const bare = store.insurance.add(unnamed, { insurer: 'Mutua Demo', coverageBps: 5000, validFrom: '2026-01-01' });
  const charge = store.account.add(unnamed, { kind: 'debit', amountCents: 4000, date: '2026-03-10', procedureCode: 'DEMO-VISITA' });
  const incomplete = store.insurance.createClaim(unnamed, { coverageId: bare.id, entryIds: [charge.id] });
  assert.throws(() => store.electronicClaims.submit(unnamed, incomplete, { version: 1 }, 'Prova'),
    { message: 'Per l’invio elettronico completa: data di nascita, numero di polizza.' });
  const { translateError } = await import('../agenda/public/i18n.mjs');
  assert.equal(translateError('pt-PT', 'Per l’invio elettronico completa: data di nascita, numero di polizza.'),
    'Para o envio eletrónico, preencha: data de nascimento, número da apólice.');
});

test('a restored archive holds the submissions and repeats them with the same Idempotency-Key', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'agenda-submissions-'));
  const live = join(directory, 'agenda.sqlite');
  const copy = join(directory, 'copia.sqlite');
  const fake = fakeIntermediary(body => body.type.endsWith('.submit') ? { status: 'received', id: 'INT-1' } : { status: 'pending' });
  const connector = createIntermediary({ endpoint: 'https://intermediario.example/v1', key: 'k', help: claimsHelp, fetchImpl: fake.fetchImpl });
  const intermediaries = { claim: connector, invoice: connector };
  const issuer = () => ({ name: 'Studio Prova', street: 'Via Studio 1', postalCode: '00100', city: 'Roma', province: 'RM', country: 'IT',
    vatNumber: '12345678903', taxCode: '12345678903', taxRegime: 'RF01' });

  let store = createAgendaStore(live);
  const { patient, coverage, coded } = insured(store);
  store.insurance.createClaim(patient.id, { coverageId: coverage.id, entryIds: [coded.id] });
  const [claim] = store.insurance.listClaims(patient.id);
  const charge = store.account.add(patient.id, { kind: 'debit', amountCents: 9000, date: '2026-03-11', label: 'Visita' });
  store.account.invoices.create(patient.id, { entryIds: [charge.id], date: '2026-03-12', holderKind: 'company', holderName: 'Azienda Demo Srl',
    holderVatNumber: '12345678903', holderRecipientCode: 'ABC1234', holderStreet: 'Via Industria 9', holderPostalCode: '20100',
    holderCity: 'Milano', holderCountry: 'IT' });
  const [invoice] = store.account.invoices.list(patient.id).invoices;
  store.close();
  await backupDatabase(live, copy);

  const send = () => {
    store.electronicClaims.submit(patient.id, claim.id, { version: claim.version }, 'Prova');
    store.sdi.submit(patient.id, invoice.id, { version: invoice.version }, { issuer, actor: 'Prova' });
  };
  store = createAgendaStore(live);
  send();
  await store.submissions.run({ connectors: intermediaries });
  store.close();
  assert.equal(fake.calls.length, 2);

  await restoreDatabase(copy, live, { now: new Date('2026-12-24T10:00:00Z') });
  const { store: restored, server, call } = await app(context, intermediaries, live);
  // Dopo la chiusura del database: su Windows un file aperto non si elimina.
  context.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  store = restored;
  assert.throws(send, { status: 409, message: /sospesi dopo il ripristino/ });
  for (const path of ['/api/insurance/submissions', '/api/account/sdi']) {
    const { data } = await call(path);
    assert.equal(data.heldSince, '2026-12-24T10:00:00.000Z');
    assert.equal((await call(path, { method: 'PATCH', body: { action: 'release', since: 'altro' } })).status, 409);
    assert.equal((await call(path, { role: 'clinico', method: 'PATCH', body: { action: 'release', since: data.heldSince } })).status, 403);
    const released = await call(path, { method: 'PATCH', body: { action: 'release', since: data.heldSince } });
    assert.equal(released.data.heldSince, null);
  }
  send();
  await server.runSubmissions();
  assert.equal(fake.calls.length, 4);
  const keys = fake.calls.map(item => item.headers['Idempotency-Key']);
  assert.deepEqual(keys.slice(2), keys.slice(0, 2));
  assert.notEqual(keys[0], keys[1]);
});

test('queued submissions of a restored copy wait while outcomes are still checked', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'agenda-submissions-'));
  const live = join(directory, 'agenda.sqlite');
  const copy = join(directory, 'copia.sqlite');
  const fake = fakeIntermediary(body => body.type === 'invoice.submit' ? { status: 'received', id: 'INT-1' } : { status: 'delivered' });
  const invoice = createIntermediary({ endpoint: 'https://intermediario.example/v1', key: 'k', help: claimsHelp, fetchImpl: fake.fetchImpl });
  const store = createAgendaStore(copy);
  const { patient } = insured(store);
  const add = subjectId => store.submissions.enqueueWithin({ kind: 'invoice', patientId: patient.id, subjectId, document: 'invoice',
    payload: { fileName: 'prova.xml', xmlBase64: 'eA==' }, actor: 'Prova' }).id;
  const delivered = add('consegnata');
  await store.submissions.run({ connectors: { invoice } });
  const waiting = add('in-coda');
  store.close();
  await restoreDatabase(copy, live);
  const restored = createAgendaStore(live);
  context.after(() => restored.close());
  context.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  await restored.submissions.run({ connectors: { invoice }, now: Date.now() + 120_000 });
  assert.equal(restored.submissions.get(delivered).state, 'accepted');
  assert.equal(restored.submissions.get(waiting).state, 'pending');
  restored.submissions.release('invoice', restored.submissions.heldSince('invoice'));
  await restored.submissions.run({ connectors: { invoice } });
  assert.equal(fake.calls.at(-1).headers['Idempotency-Key'], waiting);
});

test('a resend after a rejection gets a new identifier', async context => {
  const { store } = await app(context);
  const { patient } = insured(store);
  const add = () => store.submissions.enqueueWithin({ kind: 'invoice', patientId: patient.id, subjectId: 'f', document: 'invoice', payload: {}, actor: 'Prova' });
  const first = add();
  assert.throws(add, { status: 409 });
  store.submissions.cancel(first.id, first.version, 'invoice', 'Prova');
  assert.notEqual(add().id, first.id);
});

test('a blocked outcome check is visible and resumes on the same remote reference without resending', async context => {
  let answer = [401, {}];
  const fake = fakeIntermediary(body => body.type === 'claim.submit' ? { status: 'received', id: 'INT-7' } : answer);
  const claim = createIntermediary({ endpoint: 'https://pratiche.example/v1', key: 'k', help: claimsHelp, fetchImpl: fake.fetchImpl });
  const { store, server, call } = await app(context, { claim });
  const { patient, coverage, coded } = insured(store);
  const base = '/api/patients/' + patient.id + '/insurance/claims';
  const [draft] = (await call(base, { method: 'POST', body: { coverageId: coverage.id, entryIds: [coded.id] } })).data.claims;
  const path = base + '/' + draft.id + '/submission';
  const { submission } = (await call(path, { method: 'POST', body: { version: draft.version } })).data;
  await server.runSubmissions();
  await store.submissions.run({ connectors: { claim }, now: Date.now() + 120_000 });
  const { data } = await call('/api/insurance/submissions?state=open');
  assert.equal(data.blockedChecks, 1);
  assert.deepEqual([data.submissions[0].state, data.submissions[0].lastError, data.submissions[0].checkBlocked], ['submitted', 'http:401', true]);
  const check = version => call(path, { method: 'POST', body: { action: 'check', submissionId: submission.id, version } });
  assert.equal((await check(data.submissions[0].version - 1)).status, 409);
  // Configurazione ancora errata: il blocco resta visibile.
  const still = await check(data.submissions[0].version);
  assert.deepEqual([still.status, still.data.submission.state, still.data.submission.checkBlocked], [200, 'submitted', true]);
  answer = { status: 'accepted' };
  const resumed = await check(still.data.submission.version);
  assert.equal(resumed.data.submission.state, 'accepted');
  assert.equal((await call('/api/insurance/submissions')).data.blockedChecks, 0);
  assert.equal(fake.calls.filter(item => item.body.type === 'claim.submit').length, 1);
  assert.ok(fake.calls.filter(item => item.body.type === 'claim.status').every(item => item.body.id === 'INT-7'));
});
