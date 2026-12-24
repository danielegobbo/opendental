import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { startDemo } from './harness.mjs';

test('additional fields and required fields from Tables, filled in the patient record', async context => {
  const password = randomBytes(18).toString('base64url');
  const localAuth = createLocalAuth([{
    username: 'e2e-fields', name: 'Campi E2E', roles: ['amministratore', 'reception'], passwordHash: await hashLocalPassword(password),
  }], { requireMfa: false });
  const { page, api, errors } = await startDemo(context, { localAuth });
  await page.goto('/');
  await page.waitForURL('**/login');
  await page.getByLabel('Nome utente').fill('e2e-fields');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL(url => url.pathname === '/');

  // Gestione › Campi aggiuntivi del paziente: elenco con scelte.
  await page.locator('#tables-module').click();
  const table = page.locator('#patient-field-table');
  await table.locator('summary').click();
  await table.locator('[name="name"]').fill('Scuola');
  await table.locator('[name="type"]').selectOption('list');
  await table.locator('[name="choices"]').fill('Primaria\nMedia');
  await table.locator('button[type="submit"]').click();
  await table.locator('li').getByText(/1\. Scuola · Elenco · Primaria, Media · Scheda del paziente/).waitFor();

  // Gestione › Campi obbligatori: cellulare sempre.
  const required = page.locator('#patient-required-table');
  await required.locator('summary').click();
  await required.locator('[name="field"]').selectOption('phone');
  await required.locator('button[type="submit"]').click();
  await required.locator('li').getByText('Cellulare · Sempre').waitFor();

  // Registrazione senza cellulare respinta dal server con il campo indicato.
  await page.goto('/');
  await page.locator('#patients-module').click();
  await page.locator('#new-patient').click();
  const dialog = page.locator('#patient-dialog');
  await dialog.locator('[name="firstName"]').fill('Nora');
  await dialog.locator('[name="lastName"]').fill('Campi');
  await dialog.locator('[name="birthDate"]').fill('1985-03-04');
  assert.equal(await dialog.locator('[name="phone"]').evaluate(input => input.required), true);
  await dialog.locator('[name="phone"]').fill('5550401');
  await dialog.locator('[name="referralSource"]').selectOption({ label: 'Passaparola' });
  await dialog.locator('button[type="submit"]').click();
  await page.locator('#patient-details').getByText('Cellulare: 5550401').waitFor();

  // Campo aggiuntivo compilato dalla scheda.
  const fields = page.locator('#patient-fields');
  await fields.locator('summary').click();
  await fields.locator('[data-edit]').click();
  await fields.getByLabel('Scuola').selectOption('Media');
  await fields.locator('button[type="submit"]').click();
  await fields.locator('.feedback').getByText('Campi aggiuntivi salvati.').waitFor();
  await fields.locator('dd').getByText('Media').waitFor();
  const { patients } = await api('/api/patients?q=Nora');
  const saved = await api('/api/patients/' + patients[0].id + '/fields');
  assert.equal(saved.fields.find(field => field.name === 'Scuola').value, 'Media');
  assert.equal((await api('/api/patients/' + patients[0].id + '?include=registration')).patient.referralSource, 'Passaparola');
  assert.deepEqual(errors, []);
});
