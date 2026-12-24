import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { openActions, selectPatient, startDemo, today } from './harness.mjs';

test('configures appointment custom fields in Gestione and shows their values in dialog, popover, print and copies', async context => {
  const password = randomBytes(18).toString('base64url');
  const localAuth = createLocalAuth([{
    username: 'e2e-fields', name: 'Campi E2E', roles: ['amministratore', 'reception'], passwordHash: await hashLocalPassword(password),
  }], { requireMfa: false });
  const { page, api, errors } = await startDemo(context, { localAuth });
  await page.addInitScript(() => { window.print = () => { window.printed = (window.printed ?? 0) + 1; }; });
  await page.goto('/');
  await page.waitForURL('**/login');
  await page.getByLabel('Nome utente').fill('e2e-fields');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL(url => url.pathname === '/');
  await api('/api/patients', { method: 'POST', body: { firstName: 'Eva', lastName: 'Campi', phone: '5550400' } });

  // Configurazione in Gestione: testo, elenco e sì/no.
  await page.locator('#tables-module').click();
  const fieldsSection = page.locator('#studio-appointment-fields');
  await fieldsSection.locator('summary').click();
  const form = page.locator('#studio-appointment-fields-form');
  const addField = async ({ name, type, choices, position }) => {
    await page.locator('#studio-appointment-field-new').click();
    await page.locator('#studio-appointment-field-name').fill(name);
    await page.locator('#studio-appointment-field-type').selectOption(type);
    if (choices !== undefined) await page.locator('#studio-appointment-field-choices').fill(choices);
    await page.locator('#studio-appointment-field-position').fill(String(position));
    await form.locator('button[type="submit"]').click();
    await page.locator('#studio-appointment-fields-list li').filter({ hasText: name }).waitFor();
  };
  await addField({ name: 'Referente', type: 'text', position: 1 });
  await addField({ name: 'Priorità', type: 'list', choices: 'Alta\nBassa', position: 2 });
  await addField({ name: 'Digiuno', type: 'boolean', position: 3 });
  await page.locator('#studio-appointment-fields-list li').filter({ hasText: 'Priorità · Elenco di scelte · Scelte: Alta, Bassa · Ordine 2' }).waitFor();
  await page.locator('#studio-appointment-fields-list li').filter({ hasText: 'Digiuno · Sì/No · Ordine 3' }).waitFor();

  // Nuovo appuntamento con i campi aggiuntivi compilati.
  const day = today();
  await page.locator('#agenda-module').click();
  await page.locator('#date').fill(day);
  await page.locator('.agenda-grid__heading').first().waitFor();
  await selectPatient(page, 'Eva');
  await page.locator('#new-appointment').click();
  const dialog = page.locator('#appointment-dialog');
  await dialog.locator('#appointment-date').fill(day);
  await dialog.locator('#appointment-time').fill('10:00');
  await dialog.getByLabel('Referente').fill('Dott. Bianchi');
  await dialog.getByLabel('Priorità').selectOption('Alta');
  await dialog.getByLabel('Digiuno').selectOption('false');
  await dialog.locator('#save-appointment').click();
  await page.locator('#feedback').getByText('Appuntamento creato.').waitFor();
  const dayData = await api('/api/agenda?date=' + day);
  const fields = Object.fromEntries(dayData.appointmentFields.map(field => [field.name, field]));
  let visit = dayData.appointments.find(item => item.patientName === 'Eva Campi');
  assert.deepEqual(visit.customFields, {
    [fields.Referente.id]: 'Dott. Bianchi', [fields.Priorità.id]: 'Alta', [fields.Digiuno.id]: false,
  });

  // Fumetto della griglia e stampa del giorno.
  const card = page.locator('#agenda-grid [data-appointment-id="' + visit.id + '"]');
  await card.click();
  const popover = page.locator('.agenda-grid__popover');
  await popover.getByText(/Referente: Dott\. Bianchi/).waitFor();
  assert.match(await popover.innerText(), /Priorità: Alta · Digiuno: No/);
  await popover.locator('.agenda-grid__popover-close').click();
  await openActions(page);
  await page.getByRole('button', { name: 'Stampa agenda' }).click();
  const printDialog = page.locator('#agenda-print-dialog');
  await printDialog.getByRole('button', { name: 'Stampa', exact: true }).click();
  const sheet = page.locator('#print-root');
  await sheet.locator('.agenda-print').waitFor({ state: 'attached' });
  const printed = await sheet.locator('[data-appointment-id="' + visit.id + '"]').textContent();
  for (const expected of ['Referente: Dott. Bianchi', 'Priorità: Alta', 'Digiuno: No']) assert.ok(printed.includes(expected), expected);

  // Disattivare il campo in Gestione conserva il valore ma lo toglie dal dialogo di modifica.
  await page.locator('#tables-module').click();
  if (!(await fieldsSection.evaluate(element => element.open))) await fieldsSection.locator('summary').click();
  await page.locator('#studio-appointment-fields-list li').filter({ hasText: 'Priorità' })
    .getByRole('button', { name: 'Disattiva campo Priorità' }).click();
  await page.locator('#studio-appointment-fields-list li').filter({ hasText: 'Priorità · Elenco di scelte · Scelte: Alta, Bassa · Ordine 2 · Disattivato' }).waitFor();
  await page.locator('#agenda-module').click();
  await page.locator('#date').fill(day);
  await page.locator('#agenda-grid [data-appointment-id="' + visit.id + '"]').click();
  await page.locator('.agenda-grid__popover').getByText(/Priorità: Alta/).waitFor();
  await page.locator('.agenda-grid__popover .agenda-grid__popover-close').click();
  await page.locator('#agenda-grid [data-appointment-id="' + visit.id + '"]').click();
  await page.getByRole('button', { name: 'Modifica appuntamento di Eva Campi' }).click();
  assert.equal(await dialog.getByLabel('Priorità').count(), 0);
  await dialog.getByLabel('Referente').fill('Dott.ssa Verdi');
  await dialog.locator('#save-appointment').click();
  await page.locator('#feedback').getByText('Appuntamento aggiornato.').waitFor();
  visit = (await api('/api/agenda?date=' + day)).appointments.find(item => item.id === visit.id);
  assert.deepEqual(visit.customFields, {
    [fields.Referente.id]: 'Dott.ssa Verdi', [fields.Priorità.id]: 'Alta', [fields.Digiuno.id]: false,
  });

  // Copia nel pinboard: la nuova visita riporta i valori, compreso quello del campo disattivato.
  await page.locator('#agenda-grid [data-appointment-id="' + visit.id + '"]').click();
  await page.getByRole('button', { name: 'Copia nel pinboard appuntamento di Eva Campi' }).click();
  await page.locator('#feedback').getByText('Eva Campi nel pinboard.').waitFor();
  const pinboard = page.locator('#agenda-pinboard');
  await pinboard.getByRole('button', { name: 'Posa in agenda Eva Campi' }).click();
  await pinboard.getByLabel('Poltrona').selectOption({ label: 'Poltrona 2' });
  await pinboard.getByLabel('Ora').fill('11:00');
  await pinboard.getByRole('button', { name: 'Posa in agenda', exact: true }).click();
  await page.locator('#feedback').getByText('Copia posata in agenda.').waitFor();
  const copies = (await api('/api/agenda?date=' + day)).appointments.filter(item => item.patientName === 'Eva Campi' && item.id !== visit.id);
  assert.equal(copies.length, 1);
  assert.deepEqual(copies[0].customFields, visit.customFields);
  assert.deepEqual(errors, []);
});
