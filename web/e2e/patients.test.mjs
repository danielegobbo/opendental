import assert from 'node:assert/strict';
import test from 'node:test';
import { startDemo, today } from './harness.mjs';

test('duplicate merge: preview the moved data from the duplicate review and merge into the main record', async context => {
  const { page, api, errors } = await startDemo(context);
  const body = { firstName: 'Dora', lastName: 'Prova', birthDate: '1990-09-09' };
  const { patient: main } = await api('/api/patients', { method: 'POST', body: { ...body, phone: '5550009' } });
  const { patient: copy } = await api('/api/patients', { method: 'POST', body: { ...body, email: 'dora@example.invalid', duplicateIds: [main.id] } });
  await api('/api/patients/' + copy.id + '/account', { method: 'POST', body: { kind: 'debit', amountCents: 4000, date: today(), label: 'Visita' } });

  await page.goto('/');
  await page.locator('#patient-query').fill('Dora');
  await page.locator('#patient-search button').first().click();
  await page.locator('button[data-patient="' + copy.id + '"]').click();
  await page.locator('#patient-duplicates summary').click();
  await page.locator('#patient-duplicates-list').getByRole('button', { name: 'Unisci in questa scheda' }).click();
  const dialog = page.locator('#patient-merge-dialog');
  await dialog.getByText('Movimenti contabili: 1').waitFor();
  await dialog.getByText('Campi vuoti completati nella destinazione: E-mail').waitFor();
  await dialog.getByRole('button', { name: 'Unisci schede' }).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.locator('#patient-details').getByText('E-mail: dora@example.invalid').waitFor();

  const account = await api('/api/patients/' + main.id + '/account');
  assert.equal(account.balanceCents, 4000);
  const merged = await api('/api/patients/' + copy.id + '?include=registration');
  assert.ok(merged.patient.mergedAt);
  assert.deepEqual(errors, []);
});
