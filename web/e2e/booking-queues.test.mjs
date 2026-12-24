import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays } from '../modules/agenda/public/studio-zone.mjs';
import { openActions, startDemo, today } from './harness.mjs';

test('prenota un piano accettato e due richiami consecutivi dall’interfaccia', async t => {
  const { page, store, errors } = await startDemo(t);
  const person = firstName => store.patients.create({ firstName, lastName: 'Sintetico' });
  const planPatient = person('Ada');
  const first = person('Bruno');
  const second = person('Cleo');
  const plan = store.treatment.create(planPatient.id, { title: 'Piano sintetico', lines: [
    { code: 'DEMO-IGIENE', quantity: 1, priority: 'normal' },
  ] });
  store.treatment.accept(planPatient.id, { planId: plan.id, version: 1 });
  store.patientHouseholds.create(first.id);
  store.patientHouseholds.change(first.id, { action: 'add', memberId: second.id, version: 1 });
  const firstRecall = store.recalls.addRecall(first.id, { title: 'Igiene Bruno', dueDate: today(), duration: 20 });
  store.recalls.addRecall(second.id, { title: 'Igiene Cleo', dueDate: today(), duration: 45 });
  let date = addDays(today(), 1);
  while (new Date(date).getUTCDay() % 6 === 0) date = addDays(date, 1);

  await page.goto('/');
  await openActions(page);
  await page.locator('#planned-open').click();
  await page.locator('#planned-dialog').getByRole('button', { name: 'Prenota', exact: true }).click();
  await page.getByText(/Piano di cura: Piano sintetico/).waitFor();
  await page.locator('#appointment-date').fill(date);
  await page.locator('#save-appointment').click();
  await page.getByText('Appuntamento prenotato e collegato al piano.').waitFor();
  assert.equal(store.planned().length, 0);

  await page.locator('#recalls-module').click();
  await page.getByRole('button', { name: 'Prenota il richiamo di Bruno Sintetico' }).click();
  await page.locator('#household-recall-open').click();
  const household = page.locator('#household-recall-dialog');
  await household.locator('input[name=date]').fill(date);
  await household.getByRole('button', { name: 'Cerca fasce consecutive' }).click();
  await household.locator('#household-recall-results').getByText(/Cleo Sintetico.*45 min/).waitFor();
  await household.getByRole('button', { name: 'Prenota per il nucleo', exact: true }).click();
  await page.getByText('Appuntamenti del nucleo prenotati.').waitFor();
  const [a] = store.listByPatient(first.id);
  const [b] = store.listByPatient(second.id);
  assert.equal(a.startMinute + 20, b.startMinute);
  assert.deepEqual(store.recallBooking.candidates(first.id, firstRecall.id), []);
  assert.deepEqual(errors, []);
});
