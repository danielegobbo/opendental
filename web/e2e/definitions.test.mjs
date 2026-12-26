import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { zonedMinute } from '../modules/agenda/public/studio-zone.mjs';
import { selectPatient, startDemo, today } from './harness.mjs';

async function signIn(context) {
  const password = randomBytes(18).toString('base64url');
  const localAuth = createLocalAuth([{
    username: 'e2e-tabelle', name: 'Gestione E2E', roles: ['amministratore', 'reception', 'clinico', 'contabilita'],
    passwordHash: await hashLocalPassword(password),
  }], { requireMfa: false });
  const demo = await startDemo(context, { localAuth });
  demo.page.setDefaultTimeout(15_000);
  await demo.page.goto('/');
  await demo.page.waitForURL('**/login');
  await demo.page.getByLabel('Nome utente').fill('e2e-tabelle');
  await demo.page.getByLabel('Password').fill(password);
  await demo.page.getByRole('button', { name: 'Accedi' }).click();
  await demo.page.waitForURL(url => url.pathname === '/');
  return demo;
}

test('definitions from Gestione feed alerts, notes, folders, confirmations and procedure categories', async context => {
  const { page, api, errors } = await signIn(context);
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Dora', lastName: 'Prova', birthDate: '1985-05-05' } });
  const day = await api('/api/agenda?date=' + today());
  await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, startMinute: zonedMinute(today(), 600, 'Europe/Rome'), operatoryId: day.operatories[0].id, pattern: 'XXXXXX',
  } });

  await page.locator('#tables-module').click();
  await page.locator('#definitions summary').click();
  const add = async (category, name, color) => {
    await page.locator('#definitions-category').selectOption(category);
    await page.locator('#definitions-name').fill(name);
    if (color) await page.locator('#definitions-color').fill(color);
    await page.locator('#definitions-form button[type="submit"]').click();
    await page.locator('#definitions-list li').filter({ hasText: name }).waitFor();
  };
  await add('alert-category', 'Amministrazione', '#114488');
  await add('clinical-note-type', 'Telefonata', '#336633');
  await add('document-folder', 'Preventivi firmati');
  assert.equal(await page.locator('#definitions-color-field').isVisible(), false);
  await add('confirmation-status', 'Messaggio lasciato', '#123456');
  await add('procedure-category', 'Estetica', '#884411');
  // Una voce non usata si elimina; una riservata non ha il comando.
  await add('procedure-category', 'Da togliere', '#000000');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Elimina Da togliere' }).click();
  await page.locator('#definitions-feedback').getByText('Voce eliminata.').waitFor();
  assert.equal(await page.locator('#definitions-list li').filter({ hasText: 'Da togliere' }).count(), 0);
  await page.locator('#definitions-category').selectOption('document-folder');
  assert.equal(await page.getByRole('button', { name: 'Elimina Consensi' }).count(), 0);

  // Categoria della prestazione scelta dalle Definizioni.
  await page.locator('#procedures > summary').click();
  await page.getByRole('button', { name: 'Modifica prestazione DEMO-RESTAURO' }).click();
  await page.locator('#tables-category').selectOption('Estetica');
  await page.locator('#tables-editor button[type="submit"]').click();
  await page.locator('#tables-rows tr').filter({ hasText: 'DEMO-RESTAURO' }).filter({ hasText: 'Estetica' }).waitFor();

  await selectPatient(page, 'Dora');
  await page.locator('#patients-module').click();
  await page.locator('#patient-alerts input[name="text"]').fill('Chiamare al mattino');
  await page.locator('#patient-alerts select[name="severity"]').selectOption({ label: 'Amministrazione' });
  await page.locator('#patient-alerts button[type="submit"]').click();
  await page.locator('#patient-alerts li').filter({ hasText: 'Amministrazione' }).waitFor();

  await page.locator('#clinical-module').click();
  await page.locator('#clinical-note-type').selectOption({ label: 'Telefonata' });
  await page.locator('#clinical-note').fill('Richiamato per controllo.');
  await page.locator('#clinical-note-form button[type="submit"]').click();
  await page.locator('#clinical-note-log li').filter({ hasText: 'Telefonata' }).waitFor();

  await page.locator('#documents-module').click();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await page.locator('#documents-file').setInputFiles({ name: 'preventivo.png', mimeType: 'image/png', buffer: png });
  await page.locator('#documents-queue select[name="folder"]').selectOption({ label: 'Preventivi firmati' });
  await page.locator('#documents-section').getByRole('button', { name: 'Acquisisci file' }).click();
  await page.locator('#documents-filters select[name="folder"]').selectOption({ label: 'Preventivi firmati' });
  await page.locator('#documents-section').getByText('preventivo.png').first().waitFor();

  // Conferma con il nuovo stato, filtro in Agenda e storico della visita con la modifica dell'orario.
  await page.locator('#agenda-module').click();
  await page.locator('#list-view').click();
  await page.getByRole('button', { name: 'Conferma appuntamento di Dora Prova' }).click();
  await page.locator('#confirmation-outcome').selectOption({ label: 'Messaggio lasciato' });
  await page.locator('#confirmation-editor button[type="submit"]').click();
  await page.locator('#confirmation-feedback').getByText('Conferma aggiornata.').waitFor();
  await page.locator('#confirmation-close').click();
  await page.locator('#agenda-status').selectOption({ label: 'Messaggio lasciato' });
  await page.locator('#appointment-list tr').filter({ hasText: 'Messaggio lasciato' }).waitFor();
  await page.getByRole('button', { name: 'Modifica appuntamento di Dora Prova' }).click();
  await page.locator('#appointment-time').fill('11:30');
  await page.locator('#appointment-note').fill('Porta le radiografie');
  await page.locator('#save-appointment').click();
  await page.locator('#feedback').getByText('Appuntamento aggiornato.').waitFor();
  await page.locator('#agenda-status').selectOption('');
  await page.getByRole('button', { name: 'Storico appuntamento di Dora Prova' }).click();
  const history = page.locator('#appointment-history');
  await history.locator('ol > li').filter({ hasText: 'Appuntamento modificato' }).waitFor();
  const entries = await history.locator('ol > li').filter({ has: page.locator('strong') }).allTextContents();
  // Lo spostamento riporta la visita da confermare: anche questo passaggio resta nello storico.
  assert.equal(entries.length, 4, entries.join('\n'));
  assert.ok(entries.slice(0, 2).some(entry => /Conferma: Messaggio lasciato → Da confermare/.test(entry)));
  assert.match(entries.slice(0, 2).find(entry => entry.includes('Orario')), /Appuntamento modificato.*Gestione E2E.*Orario: .*10:00 → .*11:30.*Note: — → Porta le radiografie/s);
  assert.match(entries[2], /Esito della conferma.*Conferma: Da confermare → Messaggio lasciato/s);
  assert.match(entries[3], /Appuntamento creato.*Orario: .*10:00.*Durata: 30 min/s);
  assert.equal(await page.locator('#save-appointment').isVisible(), false);
  assert.equal(await page.locator('#edit-fields').isVisible(), false);
  await page.locator('#close-dialog').click();
  assert.deepEqual(errors, []);
});

