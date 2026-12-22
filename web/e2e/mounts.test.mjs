import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { selectPatient, startDemo } from './harness.mjs';

// PNG sintetico di un pixel: basta per occupare una casella.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const file = name => ({ name, mimeType: 'image/png', buffer: png });

test('fills, arranges, describes, exports, prints and deletes a mount', async context => {
  const { page, api, errors, store } = await startDemo(context);
  store.availability.addProvider('Dott.ssa Demo');
  // Partenza e arrivo dei trascinamenti restano visibili insieme: uno scorrimento a pulsante premuto li annullerebbe.
  await page.setViewportSize({ width: 1280, height: 1500 });
  page.setDefaultTimeout(10_000);
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Montaggi', birthDate: '1990-02-03' } });
  const base = `/api/patients/${patient.id}/documents`;
  const mount = async () => (await api(base + '/mounts')).mounts[0];
  const names = async () => {
    const { documents } = await api(base + '?include=edit&archived=1');
    const saved = await mount();
    const name = id => id && documents.find(item => item.id === id).name;
    return [saved.slots.map(name), saved.unmounted.map(name)];
  };
  await page.goto('/');
  await selectPatient(page, 'Ada Montaggi');
  await page.locator('#documents-module').click();
  const section = page.locator('#documents-mounts');
  const button = name => section.getByRole('button', { name, exact: true });
  const cell = index => section.locator(`[data-slot="${index}"]`);
  const save = async () => {
    await button('Salva montaggio').click();
    await section.getByText('Montaggio salvato.').waitFor();
  };
  await section.locator('summary').first().click();
  await section.getByLabel('Titolo').fill('Controllo');
  await section.getByLabel('Schema').selectOption('bitewing-4');
  await button('Crea montaggio').click();
  await section.getByText('Montaggio creato.').waitFor();

  // Più file in sequenza dalle caselle libere, a partire da quella scelta; i denti passano alle immagini.
  await cell(1).click();
  await section.getByLabel('Acquisisci nelle caselle').setInputFiles([file('a.png'), file('b.png')]);
  await section.getByText('Immagini acquisite nelle caselle.').waitFor();
  assert.deepEqual(await names(), [[null, 'a.png', 'b.png', null], []]);
  await page.locator('#documents-list > li', { hasText: 'a.png' }).getByText('Denti FDI 14, 15, 44, 45').waitFor();
  // Un file trascinato dal computer sulla prima casella.
  const transfer = await page.evaluateHandle(data => {
    const list = new DataTransfer();
    list.items.add(new File([Uint8Array.from(atob(data), character => character.charCodeAt(0))], 'c.png', { type: 'image/png' }));
    return list;
  }, png.toString('base64'));
  await cell(0).dispatchEvent('drop', { dataTransfer: transfer });
  await page.waitForFunction(() => document.querySelectorAll('.mount-board .documents-mount-picture').length === 3);
  await section.getByText('Immagini acquisite nelle caselle.').waitFor();

  // Trascinamento tra caselle e verso le immagini non montate, poi rimessa.
  const align = () => section.locator('.mount-loose').evaluate(node => node.scrollIntoView({ block: 'end' }));
  await align();
  await cell(0).dragTo(cell(3));
  await cell(3).locator('.documents-mount-picture').waitFor();
  await align();
  await cell(1).dragTo(section.locator('.mount-loose'));
  await section.getByRole('button', { name: 'Rimetti a.png in una casella' }).waitFor();
  await save();
  assert.deepEqual(await names(), [[null, null, 'b.png', 'c.png'], ['a.png']]);
  await cell(0).click();
  await section.getByRole('button', { name: 'Rimetti a.png in una casella' }).click();

  // Grandezza e posizione dentro la casella.
  await section.getByLabel('Grandezza nella casella').fill('200');
  await section.getByLabel('Trascina per regolare la posizione').check();
  await cell(0).scrollIntoViewIfNeeded();
  const box = await cell(0).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .75, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await save();
  const { placements: [placement] } = await mount();
  assert.equal(placement.zoom, 2);
  assert.ok(Math.abs(placement.x - .25) < .02 && Math.abs(placement.y) < .02, JSON.stringify(placement));

  // Regolazione della singola immagine senza uscire dal montaggio.
  await cell(0).click();
  await button('Regola immagine').click();
  const viewer = page.locator('#documents-preview');
  await page.waitForFunction(() => !document.querySelector('#documents-annotation-controls').hidden);
  await viewer.getByRole('button', { name: 'Ruota a destra' }).click();
  await viewer.getByRole('button', { name: 'Salva regolazioni' }).click();
  await viewer.getByText('Regolazioni salvate.').waitFor();
  await viewer.getByRole('button', { name: 'Chiudi anteprima' }).click();
  await cell(0).locator('canvas[data-ready]').waitFor();

  await button('Informazioni').click();
  const info = page.locator('#documents-mount-info');
  await info.getByLabel('Titolo').fill('Controllo annuale');
  await info.getByLabel('Data').fill('2026-01-15');
  await info.getByLabel('Operatore').selectOption('Dott.ssa Demo');
  await info.getByLabel('Nota').fill('Nota sintetica');
  await info.getByRole('button', { name: 'Salva informazioni' }).click();
  await section.getByText('Informazioni salvate.').waitFor();
  assert.deepEqual([(await mount()).date, (await mount()).note], ['2026-01-15', 'Nota sintetica']);

  // Disposizione: testo con i dati del paziente e ultima casella eliminata, la sua immagine resta non montata.
  await button('Disposizione e colori').click();
  const editor = page.locator('.mount-editor');
  await editor.getByLabel('Altezza (pixel)').fill('600');
  await editor.getByRole('button', { name: 'Aggiungi testo' }).click();
  await editor.getByRole('textbox', { name: 'Testo', exact: true }).fill('{paziente} · {data}');
  await editor.getByLabel('Dall’alto').fill('400');
  await editor.getByLabel('Larghezza', { exact: true }).fill('900');
  await editor.getByLabel('Altezza', { exact: true }).fill('150');
  await editor.getByLabel('Grandezza (pixel)').fill('48');
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-editor.png' });
  await editor.getByRole('button', { name: 'Casella 4' }).click();
  await editor.getByRole('button', { name: 'Elimina casella' }).click();
  // Trascinamento della terza casella verso destra.
  const third = await editor.getByRole('button', { name: 'Casella 3' }).boundingBox();
  await page.mouse.move(third.x + third.width / 2, third.y + third.height / 2);
  await page.mouse.down();
  await page.mouse.move(third.x + third.width / 2 + 40, third.y + third.height / 2, { steps: 4 });
  await page.mouse.up();
  await editor.getByRole('button', { name: 'Salva disposizione' }).click();
  await section.getByText('Disposizione salvata.').waitFor();
  assert.deepEqual(await names(), [['a.png', null, 'b.png'], ['c.png']]);
  const { design } = await mount();
  assert.equal(design.height, 600);
  assert.ok(design.items[2].x > 996 && design.items[2].x < 1200, String(design.items[2].x));
  await section.locator('.mount-cell.is-text').getByText('Montaggi Ada · 15 gen 2026').waitFor();

  // Ingrandimento di una casella e disegno.
  await button('Ingrandisci, disegna e misura').click();
  await viewer.locator('.documents-image-stage canvas').waitFor();
  await page.waitForFunction(() => !document.querySelector('#documents-annotation-controls').hidden);
  assert.equal(await viewer.locator('#documents-annotation-color').inputValue(), '#ffffff');
  await viewer.locator('#documents-mount-zoom').selectOption({ label: 'Casella 1' });
  const zoom = await viewer.locator('[data-tool="zoom"]').inputValue();
  assert.ok(Number(zoom) > 150, zoom);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-cell.png' });
  await viewer.locator('#documents-annotation-kind').selectOption('point');
  await viewer.locator('.documents-image-overlay').focus();
  await page.keyboard.press('Enter');
  await viewer.getByRole('button', { name: 'Salva annotazioni' }).click();
  await viewer.getByText('Annotazioni salvate.').waitFor();
  await viewer.getByRole('button', { name: 'Chiudi anteprima' }).click();

  const download = page.waitForEvent('download');
  await button('Esporta PNG').click();
  assert.equal((await download).suggestedFilename(), 'Controllo annuale.png');
  if (process.env.SHOT) await (await download).saveAs(process.env.SHOT + '-export.png');
  await page.evaluate(() => { window.print = () => { window.printed = document.querySelector('#print-root').textContent + document.querySelector('#print-root canvas').width; }; });
  await button('Stampa montaggio').click();
  await page.waitForFunction(() => window.printed);
  assert.match(await page.evaluate(() => window.printed), /Montaggi Ada.*Controllo annuale.*Nota sintetica\d{4}$/);
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-board.png', fullPage: true });

  page.once('dialog', prompt => prompt.accept());
  await button('Elimina montaggio').click();
  await section.getByText('Montaggio eliminato.').waitFor();
  assert.equal(await mount(), undefined);
  assert.equal((await api(base)).documents.length, 3);
  assert.deepEqual(errors, []);
});

