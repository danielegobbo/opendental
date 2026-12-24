import assert from 'node:assert/strict';
import test from 'node:test';
import { openActions, selectPatient, startDemo, today } from './harness.mjs';

// E01: una visita salvata come pianificata (senza giorno né ora) passa nel pinboard e si posa in agenda.
test('saves a planned visit, sends it to the pinboard from the planned list and places it in the agenda', async context => {
  const { page, api, errors, store } = await startDemo(context);
  const day = today();
  const minute = Math.floor(Date.parse(day + 'T10:00:00Z') / 60_000); // 11:00 a Roma in inverno
  await api('/api/patients', { method: 'POST', body: { firstName: 'Paola', lastName: 'Pianificata' } });

  await page.goto('/');
  await selectPatient(page, 'Pianificata');
  await page.locator('#new-appointment').click();
  const dialog = page.locator('#appointment-dialog');
  await dialog.locator('#duration').fill('40');
  await dialog.locator('#appointment-note').fill('Seconda seduta');
  await dialog.getByRole('button', { name: 'Salva come pianificata' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.locator('#feedback').getByText('Visita pianificata per Paola Pianificata').waitFor();
  const [planned] = store.plannedVisits.list();
  assert.deepEqual([planned.pattern, planned.note], ['XXXXXXXX', 'Seconda seduta']);
  assert.equal(store.listByPatient(planned.patientId).length, 0, 'no appointment until it is placed');

  await openActions(page);
  await page.locator('#planned-open').click();
  const list = page.locator('#planned-visits-list');
  await list.getByText('Paola Pianificata · 40 min').waitFor();
  await list.getByRole('button', { name: 'Nel pinboard' }).click();
  const pinboard = page.locator('#agenda-pinboard');
  await pinboard.getByText('Pianificata · 40 min').waitFor();

  await page.locator('#date').fill(day);
  await pinboard.getByRole('button', { name: 'Posa in agenda Paola Pianificata' }).click();
  await pinboard.getByLabel('Poltrona').selectOption({ label: 'Poltrona 2' });
  await pinboard.getByLabel('Ora').fill('11:00');
  await pinboard.getByRole('button', { name: 'Posa in agenda', exact: true }).click();
  await page.locator('#feedback').getByText('Visita pianificata prenotata.').waitFor();
  const [visit] = store.listByPatient(planned.patientId);
  assert.deepEqual([visit.operatoryId, visit.startMinute, visit.pattern, visit.note], ['chair-b', minute, 'XXXXXXXX', 'Seconda seduta']);
  assert.equal(store.plannedVisits.get(planned.id).appointmentId, visit.id);

  // L'elenco non la mostra più.
  await openActions(page);
  await page.locator('#planned-open').click();
  await page.locator('#planned-visits-feedback').getByText('Nessuna visita pianificata.').waitFor();
  assert.deepEqual(errors, []);
});
