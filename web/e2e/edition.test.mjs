import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

// «Invio simulato» resta: segnala che manca il gateway SMS o e-mail.
const demoWords = /dimostrativ|fittizi|pagamento simula[td]o|Demo ·|demonstra|fict[ií]ci/i;
const localAuth = { session: () => ({ sub: 'local:admin', name: 'Dott. Prova', roles: ['amministratore', 'clinico', 'reception', 'contabilita', 'esportazione'] }) };

for (const [language, payment, caution] of [
  ['it-IT', 'Pagamento', 'Documento senza valore fiscale.'], ['pt-PT', 'Pagamento', 'Documento sem valor fiscal.'],
]) {
  test('production mode shows no demo texts on screens and prints in ' + language, async context => {
    const { page, store, errors } = await startDemo(context, { localAuth, production: true });
    const ada = store.patients.create({ firstName: 'Ada', lastName: 'Produzione' });
    store.account.add(ada.id, { kind: 'debit', amountCents: 5000, date: today(), label: 'Prova' });
    store.account.add(ada.id, { kind: 'payment', amountCents: 2000, date: today(), label: 'Prova' });
    await page.goto('/?lang=' + language);
    assert.equal(await page.locator('.demo').isVisible(), false);
    await page.evaluate(() => {
      const open = window.open.bind(window);
      window.open = (...args) => {
        const popup = open(...args);
        popup.print = () => { popup.document.body.dataset.printed = 'yes'; };
        return popup;
      };
      window.print = () => {};
    });
    await selectPatient(page, 'Ada');

    // Tutto il testo del documento, comprese finestre e sezioni chiuse, in ogni modulo aperto.
    const modules = await page.locator('button[id$="-module"]').evaluateAll(buttons => buttons.map(button => button.id));
    assert.ok(modules.length >= 14);
    for (const id of modules) {
      await page.locator('#' + id).click();
      await page.waitForLoadState('networkidle');
      const text = await page.evaluate(() => document.body.textContent);
      assert.doesNotMatch(text, demoWords, id + ': ' + text.match(new RegExp('.{0,60}(?:' + demoWords.source + ').{0,60}', 'i'))?.[0]);
      if (process.env.OPENDENTAL_E2E_SHOTS) await page.screenshot({ path: process.env.OPENDENTAL_E2E_SHOTS + '/' + language + '-' + id + '.png' });
    }

    await page.locator('#account-module').click();
    assert.equal(await page.locator('option[value="payment"]').first().textContent(), payment);
    const [statement] = await Promise.all([page.waitForEvent('popup'), page.locator('#account-statement button[type="submit"]').click()]);
    await statement.locator('body[data-printed="yes"]').waitFor();
    const printed = await statement.locator('body').innerText();
    assert.ok(printed.includes(caution), printed);
    assert.doesNotMatch(printed, demoWords);
    await statement.close();
    assert.deepEqual(errors, []);
  });
}
