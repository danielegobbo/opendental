import assert from 'node:assert/strict';
import test from 'node:test';
import { localMinuteOfDay, zonedMinute } from '../modules/agenda/public/studio-zone.mjs';
import { startDemo, today } from './harness.mjs';

test('eClipboard check-in: staff shows the QR code, the patient confirms and the visit is arrived in the agenda', async context => {
  const { page, api, errors } = await startDemo(context);
  const { patient } = await api('/api/patients', { method: 'POST', body: {
    firstName: 'Carla', lastName: 'QR', birthDate: '1990-03-07' } });
  const day = today();
  const nowMinute = Math.floor(Date.now() / 60_000);
  const startMinute = zonedMinute(day, Math.max(8 * 60, localMinuteOfDay(nowMinute, 'Europe/Rome') - 5), 'Europe/Rome');
  const { appointment } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute, pattern: 'X'.repeat(12) } });

  await page.goto('/');
  const card = page.locator('#agenda-grid [data-appointment-id="' + appointment.id + '"]');
  await card.waitFor();
  await card.click();
  await page.getByRole('button', { name: 'Codice QR di accettazione appuntamento di Carla QR' }).click();
  const dialog = page.locator('#checkin-dialog');
  await dialog.locator('[data-result]').waitFor();
  const qr = dialog.locator('[data-qr] svg');
  await qr.waitFor();
  assert.ok((await qr.getAttribute('viewBox') || '').length > 0);
  const url = await dialog.locator('[data-url]').getAttribute('href');
  const pin = (await dialog.locator('[data-pin]').textContent()).trim();
  assert.match(url, /\/checkin\?lang=it-IT#[A-Za-z0-9_-]{43}$/);
  assert.match(pin, /^\d{6}$/);

  const checkin = await page.context().newPage();
  checkin.on('pageerror', error => errors.push(error.message));
  await checkin.goto(url);
  await checkin.getByRole('button', { name: 'Sono arrivato' }).waitFor();
  assert.equal(new URL(checkin.url()).hash, '', 'il token non resta nella barra degli indirizzi');
  assert.equal(await checkin.getByText('Carla').first().isVisible(), true);
  assert.equal(await checkin.getByText('QR').count(), 0, 'prima della verifica non compare il cognome');
  await checkin.locator('#checkin-confirm-form input[name="birthDate"]').fill('1990-03-07');
  await checkin.getByRole('button', { name: 'Sono arrivato' }).click();
  await checkin.getByText('Arrivo registrato. Ti aspettiamo in sala d’attesa.').waitFor();

  await dialog.locator('[data-close]').click();
  await page.reload();
  await page.getByRole('button', { name: /^Azioni per Carla QR.*In sala d’attesa/ }).waitFor();
  assert.deepEqual(errors, []);
});
