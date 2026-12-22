import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays } from '../modules/agenda/public/studio-zone.mjs';
import { startDemo, today } from './harness.mjs';

// Estratti conto dei nuclei: filtri, sollecito, revisione, e-mail e stampa, poi crediti per nominativo.
const shot = async (locator, name) => process.env.SHOT_DIR && locator.screenshot({ path: process.env.SHOT_DIR + '/' + name + '.png' });

test('prepares household statements with a reminder, reviews and sends them, then works the unpaid accounts', async context => {
  const gateway = { send: async () => {} };
  const { page, api, errors, store } = await startDemo(context, { gateways: { email: gateway } });
  page.setDefaultTimeout(15_000);
  store.studio.profile.save({ ...store.studio.profile.get(), name: 'Studio Prova', email: 'studio@example.test' });
  const day = today();
  const person = async (firstName, lastName, extra = {}) => (await api('/api/patients', { method: 'POST', body: { firstName, lastName, address: 'Via Prova 1', postalCode: '20100', city: 'Milano', country: 'IT', ...extra } })).patient;
  const charge = (patient, amountCents, days) => api('/api/patients/' + patient.id + '/account', { method: 'POST', body: { kind: 'debit', date: addDays(day, -days), amountCents, label: 'Visita di controllo' } });
  const ada = await person('Ada', 'Nucleo', { email: 'ada@example.test', preferredContactChannel: 'email' });
  const leo = await person('Leo', 'Nucleo');
  const { household } = await api('/api/patients/' + ada.id + '/household', { method: 'POST', body: {} });
  await api('/api/patients/' + ada.id + '/household', { method: 'PATCH', body: { action: 'add', memberId: leo.id, version: household.version } });
  const ugo = await person('Ugo', 'Solo');
  const via = await person('Via', 'Mancante', { address: '' });
  await charge(ada, 3000, 20);
  await charge(leo, 12_000, 100);
  await charge(ugo, 5000, 10);
  await charge(via, 5000, 10);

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
  page.on('dialog', dialog => dialog.accept());
  const billing = page.locator('#account-billing');
  await billing.locator('> summary').click();
  await billing.getByText('Nessun estratto da inviare.').waitFor();
  await billing.getByText('Messaggi di sollecito').click();
  await billing.getByLabel('Anzianità del sollecito').selectOption('90');
  await billing.getByLabel('Messaggio in evidenza').fill('Saldo scaduto da oltre 90 giorni');
  await billing.getByRole('button', { name: 'Salva sollecito' }).click();
  await billing.getByText('Sollecito salvato.').waitFor();

  await billing.getByRole('button', { name: 'Cerca conti da inviare' }).click();
  await billing.getByText('Conti trovati: 2').waitFor();
  await billing.getByText('Esclusi: 1 senza indirizzo').waitFor();
  const preview = billing.locator('[data-preview] tbody tr');
  await preview.filter({ hasText: 'Nucleo Ada' }).getByText('2 persone').waitFor();
  assert.match(await preview.filter({ hasText: 'Nucleo Ada' }).textContent(), /150,00/);
  await shot(billing, 'billing-preview');
  await billing.getByRole('button', { name: 'Prepara estratti (2)' }).click();
  await billing.getByText('Estratti: 2 · Stampa 1 · E-mail 1 · SMS 0').waitFor();
  await billing.locator('[data-unsent]').getByText('Saldo scaduto da oltre 90 giorni').waitFor();

  await billing.getByRole('button', { name: 'Rivedi l’estratto di Nucleo Ada' }).click();
  const editor = page.locator('dialog.billing-editor');
  await editor.locator('.billing-preview').getByText('Saldo totale: 150,00').waitFor();
  await editor.getByLabel('Messaggio generale').fill('Buone feste');
  await shot(editor, 'billing-editor');
  await editor.getByRole('button', { name: 'Salva estratto' }).click();
  await billing.getByText('Estratto aggiornato.').waitFor();
  await shot(billing, 'billing-unsent');

  const [popup] = await Promise.all([page.waitForEvent('popup'), billing.getByRole('button', { name: 'Invia selezionati (2)' }).click()]);
  await popup.locator('body[data-printed="yes"]').waitFor();
  assert.equal(await popup.getByRole('heading', { name: 'Estratto conto' }).count(), 1, 'only the printed one');
  await popup.getByText('Destinatario: Ugo Solo').waitFor();
  await popup.close();
  await billing.getByText('Estratti inviati o stampati: 2. Rimasti da inviare: 0.').waitFor();
  await billing.locator('[data-sent]').getByText('E-mail · in coda').waitFor();
  const [message] = store.outbox.list();
  assert.equal(message.address, 'ada@example.test');
  for (const part of ['Gentile Ada Nucleo,', 'Leo Nucleo', 'Saldo totale: 150,00 €', 'Saldo scaduto da oltre 90 giorni', 'Buone feste', 'Studio Prova']) assert.ok(message.body.includes(part), part);
  const [again] = await Promise.all([page.waitForEvent('popup'), billing.getByRole('button', { name: 'Ristampa l’estratto di Nucleo Ada' }).click()]);
  await again.getByRole('heading', { name: 'Leo Nucleo' }).waitFor();
  if (process.env.SHOT_DIR) await again.screenshot({ path: process.env.SHOT_DIR + '/billing-print.png' });
  await again.close();

  await billing.getByText('Impostazioni predefinite', { exact: true }).click();
  await billing.getByLabel('Giorni dall’ultimo estratto').fill('0');
  await billing.getByRole('button', { name: 'Salva come predefiniti' }).click();
  await billing.getByText('Impostazioni predefinite salvate.').waitFor();
  await billing.getByRole('button', { name: 'Cerca conti da inviare' }).click();
  await billing.getByText(/2 con un estratto recente/).waitFor();

  // Crediti: dal più vecchio, cambio del tipo di fatturazione e apertura del conto.
  const credits = page.locator('#account-collections');
  await credits.locator('> summary').click();
  await credits.getByText('Conti trovati: 3').waitFor();
  assert.match(await credits.locator('tbody tr').first().textContent(), /Nucleo Ada/);
  await credits.getByRole('checkbox', { name: 'Mancante Via' }).check();
  await credits.getByLabel('Nuovo tipo di fatturazione').selectOption({ index: 1 });
  await credits.getByRole('button', { name: 'Cambia tipo' }).click();
  await credits.getByText('Schede aggiornate: 1').waitFor();
  await credits.getByRole('checkbox', { name: 'Mancante Via' }).check();
  await credits.getByRole('button', { name: 'Prepara estratti' }).click();
  await credits.getByText(/Estratti preparati: 1/).waitFor();
  await shot(credits, 'billing-collections');
  await billing.getByRole('button', { name: 'Elimina l’estratto di Mancante Via' }).click();
  await billing.getByText('Nessun estratto da inviare.').waitFor();
  await credits.getByRole('button', { name: 'Apri il conto di Solo Ugo' }).click();
  await page.locator('#account-patient').getByText('Ugo Solo').waitFor();
  assert.deepEqual(errors, []);
});
