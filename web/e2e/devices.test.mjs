import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const fakeCamera = { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'], permissions: ['camera'] };

test('takes intraoral photos with the browser camera and saves them in Clinical photos with teeth and date', async context => {
  const { page, api, errors } = await startDemo(context, {}, fakeCamera);
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Fotocamera' } });
  await page.goto('/');
  await selectPatient(page, 'Ada Fotocamera');
  await page.locator('#documents-module').click();
  const section = page.locator('#documents-section');
  await section.locator('#documents-camera summary').click();
  await section.getByRole('button', { name: 'Avvia fotocamera' }).click();
  await section.getByText('Fotocamera attiva.').waitFor();
  const shot = section.getByRole('button', { name: 'Scatta foto' });
  await page.waitForFunction(() => document.querySelector('#documents-camera-video').videoWidth > 0);
  await shot.click();
  await shot.click();
  const entries = section.locator('.documents-queue-entry');
  await assert.doesNotReject(entries.nth(1).waitFor());
  assert.equal(await entries.count(), 2);
  assert.equal(await entries.first().locator('[name="folder"]').inputValue(), 'foto');
  assert.equal(await entries.first().locator('[name="acquiredOn"]').inputValue(), today());
  await entries.first().locator('[name="teeth"]').fill('11 21');
  assert.equal(await section.locator('.documents-camera-thumbnail').count(), 2);
  await section.getByRole('button', { name: 'Spegni fotocamera' }).click();
  assert.equal(await page.evaluate(() => document.querySelector('#documents-camera-video').srcObject), null);
  await section.getByRole('button', { name: 'Acquisisci file' }).click();
  await section.getByText('Allegati acquisiti: 2.').waitFor();

  const { documents } = await api('/api/patients/' + patient.id + '/documents?include=edit');
  assert.deepEqual(documents.map(item => [item.mimeType, item.folder, item.acquiredOn]).sort(),
    [['image/jpeg', 'foto', today()], ['image/jpeg', 'foto', today()]]);
  assert.deepEqual(documents.find(item => item.name.endsWith('-01.jpg')).teeth, ['11', '21']);
  assert.deepEqual(errors, []);
});

test('assigns, discards and restores device images from the queue to be matched', async context => {
  const { page, api, errors, store } = await startDemo(context);
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Scanner' } });
  const receive = (name, key) => store.captures.receive({ source: 'scanner', origin: 'scanner', originKey: key, name, content: png });
  receive('pagina-1.png', 'a');
  receive('pagina-2.png', 'b');
  await page.goto('/');
  await selectPatient(page, 'Ada Scanner');
  await page.locator('#documents-module').click();
  const queue = page.locator('#documents-captures');
  await queue.locator('summary').getByText('(2)').waitFor();
  await queue.locator('summary').click();
  const first = queue.locator('.documents-capture').filter({ hasText: 'pagina-1.png' });
  await queue.getByText('Cartella dello scanner non configurata.').waitFor();
  await first.locator('[name="patientId"]').selectOption(patient.id);
  await first.locator('[name="folder"]').selectOption('referti');
  await first.locator('[name="teeth"]').fill('36');
  await first.getByRole('button', { name: 'Abbina pagina-1.png' }).click();
  await queue.getByText('Immagine abbinata.').waitFor();
  await page.locator('#documents-list').getByText('pagina-1.png').waitFor();

  const second = queue.locator('.documents-capture').filter({ hasText: 'pagina-2.png' });
  await second.getByRole('button', { name: 'Scarta pagina-2.png' }).click();
  await queue.getByText('Indica il motivo dello scarto, massimo 200 caratteri.').waitFor();
  await second.getByRole('textbox', { name: 'Motivo dello scarto di pagina-2.png' }).fill('Scansione illeggibile');
  await second.getByRole('button', { name: 'Scarta pagina-2.png' }).click();
  await queue.getByText('Nessuna immagine in questo stato.').waitFor();
  await queue.locator('#documents-captures-state').selectOption('discarded');
  await queue.getByText('Scansione illeggibile', { exact: false }).waitFor();
  await queue.getByRole('button', { name: 'Rimetti in coda pagina-2.png' }).click();
  await queue.getByText('Immagine rimessa in coda.').waitFor();
  await queue.locator('#documents-captures-state').selectOption('pending');
  await queue.locator('.documents-capture').filter({ hasText: 'pagina-2.png' }).waitFor();

  const { documents: [document] } = await api('/api/patients/' + patient.id + '/documents?include=edit');
  assert.deepEqual([document.name, document.folder, document.teeth], ['pagina-1.png', 'referti', ['36']]);
  const audited = store.audit.latest().find(event => event.operation === 'documents:write' && event.targetId === patient.id);
  assert.deepEqual(audited.changes.stato, ['pending', 'assigned']);
  assert.deepEqual(errors, []);
});