test('fee schedules from Gestione: copy, prices, percentage, CSV, patient and provider assignment, resolved charge', async context => {
  const { page, api, errors, store } = await signIn(context);
  store.availability.addProvider('Dott. Prova');
  await api('/api/patients', { method: 'POST', body: { firstName: 'Fede', lastName: 'Listino', birthDate: '1985-05-05' } });
  const { procedures } = await api('/api/tables/procedures');
  const studio = procedures.find(item => item.code === 'DEMO-RESTAURO').priceCents;

  await page.locator('#tables-module').click();
  await page.locator('#fee-schedules summary').click();
  await page.locator('#fee-schedules-list li').filter({ hasText: 'Listino dello studio' }).waitFor();
  await page.locator('#fee-schedules-name').fill('Convenzione sintetica');
  await page.locator('#fee-schedules-copy').selectOption({ label: 'Listino dello studio' });
  await page.locator('#fee-schedules-form button[type="submit"]').click();
  await page.locator('#fee-schedules-feedback').getByText('Listino salvato.').waitFor();
  const own = page.locator('#fee-schedules-rows input[name="DEMO-RESTAURO"]');
  await own.fill('80,00');
  await page.locator('#fee-schedules-prices button[type="submit"]').click();
  await page.locator('#fee-schedules-feedback').getByText('Prezzi del listino salvati.').waitFor();
  await page.locator('#fee-schedules-percent').fill('10');
  await page.locator('#fee-schedules-adjust button[type="submit"]').click();
  await page.locator('#fee-schedules-preview-rows tr').filter({ hasText: 'DEMO-RESTAURO' }).filter({ hasText: '88,00' }).waitFor();
  await page.locator('#fee-schedules-apply').click();
  await page.waitForFunction(() => document.querySelector('#fee-schedules-rows input[name="DEMO-RESTAURO"]').value === '88,00');
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#fee-schedules-csv').click()]);
  assert.match(download.suggestedFilename(), /\.csv$/);
  await page.locator('#fee-schedules-file').setInputFiles({ name: 'prezzi.csv', mimeType: 'text/csv',
    buffer: Buffer.from('Codice;Prezzo (EUR)\r\nDEMO-RESTAURO;77,50\r\n') });
  await page.locator('#fee-schedules-import button[type="submit"]').click();
  await page.locator('#fee-schedules-preview-rows tr').filter({ hasText: '77,50' }).waitFor();
  await page.locator('#fee-schedules-apply').click();
  await page.waitForFunction(() => document.querySelector('#fee-schedules-rows input[name="DEMO-RESTAURO"]').value === '77,50');

  // Listino predefinito dell'operatore, poi assegnazione al paziente dall'anagrafica.
  await page.locator('#studio-providers summary').click();
  await page.locator('#studio-providers-list button').filter({ hasText: 'Modifica' }).first().click();
  await page.locator('#studio-provider-fee-schedule').selectOption({ label: 'Convenzione sintetica' });
  await page.locator('#studio-providers-form button[type="submit"]').click();
  await page.locator('#studio-providers-list li').filter({ hasText: 'Listino: Convenzione sintetica' }).waitFor();

  await selectPatient(page, 'Fede');
  await page.locator('#account-module').click();
  await page.locator('#account-fee-schedule').getByText('Listino applicato: Listino dello studio').waitFor();
  await page.locator('#edit-patient').click();
  await page.locator('#patient-form select[name="feeScheduleId"]').selectOption({ label: 'Convenzione sintetica' });
  await page.locator('#save-patient').click();
  await page.locator('#patients-module').click();
  await page.locator('#patient-details').getByText(/Listino: Convenzione sintetica/).waitFor();
  await page.locator('#account-module').click();
  await page.locator('#account-fee-schedule').getByText('Listino applicato: Convenzione sintetica').waitFor();
  await page.locator('#account-procedure').selectOption('procedure:DEMO-RESTAURO');
  assert.equal(await page.locator('#account-amount').inputValue(), '77,50');
  await page.locator('#account-form button[type="submit"]').click();
  await page.locator('#account-feedback').getByText(/registrat/).waitFor();
  const { patients } = await api('/api/patients?q=Fede');
  const account = await api('/api/patients/' + patients[0].id + '/account');
  assert.equal(account.entries[0].amountCents, 7750);
  assert.notEqual(studio, 7750);
  await page.locator('#treatment-module').click();
  await page.locator('#treatment-new').click();
  await page.locator('#treatment-fee-schedule').getByText('Listino applicato: Convenzione sintetica').waitFor();
  const line = page.locator('#treatment-form [name="code"]').first();
  await line.selectOption('DEMO-RESTAURO');
  assert.equal(await page.locator('#treatment-form [name="price"]').first().inputValue(), '77,50');
  assert.deepEqual(errors, []);
});
