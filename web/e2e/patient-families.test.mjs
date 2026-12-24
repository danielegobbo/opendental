import assert from 'node:assert/strict';
import test from 'node:test';
import { startDemo } from './harness.mjs';

test('family members, default guardians, super family and clones from the patient module', async context => {
  const { page, api, errors } = await startDemo(context);
  page.on('dialog', dialog => dialog.accept());
  const paolo = (await api('/api/patients', { method: 'POST', body: {
    firstName: 'Paolo', lastName: 'Famiglia', birthDate: '1975-04-01', sex: 'male', city: 'Padova', phone: '5550201' } })).patient;
  const bruno = (await api('/api/patients', { method: 'POST', body: {
    firstName: 'Bruno', lastName: 'Allargata', birthDate: '1950-02-02', phone: '5550202' } })).patient;
  await api('/api/patients/' + bruno.id + '/household', { method: 'POST' });

  await page.goto('/');
  await page.locator('#patients-module').click();
  await page.locator('#patient-query').fill('Famiglia');
  await page.locator('button[data-patient="' + paolo.id + '"]').click();
  await page.locator('#patient-details').getByText('Numero paziente: ' + paolo.patientNumber).waitFor();

  // Aggiungi familiari: moglie e figlio con il cognome della scheda aperta.
  const household = page.locator('#patient-household');
  await household.locator('summary').first().click();
  await household.locator('[data-add-family] summary').click();
  const rows = household.locator('[data-add-family] [data-rows] > div');
  await rows.nth(0).locator('[name="firstName"]').fill('Marta');
  await rows.nth(0).locator('[name="birthDate"]').fill('1977-09-12');
  await rows.nth(0).locator('[name="sex"]').selectOption('female');
  await rows.nth(0).locator('[name="position"]').selectOption('married');
  await household.locator('[data-add-family] [data-row]').click();
  await rows.nth(1).locator('[name="firstName"]').fill('Luca');
  await rows.nth(1).locator('[name="birthDate"]').fill('2012-01-20');
  await rows.nth(1).locator('[name="sex"]').selectOption('male');
  await rows.nth(1).locator('[name="position"]').selectOption('child');
  await household.locator('[data-add-family] button[type="submit"]').click();
  await household.locator('[role="status"]').getByText('Familiari registrati: 2.').waitFor();
  await household.locator('ul li').getByText(/Luca Famiglia · Figlio · M · \d+ anni/).waitFor();

  // Tutori predefiniti: Luca riceve padre e madre.
  await household.locator('[data-guardians]').click();
  await household.locator('[role="status"]').getByText('Tutori aggiunti o aggiornati: 2.').waitFor();
  const members = (await api('/api/patients/' + paolo.id + '?include=registration')).household.members;
  const child = members.find(member => member.firstName === 'Luca');
  const profile = await api('/api/patients/' + child.id + '?include=registration');
  assert.deepEqual(profile.guardians.map(row => row.degree).sort(), ['father', 'mother']);

  // Super famiglia: il nucleo di Bruno entra in quella di Paolo.
  const links = page.locator('.patient-family-links');
  await links.locator('[data-super-family] summary').click();
  await links.locator('[data-super-add] [name="query"]').fill('Allargata');
  await links.locator('[data-super-add] [data-search]').click();
  await links.locator('[data-super-add] [name="targetId"]').selectOption(bruno.id);
  await links.locator('[data-super-add] button[type="submit"]').click();
  await links.locator('[data-super-summary]').getByText(/^Nuclei: 2 · /).waitFor();
  await links.locator('[data-super-family] li').getByText(/Capofila/).waitFor();
  await links.locator('[data-super-family] li').nth(1).getByRole('checkbox').check();
  await links.locator('[data-super-family] li').nth(1).getByRole('checkbox').and(page.locator(':checked')).waitFor();

  // Clone con un altro operatore, sincronizzato e poi scollegato.
  await links.locator('[data-clones] summary').click();
  await links.locator('[data-clone-add] button[type="submit"]').click();
  await links.locator('[role="status"]').getByText('Clone creato: PAOLO FAMIGLIA.').waitFor();
  await links.locator('[data-clone-summary]').getByText('Cloni collegati: 1').waitFor();
  await links.locator('[data-clone-tools] [data-sync]').click();
  await links.locator('[role="status"]').getByText('Cloni aggiornati: 0.').waitFor();
  await links.locator('[data-clones] li').getByRole('button', { name: 'Interrompi collegamento' }).click();
  await links.locator('[data-clone-summary]').getByText('Nessun clone collegato.').waitFor();
  assert.deepEqual(errors, []);
});
