import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { startDemo, today } from './harness.mjs';

// Dati sintetici: grafico singolo, lettura da tastiera, scheda di grafici, stampa ed esportazione.
const shot = async (locator, name) => process.env.SHOT_DIR && locator.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png' });

test('draws a chart, reads it with the keyboard, saves a dashboard, prints and exports it', async context => {
  const { page, store, errors } = await startDemo(context);
  page.setDefaultTimeout(15_000);
  page.on('dialog', dialog => dialog.accept());
  await page.addInitScript(() => { window.print = () => { window.printed = (window.printed ?? 0) + 1; }; });
  const day = today();
  const [rossi, verdi] = ['Dott. Rossi', 'Dott.ssa Verdi'].map(name => store.availability.addProvider(name).id);
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Grafici' }).id;
  for (const [amountCents, providerId, back] of [[90_000, rossi, 0], [40_000, verdi, 0], [60_000, rossi, 40], [75_000, verdi, 70]]) {
    const date = new Date(Date.parse(day) - back * 86_400_000).toISOString().slice(0, 10);
    store.account.add(patient, { kind: 'debit', amountCents, date, label: 'Prova', providerId });
  }

  await page.goto('/');
  await page.locator('#reports-module').click();
  const panel = page.locator('#report-charts');
  await panel.locator('summary').click();
  const cards = panel.locator('.report-chart-card');
  await panel.getByText('Grafico aggiornato.').waitFor();
  assert.equal(await cards.count(), 1);
  assert.match(await cards.locator('tfoot').innerText(), /2\.650,00/);

  // Per operatore, in pila; la legenda nasconde una serie e i tasti freccia leggono i valori.
  await panel.getByLabel('Suddivisione').selectOption('providers');
  await panel.getByLabel('Tipo di grafico').selectOption('stacked-bar');
  await panel.getByRole('button', { name: 'Mostra grafico' }).click();
  await cards.getByRole('button', { name: /^Dott\. Rossi/ }).waitFor();
  assert.equal(await cards.locator('.rc-hit[tabindex="0"]').count(), 1);
  await cards.locator('.rc-hit[tabindex="0"]').focus();
  await page.keyboard.press('End');
  await cards.locator('.report-chart-card__readout').getByText('Dott. Rossi: 900,00', { exact: false }).waitFor();
  assert.equal(await cards.locator('.rc-hit[tabindex="0"]').count(), 1);
  // Colori effettivi: con la CSP dell'app un <style> dentro l'SVG lascerebbe il grafico tutto nero.
  assert.deepEqual(await cards.locator('svg').evaluate(svg => [svg.querySelector('style'), getComputedStyle(svg.querySelector('rect')).fill,
    getComputedStyle(svg.querySelector('.rc-hit')).fill]), [null, 'rgb(255, 255, 255)', 'rgba(0, 0, 0, 0)']);
  await shot(cards, 'chart-stacked');
  await cards.getByRole('button', { name: /^Dott\. Rossi/ }).click();
  assert.equal(await cards.getByRole('button', { name: /^Dott\. Rossi/ }).getAttribute('aria-pressed'), 'false');

  // Scheda con due grafici: il nome scritto resta mentre si aggiungono e si sostituiscono.
  await panel.getByRole('button', { name: 'Nuova scheda' }).click();
  await panel.getByLabel('Nome della scheda').fill('Direzione');
  await panel.getByLabel('Indicatore').selectOption('ar');
  await panel.getByLabel('Tipo di grafico').selectOption('line');
  await panel.getByRole('button', { name: 'Aggiungi alla scheda' }).click();
  await cards.nth(1).waitFor();
  assert.equal(await panel.getByLabel('Nome della scheda').inputValue(), 'Direzione');
  await cards.nth(1).getByRole('button', { name: 'Modifica' }).click();
  await panel.getByLabel('Titolo nella scheda').fill('Crediti dello studio');
  await panel.getByRole('button', { name: 'Sostituisci il grafico 2' }).click();
  await panel.getByRole('heading', { name: 'Crediti dello studio' }).waitFor();
  assert.equal(await cards.count(), 2);
  await panel.getByRole('button', { name: 'Salva scheda' }).click();
  await panel.getByText('Scheda «Direzione» salvata.').waitFor();
  assert.deepEqual(store.reports.charts.dashboards.list().map(item => [item.name, item.charts.length]), [['Direzione', 2]]);
  await shot(panel, 'chart-dashboard');

  // SVG autonomo, CSV e stampa con la tabella dei dati.
  const download = async name => {
    const [file] = await Promise.all([page.waitForEvent('download'), cards.nth(1).getByRole('button', { name }).click()]);
    return readFile(await file.path(), 'utf8');
  };
  assert.match(await download('Scarica SVG'), /^<\?xml[\s\S]*<svg[\s\S]*<path/);
  assert.match(await download('Scarica CSV'), /Crediti aperti \(EUR\)[\s\S]*2650,00/);
  await cards.nth(1).getByRole('button', { name: 'Stampa' }).click();
  const preview = page.getByRole('dialog', { name: 'Anteprima di stampa' });
  await preview.locator('svg').waitFor();
  await shot(preview, 'chart-preview');
  await preview.getByRole('button', { name: 'Stampa' }).click();
  assert.equal(await page.evaluate(() => window.printed), 1);
  assert.equal(await page.locator('#print-root svg').count(), 1);
  if (process.env.SHOT_DIR) await page.pdf({ path: process.env.SHOT_DIR + '/chart.pdf', preferCSSPageSize: true });
  await preview.getByRole('button', { name: 'Chiudi' }).click();
  await panel.getByRole('button', { name: 'Elimina scheda' }).click();
  await panel.getByText('Scheda «Direzione» eliminata.').waitFor();
  assert.deepEqual(errors, []);
});
