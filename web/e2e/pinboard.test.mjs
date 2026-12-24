import assert from 'node:assert/strict';
import test from 'node:test';
import { openActions, startDemo, today } from './harness.mjs';

// Fase 4 dell'Agenda: copia nel pinboard dal menu della scheda, posa con il modulo o trascinando sulla griglia,
// visita disdetta riprogrammata dal pinboard.
const pixelsPerMinute = 1.2;

test('copies to the pinboard and places items with the form or by dragging onto the grid', async context => {
  const { page, api, errors } = await startDemo(context);
  const day = today();
  const minute = Math.floor(Date.parse(day + 'T07:00:00Z') / 60_000); // 08:00 a Roma
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Pina', lastName: 'Bacheca', phone: '5550200' } });
  const { appointment: source } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: minute, pattern: 'XXXX', note: 'Controllo' } });
  const visits = async () => (await api('/api/agenda?date=' + day)).appointments.filter(item => item.patientId === patient.id);

  await page.goto('/');
  await page.locator('#date').fill(day);
  const pinboard = page.locator('#agenda-pinboard');
  assert.equal(await pinboard.isHidden(), true);

  // Copia nel pinboard dal menu della scheda; il contenuto resta dopo il ricaricamento della pagina.
  await page.locator('[data-appointment-id="' + source.id + '"]').click();
  await page.getByRole('button', { name: 'Copia nel pinboard appuntamento di Pina Bacheca' }).click();
  await page.locator('#feedback').getByText('Pina Bacheca nel pinboard.').waitFor();
  await page.reload();
  await page.locator('#date').fill(day);
  await pinboard.getByText('Copia · 20 min').waitFor();

  // Posa con il modulo: Poltrona 2 alle 10:00.
  await pinboard.getByRole('button', { name: 'Posa in agenda Pina Bacheca' }).click();
  await pinboard.getByLabel('Poltrona').selectOption({ label: 'Poltrona 2' });
  await pinboard.getByLabel('Ora').fill('10:00');
  await pinboard.getByRole('button', { name: 'Posa in agenda', exact: true }).click();
  await page.locator('#feedback').getByText('Copia posata in agenda.').waitFor();
  assert.equal(await pinboard.isHidden(), true);
  let copies = (await visits()).filter(item => item.id !== source.id);
  assert.deepEqual(copies.map(item => [item.operatoryId, item.startMinute, item.pattern, item.note]), [['chair-b', minute + 120, 'XXXX', 'Controllo']]);

  // Seconda copia trascinata sulla Poltrona 3 alle 09:30.
  await page.locator('[data-appointment-id="' + source.id + '"]').click();
  await page.getByRole('button', { name: 'Copia nel pinboard appuntamento di Pina Bacheca' }).click();
  const item = pinboard.locator('.pinboard__item').first();
  // La barra dell'Agenda occupa più righe: porta in vista il pinboard e le 09:30 della griglia prima di trascinare.
  await page.setViewportSize({ width: 1280, height: 1400 });
  await item.scrollIntoViewIfNeeded();
  const from = await item.locator('strong').boundingBox();
  const track = await page.locator('.agenda-grid__column[aria-label="Poltrona 3"] .agenda-grid__track').boundingBox();
  await page.mouse.move(from.x + 5, from.y + 5);
  await page.mouse.down();
  await page.mouse.move(track.x + 40, track.y + 570 * pixelsPerMinute + 2, { steps: 10 });
  assert.match(await page.locator('.pinboard__ghost').innerText(), /Poltrona 3 · 09:30/);
  await page.mouse.up();
  await page.locator('#feedback').getByText('Copia posata in agenda.').waitFor();
  copies = (await visits()).filter(item => item.id !== source.id);
  assert.deepEqual(copies.map(item => [item.operatoryId, item.startMinute]).sort(), [['chair-b', minute + 120], ['chair-c', minute + 90]]);
  assert.equal(await page.locator('.pinboard__ghost').count(), 0);

  // Disdetta inviata a Da riprogrammare, poi nel pinboard e riprogrammata trascinandola.
  const current = (await visits()).find(item => item.id === source.id);
  await api('/api/agenda/' + source.id, { method: 'PATCH', body: { version: current.version, status: 'broken', brokenKind: 'cancelled', brokenOutcome: 'unscheduled' } });
  await page.reload();
  await page.locator('#date').fill(day);
  await openActions(page);
  await page.locator('#unscheduled-open').click();
  await page.locator('#unscheduled-list').getByRole('button', { name: 'Nel pinboard' }).click();
  await pinboard.getByText('Da riprogrammare · 20 min').waitFor();
  // Pinboard e fascia di arrivo nella finestra: le 08:00 in cima alla griglia, il pinboard in cima alla pagina.
  await page.locator('.agenda-grid__viewport').evaluate(viewport => { viewport.scrollTop = 8 * 72; });
  await pinboard.evaluate(node => node.scrollIntoView({ block: 'start' }));
  const pinned = await pinboard.locator('.pinboard__item strong').boundingBox();
  const chairA = await page.locator('.agenda-grid__column[aria-label="Poltrona 1"] .agenda-grid__track').boundingBox();
  await page.mouse.move(pinned.x + 5, pinned.y + 5);
  await page.mouse.down();
  await page.mouse.move(chairA.x + 40, chairA.y + 510 * pixelsPerMinute + 2, { steps: 10 });
  await page.mouse.up();
  await page.locator('#feedback').getByText('Visita riprogrammata.').waitFor();
  const rescheduled = (await visits()).filter(item => item.status === 'scheduled' && item.operatoryId === 'chair-a');
  assert.deepEqual(rescheduled.map(item => item.startMinute), [minute + 30]);
  assert.equal((await api('/api/agenda/unscheduled')).appointments.length, 0);
  assert.equal(await pinboard.isHidden(), true);
  assert.deepEqual(errors, []);
});
