import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

const daysAgo = days => new Date(Date.parse(today() + 'T00:00:00Z') - days * 86_400_000).toISOString().slice(0, 10);

test('ledger with running balance, date filter, allocation breakdown, service date view and aging', async context => {
  const { page, api, errors } = await startDemo(context);
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Lia', lastName: 'Griglia' } });
  const base = '/api/patients/' + patient.id + '/account';
  const add = body => api(base, { method: 'POST', body });
  await add({ kind: 'debit', label: 'Protesi di prova', amountCents: 5000, date: daysAgo(100) });
  await add({ kind: 'debit', label: 'Otturazione di prova', amountCents: 3000, date: daysAgo(40) });
  await add({ kind: 'debit', label: 'Igiene di prova', amountCents: 2000, date: today() });
  await add({ kind: 'payment', label: 'Saldo igiene', amountCents: 1000, date: today(), method: 'card' });
  await add({ kind: 'payment', label: 'Acconto libero', amountCents: 1500, date: today(), method: 'cash' });
  const { entries } = await api(base);
  const hygiene = entries.find(entry => entry.label === 'Igiene di prova');
  const card = entries.find(entry => entry.label === 'Saldo igiene');
  await api(base + '/allocations', { method: 'PUT', body: { paymentId: card.id, debitId: hygiene.id, amountCents: 1000, expectedCents: 0 } });

  await page.goto('/');
  await selectPatient(page, 'Lia');
  await page.locator('#account-module').click();
  await page.locator('#account-balance-value').getByText('75,00').waitFor();

  // Anzianità: il credito libero di 15,00 copre prima l'addebito più vecchio.
  const aging = page.locator('.account-aging tbody td');
  assert.deepEqual((await aging.allTextContents()).map(text => text.replace(/\s/g, ' ')), ['10,00 €', '30,00 €', '0,00 €', '35,00 €']);
  await page.locator('#account-unallocated summary').getByText('Credito non imputato: 15,00 €').waitFor();

  // Saldo progressivo: la riga più recente porta il saldo attuale.
  const rows = page.locator('#account-entries tr');
  assert.match(await rows.first().locator('td').nth(4).textContent(), /75,00/);

  // Ultimi 45 giorni: l'addebito di 100 giorni fa esce e il saldo precedente chiude la tabella.
  await page.getByRole('button', { name: 'Ultimi 45 giorni' }).click();
  assert.equal(await page.locator('#account-entries th', { hasText: 'Protesi di prova' }).count(), 0);
  await page.locator('#account-entries .account-opening').getByText('50,00 €').waitFor();
  await page.getByRole('button', { name: 'Tutte le date' }).click();
  await page.locator('#account-entries th', { hasText: 'Protesi di prova' }).waitFor();

  // Imputazioni sotto l'addebito.
  await page.getByLabel('Mostra le imputazioni').check();
  await page.locator('#account-entries .account-subrow th', { hasText: '↳ Saldo igiene' }).waitFor();

  // Vista per data di servizio: il pagamento imputato compare solo sotto l'addebito, il credito libero in fondo.
  await page.getByLabel('Vista per data di servizio').check();
  await page.getByText('Crediti non imputati e altri movimenti').waitFor();
  assert.equal(await page.locator('#account-entries tr:not(.account-subrow) th', { hasText: 'Saldo igiene' }).count(), 0);
  await page.locator('#account-entries tr:not(.account-subrow) th', { hasText: 'Acconto libero' }).waitFor();
  await page.locator('#account-entries .account-opening').getByText('75,00 €').waitFor();
  assert.deepEqual(errors, []);
});
