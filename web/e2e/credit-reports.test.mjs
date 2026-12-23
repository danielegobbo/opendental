import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays } from '../modules/agenda/public/studio-zone.mjs';
import { startDemo, today } from './harness.mjs';

// Dati sintetici: bozze dal report degli addebiti senza pratica, lavorazione in serie ed elenchi di crediti e piani.
const shot = async (locator, name) => process.env.SHOT_DIR && locator.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png' });

test('creates drafts from uncovered charges, assigns the work on claims and reads the credit reports', async context => {
  const { page, store, errors } = await startDemo(context);
  page.setDefaultTimeout(15_000);
  const day = today();
  const [ada, bea] = ['Ada', 'Bea'].map(firstName => store.patientRegistry.register({ firstName, lastName: 'Crediti', birthDate: '1980-01-01' }));
  for (const [person, unitCents] of [[ada, 10_000], [bea, 5_000]]) {
    store.insurance.add(person.id, { insurer: 'Fondo Demo', policy: 'POL-1', coverageBps: 8000, validFrom: addDays(day, -300) });
    store.account.recordCompletedCharge(person.id, { code: 'DEMO-VISITA', label: 'Visita', date: day, quantity: 1, unitCents });
  }
  store.account.add(ada.id, { kind: 'payment', amountCents: 2_500, date: day, label: 'Acconto', method: 'cash', prepayment: true });

  await page.goto('/');
  await page.locator('#reports-module').click();
  const panel = page.locator('#reports-section');
  const rows = panel.locator('#reports-analytic-rows tr');
  const type = panel.locator('#reports-type');
  await panel.getByText('Report aggiornato.').waitFor();

  // Le bozze si creano per gli addebiti scelti, che poi escono dal report.
  await type.selectOption('unclaimed-procedures');
  await rows.nth(1).waitFor();
  const create = panel.getByRole('button', { name: /^Crea bozze dagli addebiti selezionati/ });
  assert.equal(await create.isDisabled(), true);
  await panel.getByLabel('Seleziona l’addebito di Crediti Ada').check();
  await shot(panel, 'unclaimed');
  await create.click();
  await panel.getByText('Bozze create: 1. Pazienti con errori: 0.').waitFor();
  assert.equal(await rows.count(), 1);
  await panel.getByLabel('Seleziona l’addebito di Crediti Bea').check();
  await create.click();
  await panel.locator('#reports-analytic-empty').waitFor();
  assert.equal(await create.count(), 0);

  // Stato di lavorazione assegnato in serie dall'elenco delle pratiche.
  await page.locator('#insurance-module').click();
  const list = page.locator('.insurance-worklist').first();
  await list.getByLabel('Seleziona tutti').check();
  const apply = list.getByRole('button', { name: 'Aggiorna lavorazione' });
  assert.equal(await apply.isDisabled(), true);
  await list.locator('[data-work-status]').selectOption({ label: 'Da verificare' });
  await shot(list, 'claim-work-bulk');
  await apply.click();
  await list.getByText('Pratiche aggiornate: 2').waitFor();
  assert.equal(await list.locator('tbody').getByText('Da verificare').count(), 2);

  // L'elenco di lavorazione si filtra; gli altri report cambiano filtri e colonne.
  await page.locator('#reports-module').click();
  await type.selectOption('claim-work');
  await panel.getByRole('cell', { name: 'Da verificare' }).first().waitFor();
  assert.equal(await rows.count(), 2);
  await shot(panel, 'claim-work');
  await panel.locator('[data-filter="workStatus"]').selectOption('none');
  await panel.locator('#reports-analytic-empty').waitFor();
  await panel.locator('[data-filter="workStatus"]').selectOption('');
  await rows.nth(1).waitFor();
  const opener = panel.locator('#reports-analytic-rows button').first();
  await type.selectOption('unearned-income');
  await panel.locator('#reports-analytic-totals').getByText('25,00').first().waitFor();
  await shot(panel, 'unearned');
  await type.selectOption('patient-aging');
  await panel.locator('#reports-analytic-totals').getByText('125,00').first().waitFor();
  await shot(panel, 'patient-aging');
  await type.selectOption('claim-work');
  await panel.getByRole('cell', { name: 'Da verificare' }).first().waitFor();
  await opener.click();
  await page.locator('#insurance-claim-list > li').first().waitFor();
  assert.deepEqual(errors, []);
});
