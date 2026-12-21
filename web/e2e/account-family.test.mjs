import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

test('financial notes with urgent banner, household communications and a credit transfer', async context => {
  const { page, store, errors } = await startDemo(context);
  const ada = store.patients.create({ firstName: 'Ada', lastName: 'Famiglia' });
  const bruno = store.patients.create({ firstName: 'Bruno', lastName: 'Famiglia' });
  const household = store.patientHouseholds.create(ada.id);
  store.patientHouseholds.change(ada.id, { action: 'add', memberId: bruno.id, version: household.version });
  store.account.add(ada.id, { kind: 'payment', amountCents: 5000, date: today(), label: 'Acconto sintetico', method: 'cash' });
  store.account.add(bruno.id, { kind: 'debit', amountCents: 3000, date: today(), label: 'Visita sintetica' });
  store.recalls.addCommunication(bruno.id, { channel: 'phone', outcome: 'reached', note: 'Telefonata sul saldo' });

  await page.goto('/');
  await selectPatient(page, 'Ada');
  await page.locator('#account-module').click();
  await page.locator('#account-balance-value').getByText('-50,00').waitFor();

  // Note finanziarie del nucleo: la nota urgente compare in cima al conto.
  const notes = page.locator('#account-notes');
  await notes.locator('summary').click();
  await notes.getByLabel('Nota finanziaria', { exact: true }).fill('Paga con bonifico a fine mese');
  await notes.getByLabel('Nota urgente (mostrata in cima al conto)').fill('Chiedere il nuovo IBAN');
  await notes.getByRole('button', { name: 'Salva note' }).click();
  await notes.getByText('Note salvate.').waitFor();
  await page.locator('#account-urgent').getByText('Nota finanziaria urgente: Chiedere il nuovo IBAN').waitFor();

  // Comunicazioni: quelle del nucleo includono la telefonata a Bruno.
  const comms = page.locator('#account-communications');
  await comms.locator('summary').click();
  await comms.getByText('Nessuna comunicazione.').waitFor();
  await comms.getByLabel('Comunicazioni del nucleo').check();
  await comms.getByText('Telefonata sul saldo').waitFor();

  // Trasferimento di 30,00 del credito di Ada a Bruno.
  const transfer = page.locator('#account-transfer');
  await transfer.locator('summary').click();
  await transfer.getByLabel('Paziente che riceve').selectOption(bruno.id);
  await transfer.getByLabel('Importo in EUR').fill('30');
  await transfer.getByLabel('Motivazione').fill('Paga la visita del figlio');
  await transfer.getByRole('button', { name: 'Trasferisci' }).click();
  await transfer.getByText('Credito trasferito.').waitFor();
  await page.locator('#account-balance-value').getByText('-20,00').waitFor();
  await page.locator('#account-entries tr', { hasText: 'Trasferimento a Bruno Famiglia' }).getByText('Trasferimento', { exact: false }).first().waitFor();
  assert.equal(store.account.get(bruno.id).balanceCents, 0);
  // La nota vale anche per Bruno.
  assert.equal(store.account.family.getNote(bruno.id).urgentNote, 'Chiedere il nuovo IBAN');
  assert.deepEqual(errors, []);
});
