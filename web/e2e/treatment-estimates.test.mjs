import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo, today } from './harness.mjs';

test('treatment plan shows per-line insurance estimates, phase subtotals, tooth order and remaining benefits', async context => {
  const { page, store, errors } = await startDemo(context);
  const patient = store.patients.create({ firstName: 'Piera', lastName: 'Preventivo' });
  const year = today().slice(0, 4);
  store.insurance.add(patient.id, { insurer: 'Fondo primario', coverageBps: 8000, validFrom: year + '-01-01' });
  store.insurance.add(patient.id, { insurer: 'Fondo secondario', coverageBps: 5000, validFrom: year + '-01-01', ordinal: 2 });
  store.treatment.create(patient.id, { title: 'Piano stimato', lines: [
    { code: 'DEMO-RESTAURO', tooth: '36', quantity: 1, priority: 'normal', unitCents: 10000, phase: 2 },
    { code: 'DEMO-VISITA', tooth: '11', quantity: 1, priority: 'normal', unitCents: 5000, phase: 1 },
    { code: 'DEMO-IGIENE', tooth: '', quantity: 1, priority: 'normal', unitCents: 4000, phase: 1 }] });

  await page.goto('/');
  await selectPatient(page, 'Piera');
  await page.locator('#treatment-module').click();
  const card = page.locator('.treatment-plan').filter({ hasText: 'Piano stimato' });
  await card.getByText(/Assicurazione primaria 152,00/).waitFor();
  assert.equal(await page.locator('#treatment-estimate-date').inputValue(), today());
  const rows = card.locator('.treatment-plan-lines > li');
  const texts = async () => (await rows.allTextContents()).map(text => text.replace(/\s+/g, ' '));
  // Con i subtotali le voci sono raggruppate per fase.
  let lines = await texts();
  assert.equal(lines.length, 5);
  assert.match(lines[0], /Visita.*50,00.*Primaria 40,00.*Secondaria 5,00.*Paziente 5,00/);
  assert.match(lines[1], /Igiene.*40,00.*Primaria 32,00.*Secondaria 4,00.*Paziente 4,00/);
  assert.match(lines[2], /Subtotale fase 1.*90,00.*Primaria 72,00/);
  assert.match(lines[3], /Restauro.*100,00.*Primaria 80,00.*Secondaria 10,00.*Paziente 10,00/);
  assert.match(lines[4], /Subtotale fase 2/);
  await card.getByText(/Assicurazione secondaria 19,00.*Quota paziente 19,00/).waitFor();
  await card.getByText(/Residuo Fondo primario \(primaria\): massimale annuo senza limite · franchigia 0,00/).waitFor();
  await card.getByText(/Residuo Fondo secondario \(secondaria\)/).waitFor();

  // Senza subtotali, ordinate per dente: le voci senza dente restano in fondo.
  await page.locator('#treatment-show summary').click();
  await page.locator('#treatment-show').getByLabel('Subtotali per fase').uncheck();
  await page.locator('#treatment-sort').selectOption('tooth');
  await card.locator('.treatment-subtotal').waitFor({ state: 'detached' });
  lines = await texts();
  assert.deepEqual(lines.map(text => text.match(/Visita|Igiene|Restauro/)[0]), ['Visita', 'Restauro', 'Igiene']);
  await page.locator('#treatment-show').getByLabel('Onorari').uncheck();
  await card.locator('.treatment-plan-lines .treatment-amount').first().waitFor({ state: 'detached' });
  await page.locator('#treatment-show').getByLabel('Residuo assicurativo').uncheck();
  await card.locator('.treatment-remaining').first().waitFor({ state: 'detached' });
  await page.locator('#treatment-show').getByLabel('Onorari').check();

  // Una nuova proposta riceve le stime dopo il salvataggio.
  await page.getByRole('button', { name: 'Nuovo piano' }).click();
  await page.locator('#treatment-name').fill('Seconda proposta');
  await page.locator('#treatment-draft-lines [name="code"]').selectOption('DEMO-VISITA');
  await page.locator('#treatment-draft-lines [name="price"]').fill('60');
  await page.getByRole('button', { name: 'Salva proposta' }).click();
  await page.getByText('Proposta salvata.').waitFor();
  const second = page.locator('.treatment-plan').filter({ hasText: 'Seconda proposta' });
  await second.getByText(/Primaria 48,00/).waitFor();

  // Alla data dell'anno precedente nessuna copertura è valida.
  await page.locator('#treatment-show').getByLabel('Residuo assicurativo').check();
  await page.locator('#treatment-estimate-date').fill((Number(year) - 1) + '-06-01');
  await card.getByText(/Nessuna copertura valida/).waitFor();
  await card.getByText(/Quota paziente 190,00/).waitFor();
  assert.deepEqual(errors, []);
});
