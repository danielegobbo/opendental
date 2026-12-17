import assert from 'node:assert/strict';
import test from 'node:test';
import { startDemo, today } from './harness.mjs';

// C07: scheda ortodontica aperta dal menu della visita, riga del giorno compilata e poi aggiornata.
test('opens the ortho chart from a visit and records then updates the row of the visit day', async context => {
  const { page, api, errors, store } = await startDemo(context);
  const day = today();
  const arch = store.orthoChart.saveColumn({ name: 'Arco superiore', kind: 'text' });
  const elastics = store.orthoChart.saveColumn({ name: 'Elastici (ore)', kind: 'number' });
  const checked = store.orthoChart.saveColumn({ name: 'Attacchi controllati', kind: 'boolean' });
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Olga', lastName: 'Orto' } });
  const { appointment } = await api('/api/agenda', { method: 'POST', body: {
    patientId: patient.id, operatoryId: 'chair-a', startMinute: Math.floor(Date.parse(day + 'T09:00:00Z') / 60_000), pattern: 'XXXX' } });

  await page.goto('/');
  await page.locator('#date').fill(day);
  await page.locator('#agenda-grid [data-appointment-id="' + appointment.id + '"]').click();
  await page.getByRole('button', { name: 'Scheda ortodontica appuntamento di Olga Orto' }).click();
  const dialog = page.locator('#ortho-chart dialog');
  await dialog.getByText('Nessuna riga registrata.').waitFor();
  assert.equal(await dialog.getByLabel('Data della visita').inputValue(), day);
  await dialog.getByLabel('Arco superiore', { exact: true }).fill('0.014 NiTi');
  await dialog.getByLabel('Elastici (ore)', { exact: true }).fill('12');
  await dialog.getByLabel('Attacchi controllati', { exact: true }).check();
  await dialog.getByRole('button', { name: 'Salva la riga' }).click();
  await dialog.getByText('Riga aggiunta alla scheda.').waitFor();
  const [row] = store.orthoChart.chart(patient.id).rows;
  assert.deepEqual(row.cells, { [arch.id]: '0.014 NiTi', [elastics.id]: 12, [checked.id]: true });
  assert.equal(row.appointmentId, appointment.id);
  assert.match(await dialog.locator('tbody').innerText(), /0\.014 NiTi\s+12\s+Sì/);

  await dialog.getByLabel('Arco superiore', { exact: true }).fill('0.016 NiTi');
  await dialog.getByLabel('Attacchi controllati', { exact: true }).uncheck();
  await dialog.getByRole('button', { name: 'Aggiorna la riga' }).click();
  await dialog.getByText('Riga aggiornata.').waitFor();
  assert.deepEqual(store.orthoChart.chart(patient.id).rows[0].cells, { [arch.id]: '0.016 NiTi', [elastics.id]: 12 });
  assert.deepEqual(errors, []);
});
