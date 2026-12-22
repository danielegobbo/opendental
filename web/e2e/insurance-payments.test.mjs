import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays } from '../modules/agenda/public/studio-zone.mjs';
import { startDemo, today } from './harness.mjs';

// Pratiche di più pazienti: controllo, invio in blocco, stampa ed etichette; pagamento della compagnia e distinta di versamento.
const shot = async (locator, name) => process.env.SHOT_DIR && locator.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png' });
const stubPrint = page => page.evaluate(() => {
  const open = window.open.bind(window);
  window.open = (...args) => {
    const popup = open(...args);
    popup.print = () => { popup.document.body.dataset.printed = 'yes'; };
    return popup;
  };
  window.print = () => { document.body.dataset.labels = document.querySelector('#print-root')?.textContent ?? ''; };
});
async function popupOf(page, action) {
  const [popup] = await Promise.all([page.waitForEvent('popup'), action()]);
  await popup.locator('body[data-printed="yes"]').waitFor();
  return popup;
}

test('sends and prints many claims, balances a carrier payment and deposits it with the cash of other days', async context => {
  const sent = [];
  const { page, api, errors, store } = await startDemo(context, { gateways: { email: { send: async message => { sent.push(message); } } } });
  page.setDefaultTimeout(15_000);
  store.studio.profile.save({ ...store.studio.profile.get(), name: 'Studio Prova', email: 'studio@example.test' });
  const day = today();
  store.carriers.save({ code: 'FONDO', name: 'Fondo Demo', address: 'Via Fondo 1, 20100 Milano' });
  const people = [];
  for (const [firstName, policy, amountCents] of [['Ada', 'POL-1', 10_000], ['Bea', '', 5_000]]) {
    const { patient } = await api('/api/patients', { method: 'POST', body: { firstName, lastName: 'Pratica', birthDate: '1980-01-01', address: 'Via Prova 1', postalCode: '20100', city: 'Milano', country: 'IT' } });
    const base = '/api/patients/' + patient.id;
    const { coverage } = { coverage: store.insurance.add(patient.id, { insurer: 'Fondo Demo', policy, coverageBps: 8000, validFrom: addDays(day, -300) }) };
    const charge = store.account.recordCompletedCharge(patient.id, { code: 'DEMO-VISITA', label: 'Visita', date: addDays(day, -9), quantity: 1, unitCents: amountCents });
    await api(base + '/insurance/claims', { method: 'POST', body: { coverageId: coverage.id, entryIds: [charge.id] } });
    people.push(patient);
  }
  store.account.add(people[0].id, { kind: 'payment', amountCents: 2_000, date: addDays(day, -4), label: 'Acconto', method: 'cash' });

  await page.goto('/');
  page.on('dialog', dialog => dialog.accept());
  await page.locator('#insurance-module').click();
  await stubPrint(page);
  const list = page.locator('.insurance-worklist').first();
  await list.getByLabel('Seleziona tutti').check();
  await list.getByRole('button', { name: 'Applica alle selezionate (2)' }).click();
  await list.getByText('Pratiche aggiornate: 0. Non cambiate: 2.').waitFor();
  await list.getByText('Pratica Bea: Dati mancanti. Numero di polizza, Operatore della prestazione').waitFor();
  await shot(list, 'claims-missing');
  await list.getByLabel('Seleziona tutti').check();
  await list.getByRole('button', { name: 'Etichette compagnie' }).click();
  await page.locator('body[data-labels]').waitFor({ state: 'attached' });
  assert.equal(await page.locator('body').getAttribute('data-labels'), 'Fondo DemoVia Fondo 120100 Milano');
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await list.getByLabel('Anche con dati da completare').check();
  await list.getByRole('button', { name: 'Applica alle selezionate (2)' }).click();
  await list.getByText('Pratiche aggiornate: 2. Non cambiate: 0.').waitFor();

  // L'invio si annulla e si rifà: la pratica torna in bozza e resta nello storico.
  await list.getByLabel('Seleziona la pratica di Bea Pratica').check();
  const forms = await popupOf(page, () => list.getByRole('button', { name: 'Stampa pratiche' }).click());
  assert.equal(await forms.getByRole('heading', { name: 'Modulo pratica assicurativa' }).count(), 1);
  await forms.close();
  const printed = await popupOf(page, () => list.getByRole('button', { name: 'Stampa elenco' }).click());
  await printed.getByText('Pratiche: 1', { exact: false }).waitFor();
  await printed.close();
  await list.getByLabel('Cambio di stato').selectOption('undo-send');
  await list.getByRole('button', { name: 'Applica alle selezionate (1)' }).click();
  await list.getByText('Pratiche aggiornate: 1. Non cambiate: 0.').waitFor();
  await list.locator('tbody tr').filter({ hasText: 'Bea Pratica' }).getByText('Bozza').waitFor();
  await list.getByRole('button', { name: 'Bea Pratica', exact: true }).click();
  const claim = page.locator('#insurance-claim-list > li').first();
  await claim.getByText('Storico della pratica').click();
  await claim.getByText('Invio annullato', { exact: false }).waitFor();
  await claim.getByText('Dati da completare: Numero di polizza', { exact: false }).waitFor();
  await claim.getByRole('button', { name: 'Segna come inviata' }).click();
  await claim.getByRole('button', { name: 'Annulla l’invio' }).waitFor();

  // Pagamento unico: una pratica subito, l'altra collegata dopo, fino a quadrare.
  const payments = page.locator('#insurance-payments');
  await payments.getByRole('button', { name: 'Nuovo pagamento' }).click();
  const dialog = payments.locator('dialog');
  await dialog.getByLabel('Compagnia pagante').fill('Fondo Demo');
  await dialog.getByLabel('Importo del pagamento (EUR)').fill('120');
  await dialog.getByLabel('Tipo di pagamento').selectOption('check');
  await dialog.getByLabel('Riferimento').fill('ASS-77');
  await dialog.getByLabel('Gruppo del pagamento').selectOption('default');
  await dialog.getByRole('button', { name: 'Cerca pratiche' }).click();
  await dialog.getByLabel('Collega la pratica di Ada Pratica').check();
  await dialog.getByText('Importo 120,00 € · Pratiche 80,00 € · Da quadrare 40,00 €').waitFor();
  await shot(dialog, 'carrier-payment-new');
  await dialog.getByRole('button', { name: 'Registra pagamento e pratiche' }).click();
  await dialog.getByText('Pagamento registrato.').waitFor();
  await dialog.getByRole('button', { name: 'Cerca pratiche' }).click();
  await dialog.getByLabel('Importo pagato per Bea Pratica').fill('40,00');
  await dialog.getByRole('button', { name: 'Collega le scelte (1)' }).click();
  await dialog.getByText('Da quadrare 0,00 €').waitFor();
  await dialog.locator('input[type="file"]').setInputFiles({ name: 'liquidazione.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') });
  await dialog.getByRole('link', { name: 'liquidazione.pdf' }).waitFor();
  await shot(dialog, 'carrier-payment-balanced');
  await dialog.getByRole('button', { name: 'Chiudi' }).click();
  await payments.locator('[data-list] tbody tr').getByText('Quadrato').waitFor();
  await shot(payments, 'carrier-payments');
  assert.equal((await api('/api/patients/' + people[1].id + '/account')).balanceCents, 1_000);

  // Distinta con il contante di un altro giorno e l'assegno della compagnia intero.
  await page.locator('#account-module').click();
  const deposits = page.locator('#account-deposits');
  await deposits.locator('> summary').click();
  await deposits.getByText('Nessuna distinta nel periodo.').waitFor();
  await deposits.getByRole('button', { name: 'Nuova distinta' }).click();
  const slip = deposits.locator('dialog');
  await slip.locator('[data-items] tbody tr').nth(1).waitFor();
  assert.equal(await slip.locator('[data-items] tbody tr').count(), 2, 'the claims are inside the carrier payment');
  await slip.getByLabel('Seleziona tutti').check();
  await slip.getByText('Incassi scelti: 2 · Totale 140,00 €').waitFor();
  await slip.getByLabel('Conto bancario').fill('Banca Demo · IT00 0000');
  await slip.getByLabel('Numero del lotto').fill('L-9');
  await slip.getByRole('button', { name: 'Salva distinta' }).click();
  await slip.getByText('Distinta salvata.').waitFor();
  await slip.getByLabel('Invia per e-mail a').fill('banca@example.test');
  await slip.getByRole('button', { name: 'Invia distinta' }).click();
  await slip.getByText('Distinta inviata a banca@example.test.').waitFor();
  assert.match(sent[0].text, /Fondo Demo · compagnia · Assegno · ASS-77 · 120,00 €/);
  await shot(slip, 'deposit-slip');
  const sheet = await popupOf(page, () => slip.getByRole('button', { name: 'Stampa' }).click());
  await sheet.getByText('Numero del lotto: L-9').waitFor();
  if (process.env.SHOT_DIR) await sheet.screenshot({ path: process.env.SHOT_DIR + '/deposit-print.png' });
  await sheet.close();
  const [download] = await Promise.all([page.waitForEvent('download'), slip.getByRole('link', { name: 'Scarica PDF' }).click()]);
  assert.equal(download.suggestedFilename(), 'distinta-1.pdf');
  // Correzione: si toglie il contante, che torna da versare.
  await slip.getByLabel('Includi Pratica Ada').uncheck();
  await slip.getByRole('button', { name: 'Salva distinta' }).click();
  await slip.getByText('Totale 120,00 €').waitFor();
  await slip.getByRole('button', { name: 'Chiudi' }).click();
  await shot(deposits, 'deposits');
  await deposits.getByRole('button', { name: 'Apri la distinta 1' }).click();
  await slip.getByRole('button', { name: 'Elimina distinta' }).click();
  await deposits.getByText('Distinta eliminata.').waitFor();

  // Prestazioni senza pratica nei report.
  store.account.recordCompletedCharge(people[0].id, { code: 'DEMO-IGIENE', label: 'Igiene', date: day, quantity: 1, unitCents: 7_000 });
  await page.locator('#reports-module').click();
  await page.locator('#reports-type').selectOption('unclaimed-procedures');
  await page.locator('#reports-from').fill(addDays(day, -20));
  await page.locator('#reports-filter button[type="submit"]').click();
  const row = page.locator('#reports-analytic-rows tr').filter({ hasText: 'Igiene' });
  await row.waitFor();
  await shot(page.locator('#reports-section'), 'unclaimed');
  await row.getByRole('button', { name: 'Apri le assicurazioni di Pratica Ada' }).click();
  await page.locator('#insurance-claim-charges').getByText('Igiene', { exact: false }).waitFor();
  assert.deepEqual(errors, []);
});
