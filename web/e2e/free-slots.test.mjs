import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { localDate, localMinuteOfDay, zonedMinute } from '../modules/agenda/public/studio-zone.mjs';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { selectPatient, startDemo, today } from './harness.mjs';

// A16: posti liberi segnati nella griglia del giorno, interruttore locale e prenotazione dalla fascia libera.
const pixelsPerMinute = 1.2;

test('marks free slots in the day grid, toggles them and opens booking without blocking drag', async context => {
  const { page, api, errors } = await startDemo(context);
  const day = today();
  const at = minuteOfDay => zonedMinute(day, minuteOfDay, 'Europe/Rome');
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Lia', lastName: 'Libera', phone: '5550900' } });
  const { appointment } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: at(9 * 60), pattern: 'XXXXXXXXXXXX' } });

  await page.goto('/');
  await page.locator('#date').fill(day);
  const card = page.locator('[data-appointment-id="' + appointment.id + '"]');
  await card.waitFor();

  const toggle = page.locator('#agenda-show-free');
  assert.equal(await toggle.isChecked(), true);
  const free = page.locator('.agenda-grid__column[aria-label="Poltrona 1"] .agenda-grid__free');
  await free.first().waitFor();
  assert.deepEqual(await free.allTextContents(), ['Libero · 60 min', 'Libero · 480 min']);
  assert.equal(await free.first().evaluate(node => node.tagName), 'BUTTON');
  assert.notEqual(await free.first().evaluate(node => getComputedStyle(node).backgroundColor), 'rgba(0, 0, 0, 0)');
  const freeBox = await free.first().boundingBox();
  const cardBox = await card.boundingBox();
  assert.ok(freeBox.y + freeBox.height <= cardBox.y + 2, 'the free slot does not cover the visit card');

  // Senza paziente selezionato il clic usa la stessa callback dello slot vuoto e chiede il paziente.
  await free.first().click();
  await page.locator('#feedback').getByText('Seleziona un paziente per prenotare.').waitFor();
  assert.equal(await page.locator('#appointment-dialog').evaluate(dialog => dialog.open), false);

  // Con il paziente selezionato si apre la prenotazione all'inizio della fascia libera.
  await selectPatient(page, 'Libera');
  await free.first().click();
  const dialog = page.locator('#appointment-dialog');
  await dialog.waitFor({ state: 'visible' });
  assert.equal(await page.locator('#appointment-time').inputValue(), '08:00');
  assert.equal(await page.locator('#operatory').inputValue(), 'chair-a');
  assert.equal(await page.locator('#appointment-date').inputValue(), day);
  await page.locator('#close-dialog').click();

  // Interruttore: nasconde le fasce e la scelta resta nel browser dopo il ricaricamento.
  await toggle.uncheck();
  assert.equal(await page.locator('.agenda-grid__free').count(), 0);
  const stored = await page.evaluate(() => Array.from({ length: localStorage.length }, (_, index) => {
    const key = localStorage.key(index);
    return [key, localStorage.getItem(key)];
  }).filter(([key]) => key.startsWith('opendental-show-free:')));
  assert.equal(stored.length, 1);
  assert.equal(stored[0][1], 'false');
  await page.reload();
  await page.locator('#date').fill(day);
  await card.waitFor();
  assert.equal(await toggle.isChecked(), false);
  assert.equal(await page.locator('.agenda-grid__free').count(), 0);
  await toggle.check();
  await free.first().waitFor();

  // La fascia libera sotto la visita non intercetta il trascinamento della scheda sulla Poltrona 2.
  await card.evaluate(node => node.scrollIntoView({ block: 'center' }));
  const currentCard = await card.boundingBox();
  const track = await page.locator('.agenda-grid__column[aria-label="Poltrona 2"] .agenda-grid__track').boundingBox();
  await page.mouse.move(currentCard.x + 20, currentCard.y + 8);
  await page.mouse.down();
  await page.mouse.move(track.x + 30, track.y + 10 * 60 * pixelsPerMinute + 8, { steps: 8 });
  await page.mouse.up();
  await page.locator('#feedback').getByText('Appuntamento spostato.').waitFor();
  const moved = (await api('/api/agenda?date=' + day)).appointments.find(item => item.id === appointment.id);
  assert.deepEqual([moved.operatoryId, localMinuteOfDay(moved.startMinute, 'Europe/Rome'), localDate(moved.startMinute, 'Europe/Rome')],
    ['chair-b', 600, day]);
  assert.deepEqual(errors, []);
});

test('read-only users see free slots as text without booking controls', async context => {
  const password = randomBytes(18).toString('base64url');
  const localAuth = createLocalAuth([{
    username: 'e2e-lettura', name: 'Lettura E2E', roles: ['clinico'], passwordHash: await hashLocalPassword(password),
  }], { requireMfa: false });
  const { page, store, errors } = await startDemo(context, { localAuth });
  const day = today();
  store.save({
    patientName: 'Ada Sola', operatoryId: 'chair-a', status: 'scheduled', pattern: 'XXXXXXXXXXXX',
    startMinute: zonedMinute(day, 9 * 60, store.studio.settings.get().timeZone),
  });
  await page.goto('/');
  await page.waitForURL('**/login');
  await page.getByLabel('Nome utente').fill('e2e-lettura');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL(url => url.pathname === '/');
  await page.locator('#date').fill(day);
  const free = page.locator('.agenda-grid__column[aria-label="Poltrona 1"] .agenda-grid__free');
  await free.first().waitFor();
  assert.equal(await free.first().evaluate(node => node.tagName), 'SPAN');
  assert.equal(await free.first().textContent(), 'Libero · 60 min');
  assert.equal(await free.first().evaluate(node => getComputedStyle(node).pointerEvents), 'none');
  await free.first().dispatchEvent('click');
  assert.equal(await page.locator('#appointment-dialog').evaluate(dialog => dialog.open), false);
  assert.deepEqual(errors, []);
});
