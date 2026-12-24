import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays } from '../modules/agenda/public/studio-zone.mjs';
import { selectPatient, startDemo, today } from './harness.mjs';

// Azioni della visita dalla scheda paziente (B08) e comunicazioni del paziente nel dialogo dell'appuntamento (E18).
test('acts on a visit from the patient card and sees the patient communications in the appointment dialog', async context => {
  const { page, api, errors, store } = await startDemo(context);
  const day = addDays(today(), 2);
  const at = hour => Math.floor(Date.parse(day + 'T00:00:00Z') / 60_000) + (hour - 1) * 60; // ora di Roma in inverno
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Bruna', lastName: 'Scheda', phone: '+39 333 444 5555' } });
  const { appointment } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: at(10), pattern: 'XXXXXX' } });

  await page.goto('/');
  await selectPatient(page, 'Scheda');
  await page.locator('#patients-module').click();
  const menu = page.locator('.row-menu').first();
  await menu.locator('summary').click();
  await menu.getByRole('button', { name: 'Contatta' }).click();
  const contact = page.locator('#agenda-contact dialog');
  await contact.getByRole('button', { name: 'Registra chiamata' }).click();
  await contact.getByText('Chiamata registrata.').waitFor();
  await contact.locator('[data-close]').click();
  assert.equal(store.recalls.get(patient.id).communications.length, 1);

  // Modifica dalla scheda paziente: il dialogo dell'appuntamento mostra le comunicazioni del paziente.
  await menu.locator('summary').click();
  await menu.getByRole('button', { name: 'Modifica' }).click();
  const panel = page.locator('#appointment-communications');
  await panel.locator('summary').click();
  await panel.locator('li').first().waitFor();
  assert.match(await panel.locator('li').first().textContent(), /Telefono · Raggiunto/);
  await panel.getByRole('button', { name: 'Contatta' }).click();
  await contact.getByRole('link', { name: 'Chiama +39 333 444 5555' }).waitFor();
  await contact.locator('[data-close]').click();
  await page.locator('#close-dialog').click();

  // Copia nel pinboard dalla scheda paziente.
  await menu.locator('summary').click();
  await menu.getByRole('button', { name: 'Copia nel pinboard' }).click();
  await page.locator('#agenda-pinboard .pinboard__list li').first().waitFor({ state: 'attached' });
  assert.equal(appointment.patientId, patient.id);
  assert.deepEqual(errors, []);
});
