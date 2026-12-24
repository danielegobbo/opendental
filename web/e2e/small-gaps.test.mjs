import assert from 'node:assert/strict';
import test from 'node:test';
import { createSmsGateway } from '../modules/communications/gateways.mjs';
import { addDays } from '../modules/agenda/public/studio-zone.mjs';
import { openActions, startDemo, today } from './harness.mjs';

// Interventi piccoli dopo la seconda verifica 1 a 1: colore dell'operatore (A06), ricerca per tipo (A15), SMS alla lista d'attesa (D06).
test('provider colour on the cards, free-slot search by type and SMS offer of a freed slot', async context => {
  const fetchImpl = async () => new Response('{"id":"demo"}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  const { page, api, errors, store } = await startDemo(context, {
    gateways: { sms: createSmsGateway({ endpoint: 'https://sms.example.test/send', key: 'sms-key', fetchImpl }) },
  });
  const day = addDays(today(), 1);
  const at = (date, hour) => Math.floor(Date.parse(date + 'T00:00:00Z') / 60_000) + (hour - 1) * 60; // ora di Roma in inverno
  const { id: providerId } = store.availability.addProvider('Dott.ssa Viola');
  store.availability.saveProvider({ ...store.availability.providers().find(item => item.id === providerId), color: '#7a3e9d' });
  store.availability.addWindow({ kind: 'shift', providerId, operatoryId: null, startMinute: at(day, 0), endMinute: at(day, 24), reason: '', blocking: 1 });
  const typeId = store.studio.appointmentTypes.save({ name: 'Igiene breve', minutes: 45, color: '#2f6f9f' });

  const { patient: freed } = await api('/api/patients', { method: 'POST', body: { firstName: 'Lino', lastName: 'Libero' } });
  const { appointment: slotVisit } = await api('/api/agenda', { method: 'POST', body: {
    patientId: freed.id, operatoryId: 'chair-a', startMinute: at(day, 9), pattern: 'XXXXXX', providerId } });
  const { patient: waiting } = await api('/api/patients', { method: 'POST', body: { firstName: 'Wanda', lastName: 'Attesa', phone: '+39 333 000 0042' } });
  const later = addDays(today(), 4);
  const { appointment: waitingVisit } = await api('/api/agenda', { method: 'POST', body: {
    patientId: waiting.id, operatoryId: 'chair-b', startMinute: at(later, 10), pattern: 'XXXXXX' } });
  await api('/api/agenda/waitlist', { method: 'POST', body: { appointmentId: waitingVisit.id, from: today(), to: later } });

  await page.goto('/');
  await page.locator('#date').fill(day);
  const card = page.locator('#agenda-grid [data-appointment-id="' + slotVisit.id + '"]');
  await card.waitFor();
  // A06: senza colore proprio né tipo la scheda prende il colore dell'operatore, con la barra a sinistra.
  assert.match(await card.getAttribute('class'), /agenda-grid__event--provider/);
  assert.deepEqual(await card.evaluate(node => [node.style.getPropertyValue('--event-provider-color'), node.style.getPropertyValue('--event-type-color')]),
    ['#7a3e9d', '#7a3e9d']);

  // A15: il tipo nella ricerca del primo posto libero propone la sua durata.
  await openActions(page);
  await page.getByRole('button', { name: 'Cerca primo posto libero' }).click();
  const planning = page.locator('#agenda-planning dialog');
  await planning.locator('[name="typeId"]').selectOption({ label: 'Igiene breve · 45 min' });
  assert.equal(await planning.locator('[name="duration"]').inputValue(), '45');
  await planning.getByRole('button', { name: 'Cerca orari' }).click();
  await planning.getByRole('button', { name: 'Usa orario' }).first().waitFor();
  await planning.locator('[data-close]').click();
  await planning.waitFor({ state: 'hidden' });

  // D06: annullata la visita, la fascia liberata si propone via SMS ai pazienti compatibili.
  await card.click();
  await page.getByRole('button', { name: 'Annulla appuntamento di Lino Libero' }).click();
  const dialog = page.locator('#appointment-dialog');
  await dialog.getByLabel('Disdetto: il paziente ha avvisato').check();
  await dialog.getByLabel('Dopo l’annullamento').selectOption({ label: 'Invia a Da riprogrammare' });
  await dialog.locator('#save-appointment').click();
  await page.locator('#feedback').getByText('Appuntamento annullato.').waitFor();
  await page.getByRole('button', { name: 'Cerca pazienti per la fascia liberata' }).click();
  await planning.getByText(/Wanda Attesa/).waitFor();
  await planning.getByRole('button', { name: 'Invia SMS ai pazienti compatibili' }).click();
  await planning.getByText('SMS in coda per: Wanda Attesa.').waitFor();
  const [queued] = store.outbox.list('pending');
  assert.deepEqual([queued.patientId, queued.address], [waiting.id, '+393330000042']);
  assert.equal(await planning.getByRole('button', { name: 'Invia SMS ai pazienti compatibili' }).isDisabled(), true);
  assert.deepEqual(errors, []);
});
