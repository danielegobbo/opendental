import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

// E01: nota del paziente salvata dal dialogo del nuovo appuntamento, visibile in griglia, segnata come fatta ed eliminata.
test('adds a patient note to the grid, marks it done and removes it', async context => {
  const { page, api, errors, store } = await startDemo(context);
  const day = today();
  await api('/api/patients', { method: 'POST', body: { firstName: 'Nadia', lastName: 'Notabene' } });

  await page.goto('/');
  await page.locator('#date').fill(day);
  await selectPatient(page, 'Notabene');
  await page.locator('#new-appointment').click();
  const dialog = page.locator('#appointment-dialog');
  await dialog.locator('#appointment-date').fill(day);
  await dialog.locator('#appointment-time').fill('10:00');
  await dialog.getByRole('button', { name: 'Salva come nota del paziente' }).click();
  await dialog.locator('#form-feedback').getByText('Scrivi il testo della nota nel campo Nota.').waitFor();
  await dialog.locator('#appointment-note').fill('Portare la radiografia');
  await dialog.getByRole('button', { name: 'Salva come nota del paziente' }).click();
  await page.locator('#feedback').getByText('Nota del paziente aggiunta in agenda.').waitFor();
  assert.equal(store.agendaList(0, Number.MAX_SAFE_INTEGER).length, 0, 'a note is not a visit');

  const strip = page.getByRole('button', { name: 'Nota del paziente Nadia Notabene: Portare la radiografia' });
  await strip.click();
  const noteDialog = page.locator('#patient-note-dialog');
  await noteDialog.getByLabel('Fatta').check();
  await noteDialog.getByRole('button', { name: 'Salva' }).click();
  await page.locator('#feedback').getByText('Nota del paziente aggiornata.').waitFor();
  const done = page.getByRole('button', { name: 'Nota del paziente Nadia Notabene: Portare la radiografia · Fatta' });
  assert.match(await done.getAttribute('class'), /agenda-grid__note--done/);

  await done.click();
  await noteDialog.getByRole('button', { name: 'Elimina' }).click();
  await page.locator('#feedback').getByText('Nota del paziente eliminata.').waitFor();
  assert.equal(await page.locator('.agenda-grid__note').count(), 0);
  assert.deepEqual(errors, []);
});
