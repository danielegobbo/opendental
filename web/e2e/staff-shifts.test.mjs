import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { addDays } from '../modules/agenda/public/studio-zone.mjs';
import { openActions, startDemo, today } from './harness.mjs';

// A11 e G03: personale non operatore con turno nel giorno dell'agenda e modello di turno applicato a un operatore.
test('adds staff with a shift shown in the day and applies a weekly shift template to a provider', async context => {
  // «Disponibilità agenda» richiede la scrittura delle Tabelle: accesso come amministratore.
  const password = randomBytes(18).toString('base64url');
  const localAuth = createLocalAuth([{
    username: 'e2e-personale', name: 'Personale E2E', roles: ['amministratore', 'reception', 'clinico'],
    passwordHash: await hashLocalPassword(password),
  }], { requireMfa: false });
  const { page, errors, store } = await startDemo(context, { localAuth });
  const day = today();
  const providerId = store.availability.addProvider('Dott. Settimana').id;

  await page.goto('/');
  await page.waitForURL('**/login');
  await page.getByLabel('Nome utente').fill('e2e-personale');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL(url => url.pathname === '/');
  await page.locator('#date').fill(day);
  await openActions(page);
  await page.locator('#availability-open').click();
  const section = page.locator('#availability-staff');
  await section.getByLabel('Nome', { exact: true }).fill('Laura Banco');
  await section.getByLabel('Mansione').fill('Segreteria');
  await section.getByRole('button', { name: 'Aggiungi persona' }).click();
  await section.getByText('Persona aggiunta al personale.').waitFor();
  const shift = section.locator('#staff-shift');
  await shift.getByLabel('Inizio').fill('08:00');
  await shift.getByLabel('Fine').fill('14:00');
  await shift.getByLabel('Nota').fill('Accettazione');
  await shift.getByRole('button', { name: 'Aggiungi turno del personale' }).click();
  await section.getByText('Laura Banco · 08:00–14:00 · Accettazione').waitFor();

  // Modello: tutti i giorni 09:00-13:00; applicato all'operatore per una settimana.
  const template = section.locator('#shift-template');
  await template.getByLabel('Nome del modello').fill('Mattine');
  for (const name of ['Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato', 'Domenica']) {
    await template.getByLabel(name).fill('09:00-13:00');
  }
  await template.getByRole('button', { name: 'Salva modello' }).click();
  await section.getByText('Modello di turno salvato.').waitFor();
  const apply = section.locator('#apply-template');
  await apply.getByLabel('Persona').selectOption('provider:' + providerId);
  await apply.getByLabel('Dal', { exact: true }).fill(day);
  await apply.getByLabel('Al', { exact: true }).fill(addDays(day, 6));
  await apply.getByRole('button', { name: 'Applica modello' }).click();
  await section.getByText('Turni creati: 7; giorni già coperti saltati: 0.').waitFor();
  assert.equal(store.availability.list(0, Number.MAX_SAFE_INTEGER).windows.filter(window => window.providerId === providerId).length, 7);

  await page.locator('#availability-close').click();
  await page.locator('#date').fill(addDays(day, 1));
  await page.locator('#date').fill(day);
  const panel = page.locator('#day-availability');
  await panel.locator('summary').click();
  await panel.getByText('Personale: Laura Banco (Segreteria) · 08:00–14:00 · Accettazione').waitFor();
  assert.deepEqual(errors, []);
});
