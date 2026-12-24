import assert from 'node:assert/strict';
import test from 'node:test';
import { openActions, startDemo, today } from './harness.mjs';

// Fase 6 dell'Agenda: stampa del giorno con poltrone, fascia, nota e telefono; foglio di percorso ed etichette dal menu della scheda.
test('prints the day agenda, the route sheet and the address labels', async context => {
  const { page, api, errors } = await startDemo(context);
  // La finestra di stampa del browser non si apre nei test: si conta la chiamata e si controlla il foglio preparato.
  await page.addInitScript(() => { window.print = () => { window.printed = (window.printed ?? 0) + 1; }; });
  const day = today();
  const eight = Math.floor(Date.parse(day + 'T07:00:00Z') / 60_000); // 08:00 a Roma
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Stella', lastName: 'Stampa', phone: '5550600' } });
  await api('/api/patients/' + patient.id, { method: 'PATCH', body: { version: 1, address: 'Via Fittizia 6', postalCode: '00000', city: 'Demo' } });
  await api('/api/patients/' + patient.id + '/alerts', { method: 'POST', body: { text: 'Allergia fittizia al lattice' } });
  const { patient: other } = await api('/api/patients', { method: 'POST', body: { firstName: 'Nino', lastName: 'Senzavia' } });
  const { appointment: visit } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: eight + 60, pattern: 'XXXXXX', note: 'Portare le lastre' } });
  const { appointment: second } = await api('/api/agenda', { method: 'POST', body: {
    patientId: other.id, operatoryId: 'chair-b', startMinute: eight + 120, pattern: 'XXXX' } });
  await api('/api/agenda', { method: 'POST', body: { patientId: other.id, operatoryId: 'chair-c', startMinute: eight + 180, pattern: 'XXXX' } });

  await page.goto('/');
  await page.locator('#date').fill(day);
  await page.locator('[data-appointment-id="' + visit.id + '"]').waitFor();
  const sheet = page.locator('#print-root');
  const printed = () => page.evaluate(() => window.printed ?? 0);

  // Stampa del giorno: Poltrone 1 e 2, dalle 08:00 alle 12:00, con nota e telefono.
  await openActions(page);
  await page.getByRole('button', { name: 'Stampa agenda' }).click();
  const dialog = page.locator('#agenda-print-dialog');
  await dialog.getByLabel('Poltrona 3').uncheck();
  await dialog.getByLabel('Dalle', { exact: true }).fill('08:00');
  await dialog.getByLabel('Alle', { exact: true }).fill('12:00');
  await dialog.getByLabel('Con la nota dell’appuntamento').check();
  await dialog.getByLabel('Con il telefono del paziente').check();
  await dialog.getByRole('button', { name: 'Stampa', exact: true }).click();
  await sheet.locator('.agenda-print').waitFor({ state: 'attached' });
  assert.equal(await printed(), 1);
  assert.equal(await dialog.isVisible(), false);
  assert.equal(await sheet.getAttribute('data-kind'), 'agenda');
  assert.deepEqual(await sheet.locator('.agenda-print__column h2').allInnerTexts(), ['Poltrona 1', 'Poltrona 2']);
  const card = sheet.locator('[data-appointment-id="' + visit.id + '"]');
  assert.match(await card.textContent(), /09:00–09:30 Stella Stampa/);
  assert.match(await card.textContent(), /Tel\. 5550600/);
  assert.match(await card.textContent(), /Portare le lastre/);
  assert.equal(await sheet.locator('[data-appointment-id="' + second.id + '"]').count(), 1);
  // In stampa si vede solo il foglio; sullo schermo il foglio resta nascosto.
  await page.emulateMedia({ media: 'print' });
  assert.equal(await sheet.isVisible(), true);
  assert.equal(await page.locator('#agenda-section').isVisible(), false);
  await page.emulateMedia({ media: 'screen' });
  assert.equal(await sheet.isVisible(), false);

  // Foglio di percorso dal menu della scheda.
  await page.locator('#agenda-grid [data-appointment-id="' + visit.id + '"]').click();
  await page.getByRole('button', { name: 'Foglio di percorso appuntamento di Stella Stampa' }).click();
  await sheet.locator('h1', { hasText: 'Foglio di percorso' }).waitFor({ state: 'attached' });
  assert.equal(await printed(), 2);
  const route = await sheet.textContent();
  for (const text of ['Stella Stampa', 'Poltrona 1', 'Portare le lastre', 'Allergia fittizia al lattice', 'Prestazioni previste', 'Saldo', 'Prossimo richiamo']) {
    assert.ok(route.includes(text), text);
  }

  // Etichetta del paziente con l'indirizzo; senza indirizzo l'etichetta non si stampa e compare il messaggio.
  await page.locator('#agenda-grid [data-appointment-id="' + visit.id + '"]').click();
  await page.getByRole('button', { name: 'Etichetta paziente appuntamento di Stella Stampa' }).click();
  await sheet.locator('.print-label').waitFor({ state: 'attached' });
  assert.equal(await sheet.getAttribute('data-kind'), 'label');
  assert.deepEqual(await sheet.locator('.print-label p').allTextContents(), ['Stella Stampa', 'Via Fittizia 6', '00000 Demo']);
  await page.locator('#agenda-grid [data-appointment-id="' + second.id + '"]').click();
  await page.getByRole('button', { name: 'Etichetta del nucleo appuntamento di Nino Senzavia' }).click();
  await page.locator('#feedback').getByText('Nella scheda di Nino Senzavia manca l’indirizzo.').waitFor();
  assert.equal(await printed(), 3);

  // Fogli di percorso di tutto il giorno: solo poltrone e fascia scelte, in ordine di orario, uno per pagina.
  await openActions(page);
  await page.getByRole('button', { name: 'Stampa agenda' }).click();
  await dialog.getByLabel('Poltrona 3').uncheck();
  await dialog.getByLabel('Dalle', { exact: true }).fill('08:00');
  await dialog.getByLabel('Alle', { exact: true }).fill('12:00');
  await dialog.getByRole('button', { name: 'Stampa fogli di percorso' }).click();
  await sheet.locator('.route-sheet__page').first().waitFor({ state: 'attached' });
  const pages = await sheet.locator('.route-sheet__page').allTextContents();
  assert.deepEqual(pages.map(text => /Stella Stampa|Nino Senzavia/.exec(text)[0]), ['Stella Stampa', 'Nino Senzavia']);
  assert.equal(await printed(), 4);
  // Il PDF usa lo stile di stampa: si toglie l’emulazione dello schermo impostata sopra.
  await page.emulateMedia({ media: null });
  const pdf = await page.pdf(process.env.SHOT_DIR ? { path: process.env.SHOT_DIR + '/percorso.pdf' } : {});
  assert.equal(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g).length, 2);
  assert.deepEqual(errors, []);
});
