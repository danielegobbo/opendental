import assert from 'node:assert/strict';
import test from 'node:test';
import { startDemo } from './harness.mjs';

test('assignment, restriction and message opt-outs from the registration form; search by site', async context => {
  const { page, api, errors } = await startDemo(context);
  await page.goto('/');
  await page.locator('#patients-module').click();
  await page.locator('#new-patient').click();
  const dialog = page.locator('#patient-dialog');
  await dialog.locator('[name="firstName"]').fill('Rita');
  await dialog.locator('[name="lastName"]').fill('Assegnata');
  await dialog.locator('[name="birthDate"]').fill('2012-03-04');
  await dialog.locator('[name="patientClassId"]').selectOption('pediatric');
  await dialog.locator('[name="creditTypeId"]').selectOption('prepay');
  await dialog.locator('[name="siteId"]').selectOption('main');
  await dialog.locator('[name="schedulingRestricted"]').check();
  await dialog.locator('[name="messageOptOuts"][value="recall"]').check();
  await dialog.locator('button[type="submit"]').click();
  await page.locator('#patient-details').getByText('Classe del paziente: Pedodonzia').waitFor();
  await page.locator('#patient-details').getByText('Prenotazione limitata').waitFor();
  await page.locator('#patient-details').getByText('Messaggi rifiutati: Richiami').waitFor();
  const { patients } = await api('/api/patients?q=Assegnata');
  const saved = (await api('/api/patients/' + patients[0].id + '?include=registration')).patient;
  assert.deepEqual([saved.creditTypeId, saved.siteId, saved.schedulingRestricted, saved.messageOptOuts], ['prepay', 'main', 'yes', 'recall']);

  // Togliere le spunte azzera i valori.
  await page.locator('#edit-patient').click();
  await dialog.locator('[name="schedulingRestricted"]').uncheck();
  await dialog.locator('[name="messageOptOuts"][value="recall"]').uncheck();
  await dialog.locator('button[type="submit"]').click();
  await page.locator('#patient-details').getByText('Classe del paziente: Pedodonzia').waitFor();
  const cleared = (await api('/api/patients/' + patients[0].id + '?include=registration')).patient;
  assert.deepEqual([cleared.schedulingRestricted, cleared.messageOptOuts], ['', '']);

  // Ricerca avanzata per sede.
  await page.locator('#patient-advanced-search summary').click();
  await page.locator('#patient-advanced-search [name="siteId"]').selectOption('main');
  await page.locator('button[data-patient="' + patients[0].id + '"]').waitFor();
  assert.deepEqual(errors, []);
});
