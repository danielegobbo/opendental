import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { selectPatient, startDemo } from './harness.mjs';

// PNG sintetico 200×100 a quattro quadranti: rosso e verde sopra, blu e bianco sotto.
function quadrants() {
  const chunk = (type, value) => {
    const body = Buffer.concat([Buffer.from(type), value]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(value.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(200);
  header.writeUInt32BE(100, 4);
  header.set([8, 2], 8);
  const [red, green, blue, white] = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]];
  const row = (left, right) => Buffer.from([0, ...Array(100).fill(left).flat(), ...Array(100).fill(right).flat()]);
  const rows = Array.from({ length: 100 }, (_, y) => y < 50 ? row(red, green) : row(blue, white));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

const upload = (api, patient, name, folder = 'radiografie') => api(`/api/patients/${patient.id}/documents`, { method: 'POST', body: {
  name, folder, category: 'image', mimeType: 'image/png', contentBase64: quadrants().toString('base64') } });

// Colori nei quattro quadranti di ciò che si vede davvero dentro la cornice dell'immagine.
async function visibleColors(page, frame) {
  const shot = (await frame.screenshot()).toString('base64');
  return page.evaluate(async data => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), character => character.charCodeAt(0))]));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const pen = canvas.getContext('2d');
    pen.drawImage(bitmap, 0, 0);
    const names = { '255,0,0': 'rosso', '0,255,0': 'verde', '0,0,255': 'blu', '255,255,255': 'bianco' };
    return [[.25, .25], [.75, .25], [.25, .75], [.75, .75]].map(([x, y]) => {
      const color = [...pen.getImageData(bitmap.width * x, bitmap.height * y, 1, 1).data].slice(0, 3).map(value => value > 127 ? 255 : 0).join();
      return names[color] ?? color;
    });
  }, shot);
}

test('turns, flips, crops and zooms an image and shows the saved view everywhere', async context => {
  const { page, api, errors } = await startDemo(context);
  page.setDefaultTimeout(10_000);
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Regolazioni' } });
  await upload(api, patient, 'prima.png');
  await upload(api, patient, 'seconda.png', 'foto');
  await page.goto('/');
  await selectPatient(page, 'Ada Regolazioni');
  await page.locator('#documents-module').click();
  await page.getByRole('button', { name: 'Anteprima di prima.png' }).click();
  const dialog = page.locator('#documents-preview');
  const frame = dialog.locator('.image-viewport-frame');
  const viewport = dialog.locator('.image-viewport');
  const button = name => dialog.getByRole('button', { name, exact: true });
  const save = button('Salva regolazioni');
  await viewport.waitFor();
  await page.waitForFunction(() => !document.querySelector('#documents-annotation-controls').hidden);
  assert.deepEqual(await visibleColors(page, frame), ['rosso', 'verde', 'blu', 'bianco']);
  assert.equal(await save.isDisabled(), true);

  await button('Ruota a destra').click();
  assert.deepEqual(await visibleColors(page, frame), ['blu', 'rosso', 'bianco', 'verde']);
  await button('Ribalta').click();
  assert.deepEqual(await visibleColors(page, frame), ['rosso', 'blu', 'verde', 'bianco']);
  await button('Ruota di 180 gradi').click();
  assert.deepEqual(await visibleColors(page, frame), ['bianco', 'verde', 'blu', 'rosso']);
  await button('Torna all’originale').click();
  assert.equal(await save.isDisabled(), true);

  // Rotella e trascinamento; «Adatta» riporta tutto nel riquadro.
  const box = await viewport.boundingBox();
  const middle = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(...middle);
  await page.mouse.wheel(0, -300);
  await page.waitForFunction(() => Number(document.querySelector('[data-tool="zoom"]').value) > 150);
  const left = () => frame.evaluate(node => node.offsetLeft);
  const before = await left();
  await page.mouse.down();
  await page.mouse.move(middle[0] + 60, middle[1], { steps: 4 });
  await page.mouse.up();
  assert.ok(Math.abs(await left() - before - 60) <= 2);
  await viewport.press('ArrowLeft');
  assert.ok(Math.abs(await left() - before - 100) <= 2);
  assert.equal(await save.isDisabled(), true);
  await button('Adatta alla finestra').click();
  assert.equal(await dialog.locator('[data-zoom-value]').textContent(), '100%');

  // Ritaglio della metà destra: restano verde e bianco.
  await button('Ritaglia').click();
  const shown = await frame.boundingBox();
  await page.mouse.move(shown.x + shown.width / 2, shown.y + 1);
  await page.mouse.down();
  await page.mouse.move(shown.x + shown.width + 20, shown.y + shown.height + 5, { steps: 4 });
  await page.mouse.up();
  assert.deepEqual(await visibleColors(page, frame), ['verde', 'verde', 'bianco', 'bianco']);
  await button('Ruota a destra').click();
  assert.deepEqual(await visibleColors(page, frame), ['bianco', 'verde', 'bianco', 'verde']);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-viewer.png' });
  await save.click();
  await dialog.getByText('Regolazioni salvate.').waitFor();
  assert.equal(await save.isDisabled(), true);

  // Le annotazioni continuano a salvarsi dopo le regolazioni, sul punto giusto dell'originale.
  await dialog.locator('#documents-annotation-kind').selectOption('point');
  const cropped = await frame.boundingBox();
  await page.mouse.click(cropped.x + cropped.width * .75, cropped.y + cropped.height * .25);
  await button('Salva annotazioni').click();
  await dialog.getByText('Annotazioni salvate.').waitFor();
  const { documents } = await api(`/api/patients/${patient.id}/documents?include=edit`);
  const first = documents.find(item => item.name === 'prima.png');
  assert.equal(first.version, 3);
  assert.deepEqual([first.view.rotation, first.view.flipped], [90, false]);
  const { annotations: [point] } = await api(`/api/patients/${patient.id}/documents/${first.id}?include=annotations`);
  assert.ok(Math.abs(point.x - .625) < .02 && Math.abs(point.y - .25) < .02, JSON.stringify(point));

  // Dimensione e rotazione: la rotazione libera chiede prima di togliere il ritaglio.
  await dialog.getByText('Dimensione e rotazione').click();
  assert.equal(await dialog.locator('#documents-size-original').textContent(), 'Immagine originale: 200 × 100 pixel');
  await dialog.getByLabel('Gradi di rotazione').fill('10');
  await button('Applica').click();
  await dialog.getByText('Togli il ritaglio prima di cambiare rotazione').waitFor();
  page.once('dialog', prompt => prompt.dismiss());
  await button('Togli ritaglio').click();
  await dialog.getByLabel('Gradi di rotazione').fill('10');
  await button('Applica').click();
  assert.equal(await dialog.getByLabel('Larghezza (pixel)').inputValue(), '214');
  await button('Chiudi anteprima').click();
  assert.equal(await dialog.isVisible(), true);
  page.once('dialog', prompt => prompt.accept());
  await button('Chiudi anteprima').click();
  await dialog.waitFor({ state: 'hidden' });

  // Confronto: ogni immagine con la propria vista salvata.
  for (const name of ['prima.png', 'seconda.png']) {
    await page.locator('#documents-list > li', { hasText: name }).getByLabel('Confronta').check();
  }
  await page.locator('#documents-compare').click();
  const frames = dialog.locator('.image-viewport-frame');
  await page.waitForFunction(() => [...document.querySelectorAll('.documents-compare-grid img')].every(image => image.naturalWidth && image.closest('.image-viewport-frame').offsetWidth));
  assert.deepEqual(await visibleColors(page, frames.nth(0)), ['bianco', 'verde', 'bianco', 'verde']);
  assert.deepEqual(await visibleColors(page, frames.nth(1)), ['rosso', 'verde', 'blu', 'bianco']);
  assert.equal(await save.isVisible(), false);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-compare.png' });
  await button('Chiudi anteprima').click();

  // Montaggio e Cartella clinica.
  await page.locator('#documents-mounts > summary').click();
  await page.locator('#documents-mount-title').fill('Controllo');
  await page.locator('#documents-mount-layout').selectOption('periapical-4');
  await page.getByRole('button', { name: 'Crea montaggio' }).click();
  await page.getByRole('button', { name: 'Apri montaggio Controllo' }).click();
  await page.locator('.documents-mount-cell select').first().selectOption({ label: 'prima.png' });
  const slot = page.locator('.documents-mount-picture').first().locator('canvas[data-ready]');
  await slot.waitFor();
  assert.deepEqual(await slot.evaluate(canvas => [canvas.width, canvas.height]), [100, 100]);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-mount.png' });
  await page.locator('#clinical-module').click();
  // Le miniature si scaricano solo quando entrano nella parte visibile.
  await page.locator('.clinical-images canvas').scrollIntoViewIfNeeded();
  await page.locator('.clinical-images canvas[data-ready]').waitFor();
  await page.getByRole('button', { name: 'Ingrandisci prima.png' }).click();
  await page.locator('.clinical-image-large canvas[data-ready]').waitFor();
  assert.deepEqual(errors, []);
});

