import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

test('payment plans with guarantor, down payment and interest, household plan and plan on treatment procedures', async context => {
  const { page, store, errors } = await startDemo(context);
  const ada = store.patients.create({ firstName: 'Ada', lastName: 'Rata' });
  const bruno = store.patients.create({ firstName: 'Bruno', lastName: 'Rata' });
  const household = store.patientHouseholds.create(ada.id);
  store.patientHouseholds.change(ada.id, { action: 'add', memberId: bruno.id, version: household.version });
  store.account.add(ada.id, { kind: 'debit', amountCents: 60000, date: today(), label: 'Protesi sintetica' });
  const cure = store.treatment.create(bruno.id, { title: 'Cure sintetiche', lines: [
    { code: 'DEMO-IGIENE', tooth: '', quantity: 1, priority: 'normal' },
    { code: 'DEMO-RESTAURO', tooth: '36', quantity: 1, priority: 'normal' }] });
  store.treatment.accept(bruno.id, { planId: cure.id, version: cure.version });

  await page.goto('/');
  await selectPatient(page, 'Ada');
  await page.locator('#account-module').click();
  await page.locator('#account-balance-value').getByText('600,00').waitFor();

  // Piano del paziente con anticipo, interesse, frequenza quindicinale e garante Bruno.
  const form = page.locator('#account-plan-form');
  await form.getByLabel('Importo (EUR)').fill('600');
  await form.getByLabel('Anticipo (EUR)').fill('100');
  await form.getByLabel('Rate').fill('5');
  await form.getByLabel('Frequenza').selectOption('biweekly');
  await form.getByLabel('Interesse annuo (%)').fill('6');
  await form.getByLabel('Garante').selectOption(bruno.id);
  await form.getByRole('button', { name: 'Crea piano' }).click();
  const plans = page.locator('#account-plans');
  await page.locator('#account-plan-feedback').getByText('Piano di rateizzazione creato.').waitFor();
  const own = plans.locator('.account-plan[data-scope="patient"]');
  await own.getByText('garante Bruno Rata', { exact: false }).waitFor();
  await own.getByText('ogni due settimane', { exact: false }).waitFor();
  await own.locator('tr').first().getByText('Anticipo').waitFor();
  assert.equal(await own.locator('tr').count(), 6);

  // Resta disponibile solo il piano sul nucleo.
  assert.equal(await form.getByLabel('Tipo di piano').locator('option[value="patient"]').isDisabled(), true);
  await form.getByLabel('Tipo di piano').selectOption('household');
  await form.getByLabel('Importo (EUR)').fill('200');
  await form.getByLabel('Anticipo (EUR)').fill('');
  await form.getByLabel('Rate').fill('2');
  await form.getByLabel('Interesse annuo (%)').fill('');
  await form.getByLabel('Garante').selectOption(ada.id);
  await form.getByRole('button', { name: 'Crea piano' }).click();
  await plans.locator('.account-plan[data-scope="household"]').getByText('Piano del nucleo').waitFor();
  await form.waitFor({ state: 'hidden' });

  // Bruno vede il piano di cui è garante e quello del nucleo; crea un piano sulle prestazioni del piano di cura.
  await selectPatient(page, 'Bruno');
  await plans.getByText('Garante del piano di Ada Rata').waitFor();
  await plans.locator('.account-plan[data-scope="household"]').waitFor();
  await form.getByLabel('Tipo di piano').selectOption('procedures');
  await form.locator('#account-plan-treatment').selectOption(cure.id);
  assert.equal(await form.getByLabel('Importo (EUR)').inputValue(), '120,00');
  await form.getByLabel('Rate').fill('2');
  await form.getByLabel('Frequenza').selectOption('monthly');
  await form.getByRole('button', { name: 'Crea piano' }).click();
  const linked = plans.locator('.account-plan[data-scope="procedures"]');
  await linked.getByText('Prestazioni eseguite 0 di 2', { exact: false }).waitFor();
  assert.equal(await linked.getByText('In attesa delle prestazioni').count(), 2);
  assert.equal(store.account.paymentPlans.list(bruno.id).length, 3);
  assert.deepEqual(errors, []);
});
