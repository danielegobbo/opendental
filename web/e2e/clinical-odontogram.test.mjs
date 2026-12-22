import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

test('odontogram: status colors, mixed dentition, movements, drawing, past dates and saved image', async context => {
  const { page, api, store, errors } = await startDemo(context);
  const { id } = store.patients.create({ firstName: 'Olga', lastName: 'Odontogramma' });
  const clinical = `/api/patients/${id}/clinical`;
  for (const body of [{ tooth: '16', surfaces: 'MO', date: today() }, { tooth: '26', surfaces: 'O', date: '2020-03-04', status: 'existing' },
    { tooth: '36', surfaces: 'OD', date: today(), status: 'planned' }, { tooth: '46', date: '2021-03-04', status: 'existing-other' }]) {
    await api(clinical + '/procedures', { method: 'POST', body: { code: 'DEMO-RESTAURO', ...body } });
  }
  page.setDefaultTimeout(8000);
  await page.goto('/');
  await selectPatient(page, 'Olga');
  await page.locator('#clinical-module').click();
  const chart = page.locator('#clinical-odontogram');
  const tooth = number => chart.locator(`[data-tooth="${number}"]`);
  const shot = async name => { if (process.env.SHOT) await page.locator('#clinical-section').screenshot({ path: `${process.env.SHOT}-${name}.png` }); };
  await tooth('16').waitFor();
  // Il clic con il puntatore deve arrivare al dente, senza forzature.
  await tooth('16').click();
  assert.equal(await tooth('16').getAttribute('aria-pressed'), 'true');
  assert.match(await tooth('46').getAttribute('aria-label'), /altrove/i);
  await tooth('17').focus();
  await page.keyboard.press('Enter');
  assert.equal(await tooth('17').getAttribute('aria-pressed'), 'true');
  assert.equal(await tooth('17').evaluate(element => element === document.activeElement), true);
  await page.keyboard.press('Space');

  const tools = page.locator('#clinical-tooth-tools');
  const status = tools.locator('.feedback');
  await tools.locator('summary').click();
  await tooth('26').click();
  await tooth('24').click({ modifiers: ['Control'] });
  await tools.getByLabel('Rotazione (°)').fill('40');
  await tools.getByLabel('Verso mesiale (mm)').fill('2');
  await tools.getByRole('button', { name: 'Applica movimenti' }).click();
  await status.getByText('Movimenti registrati.').waitFor();
  assert.equal(await tools.getByLabel('Rotazione (°)').inputValue(), '');
  assert.deepEqual(store.toothChart.get(id).layout, [{ tooth: '24', shiftM: 2, rotate: 40 }, { tooth: '26', shiftM: 2, rotate: 40 }]);
  await tooth('18').click();
  await tools.getByRole('button', { name: 'Nascondi i denti scelti' }).click();
  await tools.getByRole('button', { name: 'Mostra 18' }).waitFor();
  assert.equal(await tooth('18').count(), 0);

  // Penna, testo, colore e gomma: un tratto non sceglie denti.
  const box = await chart.boundingBox();
  const at = (x, y) => [box.x + x / 1000 * box.width, box.y + y / 300 * box.height];
  const marks = chart.locator('[data-mark]');
  await tools.getByLabel('Penna').check();
  await chart.scrollIntoViewIfNeeded();
  Object.assign(box, await chart.boundingBox());
  await page.mouse.move(...at(300, 60));
  await page.mouse.down();
  await page.mouse.move(...at(360, 110), { steps: 5 });
  await page.mouse.move(...at(420, 60), { steps: 5 });
  await page.mouse.up();
  await marks.first().waitFor();
  const [stroke] = store.toothChart.get(id).marks;
  assert.ok(Math.abs(stroke.points[0][0] - 300) < 3 && Math.abs(stroke.points[0][1] - 60) < 3);
  assert.equal(await tooth('13').getAttribute('aria-pressed'), 'false');
  await tools.getByLabel('Testo', { exact: true }).check();
  await tools.getByLabel('Testo da inserire').fill('Impianto');
  await chart.scrollIntoViewIfNeeded();
  Object.assign(box, await chart.boundingBox());
  await page.mouse.click(...at(600, 285));
  await chart.getByText('Impianto').waitFor();
  await tools.getByLabel('Cambia colore').check();
  await tools.getByLabel('Colore del segno').fill('#257de0');
  await chart.getByText('Impianto').click();
  await status.getByText('Colore aggiornato.').waitFor();
  await tools.getByLabel('Seleziona denti').check();
  await shot('segni');

  // Vista a una data: solo le prestazioni di allora, senza modifiche.
  const dates = page.locator('#clinical-tooth-date');
  await dates.getByLabel('Odontogramma alla data').fill('2020-06-01');
  await dates.getByText('sola consultazione', { exact: false }).waitFor();
  assert.match(await tooth('26').getAttribute('aria-label'), /superfici trattate/);
  assert.doesNotMatch(await tooth('16').getAttribute('aria-label'), /trattate/);
  assert.equal(await tooth('18').count(), 1);
  assert.equal(await marks.count(), 0);
  assert.equal(await tools.getByRole('button', { name: 'Applica movimenti' }).isDisabled(), true);
  await shot('data');
  await dates.getByRole('button', { name: 'Torna a oggi' }).click();
  await marks.first().waitFor();
  await dates.getByRole('slider').focus();
  await page.keyboard.press('Home');
  await dates.getByText('sola consultazione', { exact: false }).waitFor();
  assert.equal(await dates.getByLabel('Odontogramma alla data').inputValue(), '2020-03-04');
  await dates.getByRole('button', { name: 'Torna a oggi' }).click();
  await marks.first().waitFor();

  // Immagine ingrandita, salvata nei Documenti.
  await dates.getByRole('button', { name: 'Ingrandisci' }).click();
  const dialog = page.getByRole('dialog', { name: 'Odontogramma ingrandito' });
  if (process.env.SHOT) await dialog.screenshot({ path: `${process.env.SHOT}-grande.png` });
  await dialog.getByRole('button', { name: 'Salva nei Documenti' }).click();
  await dialog.getByText('Immagine salvata nei Documenti del paziente.').waitFor();
  await dialog.getByRole('button', { name: 'Chiudi' }).click();
  const { documents } = await api(`/api/patients/${id}/documents`);
  assert.deepEqual(documents.map(item => [item.name, item.mimeType]), [[`Odontogramma ${today()}.png`, 'image/png']]);
  if (process.env.SHOT) {
    const file = await page.request.get(`/api/patients/${id}/documents/${documents[0].id}`);
    (await import('node:fs')).writeFileSync(`${process.env.SHOT}-file.png`, await file.body());
  }

  // Dentizione mista: la vista cambia da sola; un permanente si segna a mano.
  page.once('dialog', request => request.accept());
  await tools.getByRole('button', { name: 'Tutta la bocca: mista' }).click();
  await tooth('55').waitFor();
  assert.equal(await page.locator('[data-dentition="mixed"]').getAttribute('aria-pressed'), 'true');
  assert.match(await tooth('17').getAttribute('aria-label'), /non erotto/);
  await tooth('54').click();
  await tools.getByRole('button', { name: 'Segna permanenti' }).click();
  await tooth('14').waitFor();
  assert.equal(await tooth('54').count(), 0);
  await shot('mista');
  await tools.getByLabel('Gomma').check();
  await chart.getByText('Impianto').click();
  await status.getByText('Segno cancellato.').waitFor();
  assert.equal(await marks.count(), 1);
  await page.setViewportSize({ width: 390, height: 800 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await shot('stretto');
  assert.deepEqual(errors, []);
});
