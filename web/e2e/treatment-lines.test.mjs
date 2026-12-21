import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

test('treatment plan lines with provider, prognosis, diagnosis, date, discount, line edits after acceptance and fee update', async context => {
  const { page, store, errors } = await startDemo(context);
  const patient = store.patients.create({ firstName: 'Lina', lastName: 'Voci' });
  const provider = store.availability.addProvider('Dott.ssa Sintetica');
  const plan = store.treatment.create(patient.id, { title: 'Piano con voci', lines: [
    { code: 'DEMO-RESTAURO', tooth: '36', quantity: 1, priority: 'normal', unitCents: 10000 },
    { code: 'DEMO-VISITA', tooth: '', quantity: 1, priority: 'normal', unitCents: 5000 }] });

  await page.goto('/');
  await selectPatient(page, 'Lina');
  await page.locator('#treatment-module').click();
  const card = page.locator('.treatment-plan').filter({ hasText: 'Piano con voci' });
  await card.getByText(/Totale 150,00/).waitFor();

  // Dettagli della prima voce dal dialogo di modifica.
  await card.getByRole('button', { name: 'Modifica voce 1' }).click();
  const dialog = page.locator('#treatment-line-dialog');
  await dialog.getByLabel('Operatore').selectOption(provider.id);
  await dialog.getByLabel('Prognosi').selectOption({ label: 'Buona' });
  await dialog.getByLabel('Diagnosi').selectOption({ label: 'Carie' });
  await dialog.getByLabel('Data della voce').fill(today());
  await dialog.getByRole('button', { name: 'Salva voce' }).click();
  await page.getByText('Voce aggiornata.').waitFor();
  await card.getByText(/Operatore Dott\.ssa Sintetica · Prognosi buona · Diagnosi carie · Data/).waitFor();

  // Sconto del 10% sulla sola prima voce.
  await card.locator('.treatment-discount-panel summary').click();
  await card.locator('.treatment-discount-panel').getByLabel(/Visita/).uncheck();
  await card.locator('.treatment-discount-panel').getByLabel('Sconto (%)').fill('10');
  await card.getByRole('button', { name: 'Applica sconto' }).click();
  await page.getByText('Sconto applicato.').waitFor();
  await card.getByText(/Sconto 10% −10,00/).waitFor();
  await card.getByText(/Totale 140,00/).waitFor();
  await card.getByText(/Sconti applicati 10,00/).waitFor();
  let [saved] = store.treatment.list(patient.id);
  assert.deepEqual(saved.lines.map(line => [line.unitCents, line.feeCents, line.discountBps]), [[9000, 10000, 1000], [5000, undefined, undefined]]);
  assert.deepEqual([saved.lines[0].providerId, saved.lines[0].prognosis, saved.lines[0].diagnosis, saved.lines[0].date],
    [provider.id, 'good', 'caries', today()]);

  // La copia come proposta conserva onorario, sconto e dettagli.
  await card.getByRole('button', { name: 'Copia come proposta' }).click();
  const first = page.locator('#treatment-draft-lines .treatment-line').first();
  assert.equal(await first.locator('[name="discount"]').inputValue(), '10');
  assert.equal(await first.locator('[name="price"]').inputValue(), '100,00');
  assert.equal(await first.locator('[name="providerId"]').inputValue(), provider.id);
  await page.getByRole('button', { name: 'Scarta bozza' }).click();

  // Dopo l'accettazione la singola voce resta modificabile, con storico.
  assert.equal(store.treatment.accept(patient.id, { planId: plan.id, version: saved.version }), 'accepted');
  await page.reload();
  await selectPatient(page, 'Lina');
  await page.locator('#treatment-module').click();
  await card.getByText('Accettato', { exact: true }).waitFor();
  await card.getByRole('button', { name: 'Modifica voce 2' }).click();
  await dialog.getByLabel('Prezzo unitario (EUR)').fill('60');
  await dialog.getByRole('button', { name: 'Salva voce' }).click();
  await page.getByText('Voce aggiornata.').waitFor();
  await card.getByText(/Totale 150,00/).waitFor();

  await card.getByRole('button', { name: 'Aggiorna onorari di Piano con voci' }).click();
  await page.getByText('Onorari aggiornati dal listino.').waitFor();
  [saved] = store.treatment.list(patient.id);
  const price = code => store.account.listProcedures({ pricing: { patientId: patient.id } }).find(item => item.code === code).priceCents;
  assert.deepEqual(saved.lines.map(line => line.feeCents ?? line.unitCents), [price('DEMO-RESTAURO'), price('DEMO-VISITA')]);
  assert.equal(saved.lines[0].discountBps, 1000);
  assert.equal(saved.status, 'accepted');
  await card.getByText('Storico revisioni').click();
  await card.getByText(/Revisione 4/).waitFor();
  assert.deepEqual(errors, []);
});
