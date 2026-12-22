import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { selectPatient, startDemo, today } from './harness.mjs';

const shots = process.env.SHOT_DIR;
const shoot = (page, name) => shots && page.screenshot({ path: `${shots}/ime-${name}.png` });

// Immagini sintetiche riconoscibili, disegnate dal browser.
const draw = (page, label, color) => page.evaluate(([text, fill]) => {
  const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 480 });
  const pen = canvas.getContext('2d');
  pen.fillStyle = fill;
  pen.fillRect(0, 0, 640, 480);
  pen.fillStyle = '#fff';
  pen.font = '160px sans-serif';
  pen.fillText(text, 200, 300);
  return canvas.toDataURL('image/png').split(',')[1];
}, [label, color]);

async function setup(context) {
  const demo = await startDemo(context);
  const { page, api, store } = demo;
  page.setDefaultTimeout(10_000);
  await page.setViewportSize({ width: 1280, height: 1400 });
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Sensore' } });
  const base = `/api/patients/${patient.id}/documents`;
  await page.goto('/');
  const add = async (name, folder, color = '#234') => store.documents.add(patient.id, { name, category: 'image', mimeType: 'image/png', folder,
    contentBase64: await draw(page, name[0], color) });
  const open = async (query = 'Ada Sensore') => {
    await selectPatient(page, query);
    await page.locator('#documents-module').click();
    await page.locator('#documents-list-view').waitFor();
  };
  return { ...demo, patient, base, add, open };
}

test('groups the list by folder with thumbnails and mounts, and remembers how it was left', async context => {
  const { page, api, store, errors, patient, base, add, open } = await setup(context);
  const first = await add('a.png', 'radiografie');
  await add('b.png', 'foto', '#532');
  const { mounts } = await api(base + '/mounts', { method: 'POST', body: { title: 'Controllo', layout: 'bitewing-4' } });
  store.mounts.receive(patient.id, mounts[0].id, first, 0);
  await open();
  const list = page.locator('#documents-list');
  const group = name => list.locator('.documents-group', { has: page.locator('summary', { hasText: name }) });
  await group('Radiografie').getByText('Nel montaggio Controllo').waitFor();
  assert.equal(await list.locator('.documents-mount-row').count(), 1);
  // Le miniature si scaricano quando stanno per comparire.
  for (const row of await list.locator('li').all()) {
    await row.scrollIntoViewIfNeeded();
    await row.locator('.documents-thumb canvas').waitFor();
  }
  await shoot(page, 'elenco');
  await group('Foto').locator('> summary').click();
  await page.locator('#documents-filters [name="category"]').selectOption('mount');
  assert.equal(await list.locator('li').count(), 1);
  await page.locator('#documents-filters [name="category"]').selectOption('');
  assert.equal(await group('Foto').getAttribute('open'), null);
  await page.waitForTimeout(700);
  await page.reload();
  await open();
  await group('Radiografie').waitFor();
  assert.equal(await group('Foto').getAttribute('open'), null);
  assert.notEqual(await group('Radiografie').getAttribute('open'), null);

  // Il file lasciato su una cartella dell'elenco parte già con quella.
  const transfer = await page.evaluateHandle(() => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([1])], 'nuova.png', { type: 'image/png' }));
    return data;
  });
  await group('Foto').locator('> summary').dispatchEvent('drop', { dataTransfer: transfer });
  assert.equal(await page.locator('.documents-queue-entry [name="folder"]').inputValue(), 'foto');
  await page.getByLabel('Raggruppa per cartella').uncheck();
  assert.equal(await list.locator('.documents-group').count(), 0);
  assert.equal(await list.locator('li').count(), 3);
  await page.getByLabel('Miniature').uncheck();
  assert.equal(await list.locator('.documents-thumb').count(), 0);
  await list.getByRole('button', { name: 'Apri Controllo nei montaggi' }).click();
  await page.locator('#documents-mounts .mount-board').waitFor();
  assert.deepEqual(errors, []);
});

