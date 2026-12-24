import assert from 'node:assert/strict';
import test from 'node:test';
import { zonedMinute } from '../modules/agenda/public/studio-zone.mjs';
import { openActions, startDemo, today } from './harness.mjs';

test('cambia la copertura dalla scheda e aggiorna la sigla dopo la verifica', async context => {
  const { page, api, errors, store } = await startDemo(context);
  const day = today();
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Assicurata' });
  const addCoverage = (insurer, ordinal) => store.insurance.add(patient.id, {
    insurer, ordinal, policy: 'Polizza sintetica', coverageBps: 5000, validFrom: day,
  });
  addCoverage('Fondo Primo', 1);
  const second = addCoverage('Fondo Secondo', 2);
  const { appointment } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: zonedMinute(day, 540, 'Europe/Rome'), pattern: 'XXXX',
  } });
  await page.goto('/');
  const card = page.getByRole('button', { name: /^Azioni per Ada Assicurata/ });
  await card.getByText('ASS?', { exact: true }).waitFor();
  await card.click();
  await page.getByRole('button', { name: 'Modifica appuntamento di Ada Assicurata' }).click();
  const sheet = page.locator('#appointment-dialog');
  await sheet.getByLabel('Copertura primaria').selectOption(second.id);
  assert.equal(await sheet.getByLabel('Copertura secondaria').inputValue(), '');
  await sheet.locator('#save-appointment').click();
  await sheet.waitFor({ state: 'hidden' });
  await openActions(page);
  await page.getByRole('button', { name: 'Verifica assicurazioni' }).click();
  const verification = page.locator('#insurance-verification-dialog');
  await verification.getByLabel('Nota').fill('Verificata con la compagnia');
  await verification.getByRole('button', { name: 'Segna verificata' }).click();
  await verification.getByText('Nessuna copertura da verificare.').waitFor();
  await verification.getByRole('button', { name: 'Chiudi' }).click();
  await card.getByText('ASS?', { exact: true }).waitFor({ state: 'hidden' });
  const { appointment: saved } = await api('/api/agenda/' + appointment.id + '?include=insurance');
  assert.equal(saved.insurance.primary.id, second.id);
  assert.equal(saved.insurance.primary.verificationNote, 'Verificata con la compagnia');
  assert.equal(saved.insurance.secondary, null);
  assert.deepEqual(errors, []);
});
