import assert from 'node:assert/strict';
import test from 'node:test';
import { today as studioToday } from '../modules/agenda/public/studio-zone.mjs';
import { openActions, startDemo } from './harness.mjs';

// Dati sintetici: impostazioni dei report, preferiti, stampa, apertura della scheda e produzione del solo operatore.
const shot = async (locator, name) => process.env.SHOT_DIR && locator.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png' });
const session = (sub, roles) => ({ session: () => ({ sub, name: 'Verifica', roles }) });
const today = studioToday('Europe/Rome');

test('configures the reports, prints them, keeps favourites and opens the patient from a row', async context => {
  const { page, store, errors } = await startDemo(context, { localAuth: session('capo', ['amministratore', 'clinico', 'reception', 'contabilita']) });
  page.setDefaultTimeout(15_000);
  store.studio.profile.save({ ...store.studio.profile.get(), name: 'Studio Prova' });
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Sintetica' }).id;
  store.account.add(patient, { kind: 'debit', amountCents: 5000, date: today, label: 'Visita sintetica' });
  for (let index = 1; index <= 80; index++) {
    const id = store.patients.create({ firstName: 'Prova', lastName: 'Paziente ' + String(index).padStart(2, '0') }).id;
    store.account.add(id, { kind: 'debit', amountCents: 100, date: today, label: 'Voce sintetica' });
  }
  await page.goto('/');
  await page.locator('#tables-module').click();
  const settings = page.locator('#report-settings');
  await settings.locator('summary').click();
  await settings.getByLabel('Nome dello studio per Anzianità dei crediti', { exact: true }).fill('Crediti aperti');
  await settings.getByLabel('Nascondi Richiami per mese').check();
  await settings.getByRole('button', { name: 'Sposta su: Produzione per prestazione' }).click();
  assert.equal(await settings.locator('tbody tr').first().getAttribute('data-report'), 'production');
  await settings.getByLabel('Mostra i nomi dei pazienti in Anzianità dei crediti', { exact: true }).check();
  await settings.getByLabel('Orientamento di stampa').selectOption('landscape');
  await settings.getByRole('button', { name: 'Salva impostazioni dei report' }).click();
  await settings.getByText('Impostazioni dei report salvate.').waitFor();
  await shot(settings, 'report-settings');

  await page.locator('#reports-module').click();
  const panel = page.locator('#reports-section');
  await panel.getByText('Report aggiornato.').waitFor();
  const type = panel.locator('#reports-type');
  assert.equal(await type.inputValue(), 'daily');
  const names = await type.locator('option').allTextContents();
  assert.deepEqual([names[0], names.includes('Crediti aperti'), names.includes('Richiami per mese')], ['Produzione per prestazione', true, false]);
  // Periodo rapido, poi una data scritta a mano.
  await panel.locator('#reports-range').selectOption('last-year');
  const year = Number(today.slice(0, 4)) - 1;
  assert.equal(await panel.locator('#reports-to').inputValue(), year + '-12-31');
  await panel.locator('#reports-range').selectOption('month');
  await type.selectOption({ label: 'Crediti aperti' });
  assert.equal(await panel.locator('#reports-to').inputValue(), today);
  await panel.getByRole('cell', { name: 'Sintetica Ada', exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Aggiungi ai preferiti' }).first().click();
  await panel.locator('#reports-favorites').getByRole('button', { name: 'Crediti aperti' }).waitFor();

  // Anteprima e foglio di stampa: studio, titolo, data, nomi e totale.
  await page.evaluate(() => { window.print = () => { window.printed = { kind: document.querySelector('#print-root').dataset.kind, text: document.querySelector('#print-root').innerText || document.querySelector('#print-root').textContent }; }; });
  await openActions(page);
  await page.locator('#reports-print').click();
  const preview = page.getByRole('dialog', { name: 'Anteprima di stampa' });
  assert.equal(await preview.getByLabel('Orientamento').inputValue(), 'landscape');
  for (const text of ['Studio Prova', 'Crediti aperti', 'Sintetica Ada']) await preview.locator('.report-sheet').getByText(text, { exact: true }).waitFor();
  await shot(preview, 'report-preview');
  await preview.getByRole('button', { name: 'Stampa', exact: true }).click();
  const printed = await page.evaluate(() => window.printed);
  assert.equal(printed.kind, 'report-landscape');
  assert.match(printed.text, /Studio Prova.*Crediti aperti.*Alla data.*Sintetica Ada.*50,00.*Totale.*130,00.*Stampato il .* da Verifica/s);
  // Chrome impagina davvero: 81 righe occupano più pagine A4 orizzontali.
  const pdf = await page.pdf({ preferCSSPageSize: true, ...(process.env.SHOT_DIR && { path: process.env.SHOT_DIR + '/report.pdf' }) });
  assert.ok(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g).length >= 3);
  assert.match(pdf.toString('latin1'), /MediaBox\s*\[0 0 84[12]/);
  await preview.getByRole('button', { name: 'Chiudi' }).click();

  await panel.getByRole('button', { name: 'Apri il conto di Sintetica Ada' }).click();
  await page.locator('#account-section').getByText('Visita sintetica').filter({ visible: true }).first().waitFor();

  // Costruttore: report approvato, ricerca, preferito e apertura dalla barra.
  await page.locator('#reports-module').click();
  await panel.getByText('Costruttore di report', { exact: true }).click();
  const builder = panel.locator('#report-builder');
  await builder.getByLabel('Nome del report').fill('Elenco pazienti');
  await builder.getByRole('button', { name: 'Aggiungi filtro' }).click();
  await builder.getByLabel('Valore del filtro').fill('sint');
  await builder.getByLabel(/Approvato/).check();
  await builder.getByRole('button', { name: 'Salva report' }).click();
  await builder.getByText('Report «Elenco pazienti» salvato.').waitFor();
  await builder.getByLabel('Cerca tra i report salvati').fill('elenco paz');
  assert.equal(await builder.locator('#report-builder-saved option').count(), 2);
  await builder.getByRole('button', { name: 'Aggiungi ai preferiti' }).click();
  await panel.locator('#reports-favorites').getByRole('button', { name: 'Elenco pazienti' }).click();
  await builder.getByRole('button', { name: 'Apri il paziente della riga 1' }).waitFor();
  await builder.getByRole('button', { name: 'Stampa' }).click();
  await preview.getByText('Filtri: Cognome contiene sint').waitFor();
  await preview.getByRole('button', { name: 'Chiudi' }).click();
  await shot(panel, 'reports');
  assert.deepEqual(errors, []);
});

test('shows only the own production and the approved reports without the dedicated permissions', async context => {
  let current = { sub: 'capo', name: 'Verifica', roles: ['amministratore'] };
  const { page, store, errors } = await startDemo(context, { localAuth: { session: () => current } });
  page.setDefaultTimeout(15_000);
  const actor = { actor: { sub: 'capo', roles: ['amministratore'] }, source: 'local' };
  const provider = store.availability.addProvider('Dott. Rossi').id;
  const group = store.access.groups.create({ name: 'Solo propri', permissions: ['patients:read', 'reports:read'] }, actor).after;
  store.access.users.create({ username: 'rossi', name: 'Rossi', groups: [group.id], providerId: provider }, 'synthetic-hash', actor);
  store.patients.create({ firstName: 'Ada', lastName: 'Bianchi' });
  store.patients.create({ firstName: 'Ugo', lastName: 'Neri' });
  store.reports.builder.create({ name: 'Per cognome', released: true, definition: { dataset: 'patients', columns: ['lastName', 'firstName'],
    filters: [{ column: 'lastName', op: 'contains', value: 'bianchi' }] } }, { sub: 'capo', name: 'Capo' }, ['patients:read']);
  current = { sub: store.access.users.list('local')[0].sub, name: 'Rossi', roles: [group.id] };

  await page.goto('/');
  await page.locator('#reports-module').click();
  const panel = page.locator('#reports-section');
  await panel.getByText('Produzione del solo operatore Dott. Rossi.').waitFor();
  const values = await panel.locator('#reports-type option').evaluateAll(options => options.map(option => option.value));
  assert.ok(!values.includes('daily') && !values.includes('payments') && values.includes('providers'));
  await panel.locator('#reports-type').selectOption('providers');
  await panel.locator('#reports-analytic-rows').getByText('Dott. Rossi').waitFor();
  assert.equal(await panel.locator('#reports-analytic-rows tr').count(), 1);

  await panel.getByText('Costruttore di report', { exact: true }).click();
  const builder = panel.locator('#report-builder');
  assert.equal(await builder.getByRole('button', { name: 'Salva report' }).isVisible(), false);
  assert.equal(await builder.getByRole('button', { name: 'Esegui report' }).isEnabled(), false);
  await builder.locator('#report-builder-saved').selectOption({ label: 'Per cognome · Capo' });
  await builder.getByRole('cell', { name: 'Bianchi' }).waitFor();
  await builder.getByLabel('Valore del filtro').fill('neri');
  await builder.getByRole('button', { name: 'Esegui report' }).click();
  await builder.getByRole('cell', { name: 'Neri' }).waitFor();
  assert.equal(await builder.getByRole('cell', { name: 'Bianchi' }).count(), 0);
  await shot(panel, 'reports-own');
  assert.deepEqual(errors, []);
});
