import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

test('print a saved batch of patient statements and close the day with a deposit', async context => {
  const { page, api, errors } = await startDemo(context);
  const date = today();
  for (const [firstName, amountCents] of [['Ada', 4500], ['Bia', 3000]]) {
    const { patient } = await api('/api/patients', { method: 'POST', body: { firstName, lastName: 'Lotto' } });
    await api('/api/patients/' + patient.id + '/account', {
      method: 'POST', body: { kind: 'payment', date, amountCents, method: 'cash', label: 'Incasso di prova' },
    });
  }
  await page.goto('/');
  await page.locator('#account-module').click();
  await page.evaluate(() => {
    const open = window.open.bind(window);
    window.open = (...args) => {
      const popup = open(...args);
      popup.print = () => { popup.document.body.dataset.printed = 'yes'; };
      return popup;
    };
  });
  const batches = page.locator('#account-batches');
  await batches.getByText('Estratti conto in serie').click();
  await batches.getByRole('button', { name: 'Cerca conti' }).click();
  await batches.getByRole('checkbox', { name: 'Lotto Ada' }).check();
  await batches.getByRole('checkbox', { name: 'Lotto Bia' }).check();
  const [popup] = await Promise.all([
    page.waitForEvent('popup'), batches.getByRole('button', { name: 'Salva e stampa il lotto (2)' }).click(),
  ]);
  await popup.locator('body[data-printed="yes"]').waitFor();
  assert.equal(await popup.getByRole('heading', { name: 'Estratto conto' }).count(), 2);
  assert.ok(await popup.getByText('Paziente: Ada Lotto').isVisible());
  assert.ok(await popup.getByText('Paziente: Bia Lotto').isVisible());
  await popup.close();
  await batches.getByRole('button', { name: 'Ristampa' }).waitFor();

  const daily = page.locator('#account-daily-close');
  await daily.getByText('Chiusura giornaliera e versamenti').click();
  await daily.getByLabel('Versamento Contanti (EUR)').fill('60,00');
  await daily.getByLabel('Riferimento Contanti').fill('Distinta demo');
  await daily.getByRole('button', { name: 'Registra versamenti e chiudi giornata' }).click();
  await daily.getByText('Chiusura registrata.').waitFor();
  assert.equal((await api('/api/account/daily-close?date=' + date)).day.deposits[0].amountCents, 6000);
  assert.deepEqual(errors, []);
});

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

test('household payment: one payment split between two members, then reversed with a reason', async context => {
  const { page, api, errors } = await startDemo(context);
  const { patient: payer } = await api('/api/patients', { method: 'POST', body: { firstName: 'Ugo', lastName: 'Nucleo' } });
  const { patient: member } = await api('/api/patients', { method: 'POST', body: { firstName: 'Lia', lastName: 'Nucleo' } });
  const { household } = await api('/api/patients/' + payer.id + '/household', { method: 'POST', body: {} });
  await api('/api/patients/' + payer.id + '/household', { method: 'PATCH', body: { action: 'add', memberId: member.id, version: household.version } });

  await page.goto('/');
  await selectPatient(page, 'Ugo');
  await page.locator('#account-module').click();
  await page.locator('#account-household summary').click();
  const form = page.locator('#account-household-payment');
  await form.getByLabel('Quota di Ugo Nucleo').fill('30');
  await form.getByLabel('Quota di Lia Nucleo').fill('20,50');
  await page.locator('#account-household-total').getByText(/50,50/).waitFor();
  await form.getByRole('button', { name: 'Registra pagamento del nucleo' }).click();
  await page.locator('#account-household-feedback').getByText('Pagamento del nucleo registrato.').waitFor();
  const row = page.locator('#account-household-payments li').first();
  await row.getByText(/Quote: Ugo Nucleo 30,00.*Lia Nucleo 20,50/).waitFor();
  const shares = await api('/api/patients/' + member.id + '/account');
  assert.ok(shares.entries.some(entry => entry.kind === 'payment' && entry.amountCents === 2050));

  await row.getByRole('textbox').fill('Importo errato');
  await row.getByRole('button', { name: /^Storna pagamento RF-/ }).click();
  await page.locator('#account-household-feedback').getByText('Pagamento del nucleo stornato.').waitFor();
  await page.locator('#account-household-payments li').first().getByText(/Stornato il .*: Importo errato/).waitFor();
  assert.deepEqual(errors, []);
});
