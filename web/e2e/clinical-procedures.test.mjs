import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

test('chart: several teeth, edentulism, surface and quick buttons, single and batch editing', async context => {
  const { page, store, errors } = await startDemo(context);
  const { id } = store.patients.create({ firstName: 'Cora', lastName: 'Cartella' });
  const procedures = () => store.clinical.get(id).procedures;
  const byTooth = tooth => procedures().find(item => item.tooth === tooth);
  await page.goto('/');
  await selectPatient(page, 'Cora');
  await page.locator('#clinical-module').click();
  const tooth = number => page.locator(`#clinical-section [data-tooth="${number}"]`);
  const form = page.locator('#clinical-procedure-form');
  const feedback = form.locator('.feedback');
  const log = page.locator('#clinical-procedure-log');

  // Il dente scelto nell'odontogramma passa al modulo della prestazione; senza selezione il campo si svuota.
  await tooth('16').click();
  assert.equal(await form.locator('#clinical-procedure-tooth').inputValue(), '16');
  await page.getByRole('button', { name: 'Azzera selezione' }).click();
  assert.equal(await form.locator('#clinical-procedure-tooth').inputValue(), '');

  // Restauro MO su tre denti insieme, con diagnosi e priorità.
  await page.getByRole('button', { name: 'Selezione multipla' }).click();
  for (const number of ['16', '17', '26']) await tooth(number).click();
  assert.equal(await form.locator('#clinical-procedure-tooth').inputValue(), 'selection');
  await form.locator('#clinical-procedure').selectOption('DEMO-RESTAURO');
  await form.getByRole('button', { name: 'M · Mesiale' }).click();
  await form.getByRole('button', { name: 'O · Occlusale o incisale' }).click();
  await form.getByLabel('Diagnosi').selectOption('caries');
  await form.getByLabel('Priorità').selectOption('high');
  await form.getByRole('button', { name: 'Registra prestazione' }).click();
  await feedback.getByText('Prestazioni registrate: 3.').waitFor();
  assert.deepEqual(procedures().map(item => [item.tooth, item.surfaces, item.diagnosis, item.priority]).sort(),
    ['16', '17', '26'].map(number => [number, 'MO', 'caries', 'high']));
  await log.getByText('Diagnosi: Carie', { exact: false }).first().waitFor();

  // Prestazione rapida senza dente.
  await page.getByRole('button', { name: 'Azzera selezione' }).click();
  await form.getByRole('button', { name: 'M · Mesiale' }).click();
  await form.getByRole('button', { name: 'O · Occlusale o incisale' }).click();
  assert.equal(await form.locator('#clinical-procedure-surfaces').inputValue(), '');
  await page.locator('#clinical-quick').getByRole('button', { name: 'Igiene' }).click();
  await feedback.getByText('Prestazione registrata.').waitFor();
  const hygiene = procedures().find(item => item.code === 'DEMO-IGIENE');
  assert.deepEqual([hygiene.tooth, hygiene.diagnosis, hygiene.priority], ['', undefined, undefined]);

  // Modifica singola: dente e nota, con storico.
  await log.getByRole('button', { name: 'Modifica Restauro 17' }).click();
  const editor = page.locator('.clinical-procedure-editor');
  await editor.getByRole('button', { name: 'Salva modifiche' }).click();
  await editor.getByText('Nessuna modifica da salvare.').waitFor();
  await editor.locator('[name="tooth"]').selectOption('27');
  await editor.locator('[name="note"]').fill('Dente corretto');
  await editor.getByRole('button', { name: 'Salva modifiche' }).click();
  await feedback.getByText('Prestazione modificata.').waitFor();
  assert.equal(await editor.count(), 0);
  const corrected = log.locator('li').filter({ hasText: 'Dente corretto' }).first();
  await corrected.locator('summary').click();
  await corrected.getByText('Dente: 17 → 27', { exact: false }).waitFor();

  // Modifica multipla: solo il campo scelto cambia.
  await log.getByLabel('Seleziona Restauro 16').check();
  await log.getByLabel('Seleziona Restauro 27').check();
  const batch = page.locator('#clinical-procedure-batch');
  await batch.getByText('2 selezionate').waitFor();
  await batch.getByRole('button', { name: 'Modifica selezionate' }).click();
  await editor.locator('[name="prognosis"]').selectOption('good');
  await editor.getByRole('button', { name: 'Salva modifiche' }).click();
  await feedback.getByText('Prestazioni modificate: 2.').waitFor();
  assert.deepEqual(['16', '27', '26'].map(number => [byTooth(number).prognosis, byTooth(number).diagnosis]),
    [['good', 'caries'], ['good', 'caries'], [undefined, 'caries']]);
  assert.equal(byTooth('27').note, 'Dente corretto');

  // Conflitto: un'altra postazione ha già cambiato la prestazione.
  await log.getByRole('button', { name: 'Modifica Restauro 26' }).click();
  store.clinical.changeProcedures(id, { action: 'edit', items: [{ id: byTooth('26').id, version: 1 }], changes: { note: 'Altra postazione' } });
  await editor.locator('[name="note"]').fill('Sovrascritta');
  await editor.getByRole('button', { name: 'Salva modifiche' }).click();
  await editor.getByText('La prestazione è cambiata', { exact: false }).waitFor();
  await editor.getByRole('button', { name: 'Chiudi' }).click();
  await log.locator('.clinical-detail').getByText('Altra postazione').waitFor();

  // Esistenti in blocco: spariscono dagli addebiti in attesa; un'esistente si annulla.
  await log.getByLabel('Seleziona Restauro 16').check();
  await log.getByLabel('Seleziona Restauro 27').check();
  await batch.getByRole('button', { name: 'Segna esistenti' }).click();
  await feedback.getByText('Stato aggiornato: esistente.').waitFor();
  assert.deepEqual([byTooth('16').status, byTooth('27').status], ['existing', 'existing']);
  assert.equal(store.workflow.pendingCharges(id).length, 2);
  const existing = log.locator(':scope > li').filter({ hasText: 'Dente 16' });
  await existing.getByLabel('Motivo dell’annullamento').fill('Inserita per errore');
  await existing.getByRole('button', { name: 'Annulla prestazione' }).click();
  await feedback.getByText('Prestazione annullata.').waitFor();
  assert.equal(byTooth('16').voidReason, 'Inserita per errore');

  // Edentulia con conferma.
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Segna edentulia' }).click();
  await page.getByText('Edentulia registrata: 32 denti assenti.').waitFor();
  assert.equal(store.clinical.get(id).teeth.filter(item => item.status === 'missing').length, 32);
  assert.equal(store.clinical.get(id).procedures[0].date <= today(), true);
  if (process.env.SHOT) await page.locator('#clinical-section').screenshot({ path: process.env.SHOT });
  assert.deepEqual(errors, []);
});
