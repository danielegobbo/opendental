import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { selectPatient, startDemo } from './harness.mjs';

test('configures document templates and uses a reusable treatment plan from the patient workspace', async context => {
  const password = randomBytes(18).toString('base64url');
  const localAuth = createLocalAuth([{
    username: 'e2e-modelli', name: 'Operatore E2E', roles: ['amministratore', 'clinico', 'reception'],
    passwordHash: await hashLocalPassword(password),
  }]);
  const { page, api, errors } = await startDemo(context, { localAuth });
  await page.goto('/');
  await page.waitForURL('**/login');
  await page.getByLabel('Nome utente').fill('e2e-modelli');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL(url => url.pathname === '/');
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Eva', lastName: 'Modelli' } });

  await page.locator('#tables-module').click();
  await page.locator('#document-templates summary').click();
  const editor = page.locator('#document-template-form');
  await editor.getByLabel('Titolo', { exact: true }).fill('Consenso sintetico');
  await editor.getByLabel('Testo', { exact: true }).fill('Io {firmatario} per il paziente {paziente}.');
  await editor.getByRole('button', { name: 'Salva modello' }).click();
  await page.locator('#document-templates-list').getByText('Consenso sintetico · Consenso').waitFor();
  await editor.getByLabel('Tipo').selectOption('letter');
  await editor.getByLabel('Titolo', { exact: true }).fill('Lettera sintetica');
  await editor.getByLabel('Cartella').selectOption('amministrativi');
  await editor.getByLabel('Testo', { exact: true }).fill('Alla cortese attenzione di {destinatario}. Paziente {paziente}.');
  await editor.getByRole('button', { name: 'Salva modello' }).click();
  await page.locator('#document-templates-list').getByText('Lettera sintetica · Lettera').waitFor();

  await page.locator('#prescription-templates summary').click();
  const rxEditor = page.locator('#prescription-template-form');
  await rxEditor.getByLabel('Titolo del modello').fill('Antidolorifico sintetico');
  await rxEditor.getByLabel('Farmaco').fill('Farmaco Fittizio 500 mg');
  await rxEditor.getByLabel('Posologia').fill('1 compressa al bisogno');
  await rxEditor.getByLabel('Quantità').fill('10 compresse');
  await rxEditor.getByLabel('Parole chiave per le allergie').fill('fittizina');
  await rxEditor.getByRole('button', { name: 'Salva modello di prescrizione' }).click();
  await page.locator('#prescription-templates-list').getByText('Antidolorifico sintetico · Farmaco Fittizio 500 mg').waitFor();

  await selectPatient(page, 'Eva');
  await page.locator('#documents-module').click();
  await page.locator('#documents-consent-template').selectOption({ label: 'Consenso sintetico' });
  await page.locator('#documents-consent-signer').fill('Nome Fittizio');
  await page.getByRole('button', { name: 'Anteprima consenso' }).click();
  await page.getByText(/Io Nome Fittizio per il paziente Eva Modelli/).waitFor();
  await page.locator('#documents-signature').scrollIntoViewIfNeeded();
  const signature = await page.locator('#documents-signature').boundingBox();
  assert.ok(signature);
  await page.mouse.move(signature.x + 10, signature.y + 10);
  await page.mouse.down();
  await page.mouse.move(signature.x + 40, signature.y + 20, { steps: 4 });
  await page.mouse.up();
  await page.getByRole('button', { name: 'Salva consenso firmato' }).click();
  await page.getByText('Consenso firmato salvato.').waitFor();
  await page.locator('#documents-letter-template').selectOption({ label: 'Lettera sintetica' });
  await page.locator('#documents-letter-recipient').fill('Segreteria');
  await page.getByRole('button', { name: 'Anteprima lettera' }).click();
  await page.getByText(/Alla cortese attenzione di Segreteria/).waitFor();
  await page.getByRole('button', { name: 'Salva PDF negli allegati' }).click();
  await page.getByText('Lettera salvata negli allegati.').waitFor();

  await page.locator('#clinical-module').click();
  await page.locator('#rx-preset').selectOption({ label: 'Antidolorifico sintetico' });
  assert.equal(await page.locator('#rx-drug').inputValue(), 'Farmaco Fittizio 500 mg');
  assert.equal(await page.locator('#rx-sig').inputValue(), '1 compressa al bisogno');

  await page.locator('#treatment-module').click();
  await page.locator('#treatment-templates summary').click();
  await page.getByRole('button', { name: 'Nuovo modello di piano' }).click();
  await page.locator('#treatment-name').fill('Percorso prevenzione');
  await page.locator('#treatment-draft-lines [name="code"]').selectOption('DEMO-IGIENE');
  await page.locator('#treatment-draft-lines [name="quantity"]').fill('2');
  assert.equal(await page.locator('#treatment-draft-lines [name="price"]').isVisible(), false);
  await page.getByRole('button', { name: 'Salva modello di piano' }).click();
  const model = page.locator('#treatment-template-list li').filter({ hasText: 'Percorso prevenzione' });
  await model.getByRole('button', { name: 'Usa modello' }).click();
  assert.equal(await page.locator('#treatment-name').inputValue(), 'Percorso prevenzione');
  await page.getByRole('button', { name: 'Salva proposta' }).click();
  await page.getByText('Proposta salvata.').waitFor();
  const { plans } = await api('/api/patients/' + patient.id + '/treatment');
  assert.deepEqual(plans.map(plan => [plan.title, plan.lines[0].code, plan.lines[0].quantity]),
    [['Percorso prevenzione', 'DEMO-IGIENE', 2]]);
  assert.deepEqual(errors, []);
});
