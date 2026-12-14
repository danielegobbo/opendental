import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { startDemo } from './harness.mjs';

test('builds a grouped report, saves and duplicates its definition, and downloads spreadsheet CSV', async context => {
  const { page, store, errors } = await startDemo(context);
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Sintetica' });
  store.account.add(patient.id, { kind: 'debit', amountCents: 2400, date: '2026-03-03', label: 'Prestazione sintetica' });
  store.account.add(patient.id, { kind: 'debit', amountCents: 3000, date: '2026-03-04', label: 'Controllo sintetico' });

  await page.goto('/');
  await page.locator('#reports-module').click();
  await page.getByText('Costruttore di report', { exact: true }).click();
  const builder = page.locator('#report-builder');
  await builder.locator('#report-builder-dataset').selectOption('entries');
  await builder.locator('input[name=column][value=amountCents]').check();
  await builder.locator('#report-builder-group').selectOption('date');
  await builder.locator('#report-builder-granularity').selectOption('month');
  await builder.getByRole('button', { name: 'Esegui report' }).click();
  const row = builder.locator('#report-builder-rows tr');
  await row.getByText('2026-03').waitFor();
  assert.match(await row.innerText(), /2026-03\s+2\s+54,00/);

  await builder.getByLabel('Nome del report').fill('Spese per mese');
  await builder.getByRole('button', { name: 'Salva report' }).click();
  await builder.getByRole('status').getByText(/Spese per mese.*salvato/).waitFor();
  await builder.locator('#report-builder-granularity').selectOption('day');
  await builder.getByRole('button', { name: 'Duplica report' }).click();
  await builder.getByRole('status').getByText(/Creata la copia/).waitFor();
  assert.equal(await builder.getByLabel('Nome del report').inputValue(), 'Spese per mese (copia)');
  assert.equal(await builder.locator('#report-builder-granularity').inputValue(), 'month');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    builder.getByRole('button', { name: 'Scarica CSV per foglio di calcolo' }).click(),
  ]);
  assert.match(await readFile(await download.path(), 'utf8'), /2026-03;2;54,00/);

  await builder.locator('#report-builder-saved').selectOption('');
  assert.equal(await builder.getByLabel('Nome del report').inputValue(), '');
  assert.equal(await builder.locator('#report-builder-group').inputValue(), '');
  assert.deepEqual(errors, []);
});
