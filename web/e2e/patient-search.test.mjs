import assert from 'node:assert/strict';
import test from 'node:test';
import { startDemo } from './harness.mjs';

test('advanced patient search works while typing, filters guarantors and marks a patient inactive', async context => {
  const { page, api, errors } = await startDemo(context);
  const register = async body => {
    const response = await api('/api/patients', { method: 'POST', body });
    const profile = await api('/api/patients/' + response.patient.id + '?include=registration');
    return profile.patient;
  };
  const ada = await register({ firstName: 'Ada', lastName: 'Rossi', birthDate: '1980-05-04', phone: '5550101',
    email: 'ada@example.test', address: 'Via Roma 10', city: 'Torino', postalCode: '10100', reference: 'S-100' });
  const bruno = await register({ firstName: 'Bruno', lastName: 'Rossi', birthDate: '1985-06-05', phone: '5550102',
    email: 'bruno@example.test', address: 'Via Roma 20', city: 'Milano', postalCode: '20100', reference: 'S-200' });
  const guarantor = await register({ firstName: 'Gino', lastName: 'Garante', birthDate: '1970-01-02', phone: '5550103',
    email: 'gino@example.test', address: 'Via Po 1', city: 'Torino', postalCode: '10121', reference: 'G-1' });
  const relative = await register({ firstName: 'Figlio', lastName: 'Garante', birthDate: '2000-02-03', phone: '5550104',
    email: 'figlio@example.test', address: 'Via Po 1', city: 'Torino', postalCode: '10121', reference: 'G-2' });
  const household = await api('/api/patients/' + guarantor.id + '/household', { method: 'POST' });
  await api('/api/patients/' + guarantor.id + '/household', { method: 'PATCH',
    body: { action: 'add', memberId: relative.id, version: household.household.version } });

  await page.goto('/');
  await page.locator('#patients-module').click();
  assert.equal(await page.locator('#patient-search-live').isChecked(), true);
  await page.locator('#patient-advanced-search summary').click();
  await page.locator('#patient-search [name="lastName"]').fill('Rossi');
  await page.locator('#patient-search [name="city"]').fill('Torino');
  await page.waitForFunction(id => {
    const buttons = [...document.querySelectorAll('#patient-results button[data-patient]')];
    return buttons.length === 1 && buttons[0].dataset.patient === id;
  }, ada.id);
  assert.equal(await page.locator('button[data-patient="' + bruno.id + '"]').count(), 0);

  await page.locator('button[data-patient="' + ada.id + '"]').click();
  await page.locator('#patient-details').getByText('Numero paziente: ' + ada.patientNumber).waitFor();

  await page.locator('#patient-search [name="lastName"]').fill('Garante');
  await page.locator('#patient-search [name="city"]').fill('');
  await page.waitForFunction(([guarantor, relative]) => {
    const ids = [...document.querySelectorAll('#patient-results button[data-patient]')].map(button => button.dataset.patient);
    return ids.includes(guarantor) && ids.includes(relative);
  }, [guarantor.id, relative.id]);
  await page.locator('#patient-search-guarantor').check();
  await page.waitForFunction(id => {
    const buttons = [...document.querySelectorAll('#patient-results button[data-patient]')];
    return buttons.length === 1 && buttons[0].dataset.patient === id;
  }, guarantor.id);
  await page.locator('#patient-search-guarantor').uncheck();

  await page.locator('#patient-search [name="lastName"]').fill('');
  await page.locator('#patient-query').fill('Ada');
  await page.locator('button[data-patient="' + ada.id + '"]').waitFor();
  await page.locator('button[data-patient="' + ada.id + '"]').click();
  await page.locator('#inactive-patient').click();
  const statusDialog = page.locator('#patient-status-dialog');
  await statusDialog.locator('[data-save]').click();
  await statusDialog.waitFor({ state: 'hidden' });
  await page.locator('#patient-details').getByText('Inattivo').waitFor();
  await page.locator('#patient-search-filter').selectOption('inactive');
  await page.waitForFunction(id => {
    const ids = [...document.querySelectorAll('#patient-results button[data-patient]')].map(button => button.dataset.patient);
    return ids.length === 1 && ids[0] === id;
  }, ada.id);
  assert.equal(await page.locator('button[data-patient="' + bruno.id + '"]').count(), 0);
  assert.deepEqual(errors, []);
});
