import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo } from './harness.mjs';

test('chart: group note, multiple visits, lab fee and exam sheets', async context => {
  const { page, api, store, errors } = await startDemo(context);
  page.setDefaultTimeout(8000);
  const { id } = await api('/api/patients', { method: 'POST', body: { firstName: 'Nora', lastName: 'Schede' } }).then(({ patient }) => patient);
  const add = change => store.clinical.addProcedure(id, { code: 'DEMO-RESTAURO', date: '2026-05-04', note: '', ...change }).id;
  add({ tooth: '16', note: 'Carie mesiale' });
  add({ tooth: '17', note: 'Carie distale' });
  add({ tooth: '26', status: 'planned' });
  add({ code: 'DEMO-VISITA' });

  await page.goto('/');
  await selectPatient(page, 'Schede');
  await page.locator('#clinical-module').click();
  const rows = page.locator('#clinical-procedure-log > li');
  const pick = async (...teeth) => { for (const tooth of teeth) await page.getByRole('checkbox', { name: new RegExp('^Seleziona .*' + tooth + '$') }).check(); };
  const batch = page.locator('#clinical-procedure-batch');
  const feedback = page.locator('#clinical-procedure-form > .feedback');

  // Nota di gruppo: la prestazione da eseguire non vi entra; le note delle altre si riuniscono nel testo.
  await pick('16', '26');
  await batch.getByRole('button', { name: 'Nota di gruppo' }).click();
  await feedback.getByText('nello stesso giorno dallo stesso operatore', { exact: false }).waitFor();
  await batch.getByRole('button', { name: 'Deseleziona' }).click();
  await pick('16', '17');
  await batch.getByRole('button', { name: 'Nota di gruppo' }).click();
  const group = page.locator('#clinical-note-group');
  await group.getByText('Nota di gruppo per:', { exact: false }).waitFor();
  await group.getByLabel('Riunisci qui le note delle prestazioni').check();
  assert.match(await page.locator('#clinical-note').inputValue(), /Carie/);
  if (process.env.SHOT) await page.locator('#clinical-note-form').screenshot({ path: process.env.SHOT + '-nota.png' });
  await page.getByRole('button', { name: 'Aggiungi nota' }).click();
  await page.locator('#clinical-note-log').getByText('Nota di gruppo del 4 mag 2026', { exact: false }).waitFor();
  assert.equal(await group.isHidden(), true);
  assert.deepEqual(store.clinical.get(id).procedures.map(item => item.note), ['', '', '', '']);

  // Più visite: in corso finché la prestazione da eseguire non è completata.
  await pick('16', '26');
  await batch.getByRole('button', { name: 'Più visite' }).click();
  await feedback.getByText('Prestazioni riunite in più visite.').waitFor();
  await rows.getByText('In corso, più visite con', { exact: false }).first().waitFor();
  await page.locator('#clinical-log').getByText('In corso', { exact: false }).first().waitFor();
  if (process.env.SHOT) {
    await page.locator('#clinical-log').screenshot({ path: process.env.SHOT + '-registro.png' });
    await page.locator('section[aria-labelledby="clinical-procedures-title"]').screenshot({ path: process.env.SHOT + '-prestazioni.png' });
  }
  await rows.getByRole('button', { name: 'Togli dalle più visite' }).first().click();
  await feedback.getByText('Prestazione tolta dal gruppo di visite.').waitFor();

  // Spesa di laboratorio.
  await pick('17');
  await page.getByRole('checkbox', { name: /^Seleziona Visita/ }).check();
  await batch.getByRole('button', { name: 'Spesa di laboratorio' }).click();
  const fee = page.getByRole('dialog', { name: 'Collega spesa di laboratorio' });
  await fee.getByLabel('Prestazione principale').selectOption({ label: await fee.locator('option', { hasText: '17' }).textContent() });
  await fee.getByRole('button', { name: 'Collega' }).click();
  await feedback.getByText('Spesa di laboratorio collegata.').waitFor();
  await rows.getByText('Spesa di laboratorio di', { exact: false }).waitFor();
  await rows.getByRole('button', { name: 'Scollega spesa di laboratorio' }).click();
  await feedback.getByText('Spesa di laboratorio scollegata.').waitFor();

  // Schede di visita: modello, compilazione, campi obbligatori, firma, storico e registro.
  await page.locator('#clinical-summary').getByRole('button', { name: 'Schede di visita' }).click();
  const dialog = page.getByRole('dialog', { name: 'Schede di visita' });
  await dialog.getByLabel('Nome del modello').fill('Prima visita');
  const field = async (index, label, kind) => {
    const row = dialog.locator('.clinical-exam-fields > li').nth(index);
    await row.getByLabel('Nome del campo').fill(label);
    await row.getByLabel('Tipo di campo').selectOption(kind);
    return row;
  };
  await (await field(0, 'Motivo della visita', 'text')).getByLabel('Obbligatorio').check();
  await dialog.getByRole('button', { name: 'Aggiungi campo' }).click();
  await (await field(1, 'Igiene orale', 'choice')).getByLabel('Risposte possibili').fill('Buona; Scarsa');
  await dialog.getByRole('button', { name: 'Aggiungi campo' }).click();
  await field(2, 'Dolore', 'check');
  await dialog.getByRole('button', { name: 'Aggiungi campo' }).click();
  await field(3, 'Esame obiettivo', 'heading');
  await dialog.getByRole('button', { name: 'Sposta il campo prima' }).nth(3).click();
  if (process.env.SHOT) await dialog.screenshot({ path: process.env.SHOT + '-modello.png' });
  await dialog.getByRole('button', { name: 'Salva modello di scheda' }).click();
  await dialog.getByText('Modello di scheda salvato.').waitFor();
  assert.deepEqual(store.examSheets.templates()[0].fields.map(item => item.kind), ['text', 'choice', 'heading', 'check']);
  await dialog.locator('[data-manage] summary').click();
  await dialog.getByLabel('Nuova scheda').selectOption({ label: 'Prima visita' });
  await dialog.getByRole('button', { name: 'Crea scheda' }).click();
  const sheet = dialog.locator('[data-sheet]');
  await sheet.getByText('Da completare: Motivo della visita').waitFor();
  await sheet.getByRole('button', { name: 'Firma e chiudi la scheda' }).click();
  await dialog.getByText('Compila i campi obbligatori prima di firmare: Motivo della visita.').waitFor();
  await sheet.getByLabel('Motivo della visita').fill('Controllo');
  await sheet.getByLabel('Igiene orale').selectOption('Buona');
  await sheet.getByLabel('Dolore').check();
  await sheet.getByRole('button', { name: 'Salva scheda' }).click();
  await dialog.getByText('Scheda salvata.').waitFor();
  if (process.env.SHOT) await dialog.screenshot({ path: process.env.SHOT + '-scheda.png' });
  await page.evaluate(() => { window.print = () => {}; });
  await sheet.getByRole('button', { name: 'Stampa scheda' }).click();
  assert.match(await page.evaluate(() => document.querySelector('body > .clinical-print-sheet').textContent), /Nora Schede.*Motivo della visita: Controllo.*Dolore: Sì/);
  await sheet.getByRole('button', { name: 'Firma e chiudi la scheda' }).click();
  await dialog.getByText('Scheda firmata.').waitFor();
  assert.equal(await sheet.getByLabel('Motivo della visita').isDisabled(), true);
  await sheet.getByText('Versioni precedenti (1)').waitFor();
  await page.setViewportSize({ width: 390, height: 800 });
  assert.ok(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth));
  if (process.env.SHOT) await dialog.screenshot({ path: process.env.SHOT + '-stretto.png' });
  await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.setViewportSize({ width: 1280, height: 900 });
  const logged = page.locator('#clinical-log tr[data-type="sheet"]');
  await logged.getByText('Firmata').waitFor();
  await logged.getByRole('button', { name: 'Apri Prima visita' }).click();
  await sheet.getByText('Firmata da', { exact: false }).waitFor();
  assert.deepEqual(errors, []);
});
