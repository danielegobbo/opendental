import assert from 'node:assert/strict';
import test from 'node:test';
import { startDemo, today } from './harness.mjs';

// Dati sintetici: compleanni con consenso, etichette, lettere e testo libero dagli elenchi di pazienti.
const shot = async (locator, name) => process.env.SHOT_DIR && locator.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png' });

test('prepares greetings, labels and letters from the patient lists', async context => {
  const { page, store, errors } = await startDemo(context);
  page.setDefaultTimeout(15_000);
  await page.addInitScript(() => { window.print = () => { window.printed = (window.printed ?? 0) + 1; }; });
  const day = today();
  const birthDate = '1990' + day.slice(4);
  const register = (firstName, extra) => store.patientRegistry.register({ firstName, lastName: 'Elenchi', birthDate, ...extra });
  const ada = register('Ada', { consentMarketing: 'yes', address: 'Via Prova 1', postalCode: '20100', city: 'Milano' });
  register('Bea', { consentMarketing: 'no', address: 'Via Prova 2', postalCode: '20100', city: 'Milano' });
  store.clinical.addProcedure(ada.id, { code: 'DEMO-VISITA', label: 'Visita', date: day, tooth: '16', surfaces: '', quantity: 1, status: 'done' });

  await page.goto('/');
  await page.locator('#reports-module').click();
  const panel = page.locator('#reports-section');
  const rows = panel.locator('#reports-analytic-rows tr');
  const type = panel.locator('#reports-type');
  const actions = panel.locator('.report-list-actions');
  const sheet = page.locator('#print-root');
  await panel.getByText('Report aggiornato.').waitFor();
  assert.equal(await actions.isVisible(), false);

  // Senza consenso promozionale il server rifiuta gli auguri.
  await type.selectOption('birthdays');
  await panel.getByLabel('Seleziona Elenchi Bea').waitFor();
  assert.equal(await rows.count(), 2);
  await panel.getByLabel('Seleziona tutti').check();
  await actions.getByText('Pazienti scelti: 2').waitFor();
  await actions.getByRole('button', { name: 'Prepara auguri' }).click();
  await actions.getByText('Per i compleanni scegli solo pazienti con il consenso alle comunicazioni promozionali.').waitFor();
  await panel.getByLabel('Seleziona Elenchi Bea').uncheck();
  await actions.getByRole('button', { name: 'Prepara auguri' }).click();
  await actions.getByText('tanti auguri di buon compleanno!').waitFor();
  await shot(panel, 'birthdays');

  // Le etichette usano il formato delle etichette della scheda; anche quelle con testo libero.
  await actions.getByRole('button', { name: 'Stampa etichette', exact: true }).click();
  await actions.getByText('Etichette preparate: 1. Pazienti senza indirizzo: 0.').waitFor();
  assert.equal(await sheet.getAttribute('data-kind'), 'label');
  assert.deepEqual(await sheet.locator('.print-label p').allTextContents(), ['Ada Elenchi', 'Via Prova 1', '20100 Milano']);
  await actions.getByText('Etichette con testo libero').click();
  await actions.getByLabel('Testo dell’etichetta').fill('Archivio\nRadiografie');
  await actions.getByLabel('Copie').fill('3');
  await actions.getByRole('button', { name: 'Stampa etichette con testo' }).click();
  assert.equal(await sheet.locator('.print-label').count(), 3);

  // Una lettera da modello per i pazienti attivi del periodo.
  await type.selectOption('active-patients');
  await panel.getByLabel('Seleziona Elenchi Ada').waitFor();
  assert.equal(await rows.count(), 1);
  assert.equal(await actions.getByRole('button', { name: 'Prepara auguri' }).isVisible(), false);
  await panel.getByLabel('Seleziona Elenchi Ada').check();
  await actions.getByLabel('Modello di lettera').selectOption('attendance');
  await actions.getByRole('button', { name: 'Prepara lettere' }).click();
  await actions.getByText('Si certifica che Ada Elenchi', { exact: false }).waitFor();
  await actions.getByRole('button', { name: 'Stampa testo' }).click();
  assert.equal(await sheet.locator('.report-letter').count(), 1);
  assert.equal(await page.evaluate(() => window.printed), 3);
  await shot(panel, 'active-patients');
  await type.selectOption('prescriptions');
  await panel.locator('#reports-analytic-empty').waitFor();
  assert.equal(await actions.isVisible(), false);
  assert.deepEqual(errors, []);
});
