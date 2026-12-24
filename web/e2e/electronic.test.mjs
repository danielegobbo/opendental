import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { claimsHelp, createIntermediary, sdiHelp } from '../modules/submissions/connector.mjs';
import { createAgendaStore } from '../modules/agenda/store.mjs';
import { holdSubmissions } from '../modules/submissions/queue.mjs';
import { selectPatient, startDemo, today } from './harness.mjs';

const shot = async (page, name) => process.env.SHOT_DIR && page.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png', fullPage: true });

// Intermediario simulato in memoria: nessun servizio reale.
function fake(answer) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    return new Response(JSON.stringify(answer(body)), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return { calls, fetchImpl };
}

test('sends a claim electronically, sees the outcome and checks the coverage', async context => {
  const intermediary = fake(body => body.type === 'claim.submit' ? { status: 'received', id: 'INT-1' }
    : body.type === 'claim.status' ? { status: 'accepted', message: 'Presa in carico' }
      : { status: 'active', message: 'Copertura attiva', coveredUntil: '2026-12-31' });
  const claim = createIntermediary({ endpoint: 'https://pratiche.example/v1', key: 'k', help: claimsHelp, fetchImpl: intermediary.fetchImpl });
  const { page, api, errors, store } = await startDemo(context, { intermediaries: { claim } });
  store.carriers.save({ code: 'FONDO', name: 'Fondo Demo', payerId: 'FDEMO01' });
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Pratica', birthDate: '1985-05-05' } });
  await api('/api/patients/' + patient.id + '/account', { method: 'POST', body: { kind: 'debit', amountCents: 20000, date: today(), label: 'Corona provvisoria' } });
  await page.goto('/');
  await selectPatient(page, 'Ada Pratica');
  await page.locator('#insurance-module').click();
  await page.locator('#insurance-provider').fill('Fondo Demo');
  await page.locator('#insurance-policy').fill('POL-9');
  await page.locator('#insurance-rate').fill('80');
  await page.locator('#insurance-start').fill('2026-01-01');
  await page.getByRole('button', { name: 'Registra copertura' }).click();
  await page.getByRole('button', { name: 'Verifica copertura Fondo Demo' }).click();
  await page.locator('#insurance-eligibility-feedback').getByText('Fondo Demo: Copertura attiva', { exact: false }).waitFor();
  await page.locator('#insurance-coverages').getByText('valida fino al', { exact: false }).waitFor();

  await page.locator('#insurance-claim-charges input[type="checkbox"]').first().check();
  await page.getByRole('button', { name: 'Crea pratica' }).click();
  const row = page.locator('#insurance-claim-list > li').first();
  await row.getByRole('button', { name: 'Invia elettronicamente' }).click();
  await page.getByText('Pratica in coda per l’invio elettronico a FDEMO01.').waitFor();
  await row.getByText('Invio elettronico: In coda', { exact: false }).waitFor();
  assert.equal(await row.getByRole('button', { name: 'Segna come inviata' }).count(), 0);

  const panel = page.locator('#insurance-submissions');
  await panel.locator('summary').click();
  await panel.getByText('Intermediario configurato.', { exact: false }).waitFor();
  await panel.getByRole('button', { name: 'Verifica ora' }).click();
  await panel.getByText('Invii ed esiti aggiornati.').waitFor();
  await row.getByText('Inviata', { exact: false }).first().waitFor();
  // Verifica dell'esito alla scadenza successiva.
  await store.submissions.run({ connectors: { claim }, now: Date.now() + 120_000 });
  await panel.getByRole('button', { name: 'Verifica ora' }).click();
  await row.getByText('Invio elettronico: Accettata', { exact: false }).waitFor();
  // Accettata: l'invio non si annulla più, il pagamento si registra; lo storico riporta i passaggi elettronici.
  assert.equal(await row.getByRole('button', { name: 'Annulla l’invio' }).count(), 0);
  await row.getByRole('button', { name: 'Registra pagamento' }).waitFor();
  await row.getByText('Storico della pratica').click();
  await row.getByText('Accettata dall’intermediario', { exact: false }).waitFor();
  assert.equal(await page.locator('#insurance-claims-empty').isVisible(), false);
  await page.locator('#insurance-worklist-rows').getByText('Inviata').waitFor();
  // Orari degli invii nel fuso dello studio, come lo storico.
  const [at] = /\d{2}:\d{2}/.exec(await row.locator('.insurance-electronic').textContent());
  const history = await row.locator('.insurance-followup-history').last().textContent();
  assert.ok(history.includes(at), at + ' in ' + history);
  await shot(page, 'pratiche');
  assert.deepEqual(intermediary.calls.map(call => call.type), ['eligibility.check', 'claim.submit', 'claim.status']);
  assert.deepEqual(errors, []);
});

