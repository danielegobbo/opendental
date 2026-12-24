import assert from 'node:assert/strict';
import test from 'node:test';
import { openActions, selectPatient, startDemo, today } from './harness.mjs';
import { localMinuteOfDay, timeOfDay } from '../modules/agenda/public/studio-zone.mjs';

test('visit without a plan, chart procedure void and broken visit rescheduling from the unscheduled list', async context => {
  const { page, api, errors } = await startDemo(context);
  const { patient } = await api('/api/patients', { method: 'POST', body: {
    firstName: 'Ana', lastName: 'Prova', birthDate: '1990-01-01', phone: '5550001' } });
  const base = '/api/patients/' + patient.id;
  const minute = Math.floor(Date.parse(today() + 'T07:00:00Z') / 60_000);
  await api('/api/agenda', { method: 'POST', body: { patientId: patient.id, operatoryId: 'chair-a', startMinute: minute, pattern: 'XXXX' } });
  const { appointment: broken } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-b', startMinute: minute + 60, pattern: 'XXXXXX' } });
  await api('/api/agenda/' + broken.id, { method: 'PATCH', body: { status: 'broken', version: broken.version } });
  await api(base + '/clinical/procedures', { method: 'POST', body: { code: 'DEMO-RESTAURO', tooth: '26', date: today() } });

  await page.goto('/');
  await page.locator('#date').fill(today());
  await selectPatient(page, 'Ana');
  await page.getByRole('button', { name: /^Azioni per Ana Prova/ }).first().click();
  await page.getByRole('button', { name: 'Prestazioni appuntamento appuntamento di Ana Prova' }).click();
  const dialog = page.locator('#visit-treatment-dialog');
  await dialog.getByText('Nessun piano accettato', { exact: false }).waitFor();
  await dialog.locator('#visit-treatment-code').selectOption('DEMO-RESTAURO');
  await dialog.locator('#visit-treatment-tooth').fill('16');
  await dialog.locator('#visit-treatment-surfaces').fill('mo');
  await dialog.locator('#visit-treatment-add').click();
  await dialog.locator('#visit-treatment-extra-list li').getByText('16 MO', { exact: false }).waitFor();
  await dialog.locator('#visit-treatment-complete').click();
  await dialog.getByText('Appuntamento completato.', { exact: false }).waitFor();
  await dialog.locator('#visit-treatment-close').click();

  await page.locator('#clinical-module').click();
  const wrong = page.locator('#clinical-procedure-log li').filter({ hasText: 'Dente 26' });
  await wrong.getByText('Da addebitare in Contabilità', { exact: false }).waitFor();
  await wrong.getByLabel('Motivo dell’annullamento').fill('Dente sbagliato');
  await wrong.getByRole('button', { name: 'Annulla prestazione' }).click();
  await wrong.getByText('Dente sbagliato', { exact: false }).waitFor();

  await page.locator('#account-module').click();
  await page.getByRole('button', { name: /^Addebita / }).first().waitFor();
  assert.equal(await page.getByRole('button', { name: /^Addebita / }).count(), 1, 'only the completed visit procedure is pending');

  await page.locator('#agenda-module').click();
  await openActions(page);
  await page.locator('#unscheduled-open').click();
  const list = page.locator('#unscheduled-dialog');
  await list.locator('li').filter({ hasText: 'Ana Prova' }).getByRole('button', { name: 'Riprogramma' }).click();
  await page.locator('#appointment-time').fill('16:00');
  await page.locator('#appointment-dialog button[type="submit"], #appointment-form button[type="submit"]').first().click();
  await page.locator('#feedback').getByText('Visita riprogrammata.').waitFor();
  const unscheduled = await api('/api/agenda/unscheduled');
  assert.deepEqual(unscheduled.appointments, []);
  const day = await api('/api/agenda?date=' + today());
  assert.ok(day.appointments.some(item => item.status === 'scheduled' && item.pattern === 'XXXXXX'
    && timeOfDay(localMinuteOfDay(item.startMinute, 'Europe/Rome')) === '16:00'));
  assert.deepEqual(errors, []);
});
