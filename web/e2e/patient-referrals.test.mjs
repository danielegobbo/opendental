import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { startDemo, today } from './harness.mjs';

test('referrals, discount plan, summary fields, deletion and bulk status from the patient module', async context => {
  // Amministratore e reception: eliminazione delle schede, cambio di stato in blocco e Gestione.
  const password = randomBytes(18).toString('base64url');
  const localAuth = createLocalAuth([{
    username: 'e2e-referrals', name: 'Invii E2E', roles: ['amministratore', 'reception'], passwordHash: await hashLocalPassword(password),
  }], { requireMfa: false });
  const { page, api, errors } = await startDemo(context, { localAuth });
  page.on('dialog', dialog => dialog.accept());
  await page.goto('/');
  await page.waitForURL('**/login');
  await page.getByLabel('Nome utente').fill('e2e-referrals');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL(url => url.pathname === '/');
  const register = async body => {
    const response = await api('/api/patients', { method: 'POST', body });
    return (await api('/api/patients/' + response.patient.id + '?include=registration')).patient;
  };
  const ada = await register({ firstName: 'Ada', lastName: 'Inviata', birthDate: '1980-05-04', phone: '5550101' });
  const bea = await register({ firstName: 'Bea', lastName: 'Vuota', birthDate: '1990-01-02', phone: '5550199' });
  await api('/api/tables/referrers', { method: 'PUT', body: { lastName: 'Bianchi', firstName: 'Lia', specialty: 'Ortodonzia' } });
  await api('/api/tables/discount-plans', { method: 'PUT', body: { name: 'Dipendenti', kind: 'percent', percent: 15 } });

  await page.goto('/');
  await page.locator('#patients-module').click();
  await page.locator('#patient-query').fill('Inviata');
  await page.locator('button[data-patient="' + ada.id + '"]').click();
  await page.locator('#patient-details').getByText('Numero paziente: ' + ada.patientNumber).waitFor();

  // Invio con referente dall'anagrafica.
  await page.locator('#patient-referrals summary').click();
  await page.locator('#patient-referrals [data-add]').click();
  await page.locator('#patient-referrals [name="referrerId"]').selectOption({ label: 'Bianchi Lia · Ortodonzia' });
  await page.locator('#patient-referrals [name="note"]').fill('Valutazione ortodontica');
  await page.locator('#patient-referrals button[type="submit"]').click();
  await page.locator('#patient-referrals li').getByText(/Inviato da · Bianchi Lia \(Ortodonzia\).*Aperto · Valutazione ortodontica/).waitFor();

  // Piano sconto assegnato dalla scheda.
  await page.locator('#patient-discount summary').click();
  await page.locator('#patient-discount [name="planId"]').selectOption({ label: 'Dipendenti · sconto 15%' });
  await page.locator('#patient-discount button[type="submit"]').click();
  await page.locator('#patient-discount [data-current]').getByText('Piano attivo: Dipendenti · sconto 15%').waitFor();

  // Gestione › Sintesi del paziente: solo il cellulare.
  await page.locator('#tables-module').click();
  await page.locator('#referrer-table summary').click();
  await page.locator('#referrer-table li').getByText(/Bianchi Lia · Ortodonzia/).waitFor();
  await page.locator('#patient-summary-table summary').click();
  const boxes = page.locator('#patient-summary-table li input[type="checkbox"]');
  await boxes.first().waitFor();
  const labels = await page.locator('#patient-summary-table li label').allTextContents();
  for (let index = 0; index < labels.length; index += 1) {
    const box = boxes.nth(index);
    if (labels[index].trim() === 'Cellulare') await box.check(); else await box.uncheck();
  }
  await page.locator('#patient-summary-table [data-save]').click();
  await page.locator('#patient-summary-table .feedback').getByText('Campi della sintesi salvati.').waitFor();
  await page.goto('/');
  await page.locator('#patients-module').click();
  await page.locator('#patient-query').fill('Inviata');
  await page.locator('button[data-patient="' + ada.id + '"]').click();
  await page.locator('#patient-details').getByText('Cellulare: 5550101').waitFor();
  assert.equal(await page.locator('#patient-details').getByText('Numero paziente').count(), 0);

  // Eliminazione di una scheda senza dati collegati.
  await page.locator('#patient-query').fill('Vuota');
  await page.locator('button[data-patient="' + bea.id + '"]').click();
  await page.locator('#patient-delete-actions [data-delete]').click();
  await page.locator('#patient-name').getByText('Scheda eliminata').waitFor();
  // La scheda con invio non si elimina: compare l'elenco dei dati collegati.
  await page.locator('#patient-query').fill('Inviata');
  await page.locator('button[data-patient="' + ada.id + '"]').click();
  await page.locator('#patient-delete-actions [data-delete]').click();
  await page.locator('#patient-delete-feedback').getByText(/Invii \(1\).*Piani sconto \(1\)|Piani sconto \(1\).*Invii \(1\)/).waitFor();

  // Cambio stato in blocco dopo l'anteprima.
  await page.locator('#patient-status-tool summary').click();
  const tomorrow = new Date(Date.parse(today() + 'T00:00:00Z') + 86_400_000).toISOString().slice(0, 10);
  await page.locator('#patient-status-tool [name="since"]').fill(tomorrow);
  await page.locator('#patient-status-tool button[type="submit"]').click();
  await page.locator('#patient-status-tool li').getByText(/Ada Inviata/).waitFor();
  await page.locator('#patient-status-tool [data-apply]').click();
  await page.locator('#patient-status-tool .feedback').getByText('Stato cambiato per 1 pazienti; esclusi 0.').waitFor();
  assert.equal((await api('/api/patients/' + ada.id + '?include=registration')).patient.inactive, true);
  assert.deepEqual(errors, []);
});
