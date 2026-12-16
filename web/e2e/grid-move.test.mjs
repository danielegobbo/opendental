import assert from 'node:assert/strict';
import test from 'node:test';
import { startDemo, today } from './harness.mjs';

// Fase 3 dell'Agenda: trascinamento, ridimensionamento e spostamento da tastiera in griglia.
const pixelsPerMinute = 1.2;

test('moves, resizes and rejects overlapping or locked moves in the grid', async context => {
  const { page, api, errors } = await startDemo(context);
  const day = today();
  const minute = Math.floor(Date.parse(day + 'T07:00:00Z') / 60_000); // 08:00 a Roma
  const book = async (firstName, operatoryId, startMinute) => {
    const { patient } = await api('/api/patients', { method: 'POST', body: { firstName, lastName: 'Griglia', phone: '5550100' } });
    return (await api('/api/agenda', { method: 'POST', body: { patientId: patient.id, operatoryId, startMinute, pattern: 'XXXX' } })).appointment;
  };
  const first = await book('Primo', 'chair-a', minute);
  const second = await book('Secondo', 'chair-b', minute + 60);
  const saved = async id => (await api('/api/agenda?date=' + day)).appointments.find(item => item.id === id);

  await page.goto('/');
  await page.locator('#date').fill(day);
  const card = id => page.locator('[data-appointment-id="' + id + '"]');
  await card(first.id).waitFor();
  const track = name => page.locator('.agenda-grid__column[aria-label="' + name + '"] .agenda-grid__track');
  const feedback = page.locator('#feedback');

  // Un clic senza trascinamento apre ancora le azioni.
  await card(first.id).click();
  await page.getByRole('button', { name: 'Modifica appuntamento di Primo Griglia' }).waitFor();
  await page.keyboard.press('Escape');

  // Trascinamento sulla Poltrona 2 alle 08:30.
  let box = await card(first.id).boundingBox();
  let target = await track('Poltrona 2').boundingBox();
  await page.mouse.move(box.x + 20, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(target.x + 30, target.y + 510 * pixelsPerMinute + 8, { steps: 8 });
  assert.match(await card(first.id).locator('.agenda-grid__move-label').innerText(), /Poltrona 2 · 08:30–08:50/);
  await page.mouse.up();
  await feedback.getByText('Appuntamento spostato.').waitFor();
  let visit = await saved(first.id);
  assert.deepEqual([visit.operatoryId, visit.startMinute, visit.pattern], ['chair-b', minute + 30, 'XXXX']);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.appointmentId), first.id);

  // Ridimensionamento fino alle 09:05: si sovrappone al secondo appuntamento, il server rifiuta e la scheda torna com'era.
  const resize = async endMinuteOfDay => {
    box = await card(first.id).locator('.agenda-grid__resize').boundingBox();
    target = await track('Poltrona 2').boundingBox();
    await page.mouse.move(box.x + 20, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 20, target.y + endMinuteOfDay * pixelsPerMinute, { steps: 6 });
    await page.mouse.up();
  };
  await resize(545);
  await page.locator('#feedback.error').waitFor();
  assert.equal(await card(first.id).evaluate(node => node.style.translate), '');
  assert.equal(await card(first.id).locator('.agenda-grid__move-label').isHidden(), true);
  assert.equal((await saved(first.id)).pattern, 'XXXX');

  // Fino alle 09:00 la durata passa a 30 minuti.
  await resize(540);
  await feedback.getByText('Appuntamento spostato.').waitFor();
  visit = await saved(first.id);
  assert.deepEqual([visit.startMinute, visit.pattern], [minute + 30, 'XXXXXX']);

  // Tastiera: due passi in giù e Invio spostano il secondo appuntamento alle 09:10.
  await card(second.id).focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  assert.match(await card(second.id).locator('.agenda-grid__move-label').innerText(), /09:10–09:30/);
  await page.keyboard.press('Enter');
  await feedback.getByText('Appuntamento spostato.').waitFor();
  assert.equal((await saved(second.id)).startMinute, minute + 70);

  // Esc annulla la proposta; con l'orario bloccato il server rifiuta lo spostamento.
  const locked = await saved(second.id);
  await api('/api/agenda/' + second.id, { method: 'PATCH', body: {
    version: locked.version, operatoryId: locked.operatoryId, startMinute: locked.startMinute, timeLocked: true } });
  await page.reload();
  await page.locator('#date').fill(day);
  await card(second.id).and(page.locator('[data-time-locked]')).waitFor();
  await card(second.id).focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  assert.equal(await card(second.id).locator('.agenda-grid__move-label').isHidden(), true);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await feedback.getByText(/bloccato/).waitFor();
  assert.equal((await saved(second.id)).startMinute, minute + 70);
  assert.deepEqual(errors, []);
});
