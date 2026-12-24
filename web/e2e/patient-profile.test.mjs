import assert from 'node:assert/strict';
import test from 'node:test';
import { startDemo, selectPatient } from './harness.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('extends the patient card with contacts, administrative fields, billing type, providers and photo', async context => {
  const { page, errors, store } = await startDemo(context);
  const provider = store.availability.addProvider('Dott. Scheda E2E');
  store.studio.definitions.save('billing-type', { name: 'Convenzione E2E', position: 3 });

  await page.goto('/');
  await page.locator('#patients-module').click();
  await page.locator('#new-patient').click();
  const form = page.locator('#patient-form');
  await form.locator('[name="firstName"]').fill('Elena');
  await form.locator('[name="lastName"]').fill('Scheda');
  await form.locator('[name="middleName"]').fill('Maria');
  await form.locator('[name="preferredName"]').fill('Leni');
  await form.locator('[name="title"]').fill('Dott.ssa');
  await form.locator('[name="salutation"]').fill('Gentile Elena');
  await form.locator('[name="birthDate"]').fill('1984-06-07');
  await form.locator('[name="preferredPronoun"]').selectOption('she-her');
  await form.locator('[name="phone"]').fill('+39 333 555 0001');
  await form.locator('[name="phoneHome"]').fill('011 555 0002');
  await form.locator('[name="phoneWork"]').fill('02 555 0003');
  await form.locator('[name="email"]').fill('elena@example.test');
  await form.locator('[name="additionalEmail1"]').fill('elena.alt@example.test');
  await form.locator('[name="address"]').fill('Via Scheda 1');
  await form.locator('[name="address2"]').fill('Scala C');
  await form.locator('[name="city"]').fill('Torino');
  await form.locator('[name="postalCode"]').fill('10100');
  await form.locator('[name="province"]').fill('to');
  await form.locator('[name="addressNote"]').fill('Citofono 5.');
  await form.locator('[name="firstVisit"]').fill('2020-05-06');
  await form.locator('[name="arriveEarlyMinutes"]').fill('20');
  await form.locator('[name="billingTypeId"]').selectOption({ label: 'Convenzione E2E' });
  await form.locator('[name="primaryProviderId"]').selectOption({ label: 'Dott. Scheda E2E' });
  await page.locator('#save-patient').click();
  await page.locator('#patient-dialog').waitFor({ state: 'hidden' });

  const details = page.locator('#patient-details');
  for (const text of ['Secondo nome: Maria', 'Nome preferito: Leni', 'Titolo: Dott.ssa', 'Saluto: Gentile Elena',
    'Pronome preferito: Lei (she/her)', 'Cellulare: +39 333 555 0001', 'Telefono casa: 011 555 0002',
    'Telefono lavoro: 02 555 0003', 'Altre e-mail: elena.alt@example.test', 'Scala C',
    'Note su indirizzo e telefono: Citofono 5.', 'Data della prima visita:', 'Arrivo anticipato: 20 minuti',
    'Tipo di fatturazione: Convenzione E2E', 'Operatore primario: Dott. Scheda E2E']) {
    await details.getByText(text).waitFor();
  }
  assert.ok((await details.textContent()).includes('10100, Torino, TO'));

  // La ricerca trova anche il telefono di casa e l'e-mail aggiuntiva.
  await selectPatient(page, '011 555 0002');
  await details.getByText('Nome preferito: Leni').waitFor();
  await page.locator('#patient-query').fill('elena.alt@example.test');
  await page.locator('#patient-search button[type="submit"]').click();
  await page.locator('#patient-results button[data-patient]').first().waitFor();

  // Foto dalla scheda, poi rimozione.
  await page.locator('#patient-photo-input').setInputFiles({ name: 'foto.png', mimeType: 'image/png', buffer: png });
  await page.locator('#patient-photo').waitFor({ state: 'visible' });
  await page.locator('#patient-photo-feedback').getByText('Foto del paziente salvata.').waitFor();
  assert.match(await page.locator('#patient-photo').getAttribute('src'), /\/photo\?v=/);
  await page.locator('#patient-photo-remove').click();
  await page.locator('#patient-photo').waitFor({ state: 'hidden' });
  await page.locator('#patient-photo-feedback').getByText('Foto del paziente rimossa.').waitFor();

  // Modifica dalla scheda: i nuovi campi restano compilati e lo storico li elenca.
  await page.locator('#edit-patient').click();
  assert.equal(await form.locator('[name="phoneHome"]').inputValue(), '011 555 0002');
  assert.equal(await form.locator('[name="billingTypeId"]').inputValue() !== '', true);
  await form.locator('[name="middleName"]').fill('Gianna');
  await page.locator('#save-patient').click();
  await page.locator('#patient-dialog').waitFor({ state: 'hidden' });
  await details.getByText('Secondo nome: Gianna').waitFor();
  await page.locator('#patient-changes summary').click();
  await page.locator('#patient-change-list li').filter({ hasText: 'Secondo nome' }).first().waitFor();
  assert.ok(provider.id);
  assert.deepEqual(errors, []);
});
