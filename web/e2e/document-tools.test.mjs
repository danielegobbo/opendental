import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { textPdf } from '../modules/documents/letters.mjs';
import { tiffPreview } from '../modules/documents/tiff.mjs';
import { selectPatient, startDemo } from './harness.mjs';

const shot = process.env.SHOT_DIR;

// Radiografia sintetica disegnata dal browser: metà sinistra chiara, metà destra scura.
const picture = (page, width = 300, height = 200) => page.evaluate(([wide, high]) => {
  const canvas = Object.assign(document.createElement('canvas'), { width: wide, height: high });
  const pen = canvas.getContext('2d');
  pen.fillStyle = '#eeeeee';
  pen.fillRect(0, 0, wide / 2, high);
  pen.fillStyle = '#222222';
  pen.fillRect(wide / 2, 0, wide / 2, high);
  return canvas.toDataURL('image/png').split(',')[1];
}, [width, height]);

test('adds files by paste, drop and studio form, then edits, signs, links, prints and moves them', async context => {
  const { page, api, errors, store } = await startDemo(context, {}, { permissions: ['clipboard-read', 'clipboard-write'] });
  page.setDefaultTimeout(10_000);
  store.availability.addProvider('Dott.ssa Demo');
  const register = async lastName => (await api('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName } })).patient;
  const [ada, bea] = [await register('Allegati'), await register('Destinataria')];
  const base = `/api/patients/${ada.id}/documents`;
  const documents = async (patient = ada) => (await api(`/api/patients/${patient.id}/documents?include=edit`)).documents;
  store.documentForms.create({ name: 'Informativa.pdf', category: 'document', mimeType: 'application/pdf',
    contentBase64: textPdf('Informativa', ['Testo sintetico.']).toString('base64'), folder: 'amministrativi' });
  await page.goto('/');
  const png = await picture(page);
  await api(base, { method: 'POST', body: { name: 'Bitewing.png', category: 'image', mimeType: 'image/png', contentBase64: png, folder: 'radiografie' } });
  await selectPatient(page, 'Ada Allegati');
  await page.locator('#documents-module').click();
  const section = page.locator('#documents-section');
  const row = name => section.locator('#documents-list li', { hasText: name });
  await row('Bitewing.png').waitFor();

  // File trascinato nella cartella scelta nei filtri e immagine incollata.
  const send = (type, name) => section.locator('#documents-form').evaluate((node, [kind, title, data]) => {
    const list = new DataTransfer();
    list.items.add(new File([Uint8Array.from(atob(data), character => character.charCodeAt(0))], title, { type: 'image/png' }));
    node.dispatchEvent(kind === 'drop' ? new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: list })
      : new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: list }));
  }, [type, name, png]);
  await section.locator('#documents-filters select[name="folder"]').selectOption('foto');
  await send('drop', 'Sorriso.png');
  await send('paste', 'image.png');
  const entries = section.locator('.documents-queue-entry');
  assert.equal(await entries.count(), 2);
  assert.match(await entries.nth(1).locator('strong').textContent(), /^Incollata \d{4}-\d{2}-\d{2} \d{2}\.\d{2}\.png/);
  assert.equal(await entries.nth(0).locator('[name="folder"]').inputValue(), 'foto');
  await entries.nth(0).getByLabel('Operatore').selectOption({ label: 'Dott.ssa Demo' });
  await entries.nth(0).locator('[name="acquiredTime"]').fill('10:15');
  await section.getByRole('button', { name: 'Acquisisci file' }).click();
  await row('Sorriso.png').waitFor();
  await section.locator('#documents-filters select[name="folder"]').selectOption('');
  assert.match(await row('Sorriso.png').textContent(), /Foto.*Dott\.ssa Demo/s);
  await section.getByRole('button', { name: 'Inserisci modulo' }).click();
  await row('Informativa.pdf').waitFor();
  assert.equal((await documents()).find(item => item.name === 'Informativa.pdf').folder, 'amministrativi');

  // Tipo e filtro.
  await section.getByRole('button', { name: 'Modifica allegato Sorriso.png' }).click();
  const editor = page.locator('dialog[open]');
  assert.equal(await editor.locator('[name="acquiredTime"]').inputValue(), '10:15');
  await editor.locator('[name="kind"]').selectOption('document');
  await editor.getByRole('button', { name: 'Salva' }).click();
  await editor.waitFor({ state: 'hidden' });
  await section.locator('#documents-filters select[name="kind"]').selectOption('radiograph');
  assert.equal(await section.locator('#documents-list li').count(), 1);
  await section.locator('#documents-filters select[name="kind"]').selectOption('');

  // PDF nel modulo, senza scaricarlo.
  const opened = page.waitForResponse(response => response.url().endsWith('?preview=1') && response.headers()['content-type'] === 'application/pdf');
  await section.getByRole('button', { name: 'Apri Informativa.pdf' }).click();
  assert.equal((await opened).status(), 200);
  const dialog = page.locator('dialog.document-details');
  await dialog.locator('iframe').waitFor();
  if (shot) { await page.waitForTimeout(1500); await page.screenshot({ path: shot + '/pdf.png' }); }
  await dialog.getByRole('button', { name: 'Chiudi' }).click();

  // Nota e firma: cambiando la nota la firma non è più valida.
  const more = async (name, action) => {
    const details = row(name).locator('details.documents-more');
    if (!await details.evaluate(node => node.open)) await details.locator('summary').click();
    await details.getByRole('button', { name: action }).click();
  };
  await more('Informativa.pdf', 'Nota e firma');
  await dialog.locator('[name="note"]').fill('Letta con il paziente');
  await dialog.getByText('Aggiungi una firma').click();
  await dialog.getByLabel('Firmatario').fill('Ada Allegati');
  await dialog.locator('canvas').scrollIntoViewIfNeeded();
  const box = await dialog.locator('canvas').boundingBox();
  await page.mouse.move(box.x + 40, box.y + 50);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, box.y + 90, { steps: 6 });
  await page.mouse.up();
  await dialog.getByRole('button', { name: 'Salva nota e firma' }).click();
  await dialog.getByText('Firmato da Ada Allegati').waitFor();
  assert.equal(await dialog.locator('[name="note"]').inputValue(), 'Letta con il paziente');
  await page.waitForFunction(() => document.querySelector('.document-details img').naturalWidth === 600);
  if (shot) await page.screenshot({ path: shot + '/firma.png' });
  await dialog.locator('[name="note"]').fill('Nota cambiata');
  await dialog.getByRole('button', { name: 'Salva nota e firma' }).click();
  await dialog.getByText('Firma non più valida').waitFor();
  await dialog.getByRole('button', { name: 'Chiudi' }).click();
  await row('Informativa.pdf').getByText('Firma non più valida: la nota è cambiata').waitFor();

  // Attività collegata e storico.
  await more('Bitewing.png', 'Attività collegate');
  const tasks = page.locator('dialog.agenda-tasks');
  await tasks.getByText('Collegate all’allegato Bitewing.png.').waitFor();
  await tasks.getByLabel('Titolo').fill('Rivedere la radiografia');
  await tasks.getByRole('button', { name: 'Aggiungi attività' }).click();
  await tasks.locator('li', { hasText: 'Allegato collegato' }).waitFor();
  await tasks.getByRole('button', { name: 'Chiudi' }).click();
  await more('Sorriso.png', 'Storico');
  await dialog.getByText('Tipo: da Foto a Documento').waitFor();
  if (shot) await page.screenshot({ path: shot + '/storico.png' });
  await dialog.getByRole('button', { name: 'Chiudi' }).click();

  // Esportazione come si vede: ruotata, in PNG e TIFF; copia negli Appunti; stampa.
  await section.getByRole('button', { name: 'Anteprima di Bitewing.png' }).click();
  const viewer = page.locator('#documents-preview');
  await viewer.getByRole('button', { name: 'Ruota a destra' }).click();
  const save = async name => {
    const [download] = await Promise.all([page.waitForEvent('download'), viewer.getByRole('button', { name }).click()]);
    return { name: download.suggestedFilename(), content: await readFile(await download.path()) };
  };
  const exported = await save('Esporta PNG');
  assert.deepEqual([exported.name, exported.content.readUInt32BE(16), exported.content.readUInt32BE(20)], ['Bitewing.png', 200, 300]);
  const tiff = await save('Esporta TIFF');
  const converted = tiffPreview(tiff.content);
  assert.deepEqual([tiff.name, converted.readUInt32BE(16), converted.readUInt32BE(20)], ['Bitewing.tif', 200, 300]);
  await viewer.getByRole('button', { name: 'Copia immagine' }).click();
  await viewer.getByText('Immagine copiata negli Appunti.').waitFor();
  await page.evaluate(() => { window.print = () => { window.printed = document.querySelector('#print-root').innerText; }; });
  await viewer.getByRole('button', { name: 'Stampa' }).click();
  assert.match(await page.evaluate(() => window.printed), /Ada Allegati[\s\S]*Bitewing\.png/);
  if (shot) await page.screenshot({ path: shot + '/anteprima.png' });
  page.once('dialog', confirm => confirm.accept());
  await viewer.getByRole('button', { name: 'Chiudi anteprima' }).click();
  await section.getByRole('button', { name: 'Incolla dagli Appunti' }).click();
  await entries.first().waitFor();
  await entries.first().getByRole('button').click();
  await page.locator('#context-panel').getByRole('button', { name: 'Stampa immagini in elenco' }).click();
  await section.getByText('Documenti non compresi nella stampa: 1.').waitFor();
  assert.equal(await page.locator('#print-root section canvas').count(), 3);
  const sheet = await page.pdf({ preferCSSPageSize: true, ...(shot && { path: shot + '/stampa.pdf' }) });
  assert.match(sheet.toString('latin1'), /\/Count 3\b/, 'titolo e immagine sullo stesso foglio');
  if (shot) await section.screenshot({ path: shot + '/elenco.png' });

  // Spostamento a un altro paziente, con la sua attività.
  await more('Bitewing.png', 'Sposta');
  await dialog.getByLabel('Cerca paziente').fill('Destinataria');
  await dialog.getByRole('button', { name: 'Cerca' }).click();
  page.once('dialog', confirm => confirm.accept());
  await dialog.getByRole('button', { name: /^Sposta nella scheda di Ada Destinataria/ }).click();
  await section.getByText('Spostato nella scheda di Ada Destinataria.').waitFor();
  assert.equal(await row('Bitewing.png').count(), 0);
  assert.deepEqual((await documents(bea)).map(item => item.name), ['Bitewing.png']);
  assert.equal(store.tasks.list()[0].patientId, bea.id);
  assert.deepEqual(errors, []);
});

