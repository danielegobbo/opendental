import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

test('configures a shared insurance plan and carrier tariff, assigns the plan and estimates the insured amount', async context => {
  const { page, api, errors, store } = await startDemo(context);
  store.carriers.save({ code: 'FONDO', name: 'Fondo sintetico' });
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Prova' } });
  store.treatment.create(patient.id, {
    title: 'Preventivo fittizio',
    lines: [{ code: 'DEMO-IGIENE', priority: 'normal', quantity: 2, unitCents: 10000 }],
  });
  await page.goto('/');
  await selectPatient(page, 'Ada');
  await page.locator('#insurance-module').click();
  await page.getByText('Piani assicurativi e listini per compagnia', { exact: true }).click();
  const plan = page.locator('[data-plan-form]');
  await plan.getByLabel('Compagnia assicurativa').selectOption('FONDO');
  await plan.getByLabel('Nome del piano assicurativo').fill('Piano prevenzione');
  await plan.getByLabel('Percentuale di copertura').fill('80');
  await plan.getByRole('button', { name: 'Aggiungi limite assicurativo' }).click();
  await plan.getByLabel('Prestazione').selectOption('DEMO-IGIENE');
  await plan.getByLabel('Quantità annua').fill('1');
  await plan.getByRole('button', { name: 'Salva piano assicurativo' }).click();
  await page.locator('[data-plan-list]').getByText('Fondo sintetico · Piano prevenzione').waitFor();

  const tariff = page.locator('[data-tariff-form]');
  await tariff.getByLabel('Compagnia del listino').selectOption('FONDO');
  await tariff.getByLabel('Prestazione').selectOption('DEMO-IGIENE');
  await tariff.getByLabel('Tariffa (EUR)').fill('50');
  await tariff.getByRole('button', { name: 'Salva tariffa' }).click();
  await page.locator('[data-tariff-list]').getByText(/DEMO-IGIENE.*50,00/).waitFor();

  await page.locator('#insurance-shared-plan').selectOption({ label: 'Fondo sintetico · Piano prevenzione' });
  await page.locator('#insurance-start').fill('2026-01-01');
  await page.getByRole('button', { name: 'Registra copertura' }).click();
  await page.locator('#insurance-coverages').getByText('Piano prevenzione', { exact: false }).waitFor();
  await page.locator('#insurance-plan').selectOption({ index: 0 });
  await page.locator('#insurance-estimate-date').fill('2026-08-01');
  await page.locator('#insurance-estimate-form button[type=submit]').click();
  await page.locator('#insurance-share').getByText(/40,00/).waitFor();
  await page.locator('#insurance-breakdown').getByText(/copertura per 1 prestazioni su 2/).waitFor();
  assert.deepEqual(errors, []);
});

test('insurance claim to remittance: coverage, claim, sent, paid and posted to the account', async context => {
  const { page, api, errors } = await startDemo(context);
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Bia', lastName: 'Prova', birthDate: '1985-05-05', phone: '5550002' } });
  const base = '/api/patients/' + patient.id;
  await api(base + '/account', { method: 'POST', body: { kind: 'debit', amountCents: 20000, date: today(), label: 'Corona provvisoria' } });

  await page.goto('/');
  await selectPatient(page, 'Bia');
  await page.locator('#insurance-module').click();
  await page.locator('#insurance-provider').fill('Fondo Demo');
  await page.locator('#insurance-policy').fill('POL-001');
  await page.locator('#insurance-rate').fill('80');
  await page.locator('#insurance-start').fill('2026-01-01');
  await page.getByRole('button', { name: 'Registra copertura' }).click();
  await page.locator('#insurance-coverages').getByText('Fondo Demo').first().waitFor();

  await page.locator('#insurance-claim-form').waitFor();
  await page.locator('#insurance-claim-charges input[type="checkbox"]').first().check();
  await page.getByRole('button', { name: 'Crea pratica' }).click();
  const claim = page.locator('#insurance-claim-list > li').first();
  await claim.getByRole('button', { name: 'Segna come inviata' }).click();
  await claim.getByRole('textbox', { name: 'Importo pagato (EUR)' }).fill('150,00');
  await claim.getByRole('button', { name: 'Registra pagamento' }).click();
  await claim.getByText('Pagato 150,00', { exact: false }).waitFor();

  const account = await api(base + '/account');
  assert.equal(account.balanceCents, 5000);
  assert.ok(account.entries.some(entry => entry.kind === 'payment' && entry.amountCents === 15000));
  await page.locator('#account-module').click();
  await page.locator('#account-section, #account-module').first().waitFor();
  await page.getByText('50,00', { exact: false }).first().waitFor();
  assert.deepEqual(errors, []);
});

test('recall to campaign: add a recall in the UI, preview the campaign and record the simulated send', async context => {
  const { page, api, errors } = await startDemo(context);
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Caio', lastName: 'Prova', birthDate: '1970-03-03', phone: '5550003' } });

  await page.goto('/');
  await selectPatient(page, 'Caio');
  await page.locator('#recalls-module').click();
  await page.locator('#recall-name').fill('Igiene');
  await page.locator('#recall-due-date').fill(today());
  await page.locator('#recall-interval').selectOption('6');
  await page.locator('#recall-form button[type="submit"]').click();
  await page.locator('#recall-items').getByText('Igiene').first().waitFor();

  await page.locator('#recall-filter button[type="submit"]').click();
  await page.locator('.recall-campaign summary').first().click();
  await page.locator('#recall-campaign-form button[type="submit"]').click();
  await page.locator('#recall-campaign-feedback').getByText('1 messaggi pronti, 0 esclusi.').waitFor();
  assert.match(await page.locator('#recall-campaign-list').innerText(), /Caio Prova · SMS 5550003[\s\S]*Gentile Caio/);
  await page.locator('#recall-campaign-send').click();
  await page.locator('#recall-campaign-feedback').getByText('Invii simulati, gateway non configurato: 1.').waitFor();

  const recalls = await api('/api/patients/' + patient.id + '/recalls');
  assert.equal(recalls.communications.length, 1);
  assert.equal(recalls.communications[0].channel, 'sms');
  await page.locator('#recall-campaign-form button[type="submit"]').click();
  await page.locator('#recall-campaign-feedback').getByText('0 messaggi pronti, 1 esclusi.').waitFor();
  assert.deepEqual(errors, []);
});
