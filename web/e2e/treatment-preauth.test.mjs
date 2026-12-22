import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo } from './harness.mjs';

test('treatment plan preauthorization: request for chosen lines, sending and the insurer answer per line', async context => {
  const { page, store, errors } = await startDemo(context);
  const patient = store.patients.create({ firstName: 'Olga', lastName: 'Preautorizzata' });
  store.insurance.add(patient.id, { insurer: 'Mutua Sintetica', coverageBps: 8000, validFrom: '2026-01-01' });
  store.treatment.create(patient.id, { title: 'Ponte 35-37', lines: [
    { code: 'DEMO-RESTAURO', tooth: '35', quantity: 1, priority: 'high', unitCents: 40000 },
    { code: 'DEMO-VISITA', tooth: '', quantity: 1, priority: 'normal', unitCents: 5000 }] });

  await page.goto('/');
  await selectPatient(page, 'Olga');
  await page.locator('#treatment-module').click();
  const card = page.locator('.treatment-plan').filter({ hasText: 'Ponte 35-37' });
  await card.getByText(/Totale 450,00/).waitFor();

  // Richiesta per la sola prima voce, con la stima della copertura all'80%.
  const panel = card.locator('.treatment-preauth-panel');
  await panel.locator('summary').click();
  await panel.getByLabel(/Visita/).uncheck();
  await panel.getByLabel('Data della stima').fill('2026-12-22');
  await panel.getByRole('button', { name: 'Crea preautorizzazione' }).click();
  await page.getByText('Preautorizzazione creata.').waitFor();
  const view = card.locator('.treatment-preauth');
  await view.getByText(/Preautorizzazione Mutua Sintetica · Da inviare · richiesto 400,00\s€ · stima 320,00\s€/).waitFor();

  await view.locator('summary').click();
  await view.getByRole('button', { name: 'Registra invio' }).click();
  await page.getByText('Invio della preautorizzazione registrato.').waitFor();
  await view.getByText(/· Inviata ·/).waitFor();

  // Risposta: autorizzati 300,00 € sulla voce.
  await view.locator('summary').click();
  await view.getByLabel(/Autorizzato per Restauro 35/).fill('300');
  await view.getByLabel('Nota o motivo del rifiuto').fill('Pratica 77');
  await view.getByRole('button', { name: 'Registra risposta' }).click();
  await page.getByText('Risposta della compagnia registrata.').waitFor();
  await view.getByText(/Risposta ricevuta · richiesto 400,00\s€ · stima 320,00\s€ · autorizzato 300,00\s€/).waitFor();
  await card.getByText(/^Autorizzato 300,00\s€$/).waitFor();
  const [saved] = store.insurance.preauths.list(patient.id);
  assert.deepEqual([saved.status, saved.note, saved.lines[0].authorizedCents], ['received', 'Pratica 77', 30000]);
  assert.deepEqual(errors, []);
});
