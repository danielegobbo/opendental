import assert from 'node:assert/strict';
import test from 'node:test';
import { today as studioToday } from '../modules/agenda/public/studio-zone.mjs';
import { openActions, startDemo } from './harness.mjs';

// Dati sintetici: compensi in Gestione, scelta degli operatori, totali, apertura del conto e stampa.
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
  await settings.getByLabel('In vigore dal').fill('');
  await settings.getByRole('button', { name: 'Salva compensi' }).click();
  await settings.getByText('Compensi salvati.').waitFor();
  await settings.getByText('da sempre: 33,33% · Produzione netta').waitFor();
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
  await openActions(page);
  await page.locator('#reports-print').click();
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
  await openActions(page);
  await page.locator('#reports-print').click();
  const preview = page.getByRole('dialog', { name: 'Anteprima di stampa' });
  await preview.getByText('Filtri: Operatori: Dott. Rossi').waitFor();
  assert.equal(await preview.getByLabel('Orientamento').inputValue(), 'landscape');
  await preview.getByRole('button', { name: 'Chiudi' }).click();

  await open('income-daily', 'Produzione e incassi: movimenti');
  assert.equal(await panel.locator('#reports-analytic-rows tr').count(), 2);
  // Ogni intestazione è allineata come i valori della propria colonna.
  const alignment = selector => panel.locator(selector).evaluateAll(cells => cells.slice(0, 8).map(cell => getComputedStyle(cell).textAlign));
  assert.deepEqual(await alignment('#reports-analytic-columns th'), [...Array(4).fill('left'), ...Array(4).fill('right')]);
  assert.deepEqual((await alignment('#reports-analytic-rows tr:first-child td')).slice(1), (await alignment('#reports-analytic-columns th')).slice(1));
  await shot(panel, 'income-daily');
  await panel.getByRole('button', { name: 'Apri il conto di Sintetica Ada' }).first().click();
  await page.locator('#account-section').getByText('Visita sintetica').filter({ visible: true }).first().waitFor();
  assert.deepEqual(errors, []);
});

test('approves a past period, shows the later difference as a settlement and cancels the approval', async context => {
  const { page, store, errors } = await startDemo(context, { localAuth: { session: () => ({ sub: 'capo', name: 'Verifica', roles: ['amministratore', 'reception', 'contabilita'] }) } });
  page.setDefaultTimeout(15_000);
  const rossi = store.availability.addProvider('Dott. Rossi').id;
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Sintetica' }).id;
  store.account.add(patient, { kind: 'debit', amountCents: 10_000, date: '2026-03-10', label: 'Visita sintetica', providerId: rossi });
  const { compensation } = store.reports;
  const rate = bps => compensation.save({ version: compensation.get().version, effectiveFrom: '', providers: [{ id: rossi, bps, basis: 'production' }] });
  rate(2_000);
  await page.goto('/');
  await page.locator('#reports-module').click();
  const panel = page.locator('#reports-section');
  await panel.getByText('Report aggiornato.').waitFor();
  const show = async (from, to) => {
    await panel.locator('#reports-from').fill(from);
    await panel.locator('#reports-to').fill(to);
    await panel.getByRole('button', { name: 'Aggiorna report' }).click();
    await panel.getByText('Report aggiornato.').waitFor();
  };
  await panel.locator('#reports-type').selectOption('payroll');
  await panel.locator('#reports-analytic-title').getByText('Compensi degli operatori per giorno').waitFor();
  await show('2026-03-01', '2026-03-31');
  const approvals = panel.locator('#compensation-approvals');
  await approvals.locator('summary').click();
  // Si approva solo un mese intero.
  await show('2026-03-01', '2026-03-15');
  await approvals.getByText('Si approva un mese alla volta', { exact: false }).waitFor();
  assert.equal(await approvals.getByRole('button', { name: 'Approva il conteggio di Dott. Rossi' }).count(), 0);
  await show('2026-03-01', '2026-03-31');
  await approvals.getByRole('button', { name: 'Approva il conteggio di Dott. Rossi' }).click();
  await approvals.getByText('Conteggio approvato.', { exact: true }).waitFor();
  await approvals.getByText('Il periodo comprende giorni già approvati.').waitFor();
  assert.match(await panel.locator('#reports-analytic-rows').innerText(), /Approvato/);

  rate(3_000);
  await show('2026-04-01', '2026-04-30');
  const rows = panel.locator('#reports-analytic-rows');
  await rows.getByText('Conguaglio').waitFor();
  assert.match(await rows.innerText(), /10,00/);
  await approvals.getByText('Periodo mostrato: dal 1 apr 2026 al 30 apr 2026').waitFor();
  await shot(panel, 'compensation-approvals');

  await approvals.getByRole('button', { name: 'Annulla il conteggio di Dott. Rossi' }).click();
  await approvals.getByLabel('Motivo dell’annullamento').fill('Percentuale errata');
  await approvals.getByRole('button', { name: 'Conferma annullamento' }).click();
  await approvals.getByText(/Annullato il .* da Verifica: Percentuale errata/).waitFor();
  await rows.getByText('Conguaglio').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});
