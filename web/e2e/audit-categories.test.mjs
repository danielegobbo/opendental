import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { startDemo } from './harness.mjs';

test('describes audit categories, filters events and exports the selected category', async context => {
  const password = randomBytes(18).toString('base64url');
  const localAuth = createLocalAuth([{
    username: 'e2e-audit', name: 'Operatore E2E', roles: ['amministratore', 'reception', 'contabilita'],
    passwordHash: await hashLocalPassword(password),
  }]);
  const { page, api, errors } = await startDemo(context, { localAuth });
  page.setDefaultTimeout(10_000);
  await page.goto('/');
  await page.waitForURL('**/login');
  await page.getByLabel('Nome utente').fill('e2e-audit');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL(url => url.pathname === '/');
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Audit' } });
  await api('/api/patients/' + patient.id);
  await api('/api/patients/' + patient.id + '/account');
  await page.locator('#audit-module').click();
  await page.locator('#audit-filters [name="targetId"]').fill(patient.id);
  const patientSummary = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/audit/summary' && url.searchParams.get('targetId') === patient.id;
  });
  await page.getByRole('button', { name: 'Filtra registro' }).click();
  await patientSummary;

  const summary = page.locator('#audit-categories');
  const accounting = summary.getByRole('row').filter({ hasText: 'Consultazione contabilità' });
  await accounting.locator('td').nth(2).filter({ hasText: /^1$/ }).waitFor();
  assert.ok(await accounting.getByText('Lettura di conti, estratti conto, rate e fatture.').isVisible());
  assert.equal(await accounting.locator('td').nth(2).textContent(), '1');
  const unused = summary.getByRole('row').filter({ hasText: 'Consultazione assicurazioni' });
  assert.equal(await unused.locator('td').nth(2).textContent(), '0');
  const events = page.locator('#audit-list');
  await events.getByText('Consultazione pazienti', { exact: true }).waitFor();
  await accounting.getByRole('button', { name: 'Filtra per categoria Consultazione contabilità' }).click();
  assert.equal(await page.locator('#audit-filters [name="category"]').inputValue(), 'account-view');
  await events.getByText('Consultazione contabilità', { exact: true }).waitFor();
  assert.equal(await events.getByRole('row').count(), 1);
  assert.equal(await events.getByText('account:read', { exact: true }).count(), 1);

  const download = page.locator('#audit-csv');
  await download.waitFor();
  const csv = await page.request.get(await download.getAttribute('href'));
  assert.equal(csv.status(), 200);
  const [header, entry, ...remaining] = (await csv.text()).trim().split('\r\n');
  assert.match(header, /,category,categoryLabel$/);
  assert.match(entry, /,account-view,Consultazione contabilità$/);
  assert.deepEqual(remaining, []);
  await page.getByRole('button', { name: 'Verifica integrità' }).click();
  await page.locator('#audit-integrity').getByText(/Catena integra/).waitFor();
  assert.deepEqual(errors, []);
});
