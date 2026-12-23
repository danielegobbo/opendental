import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { addDays } from '../modules/agenda/public/studio-zone.mjs';
import { startDemo, today } from './harness.mjs';

// Timbrature tra due persone: ognuna le proprie; con il permesso dedicato correzioni, rettifiche, regole, periodi ed esportazione.
const password = 'Prova-timbrature-2026!';
const shot = async (page, name) => process.env.SHOT_DIR && page.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png' });

async function login(page, name) {
  await page.goto('/login');
  await page.getByLabel('Nome utente').fill(name);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL('/');
  await page.waitForLoadState('networkidle');
}

test('punches in and out, then the manager corrects, adjusts, sets the rules and exports', async context => {
  const { page: ada, origin, errors } = await startDemo(context, async demo => {
    const passwordHash = await hashLocalPassword(password);
    demo.access.importAccounts([
      { username: 'ada', name: 'Ada Segreteria', roles: ['amministratore', 'reception'], passwordHash },
      { username: 'bea', name: 'Bea Clinica', roles: ['clinico', 'reception'], passwordHash }]);
    return { localAuth: createLocalAuth(demo.access.directory, { sessionBackend: demo.sessions }) };
  });
  const second = await ada.context().browser().newContext({ baseURL: origin, locale: 'it-IT', timezoneId: 'UTC', viewport: { width: 1280, height: 860 } });
  const bea = await second.newPage();
  bea.on('pageerror', error => errors.push(error.message));
  for (const page of [ada, bea]) page.setDefaultTimeout(15_000);
  await login(ada, 'ada');
  await login(bea, 'bea');

  // La persona timbra entrata, pausa, rientro e pranzo; vede solo il proprio cartellino.
  await bea.locator('#timeclock-open').click();
  const mine = bea.locator('dialog.timeclock');
  const punch = name => mine.locator('[data-punch]').getByRole('button', { name, exact: true }).click();
  const state = text => mine.locator('.timeclock-state').getByText(text).waitFor();
  await state('Fuori servizio');
  assert.equal(await mine.getByRole('button', { name: 'Personale', exact: true }).isVisible(), false);
  assert.equal(await mine.getByRole('button', { name: 'Regole e periodi' }).isVisible(), false);
  // Le ore si contano a minuti interi: con l'orologio fermo il totale di oggi resta zero anche se scatta il minuto.
  const now = Date.now();
  const clock = context.mock.method(Date, 'now', () => now);
  await punch('Entrata');
  await state('In servizio');
  await mine.getByText('Timbratura registrata.').waitFor();
  await punch('Pausa');
  await state('In pausa');
  await punch('Rientro dalla pausa');
  await state('In servizio');
  await mine.getByRole('button', { name: /^Nota sulla timbratura/ }).first().click();
  const noteEditor = bea.locator('dialog.timeclock-editor');
  await noteEditor.getByLabel('Nota').fill('Sono arrivata prima');
  await noteEditor.getByRole('button', { name: 'Salva' }).click();
  await mine.locator('.timecard').getByText('Sono arrivata prima').waitFor();
  await punch('Uscita per pranzo');
  await state('A pranzo');
  assert.equal(await bea.locator('#timeclock-open').textContent(), 'Timbrature: a pranzo');
  clock.mock.restore();
  await shot(bea, 'timeclock-mine');

  // Chi gestisce il personale cerca la persona e aggiunge ieri una timbratura dimenticata.
  await ada.locator('#timeclock-open').click();
  const dialog = ada.locator('dialog.timeclock');
  const editor = ada.locator('dialog.timeclock-editor');
  const save = async () => {
    await editor.getByRole('button', { name: 'Salva' }).click();
    await editor.waitFor({ state: 'hidden' });
  };
  await dialog.getByRole('button', { name: 'Regole e periodi' }).click();
  const setup = dialog.locator('[data-panel="setup"]');
  await setup.getByText('Nessun periodo configurato.').waitFor();
  await setup.getByLabel('Straordinario oltre le ore al giorno').fill('8');
  await setup.getByRole('button', { name: 'Salva regole' }).click();
  await dialog.getByText('Regole salvate.').waitFor();
  const yesterday = addDays(today(), -1);
  await setup.getByLabel('Primo giorno').fill(yesterday);
  await setup.getByLabel('Durata').selectOption('fortnight');
  await setup.getByLabel('Numero di periodi').fill('3');
  await setup.getByRole('button', { name: 'Crea periodi' }).click();
  await dialog.getByText('Periodi creati.').waitFor();
  assert.equal(await setup.locator('[data-periods] tbody tr').count(), 3);
  await shot(ada, 'timeclock-setup');

  await dialog.getByRole('button', { name: 'Personale', exact: true }).click();
  const staff = dialog.locator('[data-panel="staff"]');
  await staff.getByRole('button', { name: 'Cartellino di Ada Segreteria' }).waitFor();
  assert.equal(await staff.getByLabel('Dal').inputValue(), yesterday, 'the pay period is proposed');
  await staff.getByLabel('Cerca una persona').fill('bea');
  assert.equal(await staff.locator('[data-people] tbody tr').count(), 1);
  await staff.locator('[data-people]').getByText(/A pranzo dalle/).waitFor();
  await staff.getByRole('button', { name: 'Cartellino di Bea Clinica' }).click();
  await staff.getByRole('button', { name: 'Aggiungi timbratura' }).click();
  await editor.getByLabel('Giorno di inizio').fill(yesterday);
  await editor.getByLabel('Ora di inizio').fill('08:00');
  await editor.getByLabel('Giorno di fine').fill(yesterday);
  await editor.getByLabel('Ora di fine').fill('16:00');
  await editor.getByLabel('Motivo della correzione').fill('Timbratura dimenticata');
  await save();
  const totals = staff.locator('.timeclock-totals');
  await totals.getByText('Ordinarie 8:00 · Straordinario 0:00').waitFor();

  // La correzione conserva quanto registrato e chiede il motivo; oltre le 8 ore è straordinario.
  await staff.getByRole('button', { name: 'Correggi 08:00' }).click();
  await editor.getByLabel('Ora di fine').fill('17:30');
  await editor.getByRole('button', { name: 'Salva' }).click();
  assert.equal(await editor.isVisible(), true, 'the reason is required');
  await editor.getByLabel('Motivo della correzione').fill('Uscita più tardi');
  await shot(ada, 'timeclock-editor');
  await save();
  await totals.getByText('Ordinarie 8:00 · Straordinario 1:30').waitFor();
  await staff.getByRole('button', { name: 'Aggiungi rettifica' }).click();
  await editor.getByLabel('Tipo di assenza').selectOption({ label: 'Ferie' });
  await editor.getByLabel(/^Ore \(/).fill('4:30');
  await save();
  await totals.getByText('Ferie 4:30').waitFor();
  await staff.getByText(/^Storico delle correzioni/).click();
  await staff.locator('details').getByText(/Ada Segreteria · Timbratura corretta · Uscita più tardi/).waitFor();
  await staff.getByText('Codice paga e regola degli straordinari').click();
  await staff.getByLabel('Codice paga').fill('B-07');
  await staff.getByLabel('Senza straordinario').check();
  await staff.getByRole('button', { name: 'Salva regola' }).click();
  await dialog.getByText('Regola salvata.').waitFor();
  await totals.getByText('Ordinarie 9:30 · Straordinario 0:00').waitFor();
  await shot(ada, 'timeclock-person');

  // Stampa ed esportazione dei cartellini di tutti.
  await ada.evaluate(() => { window.print = () => { window.printed = document.querySelector('.print-root')?.textContent; }; });
  await staff.getByRole('button', { name: 'Torna al personale' }).click();
  await staff.getByLabel('Cerca una persona').fill('');
  await shot(ada, 'timeclock-staff');
  await staff.getByRole('button', { name: 'Stampa tutti i cartellini' }).click();
  const printed = await (await ada.waitForFunction(() => window.printed)).jsonValue();
  assert.match(printed, /Cartellino di Ada Segreteria.*Cartellino di Bea Clinica.*Codice paga B-07/s);
  const downloading = ada.waitForEvent('download');
  await staff.getByRole('link', { name: 'Esporta CSV' }).click();
  assert.match((await downloading).suggestedFilename(), /^cartellini-.*\.csv$/);

  // Giornata: turno previsto e presenza sulla stessa riga.
  await dialog.getByRole('button', { name: 'In servizio nel giorno' }).click();
  const day = dialog.locator('[data-panel="day"]');
  await day.getByRole('button', { name: 'Giorno precedente' }).click();
  await day.getByText(/presenza 08:00–17:30/).waitFor();
  await shot(ada, 'timeclock-day');

  // La persona ritrova la correzione, con autore e motivo.
  await mine.getByRole('button', { name: 'Il mio cartellino', exact: true }).click();
  await mine.getByRole('button', { name: 'Periodo di oggi' }).click();
  await mine.getByText(/^Storico delle correzioni/).click();
  await mine.locator('details').getByText(/Uscita più tardi/).waitFor();
  assert.deepEqual(errors, []);
});
