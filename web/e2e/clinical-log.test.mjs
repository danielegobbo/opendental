import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

test('chart register: every entry type, combined filters, search and saved views', async context => {
  const { page, api, store, errors } = await startDemo(context);
  const { id } = store.patients.create({ firstName: 'Rita', lastName: 'Registro' });
  const clinical = `/api/patients/${id}/clinical`;
  await api('/api/agenda', { method: 'POST', body: { patientId: id, operatoryId: 'chair-a',
    startMinute: Math.floor(Date.parse(today() + 'T09:00:00Z') / 60_000), pattern: 'XXXX' } });
  await api(clinical + '/procedures', { method: 'POST', body: { code: 'DEMO-RESTAURO', teeth: ['16', '26'], date: today(), note: 'Isolamento con diga' } });
  await api(clinical + '/procedures', { method: 'POST', body: { code: 'DEMO-RESTAURO', tooth: '36', date: '2020-03-04', status: 'existing' } });
  await api(clinical + '/notes', { method: 'POST', body: { text: 'Paziente tranquilla' } });
  store.tasks.create({ title: 'Richiamare la paziente', patientId: id }, 'Prova');
  store.recalls.addCommunication(id, { channel: 'phone', outcome: 'reached', note: 'Orario confermato' });

  await page.goto('/');
  await selectPatient(page, 'Rita');
  await page.locator('#clinical-module').click();
  const log = page.locator('#clinical-log');
  const rows = log.locator('tbody tr');
  await log.getByText('Voci: 7 di 7').waitFor();
  assert.deepEqual((await rows.evaluateAll(list => list.map(row => row.dataset.type))).sort(),
    ['appointment', 'contact', 'note', 'procedure', 'procedure', 'procedure', 'task']);

  // Filtri combinati: tipo, periodo, denti scelti nell'odontogramma e testo.
  await log.getByLabel('Cerca nel registro').fill('DIGA isolamento');
  await log.getByText('Voci: 2 di 7').waitFor();
  await log.locator('summary').click();
  await log.getByLabel('Solo denti selezionati').check();
  await log.getByText('Voci: 0 di 7', { exact: false }).waitFor();
  await page.locator('#clinical-section [data-tooth="16"]').click();
  await log.getByText('Voci: 1 di 7').waitFor();
  await log.getByLabel('Solo denti selezionati').uncheck();
  await log.getByLabel('Cerca nel registro').fill('');
  await log.getByLabel('Periodo').selectOption('today');
  await log.getByText('Voci: 6 di 7').waitFor();
  for (const type of ['Note', 'Visite', 'Comunicazioni', 'Attività']) await log.getByLabel(type, { exact: true }).uncheck();
  await log.getByText('Voci: 2 di 7').waitFor();

  // La vista salvata è la prima: si applica alla riapertura.
  await log.getByLabel('Nome della vista').fill('Prestazioni di oggi');
  await log.getByRole('button', { name: 'Salva come nuova vista' }).click();
  await log.getByText('Vista salvata.').waitFor();
  await log.locator('[name="view"]').selectOption('');
  await log.getByText('Voci: 7 di 7').waitFor();
  if (process.env.SHOT) await log.screenshot({ path: process.env.SHOT });
  await page.reload();
  await selectPatient(page, 'Rita');
  await page.locator('#clinical-module').click();
  await log.getByText('Voci: 2 di 7').waitFor();

  // Modifica dal registro; le note di altri moduli compaiono dopo l'aggiornamento.
  await log.getByRole('button', { name: 'Apri Restauro 16' }).click();
  const editor = page.locator('.clinical-procedure-editor');
  await editor.locator('[name="note"]').fill('Nota corretta');
  await editor.getByRole('button', { name: 'Salva modifiche' }).click();
  await log.getByText('Nota corretta').waitFor();

  await log.locator('summary').click();
  page.once('dialog', dialog => dialog.accept());
  await log.getByRole('button', { name: 'Elimina vista' }).click();
  await log.getByText('Vista eliminata.').waitFor();
  await log.getByText('Voci: 7 di 7').waitFor();
  assert.deepEqual(store.chartViews.list(), []);
  assert.deepEqual(errors, []);
});
