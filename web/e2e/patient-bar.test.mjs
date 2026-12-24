import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo } from './harness.mjs';

const shot = async (page, name) => process.env.SHOT_DIR && page.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png' });

test('patients have their own page while the bar and the right column follow the open patient in every module', async context => {
  const { page, api, errors } = await startDemo(context);
  const register = async body => (await api('/api/patients', { method: 'POST', body })).patient;
  const ada = await register({ firstName: 'Ada', lastName: 'Barra', birthDate: '1980-05-06', phone: '5550601' });
  const bea = await register({ firstName: 'Bea', lastName: 'Barra', birthDate: '1990-07-08' });
  await api('/api/patients/' + ada.id + '/alerts', { method: 'POST', body: { text: 'Allergia sintetica al lattice', severity: 'medical' } });
  await page.goto('/');
  const bar = page.locator('#patient-bar');
  const panel = page.locator('#context-panel');
  await bar.getByText('Nessun paziente selezionato').waitFor();
  assert.equal(await page.locator('#patient-panel').isVisible(), false);
  // In Agenda la colonna parte chiusa per lasciare spazio alla griglia.
  assert.equal(await panel.isVisible(), false);

  await page.locator('#patient-quick-query').fill('Barra');
  await page.locator('#patient-quick-results button').nth(1).waitFor();
  await shot(page, 'ricerca-rapida');
  await page.keyboard.press('Escape');
  await page.locator('#patient-quick-popup').waitFor({ state: 'hidden' });
  await selectPatient(page, 'Ada Barra');
  await bar.getByRole('button', { name: 'Ada Barra' }).waitFor();
  await shot(page, 'agenda');

  // L'avviso medico resta visibile fuori dalla scheda e la colonna mostra le azioni.
  await page.locator('#clinical-module').click();
  await bar.getByText('Allergia sintetica al lattice').waitFor();
  assert.equal(await bar.locator('#patient-bar-alerts button').count(), 0);
  await panel.getByRole('button', { name: 'Modifica anagrafica' }).waitFor();
  await shot(page, 'cartella');
  await panel.getByText('Sezioni della scheda').click();
  await panel.getByRole('button', { name: 'Nucleo familiare' }).click();
  await page.locator('#patient-household[open]').waitFor();
  assert.equal(await page.locator('#patients-module').getAttribute('aria-pressed'), 'true');
  await shot(page, 'pazienti');

  // La scelta vale per il modulo e resta dopo un nuovo caricamento.
  await page.locator('#account-module').click();
  await panel.getByRole('button', { name: 'Chiudi' }).click();
  await panel.waitFor({ state: 'hidden' });
  await page.locator('#clinical-module').click();
  await panel.waitFor();
  await page.reload();
  await page.locator('#account-module').click();
  assert.equal(await panel.isVisible(), false);
  await page.locator('#context-toggle').click();
  await panel.getByText('Seleziona un paziente per vedere le azioni.').waitFor();

  await selectPatient(page, 'Bea Barra');
  await bar.getByRole('button', { name: 'Bea Barra' }).waitFor();
  await page.locator('#patient-bar-alerts').waitFor({ state: 'hidden' });
  // Lo stato della scheda si vede in ogni modulo.
  await panel.getByRole('button', { name: 'Archivia paziente' }).click();
  await page.locator('#patient-status-dialog [data-save]').click();
  await page.locator('#patient-bar-detail').getByText('Archiviato').waitFor();
  await page.locator('#patient-quick-query').fill('Bea');
  await page.locator('#patient-quick-status').getByText('Nessun paziente attivo trovato.').waitFor();
  await page.getByRole('button', { name: 'Cerca in Pazienti' }).click();
  await page.locator('button[data-patient="' + bea.id + '"]').waitFor();

  // Schermo stretto: la colonna copre la pagina e si chiude dopo la scelta o con Esc.
  await page.setViewportSize({ width: 900, height: 700 });
  await panel.waitFor({ state: 'hidden' });
  await page.locator('#context-toggle').click();
  await panel.waitFor();
  await shot(page, 'stretto');
  await panel.getByRole('button', { name: 'Chiudi' }).press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
});
