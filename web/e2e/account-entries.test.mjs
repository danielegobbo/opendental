import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

test('multiple adjustments, entry editing with history and a charge for work not performed', async context => {
  const { page, api, errors } = await startDemo(context);
  const date = today();
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Ines', lastName: 'Rettifica' } });
  const base = '/api/patients/' + patient.id + '/account';
  const add = body => api(base, { method: 'POST', body: { date, ...body } });
  await add({ kind: 'debit', label: 'Igiene di prova', amountCents: 10000 });
  await add({ kind: 'debit', label: 'Visita di prova', amountCents: 4000 });
  await add({ kind: 'payment', label: 'Acconto di prova', amountCents: 3000, method: 'cash' });
  const { entries, allocations } = await api(base + '?include=allocations');
  const visit = entries.find(entry => entry.label === 'Visita di prova');
  const deposit = entries.find(entry => entry.label === 'Acconto di prova');
  assert.deepEqual(allocations, []);
  await api(base + '/allocations', { method: 'PUT', body: { paymentId: deposit.id, debitId: visit.id, amountCents: 3000, expectedCents: 0 } });

  await page.goto('/');
  await selectPatient(page, 'Ines');
  await page.locator('#account-module').click();
  await page.locator('#account-balance-value').getByText('110,00').waitFor();

  // Sconto del 10% sul residuo dei due addebiti: 10,00 e 1,00.
  const multiple = page.locator('details', { has: page.getByText('Rettifiche multiple') });
  await multiple.getByText('Rettifiche multiple').click();
  await multiple.getByRole('checkbox', { name: /Igiene di prova/ }).check();
  await multiple.getByRole('checkbox', { name: /Visita di prova/ }).check();
  await multiple.getByLabel('Valore').fill('10');
  await multiple.getByLabel('Motivazione').fill('Convenzione aziendale');
  await multiple.getByText('2 rettifiche, totale', { exact: false }).waitFor();
  await multiple.getByRole('button', { name: 'Registra rettifiche' }).click();
  await page.getByText('Rettifiche registrate.').waitFor();
  assert.equal((await api(base)).balanceCents, 9900);

  // Modifica della nota del pagamento: storico con autore e valori.
  const depositRow = page.locator('#account-entries tr', { hasText: 'Acconto di prova' });
  await depositRow.getByRole('button', { name: 'Modifica' }).click();
  const dialog = page.locator('.account-entry-dialog');
  await dialog.getByLabel('Nota').fill('Ricevuto allo sportello');
  await dialog.getByRole('button', { name: 'Salva modifiche' }).click();
  await page.getByText('Movimento modificato.').waitFor();
  const history = await api(base + '/entries/' + deposit.id + '/history');
  assert.deepEqual(history.revisions[0].changes, { note: [null, 'Ricevuto allo sportello'] });
  await depositRow.getByRole('button', { name: 'Modifica' }).click();
  await dialog.getByText('Nota: — → Ricevuto allo sportello').waitFor();
  await dialog.getByRole('button', { name: 'Chiudi' }).click();

  // Visita non eseguita: storno dell'addebito e della rettifica collegata, rimborso dei 30,00 pagati.
  const visitRow = page.locator('#account-entries tr', { has: page.locator('th', { hasText: /^Visita di prova/ }) });
  await visitRow.getByRole('button', { name: 'Non eseguita' }).click();
  await visitRow.getByLabel('Motivazione').fill('Visita annullata');
  await visitRow.getByLabel('Metodo del rimborso').selectOption({ label: 'Contanti' });
  await visitRow.getByRole('button', { name: 'Storna e rimborsa 30,00 €' }).click();
  await page.getByText('Addebito stornato e rimborso registrato.').waitFor();
  const after = await api(base);
  assert.equal(after.balanceCents, 9000);
  const refund = after.entries.find(entry => entry.subtype === 'refund');
  assert.equal(refund.amountCents, 3000);
  assert.equal(refund.relatedEntryId, visit.id);
  assert.deepEqual(errors, []);
});