test('blocks SDI for invoices to natural persons and sends a company invoice to the SDI channel', async context => {
  const intermediary = fake(body => body.type === 'invoice.submit' ? { status: 'received', id: 'SDI-1' }
    : { status: 'delivered', sdiId: '123456789' });
  const invoice = createIntermediary({ endpoint: 'https://sdi.example/v1', key: 'k', help: sdiHelp, fetchImpl: intermediary.fetchImpl });
  const { page, api, errors, store } = await startDemo(context, { intermediaries: { invoice } });
  store.studio.profile.save({ name: 'Studio Prova', street: 'Via Studio 1', postalCode: '00100', city: 'Roma', province: 'RM',
    vatNumber: '12345678903', taxRegime: 'RF01', version: store.studio.profile.get().version });
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Bea', lastName: 'Fattura', birthDate: '1990-01-01',
    address: 'Via Roma 1', postalCode: '20100', city: 'Milano', country: 'IT' } });
  for (const label of ['Visita', 'Igiene']) {
    await api('/api/patients/' + patient.id + '/account', { method: 'POST', body: { kind: 'debit', amountCents: 9000, date: today(), label } });
  }
  await page.goto('/');
  await selectPatient(page, 'Bea Fattura');
  await page.locator('#account-module').click();
  const section = page.locator('#account-invoice-form');
  await section.locator('#account-invoiceable input[type="checkbox"]').first().check();
  await page.locator('#account-invoice-tax').fill('FTTBEA90A41F205X');
  await page.getByRole('button', { name: 'Emetti fattura' }).click();
  const invoices = page.locator('#account-invoices');
  await invoices.getByText('Non trasmissibile allo SdI').click();
  await invoices.getByText('Sistema Tessera Sanitaria', { exact: false }).waitFor();

  await section.locator('#account-invoiceable input[type="checkbox"]').first().check();
  await page.locator('#account-invoice-kind').selectOption('company');
  await page.locator('#account-invoice-holder').fill('Azienda Demo Srl');
  await page.locator('#account-invoice-vat').fill('12345678903');
  await page.locator('#account-invoice-code').fill('ABC1234');
  await page.locator('#account-invoice-street').fill('Via Industria 9');
  await page.locator('#account-invoice-postal').fill('20100');
  await page.locator('#account-invoice-city').fill('Milano');
  await page.getByRole('button', { name: 'Emetti fattura' }).click();
  await page.getByText('Fattura emessa.').waitFor();
  await page.getByRole('button', { name: 'Invia allo SdI la fattura F-2026-00002' }).click();
  await page.getByText('Fattura in coda per lo SdI.').waitFor();
  await invoices.getByText('SdI: In coda', { exact: false }).waitFor();

  const panel = page.locator('#account-sdi');
  await panel.locator('summary').click();
  await panel.getByText('Cedente: Studio Prova, partita IVA 12345678903, regime RF01.').waitFor();
  await panel.getByRole('button', { name: 'Verifica ora' }).click();
  await invoices.getByText('SdI: Inviata allo SdI, in attesa di esito', { exact: false }).waitFor();
  await store.submissions.run({ connectors: { invoice }, now: Date.now() + 120_000 });
  await panel.getByRole('button', { name: 'Verifica ora' }).click();
  await invoices.getByText('Numero SdI 123456789', { exact: false }).waitFor();
  const xml = Buffer.from(intermediary.calls[0].xml, 'base64').toString();
  assert.ok(xml.includes('<CodiceDestinatario>ABC1234</CodiceDestinatario>'));
  assert.equal(xml.includes('Visita') || xml.includes('Igiene'), false);
  await shot(page, 'sdi');
  assert.deepEqual(errors, []);
});

