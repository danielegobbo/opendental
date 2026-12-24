import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAgendaStore } from '../modules/agenda/store.mjs';
import { createBackupService } from '../modules/maintenance/copies.mjs';
import { selectPatient, startDemo } from './harness.mjs';

// Posta e copie di sicurezza con un gateway simulato e un archivio temporaneo. Dati sintetici.
const shot = async (locator, name) => process.env.SHOT_DIR && locator.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png' });
const pdf = Buffer.from('%PDF-1.4 prova');

const localAuth = { session: () => ({ sub: 'synthetic', name: 'Verifica', roles: ['amministratore', 'clinico', 'reception', 'contabilita'] }) };

test('reads, answers, forwards and files the mail of the studio', async context => {
  const sent = [];
  const gateway = { send: async message => { sent.push(message); } };
  const { page, api, errors, store } = await startDemo(context, { localAuth, gateways: { email: gateway } });
  page.setDefaultTimeout(15_000);
  page.on('dialog', dialog => dialog.accept());
  store.studio.profile.save({ ...store.studio.profile.get(), name: 'Studio Prova', email: 'studio@example.test' });
  const { patient } = await api('/api/patients?include=registration', { method: 'POST', body: { firstName: 'Ada', lastName: 'Prova', birthDate: '1980-01-02', phone: '', email: 'ada@example.test' } });
  const files = [{ name: 'foglio.pdf', mimeType: 'application/pdf', content: pdf }];
  store.messages.receive({ providerId: 'p1', channel: 'email', from: 'lab@example.test', subject: 'Corona pronta', text: 'Si può ritirare.', recipients: 'studio@example.test, collega@example.test', files });
  store.messages.receive({ providerId: 'p2', channel: 'email', from: 'ada@example.test', subject: 'Orario', text: 'A che ora?' });

  await page.goto('/');
  await page.locator('#tables-module').click();
  const settings = page.locator('#mail-settings');
  await settings.locator('summary').click();
  const form = settings.locator('dialog');
  const save = async () => { await form.getByRole('button', { name: 'Salva' }).click(); await form.waitFor({ state: 'detached' }); };
  await settings.getByRole('button', { name: 'Nuovo indirizzo' }).click();
  await form.getByLabel('Indirizzo e-mail').fill('amministrazione@example.test');
  await save();
  await settings.getByRole('button', { name: 'Nuova firma' }).click();
  await form.getByLabel('Nome', { exact: true }).fill('Firma generale');
  await form.getByLabel('Testo della firma').fill('Cordiali saluti\nStudio Prova');
  await save();
  await settings.getByRole('button', { name: 'Nuovo modello' }).click();
  await form.getByLabel('Nome', { exact: true }).fill('Istruzioni');
  await form.getByLabel('Oggetto').fill('Istruzioni da {studio}');
  await form.getByLabel('Testo del modello').fill('Gentile {nome} {cognome}, ecco le istruzioni.');
  await save();
  await settings.getByRole('cell', { name: 'Istruzioni', exact: true }).waitFor();
  await shot(settings, 'gef-tabelle-posta');

  await page.locator('#messages-module').click();
  const area = page.locator('#messages-section');
  const reader = area.locator('[data-reader]');
  const status = area.locator('[data-status]');
  const dialog = area.locator('dialog');
  await area.getByRole('button', { name: 'In arrivo (2 da leggere)' }).waitFor();
  await area.getByRole('button', { name: 'Apri il messaggio: Corona pronta' }).click();
  await reader.getByText('Si può ritirare.').waitFor();
  await area.getByRole('button', { name: 'In arrivo (1 da leggere)' }).waitFor();
  await reader.getByRole('button', { name: 'Segna da leggere' }).click();
  await area.getByRole('button', { name: 'In arrivo (2 da leggere)' }).waitFor();
  await shot(area, 'gef-posta');

  // Risposta a tutti: l'indirizzo dello studio resta fuori e la firma precede il testo citato.
  await reader.getByRole('button', { name: 'Rispondi a tutti' }).click();
  assert.deepEqual([await dialog.getByLabel('A', { exact: true }).inputValue(), await dialog.getByLabel('Cc', { exact: true }).inputValue(), await dialog.getByLabel('Oggetto').inputValue()],
    ['lab@example.test', 'collega@example.test', 'R: Corona pronta']);
  assert.match(await dialog.getByLabel('Messaggio').inputValue(), /^\n\nCordiali saluti\nStudio Prova\n\n.*lab@example\.test ha scritto:\n> Si può ritirare\.$/);
  await dialog.getByLabel('Messaggio').pressSequentially('Passiamo domani.');
  await dialog.getByLabel('Allega file dal computer').setInputFiles({ name: 'nota.txt', mimeType: 'text/plain', buffer: Buffer.from('ciao') });
  await dialog.getByText('nota.txt', { exact: false }).waitFor();
  await shot(dialog, 'gef-composizione');
  await dialog.getByRole('button', { name: 'Invia messaggio' }).click();
  await status.getByText('Messaggio in coda', { exact: false }).waitFor();
  await store.mailbox.dispatch(gateway);
  assert.deepEqual([sent[0].to, sent[0].cc, sent[0].attachments[0].name], ['lab@example.test', ['collega@example.test'], 'nota.txt']);
  assert.match(sent[0].text, /^Passiamo domani\.\n\nCordiali saluti/);

  // Inoltro con l'allegato dell'originale.
  await reader.getByRole('button', { name: 'Inoltra' }).click();
  await dialog.getByLabel('A', { exact: true }).fill('collega@example.test');
  await dialog.getByText('foglio.pdf', { exact: false }).waitFor();
  await dialog.getByRole('button', { name: 'Invia messaggio' }).click();
  await dialog.waitFor({ state: 'detached' });
  await store.mailbox.dispatch(gateway);
  assert.equal(sent[1].attachments[0].name, 'foglio.pdf');

  // Abbinamento al paziente selezionato, allegato nei documenti, nuovo messaggio da modello.
  await selectPatient(page, 'Prova');
  await page.locator('#messages-module').click();
  await reader.getByRole('button', { name: 'Chiudi messaggio' }).click();
  await area.getByLabel('Seleziona il messaggio di lab@example.test', { exact: false }).check();
  await area.locator('[data-action="assign"]').click();
  await status.getByText('Messaggi abbinati: 1.').waitFor();
  await area.getByRole('button', { name: 'Apri il messaggio: Corona pronta' }).click();
  await reader.getByRole('button', { name: 'Salva nei documenti: foglio.pdf' }).click();
  await reader.getByText('nei documenti del paziente').waitFor();
  assert.equal(store.documents.list(patient.id)[0].name, 'foglio.pdf');
  await page.locator('#context-panel').getByRole('button', { name: 'Nuovo messaggio' }).click();
  await dialog.getByLabel('Modello').selectOption({ label: 'Istruzioni' });
  assert.equal(await dialog.getByLabel('A', { exact: true }).inputValue(), 'ada@example.test');
  assert.equal(await dialog.getByLabel('Oggetto').inputValue(), 'Istruzioni da Studio Prova');
  await dialog.getByText('Allega dai documenti del paziente').click();
  await dialog.getByLabel('foglio.pdf').check();
  await dialog.getByRole('button', { name: 'Invia messaggio' }).click();
  await dialog.waitFor({ state: 'detached' });
  await store.mailbox.dispatch(gateway);
  assert.match(sent[2].text, /^Gentile Ada Prova, ecco le istruzioni\.\n\nCordiali saluti/);
  assert.equal(sent[2].attachments.length, 1);

  await area.getByRole('button', { name: 'Inviati', exact: true }).click();
  await area.getByRole('button', { name: 'Apri il messaggio: Istruzioni da Studio Prova' }).click();
  await reader.getByText('Inviato', { exact: true }).waitFor();
  await shot(area, 'gef-inviati');
  await area.getByRole('button', { name: /^In arrivo/ }).click();
  await area.getByLabel('Cerca nel testo').fill('che ora');
  await area.getByRole('button', { name: 'Cerca messaggi' }).click();
  await area.getByRole('button', { name: 'Apri il messaggio: Corona pronta' }).waitFor({ state: 'detached' });
  await area.getByLabel('Seleziona il messaggio di ada@example.test', { exact: false }).check();
  await area.locator('[data-action="hide"]').click();
  await area.getByText('Nessun messaggio con questi filtri.').waitFor();

  await page.setViewportSize({ width: 390, height: 800 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await shot(area, 'gef-posta-stretta');
  assert.deepEqual(errors, []);
});

test('creates a backup from the page, warns when it is missing and schedules a restore', async context => {
  const folder = await mkdtemp(join(tmpdir(), 'opendental-e2e-'));
  const database = join(folder, 'agenda.sqlite');
  createAgendaStore(database).close();
  context.after(() => rm(folder, { recursive: true, force: true }));
  const { page, errors } = await startDemo(context, store => ({ localAuth, backups: createBackupService({ database, runs: store.backupRuns }) }));
  page.setDefaultTimeout(20_000);
  page.on('dialog', dialog => dialog.accept());
  await page.goto('/');
  await page.locator('.staff-alerts').getByRole('button', { name: 'Apri le copie' }).click();
  const area = page.locator('#backups');
  await area.getByText('Non c’è ancora nessuna copia.').waitFor();
  await area.getByRole('button', { name: 'Crea una copia adesso' }).click();
  await area.getByText('Copia creata e verificata', { exact: false }).waitFor();
  await area.getByRole('button', { name: /^Controlla la copia/ }).click();
  await area.getByText('Copia integra: 0 pazienti e 0 appuntamenti.').waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), area.getByRole('link', { name: /^Scarica la copia/ }).click()]);
  assert.match(download.suggestedFilename(), /^agenda-\d{8}-\d{6}\.sqlite$/);
  await area.getByRole('button', { name: /^Ripristina la copia/ }).click();
  await area.getByText('Al prossimo riavvio il server ripristina', { exact: false }).waitFor();
  await shot(area, 'gef-copie');
  await area.getByRole('button', { name: 'Annulla il ripristino' }).click();
  await area.getByText('Ripristino annullato.').waitFor();
  assert.deepEqual(errors, []);
});
