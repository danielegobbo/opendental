import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

const shot = async (page, name) => process.env.SHOT_DIR && page.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png' });

test('the right column carries the clinical commands and the sections of the chart and of the account', async context => {
  const { page, api, errors } = await startDemo(context);
  const register = async body => (await api('/api/patients', { method: 'POST', body })).patient;
  const ada = await register({ firstName: 'Ada', lastName: 'Colonna' });
  await register({ firstName: 'Bea', lastName: 'Vuota' });
  await api('/api/patients/' + ada.id + '/alerts', { method: 'POST', body: { text: 'Avviso sintetico', severity: 'medical' } });
  await api('/api/patients/' + ada.id + '/account', { method: 'POST', body: { date: today(), kind: 'debit', label: 'Visita di prova', amountCents: 5000 } });
  for (const title of ['Igiene di prova', 'Impianto di prova']) {
    await api('/api/patients/' + ada.id + '/treatment', { method: 'POST', body: { title, lines: [{ code: 'DEMO-IGIENE', priority: 'high', quantity: 1, unitCents: 5000 }] } });
  }
  await page.goto('/');
  const panel = page.locator('#context-panel');
  const clinical = panel.getByRole('region', { name: 'Cartella clinica' });
  const account = panel.getByRole('region', { name: 'Contabilità' });

  // Senza paziente: in Contabilità restano le sole operazioni dello studio, in Cartella nessun comando.
  await page.locator('#account-module').click();
  await account.getByRole('button', { name: 'Distinte di versamento' }).waitFor();
  assert.equal(await account.getByRole('button', { name: 'Fatture', exact: true }).isVisible(), false);
  // Lo stesso vale per i richiami e le pratiche: le sezioni del paziente compaiono con la scheda.
  await page.locator('#recalls-module').click();
  await panel.getByRole('button', { name: 'Richiami in scadenza' }).waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Richiami del paziente' }).isVisible(), false);
  await page.locator('#insurance-module').click();
  await panel.getByRole('button', { name: 'Pratiche di tutti i pazienti' }).waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Coperture del paziente' }).isVisible(), false);
  await page.locator('#clinical-module').click();
  await account.waitFor({ state: 'hidden' });
  assert.equal(await clinical.isVisible(), false);
  await panel.getByText('Seleziona un paziente per vedere le azioni.').waitFor();

  // Cartella: i comandi stanno solo nella colonna e i collegamenti portano alle sezioni, sotto la barra.
  await selectPatient(page, 'Ada');
  await clinical.getByRole('button', { name: 'Schede di visita' }).waitFor();
  assert.equal(await page.locator('#clinical-section').getByRole('button', { name: 'Schede di visita' }).count(), 0);
  await shot(page, 'cartella-azioni');
  await clinical.getByRole('button', { name: 'Stampa cronologia clinica' }).click();
  await page.locator('#clinical-progress[open]').waitFor();
  await page.locator('#clinical-progress [data-close]').click();
  await clinical.getByRole('button', { name: 'Prescrizioni' }).click();
  const place = await page.evaluate(() => ({ focus: document.activeElement.id, bar: document.querySelector('#patient-bar').getBoundingClientRect().bottom,
    title: document.querySelector('#clinical-rx-title').getBoundingClientRect() }));
  assert.equal(place.focus, 'clinical-rx-title');
  assert.ok(place.title.top >= place.bar && place.title.bottom <= 720, JSON.stringify(place));
  await clinical.getByRole('button', { name: 'Casi di laboratorio' }).click();
  await page.locator('#clinical-laboratory > details[open]').waitFor();

  // Contabilità: le sezioni seguono il conto, per esempio le rettifiche multiple solo con addebiti aperti.
  await page.locator('#account-module').click();
  await account.getByRole('button', { name: 'Rettifiche multiple' }).waitFor();
  assert.equal(await clinical.isVisible(), false);
  await shot(page, 'conto-azioni');
  // Con la colonna aperta la tabella delle scadenze resta nel riquadro del saldo.
  assert.equal(await page.evaluate(() => document.querySelector('.account-aging').getBoundingClientRect().right
    <= document.querySelector('.account-balance').getBoundingClientRect().right), true);
  assert.equal(await panel.evaluate(node => node.scrollTop), 0);
  await account.getByRole('button', { name: 'Rettifiche multiple' }).click();
  await page.locator('#account-entry-tools > details[open]').waitFor();
  await account.getByRole('button', { name: 'Chiusura giornaliera e versamenti' }).click();
  await page.locator('#account-daily-close[open]').waitFor();
  await shot(page, 'conto-studio');
  await selectPatient(page, 'Bea');
  await page.locator('#account-patient').getByText('Bea Vuota').waitFor();
  await account.getByRole('button', { name: 'Nuovo movimento' }).waitFor();
  assert.equal(await account.getByRole('button', { name: 'Rettifiche multiple' }).isVisible(), false);

  // Piani di cura: Nuovo piano e un collegamento per ogni piano del paziente aperto.
  await selectPatient(page, 'Ada');
  await page.locator('#treatment-module').click();
  const treatment = panel.getByRole('region', { name: 'Piani di cura' });
  await treatment.getByRole('button', { name: 'Nuovo piano' }).click();
  await page.locator('#treatment-name:focus').waitFor();
  await page.locator('#treatment-abandon').click();
  await treatment.getByRole('button', { name: 'Impianto di prova' }).waitFor();
  await treatment.getByRole('button', { name: 'Igiene di prova' }).click();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Igiene di prova');
  await shot(page, 'piani-azioni');
  await selectPatient(page, 'Bea');
  await page.locator('#treatment-empty').waitFor();
  assert.equal(await treatment.getByRole('button', { name: 'Igiene di prova' }).isVisible(), false);

  // Documenti: senza immagini il confronto e la stampa non si possono usare; i collegamenti aprono le sezioni.
  await page.locator('#documents-module').click();
  const documents = panel.getByRole('region', { name: 'Documenti e immagini' });
  await documents.getByRole('button', { name: 'Montaggi radiografici' }).waitFor();
  assert.equal(await documents.getByRole('button', { name: 'Confronta immagini selezionate' }).isDisabled(), true);
  assert.equal(await documents.getByRole('button', { name: 'Stampa immagini in elenco' }).isDisabled(), true);
  await shot(page, 'documenti-azioni');
  await documents.getByRole('button', { name: 'Montaggi radiografici' }).click();
  await page.locator('#documents-mounts[open]').waitFor();
  await documents.getByRole('button', { name: 'Acquisisci allegati' }).click();
  const upload = await page.evaluate(() => ({ bar: document.querySelector('#patient-bar').getBoundingClientRect().bottom,
    top: document.querySelector('#documents-form').getBoundingClientRect().top }));
  assert.ok(upload.top >= upload.bar - 1 && upload.top < 400, JSON.stringify(upload));

  // Assicurazioni: sezioni del paziente e, sotto, quelle dello studio.
  await page.locator('#insurance-module').click();
  const insurance = panel.getByRole('region', { name: 'Assicurazioni' });
  await insurance.getByRole('button', { name: 'Coperture del paziente' }).waitFor();
  await shot(page, 'assicurazioni-azioni');
  await insurance.getByRole('button', { name: 'Verifiche della copertura' }).click();
  await page.locator('#insurance-eligibility[open]').waitFor();
  await insurance.getByRole('button', { name: 'Pagamenti delle compagnie' }).click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'insurance-payments-title');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  await page.locator('#recalls-module').click();
  const recalls = panel.getByRole('region', { name: 'Richiami e comunicazioni' });
  await recalls.getByRole('button', { name: 'Richiami del paziente' }).waitFor();
  await shot(page, 'richiami-azioni');
  await recalls.getByRole('button', { name: 'Campagna automatica' }).click();
  await page.locator('.recalls-card > .recall-campaign[open]').waitFor();
  await recalls.getByRole('button', { name: 'Comunicazioni', exact: true }).click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'communication-title');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  // Nel modulo Pazienti la colonna mostra le sole azioni del paziente.
  await page.locator('#patients-module').click();
  await recalls.waitFor({ state: 'hidden' });
  await panel.getByRole('button', { name: 'Nucleo familiare' }).waitFor();

  await page.setViewportSize({ width: 390, height: 800 });
  await page.locator('#account-module').click();
  await page.locator('#context-toggle').click();
  await account.getByRole('button', { name: 'Fatture', exact: true }).click();
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement.id), 'account-invoices-title');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
});
