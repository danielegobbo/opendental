import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

// Scheda dell'appuntamento: igienista, assistente, arrivo richiesto, indicatori e orario bloccato dal dialogo.
test('fills the appointment card and keeps a time-locked visit in place', async context => {
  const { page, api, errors, store } = await startDemo(context);
  const person = (name, role) => {
    const { id } = store.availability.addProvider(name);
    return store.availability.saveProvider({ ...store.availability.providers().find(item => item.id === id), role });
  };
  const hygienist = person('Igea Pulita', 'hygienist');
  const assistant = person('Aldo Aiuto', 'assistant');
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Nora', lastName: 'Scheda', phone: '5550003' } });
  const minute = Math.floor(Date.parse(today() + 'T07:00:00Z') / 60_000);
  const { appointment } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: minute, pattern: 'XXXX' } });

  await page.goto('/');
  await page.locator('#date').fill(today());
  await selectPatient(page, 'Nora');
  await page.getByRole('button', { name: /^Azioni per Nora Scheda/ }).click();
  await page.getByRole('button', { name: 'Modifica appuntamento di Nora Scheda' }).click();
  const dialog = page.locator('#appointment-dialog');
  // Gli assistenti non compaiono tra gli operatori della visita.
  assert.equal(await dialog.locator('#appointment-provider option', { hasText: 'Aldo Aiuto' }).count(), 0);
  await dialog.locator('#appointment-hygienist').selectOption({ label: 'Igea Pulita' });
  await dialog.locator('#appointment-assistant').selectOption({ label: 'Aldo Aiuto' });
  const start = await dialog.locator('#appointment-time').inputValue();
  const [hour, minutes] = start.split(':').map(Number);
  const arrival = String(hour - 1).padStart(2, '0') + ':' + String(minutes + 45).padStart(2, '0');
  await dialog.getByLabel('Arrivo richiesto').fill(arrival);
  await dialog.getByLabel('Visita di igiene').check();
  await dialog.getByLabel('Nuovo paziente').check();
  await dialog.getByLabel('Orario bloccato').check();
  await dialog.getByLabel('Colore proprio').check();
  await dialog.locator('#appointment-color').fill('#aa3366');
  await dialog.locator('#save-appointment').click();
  await page.locator('#feedback').getByText('Appuntamento aggiornato.').waitFor();

  const saved = (await api('/api/agenda?date=' + today())).appointments.find(item => item.id === appointment.id);
  assert.deepEqual([saved.hygienistId, saved.assistantId, saved.isHygiene, saved.isNewPatient, saved.timeLocked, saved.color, saved.requestedArrival],
    [hygienist.id, assistant.id, true, true, true, '#aa3366', minute - 15]);
  const card = page.getByRole('button', { name: /^Azioni per Nora Scheda/ });
  assert.match(await card.getAttribute('aria-label'), /Igienista: Igea Pulita.*Assistente: Aldo Aiuto.*Orario bloccato/);
  assert.match(await card.innerText(), /NP IG/);

  // Con l'orario bloccato lo spostamento è rifiutato e il dialogo spiega come procedere.
  await card.click();
  await page.getByRole('button', { name: 'Modifica appuntamento di Nora Scheda' }).click();
  await dialog.locator('#appointment-time').fill(String(hour + 1).padStart(2, '0') + ':' + String(minutes).padStart(2, '0'));
  await dialog.locator('#save-appointment').click();
  await dialog.locator('#form-feedback').getByText(/bloccato/).waitFor();
  await dialog.getByLabel('Orario bloccato').uncheck();
  await dialog.locator('#save-appointment').click();
  await page.locator('#feedback').getByText('Appuntamento aggiornato.').waitFor();
  const moved = (await api('/api/agenda?date=' + today())).appointments.find(item => item.id === appointment.id);
  assert.equal(moved.startMinute, minute + 60);
  assert.equal(moved.timeLocked, undefined);
  assert.deepEqual(errors, []);
});
