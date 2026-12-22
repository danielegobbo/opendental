import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { addDays } from '../modules/agenda/public/studio-zone.mjs';
import { startDemo, today } from './harness.mjs';

// Attività assegnate, elenchi, promemoria e messaggi interni tra due persone collegate insieme.
const password = 'Prova-attivita-2026!';
const shot = async (page, name) => process.env.SHOT_DIR && page.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png' });

async function twoPeople(context, args) {
  const demo = await startDemo(context, async store => {
    const passwordHash = await hashLocalPassword(password);
    store.access.importAccounts([
      { username: 'ada', name: 'Ada Segreteria', roles: ['amministratore', 'reception'], passwordHash },
      { username: 'bea', name: 'Bea Clinica', roles: ['clinico', 'reception'], passwordHash }]);
    return { localAuth: createLocalAuth(store.access.directory, { sessionBackend: store.sessions }) };
  }, args);
  const second = await demo.page.context().browser().newContext({ baseURL: demo.origin, locale: 'it-IT', timezoneId: 'UTC', viewport: { width: 1280, height: 860 } });
  const other = await second.newPage();
  other.on('pageerror', error => demo.errors.push(error.message));
  demo.page.setDefaultTimeout(15_000);
  other.setDefaultTimeout(15_000);
  for (const [page, name] of [[demo.page, 'ada'], [other, 'bea']]) {
    await page.goto('/login');
    await page.getByLabel('Nome utente').fill(name);
    await page.locator('input[type="password"]').fill(password);
    await page.getByRole('button', { name: 'Accedi' }).click();
    await page.waitForURL('/');
    await page.waitForLoadState('networkidle');
  }
  return { ...demo, ada: demo.page, bea: other };
}

