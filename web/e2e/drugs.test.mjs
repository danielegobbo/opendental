import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { selectPatient, startDemo } from './harness.mjs';

test('previews and imports a drug in Tables, then uses it in a prescription', async context => {
  const password = randomBytes(18).toString('base64url');
  const localAuth = createLocalAuth([{
    username: 'e2e-farmaci', name: 'Operatore E2E', roles: ['amministratore', 'clinico', 'reception'],
    passwordHash: await hashLocalPassword(password),
  }]);
  const { page, api, errors } = await startDemo(context, { localAuth });
  await page.goto('/');
  await page.waitForURL('**/login');
  await page.getByLabel('Nome utente').fill('e2e-farmaci');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL(url => url.pathname === '/');
  await api('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Farmaci' } });

  await page.locator('#tables-module').click();
  await page.locator('#prescription-drugs summary').click();
  const csv = 'Nome;Principio attivo;Forma;Dosaggio;Posologia;Quantità;Note\r\n'
    + 'Farmaco sintetico;fittizolo;bustine;20 mg;Istruzione sintetica;6 bustine;Nota sintetica\r\n';
  await page.getByLabel('File CSV dei farmaci').setInputFiles({
    name: 'farmaci.csv', mimeType: 'text/csv', buffer: Buffer.from(csv),
  });
  await page.getByRole('button', { name: 'Verifica file dei farmaci' }).click();
  await page.locator('#prescription-drug-preview').getByText('Farmaco sintetico 20 mg bustine').waitFor();
  const path = '/api/tables/prescription-drugs';
  assert.ok((await api(path)).drugs.every(drug => drug.name !== 'Farmaco sintetico'));
  await page.getByRole('button', { name: 'Applica importazione farmaci' }).click();
  await page.locator('#prescription-drugs-list').getByText('Farmaco sintetico', { exact: false }).waitFor();
  const exported = await page.request.get(await page.getByRole('link', { name: 'Scarica farmaci CSV' }).getAttribute('href'));
  assert.equal(exported.status(), 200);
  assert.ok((await exported.text()).includes(csv.split('\r\n')[1]));

  await selectPatient(page, 'Ada Farmaci');
  await page.locator('#clinical-module').click();
  await page.locator('#rx-preset').selectOption({ label: 'Farmaco sintetico 20 mg bustine' });
  assert.equal(await page.locator('#rx-drug').inputValue(), 'Farmaco sintetico 20 mg bustine');
  assert.equal(await page.locator('#rx-sig').inputValue(), 'Istruzione sintetica');
  assert.equal(await page.locator('#rx-quantity').inputValue(), '6 bustine');
  assert.equal(await page.locator('#rx-note').inputValue(), 'Nota sintetica');
  assert.deepEqual(errors, []);
});
