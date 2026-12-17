import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays } from '../modules/agenda/public/studio-zone.mjs';
import { selectPatient, startDemo, today } from './harness.mjs';

// Predefiniti della poltrona (G01) e schema e prestazioni del tipo di appuntamento (G02) nel dialogo dell'appuntamento.
test('booking uses the chair defaults and the type schema, completion proposes the type procedures', async context => {
  const { page, api, errors, store } = await startDemo(context);
  const day = addDays(today(), -1);
  const at = hour => Math.floor(Date.parse(day + 'T00:00:00Z') / 60_000) + (hour - 1) * 60; // ora di Roma in inverno
  const dentist = store.availability.addProvider('Dott. Poltrona').id;
  const hygienist = store.availability.addProvider('Igienista Ida').id;
  store.availability.saveProvider({ ...store.availability.providers().find(item => item.id === hygienist), role: 'hygienist' });
  for (const id of [dentist, hygienist]) {
    store.availability.addWindow({ kind: 'shift', providerId: id, operatoryId: null, startMinute: at(0), endMinute: at(24), reason: '', blocking: 1 });
  }
  const chair = store.studio.operatories.list().find(item => item.id === 'chair-b');
  store.studio.operatories.save({ id: 'chair-b', name: '', position: chair.position, version: chair.version, providerId: dentist, hygienistId: hygienist });
  const typeId = store.studio.appointmentTypes.save({ name: 'Igiene completa', minutes: 60, color: '#2f6f9f', assistantBefore: 10, assistantAfter: 5,
    procedureCodes: ['DEMO-RESTAURO'] });
  await api('/api/patients', { method: 'POST', body: { firstName: 'Tina', lastName: 'Tipo' } });

  await page.goto('/');
  await selectPatient(page, 'Tipo');
  await page.locator('#new-appointment').click();
  const dialog = page.locator('#appointment-dialog');
  assert.equal(await dialog.locator('#appointment-provider').inputValue(), '', 'the first chair has no defaults');
  await dialog.locator('#operatory').selectOption('chair-b');
  assert.equal(await dialog.locator('#appointment-provider').inputValue(), dentist);
  assert.equal(await dialog.locator('#appointment-hygienist').inputValue(), hygienist);
  await dialog.locator('#appointment-type').selectOption(typeId);
  assert.deepEqual([await dialog.locator('#duration').inputValue(), await dialog.locator('#assistant-before').inputValue(),
    await dialog.locator('#assistant-after').inputValue()], ['60', '10', '5']);
  await dialog.locator('#appointment-date').fill(day);
  await dialog.locator('#appointment-time').fill('10:00');
  await dialog.locator('#save-appointment').click();
  await dialog.waitFor({ state: 'hidden' });
  const [visit] = store.agendaList(at(0), at(24));
  assert.deepEqual([visit.providerId, visit.hygienistId, visit.pattern], [dentist, hygienist, '//XXXXXXXXX/']);

  await page.locator('#date').fill(day);
  await page.locator('#agenda-grid [data-appointment-id="' + visit.id + '"]').click();
  await page.getByRole('button', { name: 'Prestazioni appuntamento appuntamento di Tina Tipo' }).click();
  const treatment = page.locator('#visit-treatment-dialog');
  await treatment.locator('#visit-treatment-extra-list li').first().waitFor();
  assert.match(await treatment.locator('#visit-treatment-extra-list').textContent(), /DEMO-RESTAURO|Restauro/i);
  assert.deepEqual(errors, []);
});
