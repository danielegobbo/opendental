import assert from 'node:assert/strict';
import test from 'node:test';
import { labDueLabel } from '../modules/agenda/public/agenda-lab.mjs';
import { openActions, startDemo, today } from './harness.mjs';

// A13: indicatore LAB sulla scheda in griglia, in settimana e in stampa, con fumetto e ritardo.
test('shows the lab badge, the delayed text, the popover details, week view and print', async context => {
  const { page, api, errors } = await startDemo(context);
  await page.addInitScript(() => { window.print = () => { window.printed = (window.printed ?? 0) + 1; }; });
  const day = today();
  const eight = Math.floor(Date.parse(day + 'T07:00:00Z') / 60_000); // 08:00 a Roma
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Lia', lastName: 'Laboratorio' } });
  const { appointment: lateVisit } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: eight + 60, pattern: 'XXXXXX' } });
  await api('/api/patients/' + patient.id + '/clinical/laboratory', { method: 'POST', body: {
    lab: 'Laboratorio Finto', work: 'Corona', dueDate: day, appointmentId: lateVisit.id } });

  const { patient: other } = await api('/api/patients', { method: 'POST', body: { firstName: 'Marco', lastName: 'Ricevuto' } });
  const { appointment: readyVisit } = await api('/api/agenda', { method: 'POST', body: {
    patientId: other.id, operatoryId: 'chair-b', startMinute: eight + 120, pattern: 'XXXXXX' } });
  const labPath = '/api/patients/' + other.id + '/clinical/laboratory';
  const ready = await api(labPath, { method: 'POST', body: {
    lab: 'Laboratorio Pronto', work: 'Ponte', dueDate: day, appointmentId: readyVisit.id } });
  const readyId = ready.cases[0].id;
  await api(labPath + '/' + readyId, { method: 'PATCH', body: { status: 'sent', version: 1, note: '' } });
  await api(labPath + '/' + readyId, { method: 'PATCH', body: { status: 'received', version: 2, note: '' } });

  await page.goto('/');
  await page.locator('#date').fill(day);
  const lateCard = page.locator('#agenda-grid [data-appointment-id="' + lateVisit.id + '"]');
  await lateCard.waitFor();
  const lateBadge = lateCard.locator('.agenda-grid__event-lab');
  assert.equal(await lateBadge.textContent(), 'LAB in ritardo');
  assert.equal(await lateBadge.getAttribute('data-late'), 'true');
  assert.match(await lateBadge.getAttribute('class'), /agenda-grid__event-lab--late/);
  const readyBadge = page.locator('#agenda-grid [data-appointment-id="' + readyVisit.id + '"] .agenda-grid__event-lab');
  assert.equal(await readyBadge.textContent(), 'LAB');
  assert.equal(await readyBadge.getAttribute('data-late'), null);

  // Il fumetto riporta laboratorio, lavorazione, stato di Cartella e data di consegna prevista.
  await lateCard.click();
  const popover = page.locator('.agenda-grid__popover');
  await popover.locator('.agenda-grid__popover-lab').waitFor();
  const labText = await popover.locator('.agenda-grid__popover-lab').textContent();
  for (const text of ['Laboratorio Finto', 'Corona', 'Da inviare', 'Consegna prevista', labDueLabel({ dueDate: day }), 'In ritardo']) {
    assert.ok(labText.includes(text), text);
  }

  // Vista settimanale: la sigla e il ritardo restano testuali.
  await page.keyboard.press('Escape');
  await page.locator('#week-view').click();
  const weekEntry = page.locator('#agenda-week .week-lab').filter({ hasText: 'Lia Laboratorio' });
  await weekEntry.waitFor();
  assert.match(await weekEntry.textContent(), /LAB in ritardo/);
  assert.equal(await weekEntry.getAttribute('data-late'), 'true');

  // Stampa del giorno: la sigla compare sulla scheda stampata.
  await openActions(page);
  await page.getByRole('button', { name: 'Stampa agenda' }).click();
  const dialog = page.locator('#agenda-print-dialog');
  await dialog.getByRole('button', { name: 'Stampa', exact: true }).click();
  const sheet = page.locator('#print-root');
  await sheet.locator('.agenda-print').waitFor({ state: 'attached' });
  const printedCard = sheet.locator('[data-appointment-id="' + lateVisit.id + '"]');
  assert.match(await printedCard.textContent(), /LAB in ritardo/);
  assert.ok(await printedCard.locator('.agenda-print__lab--late').count() === 1);
  assert.deepEqual(errors, []);
});