test('opens several images in separate windows, arranges them and closes them with the patient', async context => {
  const { page, api, errors, base, add, open } = await setup(context);
  await add('a.png', 'radiografie');
  await add('b.png', 'radiografie', '#532');
  await api(base + '/mounts', { method: 'POST', body: { title: 'Serie', layout: 'bitewing-4' } });
  await api('/api/patients', { method: 'POST', body: { firstName: 'Bea', lastName: 'Altra' } });
  await open();
  const popup = async name => {
    const [target] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: name + ' in una finestra' }).click()]);
    target.on('pageerror', error => errors.push(error.message));
    await target.locator('#image-window-status').waitFor({ state: 'hidden' });
    return target;
  };
  const a = await popup('a.png');
  const b = await popup('b.png');
  const mount = await popup('Serie');
  assert.match(await a.title(), /Ada.*a\.png|Sensore.*a\.png/);
  await a.getByRole('button', { name: 'Ruota a destra' }).click();
  await a.getByLabel('Negativo').check();
  await a.getByLabel('Disponi').selectOption('half-left');
  await shoot(a, 'finestra');
  await shoot(mount, 'finestra-montaggio');
  await page.getByText('Finestre aperte: 3').waitFor();
  await page.getByRole('button', { name: 'Mostra tutte affiancate' }).click();
  await Promise.all([a.waitForEvent('close'), mount.waitForEvent('close'), b.getByRole('button', { name: 'Chiudi le altre' }).click()]);
  await page.getByText('Finestre aperte: 1').waitFor();
  await Promise.all([b.waitForEvent('close'), selectPatient(page, 'Bea Altra')]);
  await page.locator('#documents-windows').waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
});

test('acquires into the open chart and into a mount, repeats a shot and joins the pages', async context => {
  const { page, api, store, errors, patient, base, open } = await setup(context);
  // Dispositivo simulato: la cartella dello scanner è collegata, i file arrivano direttamente alla ricezione.
  store.imagingDevices.save({ name: 'Piano scanner', kind: 'folder', source: '', folder: 'referti' });
  const [device] = store.imagingDevices.list();
  await page.route('**/documents/acquisition', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { devices: [device] } });
    const body = route.request().postDataJSON();
    if (route.request().method() !== 'POST') return route.continue();
    return route.fulfill({ status: 201, json: { acquisition: store.acquisitions.start({ patientId: patient.id, device, folder: body.folder,
      mountId: body.mountId ?? null, slot: body.slot ?? 0, actor: 'Demo locale', owner: 'demo' }) } });
  });
  let count = 0;
  const pictures = await Promise.all(['1', '2', '3', '4', '5'].map(text => draw(page, text, '#345')));
  const arrive = () => {
    const name = `scatto-${++count}.png`;
    store.captures.receive({ source: 'scanner', origin: 'scanner', originKey: name, name, content: Buffer.from(pictures[count - 1], 'base64') });
    return name;
  };
  await open();
  const chart = page.locator('#documents-acquisition');
  await chart.locator('summary').click();
  await chart.getByRole('button', { name: 'Avvia acquisizione' }).click();
  await chart.getByText('In attesa delle immagini…').waitFor();
  assert.equal(await chart.locator('[name="acquisitionFolder"]').inputValue(), 'referti');
  arrive();
  arrive();
  await page.locator('#documents-list').getByText('scatto-2.png').waitFor();
  await chart.getByText('Immagini ricevute: 2. Ultima: scatto-2.png.').waitFor();
  await shoot(page, 'acquisizione');
  await chart.getByRole('button', { name: 'Termina acquisizione' }).click();
  page.once('dialog', dialog => dialog.accept());
  await chart.getByRole('button', { name: 'Unisci le pagine in un PDF' }).click();
  await chart.getByText('Pagine unite in Scansione', { exact: false }).waitFor();
  const { documents } = await api(base + '?include=edit&archived=1');
  const pdf = documents.find(item => item.mimeType === 'application/pdf');
  assert.deepEqual([pdf.folder, pdf.acquiredOn], ['referti', today()]);
  assert.equal(documents.filter(item => item.archivedAt).length, 2);
  assert.match(Buffer.from(store.documents.get(patient.id, pdf.id).content).toString('latin1'), /\/Count 2/);

  const section = page.locator('#documents-mounts');
  const button = name => section.getByRole('button', { name, exact: true });
  await section.locator('summary').first().click();
  await section.getByLabel('Titolo').fill('Serie');
  await section.getByLabel('Schema').selectOption('bitewing-4');
  await button('Crea montaggio').click();
  await section.getByText('Montaggio creato.').waitFor();
  await button('Acquisisci da un dispositivo').click();
  await button('Avvia acquisizione').click();
  await section.locator('[data-slot="0"].is-next').waitFor();
  assert.equal(await button('Salva montaggio').count(), 0);
  arrive();
  await section.locator('[data-slot="0"] .documents-mount-picture').waitFor();
  await section.locator('[data-slot="2"]').click();
  await section.locator('[data-slot="2"].is-next').waitFor();
  arrive();
  await section.locator('[data-slot="2"] .documents-mount-picture').waitFor();
  await shoot(page, 'montaggio');
  await button('Ripeti scatto').click();
  await section.locator('[data-slot="2"].is-next').waitFor();
  arrive();
  await section.locator('[data-slot="2"] .documents-mount-picture').waitFor();
  const { mounts: [mount] } = await api(base + '/mounts');
  const after = (await api(base + '?include=edit&archived=1')).documents;
  const name = id => id && after.find(item => item.id === id).name;
  assert.deepEqual([mount.slots.map(name), mount.unmounted.map(name)], [['scatto-3.png', null, 'scatto-5.png', null], ['scatto-4.png']]);

  // Uscendo dal modulo il dispositivo torna libero.
  await page.locator('#clinical-module').click();
  await page.waitForTimeout(500);
  assert.equal(store.acquisitions.claim({ kind: 'folder', source: '', seenAt: Date.now() }), null);
  assert.deepEqual(errors, []);
});

