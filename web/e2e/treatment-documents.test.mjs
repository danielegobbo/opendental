import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo } from './harness.mjs';

test('treatment plan header, saved plan, active plan, e-mail, consent and lab case from the plan', async context => {
  const { page, store, errors } = await startDemo(context, { gateways: { email: { send: async () => {} } } });
  store.studio.profile.save({ name: 'Studio Demo', email: 'studio@example.test', phone: '', version: store.studio.profile.get().version });
  const patient = store.patients.create({ firstName: 'Nora', lastName: 'Intestazione' });
  store.patientRegistry.update(patient.id, store.patientRegistry.get(patient.id).version, { email: 'nora@example.test' }, 'test');
  const provider = store.availability.addProvider('Dott. Presentatore');
  const plan = store.treatment.create(patient.id, { title: 'Corona 46', lines: [
    { code: 'DEMO-RESTAURO', tooth: '46', quantity: 1, priority: 'high', unitCents: 30000 },
    { code: 'DEMO-VISITA', tooth: '', quantity: 1, priority: 'normal', unitCents: 5000 }] });

  await page.goto('/');
  await selectPatient(page, 'Nora');
  await page.locator('#treatment-module').click();
  const card = page.locator('.treatment-plan').filter({ hasText: 'Corona 46' });
  await card.getByText(/Totale 350,00/).waitFor();

  // Intestazione: nota su più righe, presentatore e data.
  await card.getByRole('button', { name: 'Intestazione di Corona 46' }).click();
  const header = page.locator('#treatment-header-dialog');
  await header.getByLabel('Nota del piano').fill('Valutare il colore con il paziente.\nPortare la radiografia.');
  await header.getByLabel('Presentato da').selectOption(provider.id);
  await header.getByLabel('Data di presentazione').fill('2026-12-22');
  await header.getByRole('button', { name: 'Salva intestazione' }).click();
  await page.getByText('Intestazione salvata.').waitFor();
  await card.getByText(/Presentato da Dott\. Presentatore il 22 dic 2026/).waitFor();
  await card.locator('.treatment-note').getByText(/Portare la radiografia/).waitFor();

  // Piano salvato: copia datata elencata nel piano.
  await card.getByRole('button', { name: 'Salva una copia datata di Corona 46' }).click();
  await page.getByText('Piano salvato: la copia resta invariata.').waitFor();
  await card.getByText('Piani salvati (1)').click();
  await card.getByText(/Salvato il .* da Demo locale · revisione 2 · 350,00/).waitFor();

  // Invio del preventivo per e-mail nella coda dei messaggi del paziente.
  await card.getByRole('button', { name: 'Invia Corona 46 per e-mail' }).click();
  await page.getByText('Preventivo accodato per l’invio per e-mail.').waitFor();
  const [message] = store.messages.thread(patient.id).messages;
  assert.equal(message.subject, 'Preventivo · Corona 46 · Studio Demo');
  assert.match(message.body, /Nota: Valutare il colore/);

  // Caso di laboratorio dal piano, con la lavorazione proposta dalle voci.
  await card.locator('.treatment-lab-panel summary').click();
  const lab = card.locator('.treatment-lab-panel');
  assert.match(await lab.getByLabel('Lavorazione').inputValue(), /Restauro 46/);
  await lab.getByLabel('Laboratorio').fill('Lab Sintetico');
  await lab.getByRole('button', { name: 'Crea caso di laboratorio' }).click();
  await page.getByText('Caso di laboratorio creato.').waitFor();
  await card.getByText(/Laboratorio: Lab Sintetico · Restauro 46, Visita · Da inviare/).waitFor();

  // Consenso con le voci del piano, firmato e salvato in Documenti.
  await card.getByRole('button', { name: 'Consenso dal piano Corona 46' }).click();
  const consent = page.locator('#treatment-consent-dialog');
  await consent.getByRole('button', { name: 'Prepara il testo' }).click();
  await consent.getByText(/Piano di cura «Corona 46», revisione 2:/).waitFor();
  const pad = await consent.locator('canvas').boundingBox();
  await page.mouse.move(pad.x + 30, pad.y + 60);
  await page.mouse.down();
  await page.mouse.move(pad.x + 160, pad.y + 110, { steps: 8 });
  await page.mouse.up();
  await consent.getByRole('button', { name: 'Salva consenso firmato' }).click();
  await page.getByText('Consenso firmato salvato in Documenti.').waitFor();
  assert.equal(store.documents.consents(patient.id)[0].planId, plan.id);

  // Piano attivo dopo l'accettazione: voci da eseguire e totale.
  assert.equal(store.treatment.accept(patient.id, { planId: plan.id, version: 2 }), 'accepted');
  await page.reload();
  await selectPatient(page, 'Nora');
  await page.locator('#treatment-module').click();
  const active = page.locator('#treatment-active');
  await active.getByText(/Restauro · Dente 46 · Corona 46/).waitFor();
  await active.getByText(/Da eseguire 350,00/).waitFor();
  assert.deepEqual(errors, []);
});