test('assigns a task that pops up for the colleague, who replies, attaches a file and closes the reminder', async context => {
  const { ada, bea, errors, store } = await twoPeople(context);
  const { id: patientId } = store.patients.create({ firstName: 'Tea', lastName: 'Compito' });
  await ada.locator('#tasks-open').click();
  const dialog = ada.locator('#agenda-tasks dialog');
  await dialog.locator('[data-list-form] [name="name"]').fill('Segreteria');
  await dialog.getByRole('button', { name: 'Nuovo elenco' }).click();
  await dialog.getByText('Elenco creato.').waitFor();
  await dialog.locator('[data-tree]').getByRole('button', { name: 'Segreteria' }).click();
  await dialog.locator('[data-list-form] [name="name"]').fill('Laboratorio');
  await dialog.getByRole('button', { name: 'Nuovo sottoelenco' }).click();
  await dialog.locator('[data-tree]').getByRole('button', { name: 'Laboratorio' }).waitFor();

  // Nuova attività con assegnazione, priorità, promemoria e paziente.
  await dialog.getByText('Nuova attività', { exact: true }).click();
  const form = dialog.locator('[data-create]');
  await form.locator('[name="title"]').fill('Sollecitare la corona');
  await form.locator('[name="description"]').fill('Chiedere la data di consegna');
  await form.locator('[name="assigneeId"]').selectOption({ label: 'Bea Clinica' });
  await form.locator('[name="priorityId"]').selectOption({ label: 'Alta' });
  await form.locator('[name="listId"]').selectOption({ label: 'Segreteria › Laboratorio' });
  await form.locator('[name="every"]').selectOption('week');
  assert.equal(await form.locator('[name="weekday"]:checked').count(), 1, 'the due weekday is proposed');
  await form.locator('[data-query]').fill('Compito');
  await form.getByRole('button', { name: 'Cerca paziente' }).click();
  await form.locator('[data-matches]').selectOption({ index: 1 });
  await form.locator('[data-chosen]').getByText('Tea Compito').waitFor();
  await shot(ada, 'staff-new-task');
  await form.getByRole('button', { name: 'Aggiungi attività' }).click();
  await dialog.locator('.agenda-tasks__list li').filter({ hasText: 'Assegnata a Bea Clinica' }).waitFor();
  await shot(ada, 'staff-task-list');

  // L'avviso arriva da solo; la persona apre la scheda dall'avviso.
  const alerts = bea.locator('.staff-alerts');
  await alerts.getByText('Promemoria: Sollecitare la corona').waitFor({ timeout: 15_000 });
  assert.match(await bea.locator('#tasks-open').textContent(), /nuove 1/);
  assert.match(await bea.title(), /^\(1\) /);
  await shot(bea, 'staff-alert');
  await alerts.getByRole('button', { name: 'Apri attività: Sollecitare la corona' }).click();
  const detail = bea.locator('#task-detail dialog');
  await detail.locator('[data-note] [name="text"]').fill('Consegna giovedì mattina');
  await detail.getByRole('button', { name: 'Aggiungi e rispondi' }).click();
  await detail.getByText('Risposta inviata a Ada Segreteria.').waitFor();
  await alerts.getByText('Sollecitare').waitFor({ state: 'detached' });
  await detail.locator('input[type="file"]').setInputFiles({ name: 'Bolla.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 prova') });
  await detail.getByRole('link', { name: 'Bolla.pdf' }).waitFor();
  await detail.locator('[data-history] summary').click();
  await detail.locator('[data-history]').getByText('Assegnata a: Bea Clinica → Ada Segreteria').waitFor();
  await shot(bea, 'staff-detail');
  const downloading = bea.waitForEvent('download');
  await detail.getByRole('link', { name: 'Bolla.pdf' }).click();
  assert.equal((await downloading).suggestedFilename(), 'Bolla.pdf');
  // Una modifica non salvata resta mentre arriva una nota.
  await detail.locator('[name="title"]').fill('Sollecitare la corona provvisoria');
  await detail.locator('[data-note] [name="text"]').fill('Seconda nota');
  await detail.getByRole('button', { name: 'Aggiungi nota' }).click();
  await detail.getByText('Nota aggiunta.').waitFor();
  assert.equal(await detail.locator('[name="title"]').inputValue(), 'Sollecitare la corona provvisoria');
  await detail.getByRole('button', { name: 'Salva modifiche' }).click();
  await detail.getByText('Attività aggiornata.').waitFor();
  await detail.getByRole('button', { name: 'Vai al paziente' }).click();
  await bea.locator('#patient-name').getByText('Tea Compito').waitFor();

  // Ada ha la finestra aperta: l'avviso compare sopra. Chiude il promemoria e nasce il successivo.
  const adaAlert = ada.locator('dialog[open] .staff-alerts');
  await adaAlert.getByRole('button', { name: /Apri attività/ }).click({ timeout: 15_000 });
  const adaDetail = ada.locator('#task-detail dialog');
  await adaDetail.getByRole('button', { name: 'Segna come fatta' }).click();
  await adaDetail.getByText('Attività completata. Prossimo promemoria:').waitFor();
  await adaDetail.getByRole('button', { name: 'Chiudi' }).click();
  const [next] = store.tasks.list();
  assert.deepEqual([next.dueDate, next.assignee, next.patientId], [addDays(today(), 7), 'Ada Segreteria', patientId]);

  // Viste, ricerca ed eliminazione.
  const rows = dialog.locator('.agenda-tasks__list li').filter({ hasText: 'Sollecitare' });
  await dialog.locator('[data-filter] [name="view"]').selectOption('week');
  await dialog.locator('[data-filter] [name="status"]').selectOption('all');
  await rows.filter({ hasText: 'Fatta da Ada Segreteria' }).waitFor();
  assert.equal(await rows.count(), 1);
  await dialog.getByRole('button', { name: 'Periodo successivo' }).click();
  await rows.filter({ hasText: 'Creata da Ada Segreteria' }).waitFor();
  await dialog.locator('[data-filter] [name="view"]').selectOption('all');
  await dialog.locator('[data-filter] [name="q"]').fill('giovedì');
  await dialog.getByRole('button', { name: 'Cerca', exact: true }).click();
  await rows.filter({ hasNotText: 'Note: 2' }).waitFor({ state: 'detached' });
  assert.equal(await rows.count(), 1);
  await rows.getByRole('button', { name: /Apri attività/ }).click();
  await adaDetail.getByRole('button', { name: 'Copia' }).click();
  await adaDetail.getByText('stai modificando la copia').waitFor();
  ada.once('dialog', prompt => prompt.accept());
  await adaDetail.getByRole('button', { name: 'Elimina attività' }).click();
  await dialog.getByText('Attività eliminata.').waitFor();
  assert.equal(store.tasks.list({ status: null }).length, 2);
  assert.deepEqual(errors, []);
});

