import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

// E06: schema dei tempi di operatore e assistente casella per casella, anche in mezzo alla visita.
test('edits the operator and assistant time slot by slot and keeps the schema when moving the visit', async context => {
  const { page, api, errors, store } = await startDemo(context);
  const day = today();
  await api('/api/patients', { method: 'POST', body: { firstName: 'Silvia', lastName: 'Schema' } });

  await page.goto('/');
  await page.locator('#date').fill(day);
  await selectPatient(page, 'Schema');
  await page.locator('#new-appointment').click();
  const dialog = page.locator('#appointment-dialog');
  await dialog.locator('#appointment-date').fill(day);
  await dialog.locator('#appointment-time').fill('10:00');
  await dialog.locator('#duration').fill('30');
  const slots = dialog.locator('#pattern-editor button');
  assert.equal(await slots.count(), 6);
  await slots.nth(0).click();
  await slots.nth(3).click();
  assert.equal(await dialog.locator('#assistant-before').inputValue(), '5');
  assert.equal(await slots.nth(3).getAttribute('aria-pressed'), 'true');
  assert.equal(await slots.nth(3).getAttribute('aria-label'), 'Minuti 15–20: solo assistente');
  // Togliere tutto il tempo dell'operatore non è ammesso.
  for (const index of [1, 2, 4]) await slots.nth(index).click();
  await slots.nth(5).click();
  await dialog.locator('#form-feedback').getByText('Il tempo dell’assistente deve lasciare almeno 5 minuti all’operatore.').waitFor();
  for (const index of [1, 2, 4]) await slots.nth(index).click();
  await dialog.locator('#save-appointment').click();
  await dialog.waitFor({ state: 'hidden' });
  const [visit] = store.agendaList(0, Number.MAX_SAFE_INTEGER);
  assert.equal(visit.pattern, '/XX/XX');

  // Lo spostamento conserva lo schema interno; cambiare la durata riparte dai tempi ai bordi.
  await page.locator('#agenda-grid [data-appointment-id="' + visit.id + '"]').click();
  await page.getByRole('button', { name: 'Modifica appuntamento di Silvia Schema' }).click();
  assert.equal((await slots.allTextContents()).join(''), '/XX/XX');
  await dialog.locator('#appointment-time').fill('11:00');
  await dialog.locator('#save-appointment').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(store.get(visit.id).pattern, '/XX/XX');
  await page.locator('#agenda-grid [data-appointment-id="' + visit.id + '"]').click();
  await page.getByRole('button', { name: 'Modifica appuntamento di Silvia Schema' }).click();
  await dialog.locator('#duration').fill('40');
  assert.equal((await slots.allTextContents()).join(''), '/XXXXXXX');
  await dialog.locator('#save-appointment').click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(store.get(visit.id).pattern, '/XXXXXXX');
  assert.deepEqual(errors, []);
});
