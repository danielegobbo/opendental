import assert from 'node:assert/strict';
import test from 'node:test';
import { today as studioToday } from '../modules/agenda/public/studio-zone.mjs';
import { openActions, startDemo } from './harness.mjs';

// Dati sintetici: elenchi giornalieri con filtri dichiarati dal server, CSV, stampa e apertura della scheda.
const shot = async (locator, name) => process.env.SHOT_DIR && locator.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png' });
const today = studioToday('Europe/Rome');

test('filters, groups, prints and exports the daily lists and opens the patient', async context => {
  const { page, store, errors } = await startDemo(context, { localAuth: { session: () => ({ sub: 'capo', name: 'Verifica', roles: ['reception', 'clinico', 'contabilita'] }) } });
  page.setDefaultTimeout(15_000);
  const rossi = store.availability.addProvider('Dott. Rossi').id;
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Sintetica' }).id;
  store.account.add(patient, { kind: 'payment', amountCents: 5_000, date: today, label: 'Primo', method: 'cash' });
  store.account.add(patient, { kind: 'payment', amountCents: 3_000, date: today, label: 'Secondo', method: 'card' });
  store.clinical.addProcedure(patient, { code: 'DEMO-VISITA', label: 'Visita', date: today, tooth: '16', surfaces: '', quantity: 1, status: 'done', providerId: rossi });

  await page.goto('/');
  await page.locator('#reports-module').click();
  const panel = page.locator('#reports-section');
  const rows = panel.locator('#reports-analytic-rows tr');
  const filters = panel.locator('#reports-list-filters');
  const totals = panel.locator('#reports-analytic-totals');
  await panel.getByText('Report aggiornato.').waitFor();
  await panel.locator('#reports-type').selectOption('payment-list');
  await totals.getByText('80,00').waitFor();
  assert.equal(await rows.count(), 2);
  // Un elenco a discesa si applica subito; la scelta resta dopo l'aggiornamento.
  await filters.locator('[data-filter="method"]').selectOption({ label: 'Contanti' });
  await totals.getByText('50,00').waitFor();
  assert.equal(await filters.locator('[data-filter="method"]').inputValue(), 'cash');
  await openActions(page);
  await page.locator('#reports-print').click();
  const preview = page.getByRole('dialog', { name: 'Anteprima di stampa' });
  await preview.getByText('Filtri: Metodo di pagamento: Contanti').waitFor();
  await preview.getByRole('button', { name: 'Chiudi' }).click();
  const csv = await page.request.get(await page.locator('#reports-download').getAttribute('href'));
  assert.match(await csv.text(), /Contanti.*50,00/);
  assert.doesNotMatch(await csv.text(), /Carta/);
  await filters.locator('[data-filter="method"]').selectOption('');
  await totals.getByText('80,00').waitFor();
  await filters.locator('[data-filter="group"]').selectOption('method');
  await panel.getByText('Report aggiornato.').waitFor();
  await panel.getByRole('columnheader', { name: 'Movimenti' }).waitFor();
  assert.equal(await panel.locator('#reports-analytic-chart').isVisible(), true);
  await shot(panel, 'payment-list');

  // Un altro elenco ha i propri filtri; la riga apre la Cartella clinica.
  await panel.locator('#reports-type').selectOption('incomplete-notes');
  await panel.getByRole('cell', { name: 'Nota mancante' }).waitFor();
  assert.equal(await filters.locator('[data-filter="method"]').count(), 0);
  await filters.getByLabel('Senza operatore').check();
  await panel.getByRole('button', { name: 'Aggiorna report' }).click();
  await panel.locator('#reports-analytic-empty').waitFor();
  await filters.getByLabel('Senza operatore').uncheck();
  await panel.getByRole('button', { name: 'Aggiorna report' }).click();
  await shot(panel, 'incomplete-notes');
  await panel.getByRole('button', { name: 'Apri la scheda di Sintetica Ada' }).click();
  await page.locator('#clinical-section').waitFor();
  assert.deepEqual(errors, []);
});
