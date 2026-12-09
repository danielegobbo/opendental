import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

test('visit to invoice: complete a planned visit, charge it, issue the invoice and download FatturaPA XML', async context => {
  const { page, api, errors } = await startDemo(context);
  const { patient } = await api('/api/patients', { method: 'POST', body: {
    firstName: 'Ana', lastName: 'Prova', birthDate: '1990-01-01', phone: '5550001',
    address: 'Via Roma 1', postalCode: '20100', city: 'Milano', country: 'IT',
  } });
  const base = '/api/patients/' + patient.id;
  const created = await api(base + '/treatment', { method: 'POST', body: { title: 'Piano E2E', lines: [
    { code: 'DEMO-RESTAURO', tooth: '16', priority: 'normal', quantity: 1, unitCents: 9000 },
  ] } });
  const plan = created.plans?.[0] ?? created.plan ?? created;
  await api(base + '/treatment', { method: 'PATCH', body: { planId: plan.id, version: plan.version } });
  const minute = Math.floor(Date.parse(today() + 'T15:00:00Z') / 60_000);
  await api('/api/agenda', { method: 'POST', body: { patientId: patient.id, operatoryId: 'chair-a', startMinute: minute, pattern: 'XXXX' } });

  await page.goto('/');
  await selectPatient(page, 'Ana');
  await page.getByRole('button', { name: /^Azioni per Ana Prova/ }).click();
  await page.getByRole('button', { name: 'Prestazioni appuntamento appuntamento di Ana Prova' }).click();
  const dialog = page.locator('#visit-treatment-dialog');
  await dialog.locator('#visit-treatment-plan').selectOption({ label: 'Piano E2E' });
  await dialog.locator('#visit-treatment-save').click();
  await assert.doesNotReject(dialog.getByText('Collegamento del piano aggiornato.').waitFor());
  await dialog.locator('#visit-treatment-complete').click();
  await dialog.getByText('Appuntamento completato.', { exact: false }).waitFor();
  await dialog.locator('#visit-treatment-close').click();

  await page.locator('#account-module').click();
  await page.getByRole('button', { name: /^Addebita 90,00/ }).click();
  await page.locator('#account-invoiceable input').first().waitFor();
  await page.locator('#account-invoiceable input').check();
  await page.locator('#account-invoice-tax').fill('PRVNAA90A41F205X');
  await page.locator('#account-invoice-form button[type="submit"]').click();
  await page.locator('#account-invoice-feedback').getByText('Fattura emessa.').waitFor();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'FatturaPA XML' }).click()]);
  assert.match(download.suggestedFilename(), /^IT01234567890_[0-9A-Z]{5}\.xml$/);
  const xml = await (await download.createReadStream()).toArray().then(chunks => Buffer.concat(chunks).toString('utf8'));
  for (const fragment of ['<TipoDocumento>TD01</TipoDocumento>', '<CodiceFiscale>PRVNAA90A41F205X</CodiceFiscale>',
    '<CAP>20100</CAP>', '<ImportoTotaleDocumento>90.00</ImportoTotaleDocumento>', '<BolloVirtuale>SI</BolloVirtuale>']) {
    assert.ok(xml.includes(fragment), fragment);
  }

  await page.locator('#clinical-module').click();
  await page.locator('button[data-tooth="16"]').waitFor();
  assert.match(await page.locator('button[data-tooth="16"]').getAttribute('aria-label'), /prestazioni registrate: 1/);
  assert.deepEqual(errors, []);
});
