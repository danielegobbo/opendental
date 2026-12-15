import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

// Annullamento dalla griglia: mancato lasciato in agenda, disdetto inviato a Da riprogrammare.
test('cancels a visit as missed or cancelled and sends it where chosen', async context => {
  const { page, api, errors } = await startDemo(context);
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Lia', lastName: 'Assente', phone: '5550002' } });
  const minute = Math.floor(Date.parse(today() + 'T07:00:00Z') / 60_000);
  const { appointment: first } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: minute, pattern: 'XXXX' } });
  const { appointment: second } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-b', startMinute: minute + 60, pattern: 'XXXX' } });

  await page.goto('/');
  await page.locator('#date').fill(today());
  await selectPatient(page, 'Lia');
  const cancel = async (index, kind, outcome) => {
    await page.getByRole('button', { name: /^Azioni per Lia Assente/ }).nth(index).click();
    await page.getByRole('button', { name: 'Annulla appuntamento di Lia Assente' }).click();
    const dialog = page.locator('#appointment-dialog');
    await dialog.getByLabel(kind).check();
    await dialog.getByLabel('Dopo l’annullamento').selectOption({ label: outcome });
    await dialog.locator('#save-appointment').click();
    await page.locator('#feedback').getByText('Appuntamento annullato.').waitFor();
  };

  await cancel(0, 'Mancato: il paziente non si è presentato', 'Lascia in agenda, segnato');
  await page.getByRole('button', { name: /^Azioni per Lia Assente, .*Mancato/ }).waitFor();
  await cancel(1, 'Disdetto: il paziente ha avvisato', 'Invia a Da riprogrammare');

  const day = await api('/api/agenda?date=' + today());
  assert.deepEqual(day.appointments.filter(item => item.patientId === patient.id).map(item => [item.id, item.brokenKind, item.brokenOutcome]),
    [[first.id, 'missed', 'kept']]);
  const { appointments } = await api('/api/agenda/unscheduled');
  assert.deepEqual(appointments.map(item => [item.id, item.brokenKind]), [[second.id, 'cancelled']]);
  assert.deepEqual(errors, []);
});
