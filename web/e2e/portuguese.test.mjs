import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { openActions, selectPatient, startDemo, today } from './harness.mjs';

// Dati sintetici: metodi, storni e CSV nella lingua scelta; i valori registrati restano in italiano.
for (const [language, choice] of [['pt-PT', 'Profissionais (sem seleção: todos)'], ['pt-AO', 'Profissionais (sem selecção: todos)']]) {
  test('account, reversals and spreadsheet CSV in ' + language, async context => {
    const { page, store, errors } = await startDemo(context);
    page.setDefaultTimeout(15_000);
    const patient = store.patients.create({ firstName: 'Ada', lastName: 'Sintetica' }).id;
    const payment = store.account.add(patient, { kind: 'payment', method: 'cash', amountCents: 5_000, date: today(), label: 'Acconto libero' });
    store.account.reverse(patient, payment.id, { note: 'Prova' });
    await page.goto('/?lang=' + language);
    await selectPatient(page, 'Sintetica');
    await page.locator('#account-module').click();
    const account = page.locator('#account-section');
    await account.getByText('Estorno: Acconto libero').filter({ visible: true }).first().waitFor();
    await account.getByText('Pagamento simulado · Numerário', { exact: false }).filter({ visible: true }).first().waitFor();
    assert.equal(await account.getByText(/\bStorno:/).count(), 0);
    // Lo storno di un incasso ha un tipo proprio: non è un rimborso al paziente.
    const reversalRow = account.locator('.account-ledger tbody tr').filter({ hasText: 'Estorno: Acconto libero' });
    assert.match(await reversalRow.locator('td').nth(1).innerText(), /^Estorno( ·|$)/);
    assert.deepEqual(await account.locator('#account-method option').allTextContents(), ['Não indicado', 'Numerário', 'Cartão', 'Transferência', 'Cheque', 'Outro']);

    await page.locator('#reports-module').click();
    const reports = page.locator('#reports-section');
    const download = async (type, text) => {
      await reports.locator('#reports-type').selectOption(type);
      await reports.locator('#reports-analytic-rows').getByText(text).first().waitFor();
      await openActions(page);
      const [file] = await Promise.all([page.waitForEvent('download'), page.locator('#reports-download').click()]);
      return readFile(await file.path(), 'utf8');
    };
    assert.match(await download('payments', 'Numerário'), /\r\nNumerário;/);
    assert.match(await download('income-daily', 'Estorno: Acconto libero'), /;Estorno: Acconto libero;/);
    assert.equal(await reports.locator('#reports-providers legend').innerText(), choice);
    assert.equal(store.account.get(patient).entries.some(entry => entry.label === 'Storno: Acconto libero'), true);
    assert.deepEqual(errors, []);
  });
}