test('generates, edits and orders the studio mount layouts in Tables', async context => {
  const password = randomBytes(18).toString('base64url');
  const localAuth = createLocalAuth([{ username: 'e2e-schemi', name: 'Schemi E2E', roles: ['amministratore', 'reception', 'clinico'],
    passwordHash: await hashLocalPassword(password) }], { requireMfa: false });
  const { page, api, errors } = await startDemo(context, { localAuth });
  page.setDefaultTimeout(10_000);
  await page.goto('/');
  await page.waitForURL('**/login');
  await page.getByLabel('Nome utente').fill('e2e-schemi');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL(url => url.pathname === '/');
  await page.locator('#tables-module').click();
  const section = page.locator('#studio-mount-layouts');
  await section.locator('summary').click();
  await section.getByRole('button', { name: 'Nuovo schema' }).click();
  const editor = page.locator('.mount-editor');
  await editor.getByLabel('Nome dello schema').fill('Status verticale');
  await editor.getByText('Genera uno schema').click();
  await editor.getByLabel('Tipo').selectOption('fmx-vertical');
  await editor.getByRole('button', { name: 'Genera caselle' }).click();
  assert.equal(await editor.locator('.mount-cell').count(), 19);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT + '-layout.png' });
  await editor.getByRole('button', { name: 'Casella 1', exact: true }).click();
  await editor.getByLabel('Denti FDI').fill('99');
  await editor.getByRole('button', { name: 'Salva disposizione' }).click();
  await editor.getByText('Inserisci denti FDI validi e senza duplicati.').waitFor();
  await editor.getByLabel('Denti FDI').fill('17, 47');
  await editor.getByRole('button', { name: 'Dopo nell’ordine' }).click();
  await editor.getByRole('button', { name: 'Salva disposizione' }).click();
  await section.getByText('Schema salvato.').waitFor();
  await section.getByRole('button', { name: 'Sposta su Status verticale' }).click();
  await page.waitForFunction(() => /Status verticale/.test(document.querySelector('#studio-mount-layouts li:nth-child(4)').textContent));
  const { layouts } = await api('/api/tables/mount-layouts');
  assert.deepEqual([layouts.length, layouts[3].name, layouts[3].design.items[1].teeth], [5, 'Status verticale', ['17', '47']]);
  page.once('dialog', prompt => prompt.accept());
  await section.getByRole('button', { name: 'Elimina schema Griglia libera (6)' }).click();
  await section.getByText('Schema eliminato.').waitFor();
  assert.equal(await section.locator('li').count(), 4);
  assert.deepEqual(errors, []);
});
