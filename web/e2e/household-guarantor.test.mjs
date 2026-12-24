import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

test('assigns a household guarantor and prints the patient statement addressed to them', async context => {
  const { page, store, errors } = await startDemo(context);
  const ada = store.patients.create({ firstName: 'Ada', lastName: 'Nucleo' });
  const bruno = store.patients.create({ firstName: 'Bruno', lastName: 'Nucleo' });
  const household = store.patientHouseholds.create(ada.id);
  store.patientHouseholds.change(ada.id, { action: 'add', memberId: bruno.id, version: household.version });
  store.account.add(ada.id, { kind: 'debit', amountCents: 4200, date: today(), label: 'Visita sintetica' });

  await page.addInitScript(() => {
    const open = window.open.bind(window);
    window.open = (...args) => {
      const popup = open(...args);
      if (popup) popup.print = () => { popup.document.body.dataset.printed = 'yes'; };
      return popup;
    };
  });
  await page.goto('/');
  await selectPatient(page, 'Ada Nucleo');
  await page.locator('#patients-module').click();
  const details = page.locator('#patient-household');
  await details.locator('summary').first().click();
  await details.getByLabel('Garante dei pagamenti').selectOption(bruno.id);
  await details.getByRole('button', { name: 'Assegna garante' }).click();
  await details.locator('[data-guarantor]').filter({ hasText: /Bruno Nucleo dal/ }).waitFor();

  await page.locator('#account-module').click();
  const statement = page.locator('#account-statement');
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    statement.locator('button[type=submit]').click(),
  ]);
  await popup.locator('body[data-printed=yes]').waitFor();
  await popup.getByText('Paziente: Ada Nucleo').waitFor();
  await popup.getByText(/Bruno Nucleo/).waitFor();
  await popup.close();
  assert.deepEqual(errors, []);
});
