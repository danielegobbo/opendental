import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { addDays, zonedMinute } from '../modules/agenda/public/studio-zone.mjs';
import { openActions, startDemo, today } from './harness.mjs';

// Fase 5 dell'Agenda: tipo di blocco configurato in Gestione, blocco tipizzato, copia e incolla in serie, svuota.
async function signIn(context) {
  const password = randomBytes(18).toString('base64url');
  const localAuth = createLocalAuth([{
    username: 'e2e-blocchi', name: 'Blocchi E2E', roles: ['amministratore', 'reception', 'clinico', 'contabilita'],
    passwordHash: await hashLocalPassword(password),
  }], { requireMfa: false });
  const demo = await startDemo(context, { localAuth });
  demo.page.setDefaultTimeout(15_000);
  await demo.page.goto('/');
  await demo.page.waitForURL('**/login');
  await demo.page.getByLabel('Nome utente').fill('e2e-blocchi');
  await demo.page.getByLabel('Password').fill(password);
  await demo.page.getByRole('button', { name: 'Accedi' }).click();
  await demo.page.waitForURL(url => url.pathname === '/');
  return demo;
}

test('configures a block type, books against it, copies, pastes in series and clears blocks', async context => {
  const { page, api, errors, store } = await signIn(context);
  const hygieneType = store.studio.appointmentTypes.save({ name: 'Igiene', minutes: 30, color: '#2f6f9f' });
  const surgeryType = store.studio.appointmentTypes.save({ name: 'Chirurgia', minutes: 60, color: '#a44938' });
  const day = today();
  const at = (date, minuteOfDay) => zonedMinute(date, minuteOfDay, 'Europe/Rome');

  // Gestione › Definizioni › Tipi di blocco: nuovo tipo che ammette solo l'igiene.
  await page.locator('#tables-module').click();
  await page.locator('#definitions summary').click();
  await page.locator('#definitions-category').selectOption('block-type');
  await page.locator('#definitions-list li').filter({ hasText: 'Bloccante' }).filter({ hasText: 'Non prenotabile' }).waitFor();
  await page.locator('#definitions-name').fill('Solo igiene');
  await page.locator('#definitions-color').fill('#267758');
  await page.locator('#definitions-allowed').getByLabel('Igiene').check();
  await page.locator('#definitions-form button[type="submit"]').click();
  await page.locator('#definitions-list li').filter({ hasText: 'Solo igiene' }).filter({ hasText: 'Ammessi: Igiene' }).waitFor();

  // Disponibilità agenda: blocco «Solo igiene» sulla Poltrona 1 dalle 10 alle 11.
  await page.locator('#agenda-module').click();
  await openActions(page);
  await page.locator('#availability-open').click();
  const dialog = page.locator('dialog[open][aria-labelledby="availability-title"]');
  const windowForm = dialog.locator('#availability-window');
  await windowForm.locator('select[name="kind"]').selectOption('block');
  await windowForm.locator('select[name="resource"]').selectOption({ label: 'Poltrona 1' });
  await windowForm.locator('input[name="start"]').fill('10:00');
  await windowForm.locator('input[name="end"]').fill('11:00');
  await windowForm.locator('select[name="blockType"]').selectOption({ label: 'Solo igiene' });
  await windowForm.locator('input[name="reason"]').fill('Mattina igiene');
  await windowForm.getByRole('button', { name: 'Aggiungi fascia' }).click();
  await dialog.getByText('Fascia aggiunta.').waitFor();
  const label = dialog.locator('.availability-windows li').filter({ hasText: 'Solo igiene · Poltrona 1 · 10:00–11:00 · Mattina igiene' });
  await label.waitFor();

  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Bice', lastName: 'Blocchi', phone: '5550300' } });
  const book = body => page.request.fetch('/api/agenda', { method: 'POST', headers: { Origin: new URL(page.url()).origin },
    data: { patientId: patient.id, operatoryId: 'chair-a', startMinute: at(day, 600), pattern: 'XX', ...body } });
  assert.equal((await book({ typeId: hygieneType })).status(), 201);
  const refused = await book({ typeId: surgeryType, startMinute: at(day, 630) });
  assert.equal(refused.status(), 409);
  assert.equal((await refused.json()).error, 'Il blocco in questa fascia ammette solo altri tipi di appuntamento.');

  // Copia e incolla in serie: un appuntamento domani sulla Poltrona 2 blocca l'intera serie, poi la copia singola riesce.
  const tomorrow = addDays(day, 1);
  await book({ operatoryId: 'chair-b', startMinute: at(tomorrow, 615) });
  await label.getByRole('button', { name: /^Copia blocco/ }).click();
  const pasteForm = dialog.locator('#availability-paste');
  await pasteForm.getByText('Copiato: Solo igiene').waitFor();
  await pasteForm.locator('select[name="target"]').selectOption({ label: 'Poltrona 2' });
  await pasteForm.locator('input[name="count"]').fill('3');
  await pasteForm.getByRole('button', { name: 'Incolla', exact: true }).click();
  await dialog.locator('p.feedback.error').getByText(/Nessun blocco incollato.*Conflitto il/).waitFor();
  assert.equal((await api('/api/tables/agenda?date=' + day)).windows.filter(window => window.operatoryId === 'chair-b').length, 0);
  await pasteForm.locator('input[name="count"]').fill('1');
  await pasteForm.getByRole('button', { name: 'Incolla', exact: true }).click();
  await dialog.getByText('Blocchi incollati: 1').waitFor();
  const pasted = (await api('/api/tables/agenda?date=' + day)).windows.filter(window => window.operatoryId === 'chair-b');
  assert.deepEqual(pasted.map(window => [window.startMinute, window.endMinute, window.reason, window.blocking]), [[at(day, 600), at(day, 660), 'Mattina igiene', 0]]);
  assert.equal(pasted[0].blockType, (await api('/api/tables/agenda?date=' + day)).windows.find(window => window.operatoryId === 'chair-a').blockType);

  // Svuota la Poltrona 2 con conferma: resta il blocco della Poltrona 1.
  const clearForm = dialog.locator('#availability-clear');
  await clearForm.locator('select[name="scope"]').selectOption({ label: 'Poltrona 2' });
  await clearForm.getByRole('button', { name: 'Svuota…' }).click();
  await clearForm.getByText('Eliminare 1 blocchi?', { exact: false }).waitFor();
  await clearForm.getByRole('button', { name: 'Conferma eliminazione' }).click();
  await dialog.getByText('Blocchi eliminati: 1').waitFor();
  assert.deepEqual((await api('/api/tables/agenda?date=' + day)).windows.filter(window => window.kind === 'block').map(window => window.operatoryId), ['chair-a']);

  // In griglia il blocco ha il colore del tipo.
  await dialog.locator('#availability-close').click();
  await page.locator('#date').fill(day);
  const gridBlock = page.locator('.agenda-grid__block--typed').first();
  await gridBlock.waitFor();
  assert.equal(await gridBlock.evaluate(node => node.style.getPropertyValue('--block-color')), '#267758');
  assert.deepEqual(errors, []);
});
