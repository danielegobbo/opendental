import assert from 'node:assert/strict';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { selectPatient, startDemo, today } from './harness.mjs';

function demoDicom(syntax = '1.2.840.10008.1.2.1') {
  const word = value => { const bytes = Buffer.alloc(2); bytes.writeUInt16LE(value); return bytes; };
  function element(group, item, vr, value) {
    let bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    if (bytes.length % 2) bytes = Buffer.concat([bytes, Buffer.from(vr === 'UI' ? '\0' : ' ')]);
    const header = Buffer.alloc(vr === 'OB' ? 12 : 8);
    header.writeUInt16LE(group);
    header.writeUInt16LE(item, 2);
    header.write(vr, 4);
    if (vr === 'OB') header.writeUInt32LE(bytes.length, 8);
    else header.writeUInt16LE(bytes.length, 6);
    return Buffer.concat([header, bytes]);
  }
  const image = (item, value) => element(0x28, item, 'US', word(value));
  return Buffer.concat([
    Buffer.alloc(128), Buffer.from('DICM'), element(2, 0x10, 'UI', syntax),
    image(2, 1), element(0x28, 4, 'CS', 'MONOCHROME1'), image(0x10, 2), image(0x11, 2),
    image(0x100, 8), image(0x101, 8), image(0x102, 7), image(0x103, 0),
    element(0x7fe0, 0x10, 'OB', Buffer.from([0, 85, 170, 255])),
  ]);
}

test('acquires a DICOM, displays its preview and downloads the unchanged original', async context => {
  const { page, api, errors } = await startDemo(context);
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Imaging' } });
  const original = demoDicom();
  await page.goto('/');
  await selectPatient(page, 'Ada Imaging');
  await page.locator('#documents-module').click();
  await page.locator('#documents-file').setInputFiles({ name: 'radiografia.dcm', mimeType: 'application/octet-stream', buffer: original });
  await page.locator('#documents-section').getByRole('button', { name: 'Acquisisci file' }).click();
  await page.getByRole('button', { name: 'Anteprima di radiografia.dcm' }).click();
  await page.locator('.documents-image-stage img:visible').waitFor();

  const path = '/api/patients/' + patient.id + '/documents';
  const { documents: [document] } = await api(path);
  assert.equal(document.mimeType, 'application/dicom');
  const asset = await page.request.get(path + '/' + document.id);
  assert.match(asset.headers()['content-disposition'], /^attachment;.*\.dcm/);
  assert.deepEqual(await asset.body(), original);
  const image = await page.request.get(path + '/' + document.id + '?preview=1');
  assert.equal(image.headers()['content-type'], 'image/png');
  const png = await image.body();
  assert.deepEqual(inflateSync(png.subarray(41, 41 + png.readUInt32BE(33))), Buffer.from([0, 255, 170, 0, 85, 0]));
  const rejected = await page.request.post(path, { headers: { Origin: new URL(page.url()).origin }, data: {
    name: 'unsupported.dcm', mimeType: 'application/dicom', category: 'image',
    contentBase64: demoDicom('1.2.840.10008.1.2.4.50').toString('base64'),
  } });
  assert.equal(rejected.status(), 400);
  assert.deepEqual(errors, []);
});

test('configures a custom report and exports the same columns and values as CSV', async context => {
  const { page, api, errors } = await startDemo(context);
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Report' } });
  await api('/api/patients/' + patient.id + '/account', {
    method: 'POST', body: { kind: 'debit', date: today(), amountCents: 5200, label: 'Visita sintetica' },
  });
  await page.goto('/');
  await page.locator('#reports-module').click();
  await page.locator('#reports-type').selectOption('custom');
  await page.locator('#reports-group').selectOption('month');
  await page.locator('[name="metric"][value="scheduled"]').uncheck();
  await page.locator('[name="metric"][value="receivedCents"]').uncheck();
  await page.locator('[name="metric"][value="outstandingCents"]').check();
  await page.getByRole('button', { name: 'Aggiorna report' }).click();
  const heading = page.locator('#reports-analytic-columns');
  await heading.getByText('Residuo').waitFor();
  assert.deepEqual(await heading.locator('th').allTextContents(), ['Mese', 'Addebitato', 'Residuo']);
  const csv = await page.request.get(await page.locator('#reports-download').getAttribute('href'));
  assert.match(await csv.text(), /Mese;Addebitato \(EUR\);Residuo \(EUR\)/);
  assert.match(await csv.text(), /;52,00;52,00/);
  assert.deepEqual(errors, []);
});
