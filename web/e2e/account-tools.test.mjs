import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

test('quick charges, split payment, prepayments, repeating charges, walkout and unpaid statement', async context => {
  const { page, store, errors } = await startDemo(context);
  const ada = store.patients.create({ firstName: 'Ada', lastName: 'Strumenti' });
  store.account.add(ada.id, { kind: 'debit', amountCents: 3000, date: today(), label: 'Controllo sintetico' });
  store.account.add(ada.id, { kind: 'debit', amountCents: 5000, date: today(), label: 'Otturazione sintetica' });

  await page.goto('/');
  await page.evaluate(() => {
    const open = window.open.bind(window);
    window.open = (...args) => {
      const popup = open(...args);
      popup.print = () => { popup.document.body.dataset.printed = 'yes'; };
      return popup;
    };
  });
  await selectPatient(page, 'Ada');
  await page.locator('#account-module').click();
  await page.locator('#account-balance-value').getByText('80,00').waitFor();

  // Prestazione rapida predefinita «Visita» (40,00).
  const quick = page.locator('#account-quick');
  await quick.getByRole('button', { name: 'Visita' }).click();
  await quick.getByText('Addebitato: Visita').waitFor();
  await page.locator('#account-balance-value').getByText('120,00').waitFor();

  // Pagamento ripartito su due addebiti.
  const split = page.locator('#account-split');
  await split.locator('summary').click();
  await split.getByLabel('Quota per Controllo sintetico').fill('30');
  await split.getByLabel('Quota per Otturazione sintetica').fill('20');
  await split.getByText('Quote: 50,00', { exact: false }).waitFor();
  await split.getByRole('button', { name: 'Registra pagamento ripartito' }).click();
  await split.getByText('Pagamento ripartito registrato.').waitFor();
  await page.locator('#account-balance-value').getByText('70,00').waitFor();
  assert.equal(store.account.allocations.list(ada.id).length, 2);

  // Acconto: resta da parte finché non si applica.
  const prepay = page.locator('#account-prepayments');
  await prepay.locator('summary').click();
  await prepay.getByLabel('Importo in EUR').fill('100');
  await prepay.getByRole('button', { name: 'Registra acconto' }).click();
  await prepay.getByText('Acconti disponibili: 100,00', { exact: false }).waitFor();
  await prepay.getByRole('button', { name: 'Applica agli addebiti aperti' }).click();
  await prepay.getByText('Acconti applicati: 70,00', { exact: false }).waitFor();
  await prepay.getByText('Acconti disponibili: 30,00', { exact: false }).waitFor();

  // Addebito ricorrente iniziato 40 giorni fa: due scadenze da registrare.
  const repeating = page.locator('#account-repeating');
  await repeating.locator('summary').click();
  const start = new Date(Date.parse(today() + 'T00:00:00Z') - 40 * 86_400_000).toISOString().slice(0, 10);
  await repeating.getByLabel('Prestazione').selectOption('DEMO-IGIENE');
  await repeating.getByLabel('Importo in EUR').fill('25');
  await repeating.getByLabel('Inizio').fill(start);
  await repeating.getByRole('button', { name: 'Aggiungi addebito ricorrente' }).click();
  await repeating.getByText('Addebito ricorrente aggiunto.').waitFor();
  await repeating.getByRole('button', { name: 'Registra gli addebiti scaduti' }).click();
  await repeating.getByText('Addebiti ricorrenti registrati: 2').waitFor();
  assert.equal(store.account.get(ada.id).entries.filter(entry => entry.label === 'Igiene (ricorrente)').length, 2);

  // Riepilogo di fine visita.
  const [walkout] = await Promise.all([page.waitForEvent('popup'), page.locator('#account-walkout').click()]);
  await walkout.locator('body[data-printed="yes"]').waitFor();
  await walkout.getByRole('heading', { name: 'Riepilogo di fine visita' }).waitFor();
  assert.ok(await walkout.getByText('Paziente: Ada Strumenti').isVisible());
  await walkout.close();

  // Estratto dei soli addebiti non pagati e invio per e-mail senza gateway.
  await page.locator('#account-statement-from').fill('2024-01-01');
  await page.locator('#account-statement-unpaid').check();
  const [statement] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Stampa estratto conto' }).click()]);
  await statement.locator('body[data-printed="yes"]').waitFor();
  await statement.getByRole('heading', { name: 'Addebiti non pagati' }).waitFor();
  await statement.close();
  await page.locator('#account-statement-email').click();
  await page.locator('#account-statement-feedback').getByText('Gateway e-mail non configurato.').waitFor();
  assert.deepEqual(errors.filter(error => !/409/.test(error)), []);
});
