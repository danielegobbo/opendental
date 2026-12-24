import assert from 'node:assert/strict';
import test from 'node:test';
import { startDemo, today } from './harness.mjs';

// Magazzino: fornitore, articoli, quantità scritte nell'elenco, ordine, ricezione, segnalazioni e attrezzature. Dati sintetici.
const shot = async (locator, name) => process.env.SHOT_DIR && locator.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png' });
async function printed(page, action) {
  const [popup] = await Promise.all([page.waitForEvent('popup'), action()]);
  await popup.locator('body[data-printed="yes"]').waitFor();
  const text = await popup.locator('body').innerText();
  await popup.close();
  return text;
}

test('keeps the stock from the shopping list to the received order and registers equipment', async context => {
  const { page, errors, store } = await startDemo(context);
  page.setDefaultTimeout(15_000);
  page.on('dialog', dialog => dialog.accept());
  await page.goto('/');
  await page.evaluate(() => {
    const open = window.open.bind(window);
    window.open = (...args) => {
      const popup = open(...args);
      popup.print = () => { popup.document.body.dataset.printed = 'yes'; };
      return popup;
    };
  });
  await page.locator('#inventory-module').click();
  const area = page.locator('#inventory-section');
  const panel = name => area.locator(`[data-panel="${name}"]`);
  const status = area.locator('[data-status]');
  const tab = name => area.locator('.timeclock-tabs').getByRole('button', { name, exact: true }).click();
  const dialog = area.locator('dialog');
  const save = async () => {
    await dialog.getByRole('button', { name: 'Salva' }).click();
    await dialog.waitFor({ state: 'detached' });
  };

  // Segnalazione libera di ciò che sta finendo.
  await panel('needs').getByLabel('Che cosa sta finendo').fill('Aghi corti');
  await panel('needs').getByRole('button', { name: 'Segnala', exact: true }).click();
  await panel('needs').getByRole('cell', { name: 'Aghi corti', exact: true }).waitFor();
  assert.match(await printed(page, () => page.locator('#context-panel').getByRole('button', { name: 'Stampa segnalazioni' }).click()), /Aghi corti/);
  await panel('needs').getByRole('button', { name: 'Togli la segnalazione Aghi corti' }).click();
  await panel('needs').getByText('Nessuna segnalazione.').waitFor();

  await tab('Articoli');
  await page.locator('#context-panel').getByRole('button', { name: 'Nuovo articolo' }).click();
  await status.getByText('Inserisci prima un fornitore', { exact: false }).waitFor();
  await tab('Fornitori');
  await page.locator('#context-panel').getByRole('button', { name: 'Nuovo fornitore' }).click();
  await dialog.getByLabel('Nome del fornitore').fill('Alfa Dentale');
  await dialog.getByLabel('Codice cliente').fill('C-77');
  await dialog.getByLabel('Sito web').fill('alfa.example.test');
  await save();
  assert.equal(await panel('suppliers').getByRole('link').getAttribute('href'), 'https://alfa.example.test');

  await tab('Articoli');
  for (const [description, code, price, level] of [['Guanti misura M', 'G-10', '12,50', '5'], ['Mascherine', 'M-20', '8', '']]) {
    await page.locator('#context-panel').getByRole('button', { name: 'Nuovo articolo' }).click();
    await dialog.getByLabel('Descrizione').fill(description);
    await dialog.getByLabel('Codice del catalogo').fill(code);
    await dialog.getByLabel('Prezzo (EUR)').fill(price);
    await dialog.getByLabel('Livello di scorta').fill(level);
    await save();
  }
  const rows = panel('supplies').locator('tbody tr');
  await rows.nth(1).waitFor();
  const onHand = panel('supplies').getByLabel('Giacenza · Guanti misura M');
  await onHand.fill('molti');
  await onHand.press('Enter');
  await status.getByText('scrivi un numero', { exact: false }).waitFor();
  assert.equal(await onHand.inputValue(), '0');
  await onHand.fill('1,5');
  await onHand.press('Enter');
  await status.getByText('Salvato: Guanti misura M.').waitFor();
  await rows.first().getByText('sotto scorta').waitFor();
  // Sposta l'articolo e ritrova la scelta.
  await panel('supplies').getByLabel('Seleziona Mascherine').check();
  await panel('supplies').getByRole('button', { name: 'Sposta su' }).click();
  await rows.first().getByText('Mascherine').waitFor();
  assert.ok(await panel('supplies').getByLabel('Seleziona Mascherine').isChecked());
  const masks = panel('supplies').getByLabel('Da ordinare · Mascherine');
  await masks.fill('2');
  await masks.press('Enter');
  await status.getByText('Salvato: Mascherine.').waitFor();
  await panel('supplies').getByRole('button', { name: 'Proponi le quantità' }).click();
  await status.getByText('Articoli con una quantità proposta: 1.').waitFor();
  assert.equal(await panel('supplies').getByLabel('Da ordinare · Guanti misura M').inputValue(), '4');
  await shot(area, 'inventory-supplies');
  assert.match(await printed(page, () => page.locator('#context-panel').getByRole('button', { name: 'Stampa articoli' }).click()), /Guanti misura M/);
  await panel('supplies').getByRole('button', { name: 'Crea ordini dalle quantità' }).click();
  await status.getByText('Ordini in preparazione: 1 Alfa Dentale.', { exact: false }).waitFor();
  await panel('supplies').getByText('in ordine: 4', { exact: false }).waitFor();

  // Ordine: quantità corretta, invio, ricezione parziale e poi totale con le spese.
  await tab('Ordini');
  const orders = panel('orders');
  await orders.getByRole('button', { name: 'Apri l’ordine 1' }).click();
  await orders.getByText('Totale articoli 66,00', { exact: false }).waitFor();
  const quantity = orders.getByLabel('Quantità · Mascherine');
  await quantity.fill('3');
  await quantity.press('Enter');
  await orders.getByText('Totale articoli 74,00', { exact: false }).waitFor();
  await orders.getByRole('button', { name: 'Segna come ordinato' }).click();
  await orders.getByRole('button', { name: 'Ricevi Mascherine' }).click();
  await save();
  await orders.getByText('1 di 2 articoli').waitFor();
  await orders.getByRole('button', { name: 'Ricevi l’ordine' }).click();
  await dialog.getByLabel('Spese di spedizione (EUR)').fill('6');
  await save();
  await orders.getByText('Totale ordine 80,00', { exact: false }).waitFor();
  await orders.getByText('Nessun ordine da mostrare.').waitFor();
  await orders.getByLabel('Mostra ricevuti').check();
  await orders.getByRole('button', { name: 'Apri l’ordine 1' }).waitFor();
  await shot(area, 'inventory-order');
  const paper = await printed(page, () => orders.getByRole('button', { name: 'Stampa ordine' }).click());
  assert.match(paper, /Codice cliente: C-77/);
  assert.match(paper, /G-10/);
  assert.deepEqual(store.inventory.supplies.list().supplies.map(item => [item.description, item.onHand, item.onOrder]), [['Mascherine', 3, 0], ['Guanti misura M', 5.5, 0]]);
  // Nuovo ordine a mano, con gli articoli del fornitore.
  await page.locator('#context-panel').getByRole('button', { name: 'Nuovo ordine' }).click();
  await status.getByText('Scegli prima il fornitore dell’ordine.').waitFor();
  await orders.getByLabel('Fornitore degli ordini').selectOption({ label: 'Alfa Dentale' });
  await page.locator('#context-panel').getByRole('button', { name: 'Nuovo ordine' }).click();
  await orders.getByRole('button', { name: 'Aggiungi articoli' }).click();
  await orders.getByLabel('Seleziona Mascherine').check();
  await orders.getByRole('button', { name: 'Aggiungi all’ordine' }).click();
  await orders.getByLabel('Quantità · Mascherine').waitFor();
  await orders.getByRole('button', { name: 'Dati dell’ordine' }).click();
  await dialog.getByRole('button', { name: 'Elimina' }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.equal(store.inventory.orders.list({ received: true }).orders.length, 1);

  await tab('Attrezzature');
  const equipment = panel('equipment');
  await page.locator('#context-panel').getByRole('button', { name: 'Nuova attrezzatura' }).click();
  assert.match(await dialog.getByLabel('Matricola', { exact: true }).inputValue(), /^[1-9A-Z]{4}$/);
  await dialog.getByLabel('Descrizione').fill('Riunito demo');
  await dialog.getByLabel('Matricola', { exact: true }).fill('AB12');
  await dialog.getByLabel('Valore stimato (EUR)').fill('5000');
  await dialog.getByLabel('Luogo').fill('Sala 1');
  await shot(dialog, 'inventory-equipment');
  await save();
  await page.locator('#context-panel').getByRole('button', { name: 'Nuova attrezzatura' }).click();
  await dialog.getByLabel('Descrizione').fill('Copia');
  await dialog.getByLabel('Matricola', { exact: true }).fill('ab12');
  await dialog.getByRole('button', { name: 'Salva' }).click();
  await dialog.getByText('Matricola già usata', { exact: false }).waitFor();
  await dialog.getByRole('button', { name: 'Annulla' }).click();
  await equipment.getByLabel('Elenco').selectOption('all');
  await equipment.getByLabel('Matricola, descrizione o luogo').fill('sala');
  await equipment.getByRole('button', { name: 'Mostra attrezzature' }).click();
  await equipment.getByRole('cell', { name: 'Sala 1', exact: true }).waitFor();
  assert.match(await printed(page, () => page.locator('#context-panel').getByRole('button', { name: 'Stampa attrezzature' }).click()), /Valore stimato totale 5\.?000,00/);
  assert.equal(store.inventory.equipment.list().equipment[0].purchasedOn, today());
  assert.deepEqual(errors, []);
});
