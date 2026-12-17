import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays } from '../modules/agenda/public/studio-zone.mjs';
import { startDemo, today } from './harness.mjs';

// Invia all'elenco attività (E19), attività collegate (C06) ed elenco generale dalla barra dell'Agenda.
test('sends a visit to the task list, closes it from the linked tasks and opens its day from the list', async context => {
  const { page, api, errors, store } = await startDemo(context);
  const day = addDays(today(), 1);
  const at = hour => Math.floor(Date.parse(day + 'T00:00:00Z') / 60_000) + (hour - 1) * 60; // ora di Roma in inverno
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Tea', lastName: 'Compito' } });
  const { appointment } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: at(9), pattern: 'XXXXXX' } });

  await page.goto('/');
  await page.locator('#tasks-open').waitFor();
  assert.equal(await page.locator('#tasks-open').textContent(), 'Attività');
  await page.locator('#date').fill(day);
  const card = page.locator('#agenda-grid [data-appointment-id="' + appointment.id + '"]');
  await card.click();
  await page.getByRole('button', { name: 'Invia all’elenco attività appuntamento di Tea Compito' }).click();
  const dialog = page.locator('#agenda-tasks dialog');
  assert.equal(await dialog.locator('[name="title"]').inputValue(), 'Contattare Tea Compito');
  await dialog.locator('[name="description"]').fill('Chiedere la radiografia panoramica');
  await dialog.getByRole('button', { name: 'Aggiungi attività' }).click();
  await dialog.getByText('Attività aggiunta.').waitFor();
  await dialog.locator('.agenda-tasks__list li').filter({ hasText: 'Chiedere la radiografia panoramica' }).waitFor();
  assert.equal(await page.locator('#tasks-open').textContent(), 'Attività (1)');
  await dialog.locator('[data-close]').click();

  // Elenco generale: apre il giorno della visita.
  await page.locator('#date').fill(today());
  await page.locator('#tasks-open').click();
  await dialog.getByRole('button', { name: 'Apri il giorno' }).click();
  await card.waitFor();

  // Attività collegate: si chiudono dalla visita.
  await card.click();
  await page.getByRole('button', { name: 'Attività collegate appuntamento di Tea Compito' }).click();
  await dialog.getByRole('button', { name: 'Segna come fatta: Contattare Tea Compito' }).click();
  await dialog.getByText('Attività completata.').waitFor();
  assert.equal(store.tasks.list({ status: 'done' }).length, 1);
  assert.equal(await page.locator('#tasks-open').textContent(), 'Attività');
  assert.deepEqual(errors, []);
});