test('resumes held submissions after a restore and a blocked outcome check', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'agenda-e2e-'));
  const file = join(directory, 'agenda.sqlite');
  let store = createAgendaStore(file);
  store.carriers.save({ code: 'FONDO', name: 'Fondo Demo', payerId: 'FDEMO01' });
  const patient = store.patientRegistry.register({ firstName: 'Ada', lastName: 'Ripresa', birthDate: '1985-05-05' });
  const coverage = store.insurance.add(patient.id, { insurer: 'Fondo Demo', policy: 'POL-9', coverageBps: 8000, validFrom: '2026-01-01' });
  const charge = store.account.add(patient.id, { kind: 'debit', amountCents: 20000, date: today(), label: 'Corona provvisoria' });
  store.insurance.createClaim(patient.id, { coverageId: coverage.id, entryIds: [charge.id] });
  store.close();
  const db = new DatabaseSync(file);
  holdSubmissions(db, new Date().toISOString());
  db.close();

  let authorized = false;
  const calls = [];
  const claim = createIntermediary({ endpoint: 'https://pratiche.example/v1', key: 'k', help: claimsHelp, fetchImpl: async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body.type);
    const answer = body.type === 'claim.submit' ? { status: 'received', id: 'INT-1' } : { status: 'accepted' };
    return new Response(JSON.stringify(answer), { status: body.type === 'claim.submit' || authorized ? 200 : 401 });
  } });
  const demo = await startDemo(context, { intermediaries: { claim } }, { file });
  context.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const { page, errors } = demo;
  store = demo.store;
  await page.goto('/');
  await selectPatient(page, 'Ada Ripresa');
  await page.locator('#insurance-module').click();
  const row = page.locator('#insurance-claim-list > li').first();
  await row.getByRole('button', { name: 'Invia elettronicamente' }).click();
  await page.locator('#insurance-claim-feedback').getByText('sospesi dopo il ripristino', { exact: false }).waitFor();
  const panel = page.locator('#insurance-submissions');
  await panel.locator('summary').click();
  await panel.getByText('Invii sospesi dal', { exact: false }).waitFor();
  await shot(page, 'invii-sospesi');
  await panel.getByRole('button', { name: 'Confronto fatto: riprendi gli invii' }).click();
  await panel.getByText('Invii sospesi dal', { exact: false }).waitFor({ state: 'detached' });

  await row.getByRole('button', { name: 'Invia elettronicamente' }).click();
  await row.getByText('Invio elettronico: In coda', { exact: false }).waitFor();
  await store.submissions.run({ connectors: { claim } });
  await store.submissions.run({ connectors: { claim }, now: Date.now() + 120_000 });
  await panel.getByRole('button', { name: 'Verifica ora' }).click();
  await row.getByText('Verifica dell’esito bloccata', { exact: false }).waitFor();
  await panel.getByText('Verifiche dell’esito bloccate: 1.', { exact: false }).waitFor();
  await shot(page, 'verifica-bloccata');
  authorized = true;
  await row.getByRole('button', { name: 'Riprendi verifica' }).click();
  await row.getByText('Invio elettronico: Accettata', { exact: false }).waitFor();
  assert.deepEqual(calls, ['claim.submit', 'claim.status', 'claim.status']);
  assert.deepEqual(errors, []);
});
