import assert from 'node:assert/strict';
import test from 'node:test';
import { today as studioToday } from '../modules/agenda/public/studio-zone.mjs';
import { startDemo } from './harness.mjs';

// Dati sintetici: compensi in Tabelle, scelta degli operatori, totali, apertura del conto e stampa.
const shot = async (locator, name) => process.env.SHOT_DIR && locator.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png' });
const today = studioToday('Europe/Rome');

test('sets the compensation, filters the income reports by provider and prints them', async context => {
  const { page, store, errors } = await startDemo(context, { localAuth: { session: () => ({ sub: 'capo', name: 'Verifica', roles: ['amministratore', 'reception', 'contabilita'] }) } });
  page.setDefaultTimeout(15_000);
  const [rossi, verdi] = ['Dott. Rossi', 'Dott. Verdi'].map(name => store.availability.addProvider(name).id);
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Sintetica' }).id;
  for (const [providerId, amountCents] of [[rossi, 10_000], [verdi, 30_000]]) store.account.add(patient, { kind: 'debit', amountCents, date: today, label: 'Visita sintetica', providerId });
  store.account.add(patient, { kind: 'adjustment', amountCents: 1_000, date: today, label: 'Sconto', note: 'Sconto', providerId: rossi });

  const current = store.availability.providers().find(item => item.id === rossi);
  store.availability.saveProvider({ ...current, hourlyGoalCents: 10_000 });
  const start = Date.parse(today + 'T09:00:00Z') / 60_000;
  store.availability.addWindow({ kind: 'shift', providerId: rossi, operatoryId: null, startMinute: start, endMinute: start + 240, reason: '', blocking: 1 });

  await page.goto('/');
  await page.locator('#tables-module').click();
  const settings = page.locator('#compensation-settings');
  await settings.locator('summary').click();
  await settings.getByLabel('Percentuale di Dott. Rossi').fill('140');
  await settings.getByRole('button', { name: 'Salva compensi' }).click();
  await settings.getByText('La percentuale va da 0,01 a 100, oppure resta vuota.').waitFor();
  await settings.getByLabel('Percentuale di Dott. Rossi').fill('33,33');
  await settings.getByRole('button', { name: 'Salva compensi' }).click();
  await settings.getByText('Compensi salvati.').waitFor();
  assert.equal(await settings.getByLabel('Percentuale di Dott. Rossi').inputValue(), '33,33');
  await shot(settings, 'compensation');

  await page.locator('#reports-module').click();
  const panel = page.locator('#reports-section');
  const type = panel.locator('#reports-type');
  const title = panel.locator('#reports-analytic-title');
  const totals = panel.locator('#reports-analytic-totals');
  const open = async (id, name) => {
    await type.selectOption(id);
    await title.getByText(name).waitFor();
    await panel.getByText('Report aggiornato.').waitFor();
  };
  await panel.getByText('Report aggiornato.').waitFor();
  await open('providers', 'Produzione e incassi per operatore');
  await totals.getByText('390,00').first().waitFor();
  const choices = panel.locator('#reports-providers');
  await choices.getByLabel('Dott. Rossi').check();
  await panel.getByRole('button', { name: 'Aggiorna report' }).click();
  await totals.getByText('90,00', { exact: false }).first().waitFor();
  await panel.locator('#reports-analytic-rows').getByText('Dott. Verdi').waitFor({ state: 'detached' });
  assert.equal(await choices.getByLabel('Dott. Rossi').isChecked(), true);
  await shot(panel, 'income-providers');

  // La scelta vale anche per gli altri report della famiglia.
  await open('income-monthly', 'Produzione e incassi per giorno');
  assert.match(await totals.innerText(), /90,00/);
  await open('income-annual', 'Produzione e incassi per mese');
  assert.equal(await panel.locator('#reports-analytic-rows tr').count(), 1);
  // Con l'obiettivo le colonne sono 11: in stampa la tabella resta dentro il foglio orizzontale.
  await panel.locator('#reports-range').selectOption('month');
  await panel.getByText('Report aggiornato.').waitFor();
  await page.evaluate(() => { window.print = () => {
    const root = document.querySelector('#print-root');
    window.printed = { kind: root.dataset.kind, columns: root.querySelectorAll('thead th').length };
  }; });
  await panel.locator('#reports-print').click();
  const month = page.getByRole('dialog', { name: 'Anteprima di stampa' });
  await month.getByRole('button', { name: 'Stampa', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.printed), { kind: 'report-landscape', columns: 11 });
  await page.emulateMedia({ media: 'print' });
  await page.setViewportSize({ width: 1047, height: 718 });
  const width = await page.evaluate(() => { const table = document.querySelector('#print-root table'); return { table: table.getBoundingClientRect().right, page: innerWidth }; });
  assert.ok(width.table > 0 && width.table <= width.page, JSON.stringify(width));
  if (process.env.SHOT_DIR) await page.pdf({ preferCSSPageSize: true, path: process.env.SHOT_DIR + '/income.pdf' });
  await page.emulateMedia({ media: null });
  await page.setViewportSize({ width: 1280, height: 720 });
  await month.getByRole('button', { name: 'Chiudi' }).click();
  await open('payroll', 'Compensi degli operatori per giorno');
  await panel.locator('#reports-analytic-note').getByText('Compensi: Dott. Rossi 30,00').waitFor();
  assert.match(await panel.locator('#reports-analytic-rows').innerText(), /33,33%/);
  assert.equal(await choices.getByLabel('Senza operatore').count(), 0);
  await shot(panel, 'payroll');

  await page.evaluate(() => { window.print = () => {}; });
  await panel.locator('#reports-print').click();
  const preview = page.getByRole('dialog', { name: 'Anteprima di stampa' });
  await preview.getByText('Filtri: Operatori: Dott. Rossi').waitFor();
  assert.equal(await preview.getByLabel('Orientamento').inputValue(), 'landscape');
  await preview.getByRole('button', { name: 'Chiudi' }).click();

  await open('income-daily', 'Produzione e incassi: movimenti');
  assert.equal(await panel.locator('#reports-analytic-rows tr').count(), 2);
  await shot(panel, 'income-daily');
  await panel.getByRole('button', { name: 'Apri il conto di Sintetica Ada' }).first().click();
  await page.locator('#account-section').getByText('Visita sintetica').filter({ visible: true }).first().waitFor();
  assert.deepEqual(errors, []);
});