test('sets the default windowing of new radiographs in Tables and starts them from there', async context => {
  const password = randomBytes(18).toString('base64url');
  const localAuth = createLocalAuth([{ username: 'e2e-immagini', name: 'Immagini E2E', roles: ['amministratore', 'reception', 'clinico'],
    passwordHash: await hashLocalPassword(password) }], { requireMfa: false });
  const { page, api, errors } = await startDemo(context, { localAuth });
  page.setDefaultTimeout(10_000);
  await page.goto('/');
  await page.waitForURL('**/login');
  await page.getByLabel('Nome utente').fill('e2e-immagini');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL(url => url.pathname === '/');
  await page.locator('#tables-module').click();
  const settings = page.locator('#studio-image-settings');
  await settings.locator('summary').click();
  await page.waitForFunction(() => !document.querySelector('#studio-image-settings fieldset').disabled);
  await settings.getByLabel('Luminosità (%)').fill('110');
  await settings.getByLabel('Contrasto (%)').fill('140');
  await settings.getByRole('button', { name: 'Salva' }).click();
  await settings.getByText('Impostazioni salvate.').waitFor();
  const { events: [event] } = await api('/api/audit?operation=tables:write');
  assert.deepEqual(event.changes, { brightness: [100, 110], contrast: [100, 140] });

  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Finestra' } });
  await upload(api, patient, 'nuova.png');
  await selectPatient(page, 'Ada Finestra');
  await page.locator('#documents-module').click();
  await page.getByRole('button', { name: 'Anteprima di nuova.png' }).click();
  await page.locator('.image-viewport img:visible').waitFor();
  assert.equal(await page.locator('[data-tool="contrast"]').inputValue(), '140');
  assert.equal(await page.locator('.image-viewport img').evaluate(image => image.style.filter), 'brightness(110%) contrast(140%)');
  assert.deepEqual(errors, []);
});
