import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo } from './harness.mjs';

test('ortho case with banding, visits and debond charges', async context => {
  const { page, store, errors } = await startDemo(context);
  const olga = store.patients.create({ firstName: 'Olga', lastName: 'Ortodonzia' });

  await page.goto('/');
  await selectPatient(page, 'Olga');
  await page.locator('#account-module').click();
  await page.locator('#account-balance-value').getByText('0,00').waitFor();

  const ortho = page.locator('#account-ortho');
  await ortho.locator('summary').click();
  await ortho.getByLabel('Onorario totale (EUR)').fill('1000');
  await ortho.getByLabel('Quota dell’assicurazione (EUR)').fill('400');
  await ortho.getByLabel('Bandaggio (EUR)').fill('300');
  await ortho.getByLabel('Visita (EUR)').fill('250');
  await ortho.getByLabel('Rimozione (EUR)').fill('200');
  await ortho.getByRole('button', { name: 'Crea caso ortodontico' }).click();
  await ortho.getByText('Caso ortodontico creato.').waitFor();
  await ortho.getByRole('heading', { name: 'Caso ortodontico attivo' }).waitFor();
  await ortho.getByText('paziente 600,00', { exact: false }).waitFor();
  await ortho.getByText('Visite 0 di 2', { exact: false }).waitFor();
  assert.equal(await ortho.getByRole('button', { name: 'Crea caso ortodontico' }).isVisible(), false);

  await ortho.getByRole('button', { name: 'Addebita il bandaggio' }).click();
  await ortho.getByText('Bandaggio addebitato.').waitFor();
  await page.locator('#account-balance-value').getByText('300,00').waitFor();
  await ortho.getByRole('button', { name: 'Addebita una visita' }).click();
  await ortho.getByText('Visite 1 di 2', { exact: false }).waitFor();
  await ortho.getByRole('button', { name: 'Rimozione e chiusura' }).click();
  await ortho.getByText('Caso chiuso con la rimozione.').waitFor();
  await ortho.getByRole('heading', { name: 'Caso ortodontico chiuso' }).waitFor();
  await page.locator('#account-balance-value').getByText('1.000,00').waitFor();
  const [item] = store.account.orthoCases.list(olga.id);
  assert.deepEqual([item.chargedCents, item.charges.map(charge => charge.kind)], [100000, ['banding', 'visit', 'debond']]);
  assert.deepEqual(errors, []);
});