test('manages the studio forms in Tables and hides export and acquisition without permission', async context => {
  const password = 'Password sintetica 1';
  const { page, errors } = await startDemo(context, async store => {
    const passwordHash = await hashLocalPassword(password);
    store.access.importAccounts([
      { username: 'admin-demo', name: 'Admin demo', roles: ['amministratore', 'clinico'], passwordHash },
      { username: 'solo-lettura', name: 'Lettura demo', roles: ['clinico'], passwordHash }]);
    const { id } = store.patients.create({ firstName: 'Ada', lastName: 'Permessi' });
    store.documents.add(id, { name: 'Referto.pdf', category: 'document', mimeType: 'application/pdf', contentBase64: textPdf('Referto', ['Testo.']).toString('base64') });
    return { localAuth: createLocalAuth(store.access.directory, { sessionBackend: store.sessions }) };
  });
  page.setDefaultTimeout(10_000);
  const login = async username => {
    await page.goto('/login');
    await page.getByLabel('Nome utente').fill(username);
    await page.locator('input[type="password"]').fill(password);
    await page.getByRole('button', { name: 'Accedi' }).click();
    await page.waitForURL(url => url.pathname === '/');
    await page.waitForLoadState('networkidle');
  };
  await login('admin-demo');
  await page.locator('#tables-module').click();
  const forms = page.locator('#studio-document-forms');
  await forms.locator('summary').click();
  await forms.locator('[name="file"]').setInputFiles({ name: 'Scheda.pdf', mimeType: 'application/pdf', buffer: textPdf('Scheda', ['Testo.']) });
  await forms.getByRole('button', { name: 'Aggiungi modulo' }).click();
  await forms.getByText('Modulo aggiunto.').waitFor();
  await forms.getByRole('button', { name: 'Disattiva Scheda.pdf' }).click();
  await forms.getByText('Scheda.pdf · Disattivato').waitFor();
  if (shot) await forms.screenshot({ path: shot + '/moduli.png' });

  const origin = new URL(page.url()).origin;
  const { groups } = await (await page.request.get('/api/tables/groups')).json();
  const clinic = groups.find(group => group.id === 'clinico');
  const response = await page.request.patch('/api/tables/groups/clinico', { headers: { Origin: origin }, data: { version: clinic.version, limits: {},
    permissions: clinic.permissions.filter(name => !['documents:create', 'documents:export'].includes(name)) } });
  assert.equal(response.status(), 200, await response.text());
  await page.context().clearCookies();
  await login('solo-lettura');
  await selectPatient(page, 'Ada Permessi');
  await page.locator('#documents-module').click();
  const section = page.locator('#documents-section');
  await section.getByRole('button', { name: 'Apri Referto.pdf' }).waitFor();
  assert.equal(await section.locator('#documents-form').isVisible(), false);
  assert.equal(await section.getByText('Scarica', { exact: true }).isVisible(), false);
  assert.deepEqual(errors, []);
});
