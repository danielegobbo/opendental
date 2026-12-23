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
    await page.locator('#documents-list li', { hasText: name }).getByLabel('Confronta').check();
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
  await page.locator('[data-slot="0"]').click();
  await page.getByLabel('Immagine della casella').selectOption({ label: 'prima.png' });
  const slot = page.locator('canvas.documents-mount-picture[data-ready]');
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

test('draws, measures and edits over a turned image and over a mount', async context => {
  const { page, api, errors } = await startDemo(context);
  page.setDefaultTimeout(10_000);
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Disegni' } });
  await upload(api, patient, 'lastra.png');
  const { documents: [{ id }] } = await api(`/api/patients/${patient.id}/documents?include=edit`);
  const view = { rotation: 90, flipped: true, crop: null, brightness: 100, contrast: 100, invert: false };
  await api(`/api/patients/${patient.id}/documents/${id}?include=view`, { method: 'PATCH', body: { version: 1, view } });
  await page.goto('/');
  await selectPatient(page, 'Ada Disegni');
  await page.locator('#documents-module').click();
  await page.getByRole('button', { name: 'Anteprima di lastra.png' }).click();
  const dialog = page.locator('#documents-preview');
  const button = name => dialog.getByRole('button', { name, exact: true });
  const tool = dialog.locator('#documents-annotation-kind');
  const frame = dialog.locator('.image-viewport-frame');
  await page.waitForFunction(() => !document.querySelector('#documents-annotation-controls').hidden);
  let box;
  // La finestra scorre quando si usa l'elenco: la posizione si rilegge a ogni gesto.
  const locate = async () => {
    await frame.evaluate(node => node.scrollIntoView({ block: 'center' }));
    box = await frame.boundingBox();
  };
  // L'immagine 200×100 ribaltata e poi ruotata di 90° si vede 100×200: il punto (x, y) appare in (1 − y, 1 − x).
  const seen = (x, y) => [box.x + box.width * (1 - y), box.y + box.height * (1 - x)];
  const click = async (x, y) => {
    await locate();
    await page.mouse.click(...seen(x, y));
  };
  const trace = async (...points) => {
    await locate();
    await page.mouse.move(...seen(...points[0]));
    await page.mouse.down();
    for (const point of points.slice(1)) await page.mouse.move(...seen(...point), { steps: 4 });
    await page.mouse.up();
  };
  const saved = async (path = `documents/${id}`) => api(`/api/patients/${patient.id}/${path}?include=annotations`);
  const near = (point, x, y) => assert.ok(Math.abs(point.x - x) < .02 && Math.abs(point.y - y) < .02, JSON.stringify(point) + ` ≠ ${x},${y}`);

  // Linea con due clic, prolungata dall'ultimo punto.
  await tool.selectOption('line');
  await click(.1, .2);
  await click(.6, .2);
  await click(.6, .2);
  await click(.6, .7);
  const items = dialog.locator('#documents-annotation-list > li');
  await items.getByText(/^Linea · 1(49|50|51) pixel$/).waitFor();

  // Scala dalla lunghezza nota: 150 pixel valgono 12 mm.
  await items.first().getByRole('button').first().click();
  await dialog.locator('#documents-scale > summary').click();
  await dialog.getByLabel('Lunghezza vera della linea scelta').fill('12');
  await button('Applica scala').click();
  await items.getByText('Linea · 12,0 mm').waitFor();
  await button('Scrivi la misura').click();
  assert.equal(await dialog.locator('#documents-annotation-text').inputValue(), '12,0 mm');
  await dialog.locator('#documents-annotation-text').fill('Canale 12,0 mm');
  await dialog.locator('#documents-annotation-color').fill('#ff8800');
  await dialog.locator('#documents-annotation-filled').check();

  // Modifica dei punti: si trascina un punto, un clic sul tratto ne aggiunge uno, Maiusc+clic lo toglie.
  await items.first().getByRole('button').first().click();
  const handles = dialog.locator('[data-point]');
  assert.equal(await handles.count(), 3);
  await trace([.1, .2], [.2, .3]);
  await click(.6, .5);
  assert.equal(await handles.count(), 4);
  await page.keyboard.down('Shift');
  await click(.6, .5);
  await page.keyboard.up('Shift');
  assert.equal(await handles.count(), 3);
  // Da tastiera la freccia segue lo schermo: a destra sul lato corto dell'immagine ruotata.
  await handles.last().focus();
  await page.keyboard.press('ArrowRight');
  await page.waitForFunction(() => document.activeElement?.dataset.point === '2');

  // Il colore cambia anche la linea scelta, poi vale per i disegni nuovi.
  await dialog.locator('#documents-annotation-color').fill('#00aaff');
  await tool.selectOption('pen');
  await trace([.1, .8], [.2, .9], [.3, .8]);
  await tool.selectOption('polygon');
  await trace([.75, .1], [.9, .1], [.9, .4], [.75, .4]);
  await tool.selectOption('point');
  await click(.8, .9);
  assert.equal(await items.count(), 5);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-draw.png' });

  // Spostamento di tutto il poligono, gomma sul punto e disegni nascosti.
  await tool.selectOption('select');
  await trace([.82, .25], [.82, .35]);
  await tool.selectOption('erase');
  await click(.8, .9);
  assert.equal(await items.count(), 4);
  await dialog.getByLabel('Mostra disegni').uncheck();
  assert.equal(await dialog.locator('[data-entry]').count(), 0);
  await dialog.getByLabel('Mostra disegni').check();
  assert.equal(await dialog.locator('[data-entry]').count(), 4);
  await button('Salva annotazioni').click();
  await dialog.getByText('Annotazioni salvate.').waitFor();
  const { annotations: [line, text, pen, polygon], scale } = await saved();
  assert.ok(Math.abs(scale.value - 12.5) < .15, JSON.stringify(scale));
  assert.deepEqual([scale.units, scale.decimals], ['mm', 1]);
  near(line.points[0], .2, .3);
  near(line.points[1], .6, .2);
  near(line.points[2], .6, .68);
  assert.deepEqual([line.points.length, line.color, text.text, text.color, text.background], [3, '#00aaff', 'Canale 12,0 mm', '#ff8800', '#000000']);
  assert.deepEqual([pen.kind, pen.color, polygon.kind, polygon.color], ['pen', '#00aaff', 'polygon', '#00aaff']);
  near(polygon.points[0], .75, .2);

  // Riaprendo l'immagine il testo resta dritto anche se l'immagine è ruotata e ribaltata.
  await button('Chiudi anteprima').click();
  await page.getByRole('button', { name: 'Anteprima di lastra.png' }).click();
  const words = dialog.locator('[data-entry] text', { hasText: 'Canale' });
  await words.waitFor();
  const shown = await words.boundingBox();
  assert.ok(shown.width > shown.height * 2, JSON.stringify(shown));
  assert.ok(await words.evaluate(node => { const matrix = node.getScreenCTM(); return matrix.a > 0 && Math.abs(matrix.b) < 1e-6 && matrix.d > 0; }));
  await button('Chiudi anteprima').click();

  // Disegno e misura sopra un montaggio, con la scala predefinita dello studio.
  const { mounts: [mount] } = await api(`/api/patients/${patient.id}/documents/mounts`, { method: 'POST', body: { title: 'Serie', layout: 'periapical-4' } });
  await page.locator('#documents-mounts > summary').click();
  await page.getByRole('button', { name: 'Apri montaggio Serie' }).click();
  await page.locator('[data-slot="0"]').click();
  await page.getByLabel('Immagine della casella').selectOption({ label: 'lastra.png' });
  await page.getByRole('button', { name: 'Ingrandisci, disegna e misura' }).click();
  await dialog.locator('.documents-image-stage canvas').waitFor();
  await page.waitForFunction(() => !document.querySelector('#documents-annotation-controls').hidden);
  assert.deepEqual(await dialog.locator('.documents-image-stage canvas').evaluate(canvas => [canvas.width, canvas.height]), [1992, 1512]);
  assert.equal(await button('Ruota a destra').isVisible(), false);
  assert.equal(await dialog.getByLabel('Negativo').isVisible(), false);
  assert.equal(await button('Salva regolazioni').isVisible(), false);
  await locate();
  await tool.selectOption('line');
  await page.mouse.click(box.x + box.width * .1, box.y + box.height * .1);
  await page.mouse.click(box.x + box.width * .9, box.y + box.height * .9);
  await tool.selectOption('text');
  await dialog.locator('#documents-annotation-text').fill('Serie completa');
  await locate();
  await page.mouse.click(box.x + box.width * .55, box.y + box.height * .2);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-mountdraw.png' });
  await button('Salva annotazioni').click();
  await dialog.getByText('Annotazioni salvate.').waitFor();
  await button('Chiudi anteprima').click();
  assert.deepEqual((await saved('documents/mounts/' + mount.id)).annotations.map(entry => entry.kind), ['line', 'text']);
  // Le caselle scelte prima di disegnare si salvano ancora.
  await page.getByRole('button', { name: 'Salva montaggio' }).click();
  await page.getByText('Montaggio salvato.').waitFor();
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
  await settings.getByLabel('Scala delle misure: pixel per unità').fill('20');
  await settings.getByRole('button', { name: 'Salva' }).click();
  await settings.getByText('Impostazioni salvate.').waitFor();
  const { events: [event] } = await api('/api/audit?operation=tables:write');
  assert.deepEqual(event.changes, { brightness: [100, 110], contrast: [100, 140], scale: ['null', '{"value":20,"units":"mm","decimals":1}'] });

  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Finestra' } });
  await upload(api, patient, 'nuova.png');
  await selectPatient(page, 'Ada Finestra');
  await page.locator('#documents-module').click();
  await page.getByRole('button', { name: 'Anteprima di nuova.png' }).click();
  await page.locator('.image-viewport img:visible').waitFor();
  assert.equal(await page.locator('[data-tool="contrast"]').inputValue(), '140');
  assert.equal(await page.locator('.image-viewport img').evaluate(image => image.style.filter), 'brightness(110%) contrast(140%)');

  // La scala dello studio vale per le immagini senza una propria; l'audit riporta ogni disegno.
  await page.waitForFunction(() => !document.querySelector('#documents-annotation-controls').hidden);
  await page.getByText('Scala delle misure: 20 pixel per mm (predefinita dello studio)').waitFor();
  await page.locator('#documents-annotation-kind').selectOption('point');
  const overlay = page.locator('.documents-image-overlay');
  await overlay.focus();
  await page.keyboard.press('Enter');
  await page.locator('#documents-annotations-save').click();
  await page.getByText('Annotazioni salvate.').waitFor();
  const { events: [drawn] } = await api('/api/audit?operation=documents:write');
  assert.deepEqual(drawn.changes['disegno 1'], [null, '{"kind":"point","x":0.5,"y":0.5,"color":"#fff3a0"}']);
  assert.deepEqual(errors, []);
});
