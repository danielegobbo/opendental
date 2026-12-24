import assert from 'node:assert/strict';
import test from 'node:test';
import { openActions, startDemo, today } from './harness.mjs';

// Fase 7 dell'Agenda: vista mensile in sola lettura con visite e minuti liberi per poltrona; il clic apre il giorno.
test('the month view summarizes each day and opens the day grid', async context => {
  const { page, api, errors } = await startDemo(context);
  const day = today();
  const eight = Math.floor(Date.parse(day + 'T07:00:00Z') / 60_000); // 08:00 a Roma
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Mara', lastName: 'Mensile' } });
  const { appointment } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: eight + 60, pattern: 'XXXXXX' } });
  await api('/api/agenda', { method: 'POST', body: { patientId: patient.id, operatoryId: 'chair-b', startMinute: eight + 120, pattern: 'XXXX' } });
  const { studio } = await api('/api/session');
  const month = await api('/api/agenda/month?date=' + day);

  await page.goto('/');
  await page.locator('#date').fill(day);
  await page.locator('[data-appointment-id="' + appointment.id + '"]').waitFor();
  await page.getByRole('button', { name: 'Mese', exact: true }).click();
  const grid = page.locator('#agenda-month table');
  await grid.waitFor();
  const monthName = new Intl.DateTimeFormat('it-IT', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(Date.parse(day + 'T00:00:00Z'));
  assert.equal(await page.locator('#selected-day').textContent(), monthName);
  assert.equal(await page.getByRole('button', { name: 'Mese', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#agenda-grid').isHidden(), true);
  assert.equal(await page.locator('#agenda-provider').isDisabled(), true);
  await openActions(page);
  assert.equal(await page.getByRole('button', { name: 'Stampa agenda' }).isHidden(), true);

  // Casella di oggi: visite e minuti liberi per poltrona; giorni chiusi secondo gli orari dello studio.
  const cell = grid.locator('td[data-date="' + day + '"]');
  const summary = month.days.find(item => item.date === day);
  if (summary.closed) {
    assert.match(await cell.textContent(), /Chiuso/);
  } else {
    const free = summary.chairs.find(chair => chair.operatoryId === 'chair-a').freeMinutes;
    assert.match(await cell.textContent(), new RegExp('Poltrona 1: 1 visita · ' + (free >= 60 ? Math.floor(free / 60) + ' h' : free + ' min')));
    assert.match(await cell.textContent(), /Poltrona 2: 1 visita/);
  }
  const closedDays = month.days.filter(item => studio.openingHours[(new Date(item.date + 'T00:00:00Z').getUTCDay() + 6) % 7] === null).length;
  assert.equal(await grid.locator('.agenda-month__day--closed').count(), closedDays);
  assert.equal(await grid.locator('td[data-date]').count(), month.days.length);

  // Il filtro della poltrona limita le righe della casella.
  await page.locator('#agenda-chair').selectOption({ label: 'Poltrona 2' });
  assert.doesNotMatch(await cell.textContent(), /Poltrona 1/);
  await page.locator('#agenda-chair').selectOption('');

  // Mese successivo e ritorno.
  await page.getByRole('button', { name: 'Giorno successivo' }).click();
  await page.locator('#selected-day').filter({ hasNotText: monthName }).waitFor();
  await page.getByRole('button', { name: 'Giorno precedente' }).click();
  await page.locator('#selected-day', { hasText: monthName }).waitFor();

  // Il clic sul giorno apre la griglia di quel giorno.
  await cell.getByRole('button').click();
  await page.locator('[data-appointment-id="' + appointment.id + '"]').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Griglia' }).getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#agenda-month').isHidden(), true);
  assert.equal(await page.locator('#agenda-provider').isDisabled(), false);
  assert.deepEqual(errors, []);
});
