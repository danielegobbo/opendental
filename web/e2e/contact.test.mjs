import assert from 'node:assert/strict';
import test from 'node:test';
import { createSmsGateway } from '../modules/communications/gateways.mjs';
import { addDays } from '../modules/agenda/public/studio-zone.mjs';
import { selectPatient, startDemo, today } from './harness.mjs';

// Contatto dalla scheda (C05) e chiamata rapida del paziente selezionato (B15).
test('calls, SMS and confirmation SMS from the appointment card, quick call of the selected patient', async context => {
  const fetchImpl = async () => new Response('{"id":"demo"}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  const { page, api, errors, store } = await startDemo(context, {
    gateways: { sms: createSmsGateway({ endpoint: 'https://sms.example.test/send', key: 'sms-key', fetchImpl }) },
  });
  const day = addDays(today(), 1);
  const at = hour => Math.floor(Date.parse(day + 'T00:00:00Z') / 60_000) + (hour - 1) * 60; // ora di Roma in inverno
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Carla', lastName: 'Chiama', phone: '+39 333 111 2222' } });
  const { appointment } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: at(9), pattern: 'XXXXXX' } });

  await page.goto('/');
  await page.locator('#date').fill(day);
  const card = page.locator('#agenda-grid [data-appointment-id="' + appointment.id + '"]');
  await card.click();
  await page.getByRole('button', { name: 'Contatta appuntamento di Carla Chiama' }).click();
  const dialog = page.locator('#agenda-contact dialog');
  await dialog.getByRole('link', { name: 'Chiama +39 333 111 2222' }).waitFor();
  assert.equal(await dialog.getByRole('link', { name: 'Chiama +39 333 111 2222' }).getAttribute('href'), 'tel:+393331112222');

  await dialog.locator('[name="outcome"]').selectOption('message-left');
  await dialog.locator('[name="note"]').fill('Richiamerà nel pomeriggio');
  await dialog.getByRole('button', { name: 'Registra chiamata' }).click();
  await dialog.getByText('Chiamata registrata.').waitFor();
  assert.match(await dialog.locator('.agenda-contact__history li').first().textContent(), /Telefono · Messaggio lasciato · Richiamerà nel pomeriggio/);

  assert.match(await dialog.locator('[name="text"]').inputValue(), /le ricordiamo l’appuntamento/);
  await dialog.getByRole('button', { name: 'Invia SMS di conferma' }).click();
  await dialog.getByText(/SMS di conferma in coda/).waitFor();
  assert.equal(store.outbox.list().length, 1);
  assert.match(store.outbox.list()[0].body, /Risponda C per confermare/);
  await dialog.locator('[data-close]').click();

  // Chiamata rapida: il paziente selezionato ha il collegamento tel: accanto a Nuovo appuntamento.
  assert.equal(await page.locator('#quick-call').isHidden(), true);
  await selectPatient(page, 'Chiama');
  await page.locator('#quick-call').waitFor();
  assert.equal(await page.locator('#quick-call').getAttribute('href'), 'tel:+393331112222');
  assert.deepEqual(errors, []);
});