test('sends preset messages to a person and to a workstation, with alert and read confirmation', async context => {
  const { ada, bea, errors, store } = await twoPeople(context);
  await bea.locator('#staff-messages-open').click();
  const beaDialog = bea.locator('#staff-messages dialog');
  await beaDialog.locator('[data-station-setup] summary').click();
  await beaDialog.getByRole('checkbox', { name: 'Studio 1' }).check();
  await beaDialog.getByText('Questo computer: Studio 1').waitFor();
  await beaDialog.getByRole('button', { name: 'Chiudi' }).click();

  await ada.locator('#staff-messages-open').click();
  const dialog = ada.locator('#staff-messages dialog');
  await dialog.locator('[name="to"]').selectOption({ label: 'Studio 1' });
  await dialog.locator('[name="extraId"]').selectOption({ label: 'Urgente' });
  await dialog.getByRole('button', { name: 'Il paziente è arrivato' }).click();
  await dialog.getByText('Messaggio inviato a Studio 1.').waitFor();
  await dialog.locator('[name="to"]').selectOption({ label: 'Bea Clinica' });
  await dialog.locator('[name="text"]').fill('Puoi passare in segreteria?');
  await dialog.getByRole('button', { name: 'Invia messaggio' }).click();
  await dialog.locator('li').filter({ hasText: 'Puoi passare' }).filter({ hasText: 'Non ancora letto' }).waitFor();
  await shot(ada, 'staff-messages');

  const alerts = bea.locator('.staff-alerts');
  await alerts.getByText('Il paziente è arrivato — Urgente').waitFor({ timeout: 15_000 });
  await shot(bea, 'staff-messages-alert');
  await alerts.getByRole('button', { name: 'Segna come letto: Il paziente è arrivato — Urgente' }).click();
  await alerts.getByText('Il paziente è arrivato').waitFor({ state: 'detached' });
  await alerts.getByRole('button', { name: 'Rispondi a Ada Segreteria' }).click();
  await beaDialog.locator('[name="text"]').fill('Arrivo');
  await beaDialog.getByRole('button', { name: 'Invia messaggio' }).click();
  await beaDialog.getByText('Messaggio inviato a Ada Segreteria.').waitFor();

  // Chi ha scritto vede la conferma senza ricaricare, e la risposta come avviso dentro la finestra aperta.
  await dialog.getByLabel('Mostra anche i confermati').check();
  await dialog.locator('li').filter({ hasText: 'Letto da Bea Clinica' }).waitFor({ timeout: 15_000 });
  await dialog.locator('.staff-alerts').getByText('Arrivo').waitFor({ timeout: 15_000 });
  await dialog.getByRole('button', { name: 'Chiudi' }).click();

  // Postazioni e messaggi si configurano nelle Definizioni.
  await ada.locator('#tables-module').click();
  await ada.locator('#definitions summary').click();
  await ada.locator('#definitions-category').selectOption('staff-message');
  await ada.locator('#definitions-name').fill('Radiografia pronta');
  await ada.locator('#definitions-form button[type="submit"]').click();
  await ada.locator('#definitions-list li').filter({ hasText: 'Radiografia pronta' }).waitFor();
  await ada.locator('#staff-messages-open').click();
  await dialog.getByRole('button', { name: 'Radiografia pronta' }).waitFor();
  assert.deepEqual(errors, []);
});
