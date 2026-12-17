import assert from 'node:assert/strict';
import test from 'node:test';
import { zonedMinute } from '../modules/agenda/public/studio-zone.mjs';
import { startDemo, today } from './harness.mjs';

test('saves an appointment rule in Tables and shows a non-blocking insurance warning when linking a plan', async t => {
  const localAuth = { session: () => ({ sub: 'synthetic', name: 'Verifica',
    roles: ['amministratore', 'clinico', 'reception', 'contabilita'] }) };
  const { page, api, store, errors } = await startDemo(t, { localAuth });
  page.setDefaultTimeout(15_000);
  const date = today();
  const patientId = store.patients.create({ firstName: 'Ada', lastName: 'Sintetica' }).id;
  const code = 'DEMO-IGIENE';
  const plan = store.treatment.create(patientId, {
    title: 'Igiene sintetica', lines: [{ code, quantity: 2, priority: 'normal' }],
  });
  store.treatment.accept(patientId, { planId: plan.id, version: plan.version });
  store.carriers.save({ code: 'FONDO', name: 'Fondo sintetico' });
  store.insurance.plans.savePlan({ carrierCode: 'FONDO', name: 'Piano sintetico', coverageBps: 10000,
    eligibilityRules: [{ code, annualQuantity: 1 }] });
  store.insurance.add(patientId, { sharedPlanId: store.insurance.plans.list()[0].id, validFrom: date });
  const { appointment } = await api('/api/agenda', { method: 'POST', body: {
    patientId, startMinute: zonedMinute(date, 600, 'Europe/Rome'), operatoryId: 'chair-a', pattern: 'XXXX',
  } });

  await page.goto('/');
  await page.locator('#tables-module').click();
  const rules = page.locator('#studio-appointment-rules');
  await rules.locator('summary').click();
  await rules.getByLabel('Nome', { exact: true }).fill('Igiene');
  await rules.getByLabel('Codice iniziale').fill(code);
  await rules.getByRole('button', { name: 'Salva regola' }).click();
  await rules.getByRole('listitem').getByText('Igiene · DEMO-IGIENE · Blocca la doppia prenotazione').waitFor();

  await page.locator('#agenda-module').click();
  await page.locator('#date').fill(date);
  await page.locator('[data-appointment-id="' + appointment.id + '"]').click();
  await page.getByRole('button', { name: 'Prestazioni appuntamento appuntamento di Ada Sintetica' }).click();
  const dialog = page.locator('#visit-treatment-dialog');
  await dialog.locator('#visit-treatment-plan').selectOption({ label: plan.title });
  await dialog.locator('#visit-treatment-save').click();
  const warning = dialog.getByRole('status').filter({ hasText: 'Fondo sintetico' });
  await warning.getByText('DEMO-IGIENE · Fondo sintetico · Limite annuale di prestazioni superato.').waitFor();
  assert.equal((await api('/api/agenda/' + appointment.id + '/treatment')).planId, plan.id);
  assert.deepEqual(errors, []);
});