test('configures acquisition devices in Tables', async context => {
  const password = randomBytes(18).toString('base64url');
  const { page, store, errors } = await startDemo(context, async demo => {
    demo.access.importAccounts([{ username: 'admin', name: 'Admin Demo', roles: ['amministratore', 'clinico'], passwordHash: await hashLocalPassword(password) }]);
    return { localAuth: createLocalAuth(demo.access.directory, { sessionBackend: demo.sessions }) };
  });
  page.setDefaultTimeout(10_000);
  await page.goto('/login');
  await page.getByLabel('Nome utente').fill('admin');
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL('/');
  await page.waitForLoadState('networkidle');
  await page.locator('#tables-module').click();
  const section = page.locator('#studio-imaging-devices');
  await section.locator('summary').click();
  await section.getByText('Servizio DICOM spento', { exact: false }).waitFor();
  await section.getByLabel('Nome del dispositivo').fill('Sensore 1');
  await section.getByLabel('Titolo AE').fill('RX1');
  await section.getByRole('button', { name: 'Aggiungi dispositivo' }).click();
  await section.getByText('Dispositivo aggiunto.').waitFor();
  await section.getByLabel('Nome del dispositivo').fill('Piano');
  await section.getByLabel('Tipo di dispositivo').selectOption('folder');
  await section.getByLabel('Sottocartella (facoltativa)').fill('piano');
  await section.getByRole('button', { name: 'Aggiungi dispositivo' }).click();
  await section.locator('li', { hasText: 'Piano' }).waitFor();
  await section.getByRole('button', { name: 'Sposta su Piano' }).click();
  await section.getByRole('button', { name: 'Disattiva Sensore 1' }).click();
  await section.getByText('Dispositivo aggiornato.').waitFor();
  await section.scrollIntoViewIfNeeded();
  await shoot(page, 'tabelle');
  page.once('dialog', dialog => dialog.accept());
  await section.getByRole('button', { name: 'Elimina Piano' }).click();
  await section.getByText('Dispositivo eliminato.').waitFor();
  assert.deepEqual(store.imagingDevices.list().map(item => [item.name, item.source, item.folder, item.active]), [['Sensore 1', 'RX1', 'radiografie', false]]);
  assert.deepEqual(errors, []);
});
