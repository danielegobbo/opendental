import assert from 'node:assert/strict';
import test from 'node:test';
import { openActions, startDemo, today } from './harness.mjs';

test('filters and exports outstanding claims and opens the selected claim', async context => {
  const { page, store, errors } = await startDemo(context);
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Sospesa' });
  const coverage = store.insurance.add(patient.id, { insurer: 'Fondo sintetico', coverageBps: 8000, validFrom: today() });
  const charge = store.account.add(patient.id, { kind: 'debit', amountCents: 20000, date: today(), label: 'Prestazione sintetica' });
  const claimId = store.insurance.createClaim(patient.id, { coverageId: coverage.id, entryIds: [charge.id] });
  store.insurance.changeClaimStatus(patient.id, claimId, { action: 'send', version: 1 });

  await page.goto('/');
  await page.locator('#reports-module').click();
  await page.locator('#reports-type').selectOption('outstanding-claims');
  const row = page.locator('#reports-analytic-rows tr');
  await row.getByText('Fondo sintetico').waitFor();
  assert.match(await row.innerText(), /Sospesa Ada.*160,00/s);

  await page.locator('#reports-claims-insurer').selectOption('Fondo sintetico');
  await openActions(page);
  const download = page.locator('#reports-download');
  await page.waitForFunction(() => new URL(document.querySelector('#reports-download').href).searchParams.has('insurer'));
  const csv = await page.request.get(await download.getAttribute('href'));
  assert.equal(csv.status(), 200);
  assert.match(await csv.text(), /Sospesa Ada;Fondo sintetico;Inviata/);

  await row.getByRole('button', { name: 'Apri la pratica di Sospesa Ada' }).click();
  const claim = page.locator('#insurance-claim-list [data-claim="' + claimId + '"]');
  await claim.waitFor();
  await page.waitForFunction(id => document.activeElement?.dataset.claim === id, claimId);
  assert.deepEqual(errors, []);
});
