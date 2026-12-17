import assert from 'node:assert/strict';
import test from 'node:test';
import { weekStart } from '../modules/agenda/public/agenda-planning.mjs';
import { dayRange, zonedMinute } from '../modules/agenda/public/studio-zone.mjs';
import { selectPatient, startDemo, today } from './harness.mjs';

test('ricorda la vista dello studio e propone la durata e l’avviso configurati', async context => {
  const { store, page, api, errors } = await startDemo(context);
  const provider = store.availability.addProvider('Operatore sintetico');
  store.studio.agendaViews.save({
    name: 'Vista sintetica', position: 1, operatoryIds: ['chair-b', 'chair-a'], providerIds: [provider.id],
    minutesPerRow: 10, cardFields: ['patient', 'duration', 'phone'],
  });
  store.studio.agendaPreferences.save({
    ...store.studio.agendaPreferences.get(), defaultDuration: 45, warnOutsideHours: true, weekStartsOn: 'sunday',
  });
  const { patient } = await api('/api/patients', {
    method: 'POST', body: { firstName: 'Eva', lastName: 'Sintetica', phone: '5550100' },
  });
  const day = today();
  const shift = dayRange(day, 'Europe/Rome');
  store.availability.addWindow({ kind: 'shift', providerId: provider.id, operatoryId: null,
    startMinute: shift.start, endMinute: shift.end, reason: '', blocking: 1 });
  const { appointment } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, providerId: provider.id, operatoryId: 'chair-b',
    startMinute: zonedMinute(day, 600, 'Europe/Rome'), pattern: 'XXXXXXXXXXXX',
  } });
  await page.goto('/');
  const selector = page.locator('#agenda-view-select');
  await selector.selectOption({ label: 'Vista sintetica' });
  await page.locator('.agenda-grid__viewport[data-pixels-per-minute="0.6"]').waitFor();
  assert.deepEqual(await page.locator('.agenda-grid__track').evaluateAll(nodes => nodes.map(node => node.dataset.operatoryId)), ['chair-b', 'chair-a']);
  const card = page.locator('.agenda-grid__event[data-appointment-id="' + appointment.id + '"]');
  assert.match(await card.textContent(), /60 min/);
  assert.match(await card.textContent(), /5550100/);
  await page.reload();
  await page.locator('.agenda-grid__viewport[data-pixels-per-minute="0.6"]').waitFor();
  assert.match(await selector.inputValue(), /^studio:/);
  await selectPatient(page, 'Eva');
  await page.locator('#new-appointment').click();
  assert.equal(await page.locator('#duration').inputValue(), '45');
  await page.locator('#appointment-time').fill('07:30');
  await page.locator('#agenda-opening-warning').waitFor();
  await page.locator('#save-appointment').click();
  await page.locator('#appointment-dialog').waitFor({ state: 'hidden' });
  await page.locator('#feedback').filter({ hasText: 'fuori dall’orario di apertura' }).waitFor();
  await page.locator('#week-view').click();
  await page.locator('#selected-day').filter({ hasText: 'Settimana del' }).waitFor();
  const sunday = new Intl.DateTimeFormat('it-IT', { dateStyle: 'full', timeZone: 'UTC' })
    .format(new Date(weekStart(day, 'sunday') + 'T00:00:00Z'));
  assert.match(await page.locator('#selected-day').textContent(), new RegExp(sunday));
  assert.deepEqual(errors, []);
});
