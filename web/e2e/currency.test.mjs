import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

const euros = /\bEUR\b|€|\beuros?\b/;
const localAuth = { session: () => ({ sub: 'local:admin', name: 'Dott. Prova', roles: ['amministratore', 'clinico', 'reception', 'contabilita', 'esportazione'] }) };
// Il testo della pagina senza il menu della valuta, che elenca anche l'euro.
const pageText = page => page.evaluate(() => {
  const copy = document.body.cloneNode(true);
  copy.querySelector('#studio-currency')?.remove();
  return copy.textContent;
});
const shot = (page, name) => process.env.OPENDENTAL_E2E_SHOTS && page.screenshot({ path: process.env.OPENDENTAL_E2E_SHOTS + '/' + name + '.png', fullPage: true });

test('the administrator chooses the kwanza before recording amounts and then the choice is locked', async context => {
  const { page, store, errors } = await startDemo(context, { localAuth });
  await page.goto('/');
  const openSettings = async () => {
    await page.locator('#tables-module').click();
    await page.locator('#studio-settings summary').click();
    await page.locator('#studio-currency-note:not(:empty)').waitFor();
  };
  await openSettings();
  const currency = page.locator('#studio-currency');
  assert.equal(await currency.inputValue(), 'EUR');
  assert.equal(await currency.isEnabled(), true);
  const messages = [];
  let accept = false;
  page.on('dialog', dialog => { messages.push(dialog.message()); return accept ? dialog.accept() : dialog.dismiss(); });
  const save = page.locator('#studio-settings-form button[type="submit"]');

  await currency.selectOption('AOA');
  await save.click();
  assert.equal(store.studio.settings.get().currency, 'EUR', 'senza conferma non cambia nulla');
  accept = true;
  await Promise.all([page.waitForEvent('load'), save.click()]);
  assert.deepEqual(messages, Array(2).fill('Attenzione: gli importi del listino non vengono convertiti, cambia solo la valuta. Confermi Kwanza angolano (Kz)?'));
  assert.equal(store.studio.settings.get().currency, 'AOA');
  assert.equal(await page.locator('html').getAttribute('data-currency'), 'AOA');

  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Kwanza' });
  store.account.add(patient.id, { kind: 'debit', amountCents: 2_500_000, date: today(), label: 'Prova' });
  await openSettings();
  assert.equal(await currency.inputValue(), 'AOA');
  assert.equal(await currency.isDisabled(), true);
  assert.match(await page.locator('#studio-currency-note').textContent(), /contiene già importi/);
  await shot(page, 'impostazioni');
  assert.deepEqual(errors, []);
});

for (const [language, label, plan] of [['it-IT', 'Prezzo unitario (Kz)', 'Piano'], ['pt-AO', 'Preço unitário (Kz)', 'Plano']]) {
  test('a kwanza studio shows no euros on screens and prints in ' + language, async context => {
    const { page, store, errors } = await startDemo(context, { localAuth });
    store.studio.settings.save({ timeZone: 'Africa/Luanda', currency: 'AOA', version: 1 });
    const ada = store.patients.create({ firstName: 'Ada', lastName: 'Kwanza' });
    const entry = store.account.add(ada.id, { kind: 'debit', amountCents: 1_234_567_890, date: today(), label: 'Prova' });
    store.account.add(ada.id, { kind: 'payment', amountCents: 2_500_000, date: today(), label: 'Prova' });
    store.account.invoices.create(ada.id, { entryIds: [entry.id], date: today() });
    store.treatment.create(ada.id, { title: plan, lines: [{ code: 'DEMO-VISITA', quantity: 1, priority: 'normal', unitCents: 15_000_000_000 }] });
    await page.goto('/?lang=' + language);
    await page.evaluate(() => {
      const open = window.open.bind(window);
      window.open = (...args) => {
        const popup = open(...args);
        popup.print = () => { popup.document.body.dataset.printed = 'yes'; };
        return popup;
      };
    });
    await selectPatient(page, 'Ada');
    const modules = await page.locator('button[id$="-module"]').evaluateAll(buttons => buttons.map(button => button.id));
    for (const id of modules) {
      await page.locator('#' + id).click();
      await page.waitForLoadState('networkidle');
      const text = await pageText(page);
      assert.doesNotMatch(text, euros, id + ': ' + text.match(new RegExp('.{0,60}(?:' + euros.source + ').{0,60}'))?.[0]);
      await shot(page, language + '-' + id);
    }

    // Conto: importi con «Kz», nessuna FatturaPA e stampa dell'estratto conto.
    await page.locator('#account-module').click();
    await page.locator('#account-invoices li').first().waitFor();
    assert.match((await page.locator('#account-invoices').innerText()).replace(/[\u00a0\u202f]/g, ' '), /12[. ]345[. ]678,90 Kz/);
    assert.doesNotMatch(await page.locator('#account-invoices').innerText(), /FatturaPA/);
    for (const id of ['account-sdi', 'account-invoice-hint', 'account-invoice-code', 'account-invoice-pec']) assert.equal(await page.locator('#' + id).isVisible(), false, id);
    const [statement] = await Promise.all([page.waitForEvent('popup'), page.locator('#account-statement button[type="submit"]').click()]);
    await statement.locator('body[data-printed="yes"]').waitFor();
    const printed = (await statement.locator('body').innerText()).replace(/[\u00a0\u202f]/g, ' ');
    assert.match(printed, /12[. ]345[. ]678,90 Kz/);
    assert.doesNotMatch(printed, euros);
    await statement.close();

    // Report: il riquadro tiene l'importo su una riga e l'asse del grafico non taglia le cifre.
    await page.locator('#reports-module').click();
    await page.locator('#reports-chart .reports-axis').first().waitFor();
    assert.deepEqual(await page.evaluate(() => {
      const plot = document.querySelector('#reports-chart svg').getBoundingClientRect();
      const lines = [...document.querySelectorAll('.reports-summary dd')].filter(node => /Kz/.test(node.textContent)).map(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getClientRects().length;
      });
      return { cards: lines.length > 0 && lines.every(count => count === 1),
        axis: [...document.querySelectorAll('#reports-chart .reports-axis')].every(node => node.getBoundingClientRect().left >= plot.left) };
    }), { cards: true, axis: true });
    await shot(page, language + '-report');

    // Piano di cura: un prezzo da 150 milioni di kwanza, oltre il limite in euro, si scrive e si salva.
    await page.locator('#treatment-module').click();
    await page.waitForLoadState('networkidle');
    await page.locator('#treatment-new').click();
    await page.locator('#treatment-name').fill('Prova');
    await page.locator('#treatment-draft-lines [name="code"]').selectOption('DEMO-VISITA');
    const price = page.locator('#treatment-draft-lines label').filter({ has: page.locator('[name="price"]') });
    assert.ok((await price.textContent()).includes(label));
    await price.locator('input').fill('150000000,00');
    await page.locator('#treatment-form button[type="submit"]').click();
    await page.locator('.treatment-plan').filter({ hasText: 'Prova' }).waitFor();
    assert.equal(store.treatment.list(ada.id).filter(item => item.title === 'Prova')[0].totalCents, 15_000_000_000);
    assert.deepEqual(errors, []);
  });
}
