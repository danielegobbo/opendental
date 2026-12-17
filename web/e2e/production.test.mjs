import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays } from '../modules/agenda/public/studio-zone.mjs';
import { startDemo, today } from './harness.mjs';

// Produzione del giorno con obiettivo (A12): riquadro sotto la griglia, con il filtro operatore dell'agenda.
test('shows the day production against the goal of the shift hours', async context => {
  const { page, api, errors, store } = await startDemo(context);
  const day = addDays(today(), 1);
  const at = (date, hour) => Math.floor(Date.parse(date + 'T00:00:00Z') / 60_000) + (hour - 1) * 60; // ora di Roma in inverno
  const { id: providerId } = store.availability.addProvider('Dott. Obiettivo');
  store.availability.saveProvider({ ...store.availability.providers().find(item => item.id === providerId), hourlyGoalCents: 10_000 });
  store.availability.addWindow({ kind: 'shift', providerId, operatoryId: null, startMinute: at(day, 9), endMinute: at(day, 13), reason: '', blocking: 1 });

  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Pia', lastName: 'Piano' } });
  const plan = store.treatment.create(patient.id, { title: 'Restauro', lines: [{ code: 'DEMO-RESTAURO', tooth: '16', priority: 'normal', quantity: 2 }] });
  store.treatment.accept(patient.id, { planId: plan.id, version: 1 });
  const { appointment } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: at(day, 9), pattern: 'XXXXXX', providerId } });
  store.workflow.assign(appointment.id, appointment.version, plan.id);
  const cents = 2 * store.treatment.list(patient.id)[0].lines[0].unitCents;
  const euro = value => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(value / 100);

  await page.goto('/');
  await page.locator('#date').fill(day);
  const panel = page.locator('#day-production');
  await panel.waitFor();
  await panel.locator('summary').click();
  const share = Math.round(cents * 100 / 40_000);
  assert.equal(await panel.locator('[data-total]').textContent(),
    `Produzione ${euro(cents)} su un obiettivo di ${euro(40_000)} (${share}%): programmata ${euro(cents)}, eseguita ${euro(0)}.`);
  assert.deepEqual(await panel.locator('tbody tr').first().locator('th, td').allTextContents(),
    ['Dott. Obiettivo', euro(cents), euro(0), euro(cents), `${euro(40_000)} (${share}%)`]);
  assert.equal(await panel.locator('meter').isVisible(), true);

  // Con il filtro di un altro operatore il riquadro mostra solo le sue righe: nessun obiettivo.
  const { id: otherId } = store.availability.addProvider('Dott. Altro');
  await page.locator('#date').fill(addDays(day, 1));
  await page.locator('#date').fill(day);
  await panel.waitFor();
  await page.locator('#agenda-provider').selectOption(otherId);
  assert.match(await panel.locator('[data-total]').textContent(), /Nessun obiettivo per i turni del giorno/);
  assert.equal(await panel.locator('table').isHidden(), true);

  // Nella vista settimanale il riquadro non compare.
  await page.locator('#week-view').click();
  await page.locator('#agenda-week').waitFor();
  assert.equal(await panel.isHidden(), true);
  assert.deepEqual(errors, []);
});
