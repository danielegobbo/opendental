import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createHl7Sender } from '../modules/agenda/server.mjs';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { hl7Ack, parseHl7Header } from '../modules/interop/hl7-interface.mjs';
import { createMllpListener } from '../modules/interop/mllp.mjs';
import { selectPatient, startDemo } from './harness.mjs';

test('program links from Gestione to the patient screens, and the HL7 interface log', async context => {
  const received = [];
  const listener = createMllpListener({ onMessage(message) {
    received.push(message);
    return hl7Ack(parseHl7Header(message), 'AA');
  } });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  context.after(() => listener.closeAll());
  const peer = { host: '127.0.0.1', port: listener.address().port };
  const password = 'Prova-e2e-interop-1';
  const localAuth = createLocalAuth([{ username: 'e2e-interop', name: 'Interop E2E',
    roles: ['amministratore', 'reception', 'clinico', 'esportazione'], passwordHash: await hashLocalPassword(password) }], { requireMfa: false });
  const { page, store, origin, errors } = await startDemo(context, { localAuth, hl7Sender: createHl7Sender(peer) });
  store.hl7.configure({ outbound: peer });
  await page.goto('/');
  await page.getByLabel('Nome utente').fill('e2e-interop');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL(url => url.pathname === '/');

  // Registrazione con il sesso, usato dai segnaposto e dai messaggi HL7.
  await page.locator('#new-patient').click();
  await page.locator('#patient-form [name="firstName"]').fill('Lia');
  await page.locator('#patient-form [name="lastName"]').fill('Ponte');
  await page.locator('#patient-form [name="birthDate"]').fill('1988-03-04');
  await page.locator('#patient-form [name="sex"]').selectOption('female');
  await page.locator('#save-patient').click();
  await page.locator('#patients-module').click();
  await page.locator('#patient-details').getByText('Sesso: Femmina').waitFor();

  await page.locator('#tables-module').click();
  await page.locator('#program-links summary').click();
  const form = page.locator('#program-links-form');
  await form.locator('[name="name"]').fill('Imaging');
  await form.locator('[name="template"]').fill('javascript:alert(1)');
  await form.getByRole('button', { name: 'Salva collegamento' }).click();
  await page.locator('#program-links-feedback.error').waitFor();
  await form.locator('[name="template"]').fill(origin + '/healthz?n={lastName}&s={sex}');
  await form.getByLabel('Cartella clinica').check();
  await form.getByRole('button', { name: 'Salva collegamento' }).click();
  await page.locator('#program-links-list li').filter({ hasText: 'Imaging' }).waitFor();
  await form.locator('[name="name"]').fill('Camera');
  await form.locator('[name="kind"]').selectOption('file');
  await form.locator('[name="template"]').fill('PN={fullName}\nDN={birthDateCompact}');
  await form.locator('[name="fileName"]').fill('camera.txt');
  await form.getByLabel('Scheda paziente').uncheck();
  await form.getByLabel('Documenti e immagini').check();
  await form.getByRole('button', { name: 'Salva collegamento' }).click();
  await page.locator('#program-links-list li').filter({ hasText: 'Camera' }).waitFor();
  if (process.env.OPENDENTAL_E2E_SHOTS) await page.locator('#program-links').screenshot({ path: process.env.OPENDENTAL_E2E_SHOTS + '/tabelle.png' });

  await selectPatient(page, 'Ponte');
  await page.locator('#patients-module').click();
  const toolbar = page.locator('#patient-program-links');
  const opened = page.context().waitForEvent('request', request => request.url().includes('/healthz?'));
  await toolbar.getByRole('button', { name: 'Imaging' }).click();
  assert.equal(new URL((await opened).url()).search, '?n=Ponte&s=F');
  await toolbar.getByText('Imaging avviato.').waitFor();
  assert.equal(await toolbar.getByRole('button').count(), 1);
  await page.locator('#clinical-module').click();
  await page.locator('#clinical-program-links').getByRole('button', { name: 'Imaging' }).waitFor();
  await page.locator('#documents-module').click();
  const download = page.waitForEvent('download');
  await page.locator('#documents-program-links').getByRole('button', { name: 'Camera' }).click();
  const file = await download;
  assert.equal(file.suggestedFilename(), 'camera.txt');
  assert.equal(await readFile(await file.path(), 'utf8'), 'PN=Lia Ponte\nDN=19880304');
  if (process.env.OPENDENTAL_E2E_SHOTS) await page.screenshot({ path: process.env.OPENDENTAL_E2E_SHOTS + '/documenti.png' });

  await page.locator('#exchange-module').click();
  const row = page.locator('#hl7-messages tr');
  await row.filter({ hasText: 'ADT^A04' }).filter({ hasText: 'In attesa' }).waitFor();
  await page.getByRole('button', { name: 'Invia ora' }).click();
  await page.locator('#hl7-feedback').getByText('Consegna eseguita: 1 confermati').waitFor();
  assert.match(received[0], /Ponte\^Lia\|\|19880304\|F/);
  await row.filter({ hasText: 'Confermato' }).getByRole('button', { name: /^Dettaglio/ }).click();
  await page.locator('#hl7-payload').getByText('Ponte^Lia').waitFor();
  await page.getByRole('button', { name: /^Reinvia/ }).click();
  await page.locator('#hl7-feedback').getByText('Messaggio rimesso in coda.').waitFor();
  assert.equal(await row.count(), 2);
  if (process.env.OPENDENTAL_E2E_SHOTS) await page.locator('#hl7-interface').screenshot({ path: process.env.OPENDENTAL_E2E_SHOTS + '/hl7.png' });
  assert.deepEqual(errors, []);
});
