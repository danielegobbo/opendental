import assert from 'node:assert/strict';
import test from 'node:test';
import { selectPatient, startDemo } from './harness.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('chart summary: patient data, notes, commands, planned visits, plans and images', async context => {
  const { page, api, store, errors } = await startDemo(context);
  page.setDefaultTimeout(8000);
  const { id } = await api('/api/patients', { method: 'POST', body: { firstName: 'Sara', lastName: 'Riepilogo', birthDate: '1980-06-15', firstVisit: '2021-05-04' } })
    .then(({ patient }) => patient);
  const base = `/api/patients/${id}`;
  store.insurance.add(id, { insurer: 'Compagnia Demo', coverageBps: 5000, validFrom: '2020-01-01' });
  store.treatment.create(id, { title: 'Piano sintetico', lines: [{ code: 'DEMO-RESTAURO', tooth: '16', quantity: 1, priority: 'normal' }] });
  for (const [name, folder] of [['Pano.png', 'radiografie'], ['Volto.png', 'foto']]) {
    await api(base + '/documents', { method: 'POST', body: { name, category: 'image', mimeType: 'image/png', contentBase64: png, folder } });
  }
  await api('/api/tables/patient-fields', { method: 'PUT', body: { name: 'Sport', type: 'text', position: 1, locations: ['clinical'] } });

  await page.goto('/');
  await selectPatient(page, 'Riepilogo');
  await page.locator('#clinical-module').click();
  const card = page.locator('#clinical-summary');
  await card.getByText(/4[56] anni · nascita 15 giu 1980/).waitFor();
  await card.getByText('4 mag 2021').waitFor();
  await card.getByText('Compagnia Demo').waitFor();

  // Campo aggiuntivo compilato in Cartella.
  await card.getByRole('button', { name: 'Modifica campi aggiuntivi' }).click();
  await card.getByLabel('Sport').fill('Nuoto');
  await card.getByRole('button', { name: 'Salva campi aggiuntivi' }).click();
  await card.locator('.patient-field-values').getByText('Nuoto').waitFor();

  // Nota di trattamento e premedicazione, con avviso in evidenza e storico.
  const save = card.getByRole('button', { name: 'Salva nota di trattamento' });
  assert.equal(await save.isDisabled(), true);
  await card.getByLabel('Nota di trattamento', { exact: true }).fill('Sedute brevi');
  await card.getByLabel('Premedicazione necessaria').check();
  await card.getByLabel('Nota sulla premedicazione').fill('Profilassi prima della seduta');
  await save.click();
  await card.getByText('Nota di trattamento salvata.').waitFor();
  await card.locator('.clinical-premedication').getByText('Premedicazione necessaria: Profilassi prima della seduta').waitFor();
  // Una modifica concorrente non si sovrascrive.
  const { version } = store.careNotes.get(id);
  store.careNotes.save(id, { treatmentNote: 'Cambiata altrove', premedication: true, premedicationNote: '', version }, { name: 'Altro' });
  await card.getByLabel('Nota di trattamento', { exact: true }).fill('Bozza');
  await save.click();
  await card.getByRole('button', { name: 'Scarta e ricarica' }).click();
  await page.waitForFunction(() => document.querySelector('#clinical-treatment-note').value === 'Cambiata altrove');

  // Comunicazione registrata senza lasciare la Cartella: compare nel registro.
  await page.locator('#context-panel').getByRole('button', { name: 'Nuova comunicazione' }).click();
  const contact = page.getByRole('dialog', { name: 'Nuova comunicazione' });
  await contact.getByLabel('Nota del contatto').fill('Conferma telefonica');
  await contact.getByRole('button', { name: 'Registra contatto' }).click();
  await page.locator('#clinical-log').getByText('Conferma telefonica').waitFor();

  await page.locator('#context-panel').getByRole('button', { name: 'Scheda ortodontica' }).click();
  const ortho = page.locator('#ortho-chart dialog');
  await ortho.getByText('Sara Riepilogo').waitFor();
  await ortho.getByRole('button', { name: 'Chiudi' }).click();

  // Visita pianificata dalla Cartella e poi nella lavagnetta dell'Agenda.
  await card.getByRole('button', { name: 'Nuova visita pianificata' }).click();
  const visit = page.locator('#appointment-dialog');
  await visit.locator('#duration').fill('40');
  await visit.locator('#appointment-note').fill('Seconda seduta');
  await visit.getByRole('button', { name: 'Salva come pianificata' }).click();
  const planned = card.locator('[data-area="planned"]');
  await planned.getByText('Seconda seduta', { exact: false }).waitFor();
  await planned.getByRole('button', { name: /Nel pinboard/ }).click();
  await card.getByText('Visita nel pinboard', { exact: false }).waitFor();

  // Immagini: filtro per cartella e ingrandimento.
  const images = card.locator('[data-area="images"]');
  assert.equal(await images.locator('li').count(), 2);
  await images.getByLabel('Cartella').selectOption('radiografie');
  assert.equal(await images.locator('li').count(), 1);
  await images.getByRole('button', { name: 'Ingrandisci Pano.png' }).click();
  const large = page.getByRole('dialog', { name: 'Pano.png' });
  await page.waitForFunction(() => document.querySelector('.clinical-image-large img').naturalWidth > 0);
  await large.getByRole('button', { name: 'Chiudi' }).click();
  if (process.env.SHOT) await card.screenshot({ path: process.env.SHOT + '-scheda.png' });

  // Verso gli altri moduli: consenso e nuovo piano.
  await page.locator('#context-panel').getByRole('button', { name: 'Raccogli consenso' }).click();
  await page.waitForFunction(() => document.activeElement?.id === 'documents-consent-template');
  await page.locator('#clinical-module').click();
  await card.getByText('Piano sintetico').waitFor();
  await card.getByRole('button', { name: 'Nuovo piano' }).click();
  await page.waitForFunction(() => document.activeElement?.id === 'treatment-name');
  await page.locator('#agenda-module').click();
  await page.locator('#agenda-pinboard').getByText('Pianificata · 40 min').waitFor();

  // Tolta dall'elenco; la Cartella segue anche i cambi fatti altrove.
  await page.locator('#clinical-module').click();
  await planned.getByRole('button', { name: /Togli dall’elenco/ }).click();
  await planned.getByText('Nessuna visita pianificata.').waitFor();
  store.treatment.create(id, { title: 'Secondo piano', lines: [{ code: 'DEMO-VISITA', quantity: 1, priority: 'normal' }] });
  await page.locator('#agenda-module').click();
  await page.locator('#clinical-module').click();
  await card.getByText('Secondo piano').waitFor();
  await page.setViewportSize({ width: 390, height: 800 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (process.env.SHOT) await card.screenshot({ path: process.env.SHOT + '-stretto.png' });
  assert.deepEqual(errors, []);
});
