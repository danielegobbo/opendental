import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { addDays, zonedMinute } from '../modules/agenda/public/studio-zone.mjs';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { openActions, startDemo, today } from './harness.mjs';

test('avvisa dopo il cambio di orario e apre la scheda in conflitto nella griglia', async context => {
  const password = randomBytes(18).toString('base64url');
  const localAuth = createLocalAuth([{
    username: 'e2e-conflitti', name: 'Conflitti E2E', roles: ['amministratore', 'reception'],
    passwordHash: await hashLocalPassword(password),
  }], { requireMfa: false });
  const { page, store, errors } = await startDemo(context, { localAuth });
  const day = addDays(today(), 2);
  const weekday = (new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7;
  const { appointment } = store.save({
    patientName: 'Ada Prova', operatoryId: 'chair-a', status: 'scheduled', pattern: 'XXXX',
    startMinute: zonedMinute(day, 540, store.studio.settings.get().timeZone),
  });

  await page.goto('/');
  await page.waitForURL('**/login');
  await page.getByLabel('Nome utente').fill('e2e-conflitti');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL(url => url.pathname === '/');
  await page.locator('#tables-module').click();
  await page.locator('#studio-settings summary').click();
  await page.waitForFunction(() => document.querySelector('#studio-time-zone').value === 'Europe/Rome');
  const hours = page.locator('#studio-opening-hours [data-day="' + weekday + '"]');
  await hours.locator('[data-field="open"]').check();
  await hours.locator('[data-field="start"]').fill('10:00');
  await page.locator('#studio-settings-form button[type="submit"]').click();
  const feedback = page.locator('#studio-settings-feedback');
  await feedback.getByText(/Una visita in conflitto nei prossimi 30 giorni/).waitFor();
  await feedback.getByRole('button', { name: 'Apri conflitti' }).click();
  const dialog = page.locator('#conflicts-dialog');
  await dialog.getByText('Studio chiuso', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: /Apri appuntamento di Ada Prova/ }).click();
  const card = page.locator('[data-appointment-id="' + appointment.id + '"].agenda-grid__event--conflict-target');
  await card.waitFor();
  assert.equal(await page.locator('#date').inputValue(), day);
  assert.equal(await card.evaluate(node => document.activeElement === node), true);

  await openActions(page);
  await page.locator('#conflicts-open').click();
  await dialog.getByRole('heading', { name: 'Conflitti dell’agenda' }).waitFor();
  await dialog.getByRole('button', { name: 'Chiudi' }).click();
  assert.deepEqual(errors, []);
});
