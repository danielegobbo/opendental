import assert from 'node:assert/strict';
import test from 'node:test';
import { addDays, zonedMinute } from '../modules/agenda/public/studio-zone.mjs';
import { openActions, startDemo, today } from './harness.mjs';

// G09: la fascia liberata si offre con un link personale; il primo che accetta vince, gli altri vedono il posto assegnato.
test('released slot is offered with personal links, the first acceptance wins and history can be cancelled', async context => {
  const { page, api, errors, store, origin } = await startDemo(context);
  const day = addDays(today(), 3);
  const at = (date, hour, minute = 0) => zonedMinute(date, hour * 60 + minute, 'Europe/Rome');
  const slotStart = at(day, 9);

  const { patient: freed } = await api('/api/patients', { method: 'POST', body: { firstName: 'Lino', lastName: 'Libero' } });
  const { patient: wanda } = await api('/api/patients?include=registration', { method: 'POST', body: {
    firstName: 'Wanda', lastName: 'Attesa', phone: '+39 333 000 0301', consentSms: 'yes' } });
  const { patient: bruno } = await api('/api/patients?include=registration', { method: 'POST', body: {
    firstName: 'Bruno', lastName: 'Attesa', phone: '+39 333 000 0302', consentSms: 'no',
    email: 'bruno.e2e@example.test', consentEmail: 'yes' } });
  const { appointment: freedVisit } = await api('/api/agenda', { method: 'POST', body: {
    patientId: freed.id, operatoryId: 'chair-a', startMinute: slotStart, pattern: 'XXXXXX' } });
  const later = addDays(today(), 5);
  const { appointment: wandaVisit } = await api('/api/agenda', { method: 'POST', body: {
    patientId: wanda.id, operatoryId: 'chair-b', startMinute: at(later, 10), pattern: 'XXXXXX' } });
  const { appointment: brunoVisit } = await api('/api/agenda', { method: 'POST', body: {
    patientId: bruno.id, operatoryId: 'chair-c', startMinute: at(later, 11), pattern: 'XXXXXX' } });
  await api('/api/agenda/waitlist', { method: 'POST', body: { appointmentId: wandaVisit.id, from: today(), to: later } });
  await api('/api/agenda/waitlist', { method: 'POST', body: { appointmentId: brunoVisit.id, from: today(), to: later } });

  await page.goto('/');
  await page.locator('#date').fill(day);
  const card = page.locator('#agenda-grid [data-appointment-id="' + freedVisit.id + '"]');
  await card.waitFor();
  await card.click();
  await page.getByRole('button', { name: 'Annulla appuntamento di Lino Libero' }).click();
  const dialog = page.locator('#appointment-dialog');
  await dialog.getByLabel('Disdetto: il paziente ha avvisato').check();
  await dialog.locator('#save-appointment').click();
  await page.locator('#feedback').getByText('Appuntamento annullato.').waitFor();
  await page.getByRole('button', { name: 'Cerca pazienti per la fascia liberata' }).click();
  const planning = page.locator('#agenda-planning dialog');
  await planning.getByText(/Wanda Attesa/).waitFor();
  await planning.getByText(/Bruno Attesa/).waitFor();
  await planning.getByRole('button', { name: 'Offri ai pazienti in attesa' }).click();
  await planning.getByText(/Offerta inviata a:/).waitFor();
  const pending = store.outbox.list('pending');
  assert.deepEqual(pending.map(item => item.channel).sort(), ['email', 'sms']);
  const tokenOf = patientId => {
    const item = pending.find(entry => entry.patientId === patientId);
    return /#([A-Za-z0-9_-]{43})/.exec(store.outbox.get(item.id).body)?.[1];
  };
  const wandaToken = tokenOf(wanda.id);
  const brunoToken = tokenOf(bruno.id);
  assert.ok(wandaToken && brunoToken);
  await planning.locator('[data-close]').click();
  await planning.waitFor({ state: 'hidden' });

  // Pagina pubblica dell'offerta: Wanda accetta per prima.
  const wandaPage = await page.context().newPage();
  await wandaPage.goto(origin + '/offer?lang=it-IT#' + wandaToken);
  await wandaPage.getByRole('button', { name: 'Accetto' }).waitFor();
  await wandaPage.getByText('Offerta per un posto libero').waitFor();
  await wandaPage.getByText('30 min').waitFor();
  await wandaPage.getByRole('button', { name: 'Accetto' }).click();
  await wandaPage.getByText(/Appuntamento confermato/).waitFor();
  assert.equal(store.get(wandaVisit.id).startMinute, slotStart);
  assert.equal(store.get(wandaVisit.id).operatoryId, 'chair-a');
  assert.equal(store.waitlist.list(Math.floor(Date.now() / 60_000)).length, 1);

  const brunoPage = await page.context().newPage();
  await brunoPage.goto(origin + '/offer?lang=it-IT#' + brunoToken);
  await brunoPage.getByText('Posto già assegnato.').waitFor();
  assert.equal(await brunoPage.getByRole('button', { name: 'Accetto' }).isHidden(), true);
  assert.equal(store.get(brunoVisit.id).startMinute, at(later, 11));

  // Storico dalla Lista d'attesa.
  await openActions(page);
  await page.locator('#waitlist-open').click();
  await planning.getByRole('button', { name: 'Offerte inviate' }).click();
  await planning.getByText(/Wanda Attesa/).waitFor();
  await planning.getByText(/Assegnata/).waitFor();
  await planning.getByText(/Accettata/).waitFor();
  await planning.getByText(/Bruno Attesa/).waitFor();

  // Una seconda offerta da una fascia libera si annulla dallo storico.
  await planning.locator('[data-close]').click();
  await openActions(page);
  await page.locator('#waitlist-open').click();
  await planning.getByRole('button', { name: 'Offri una fascia libera' }).click();
  const offerForm = planning.locator('[data-panel="offer"]');
  await offerForm.locator('[name="offerOperatoryId"]').selectOption('chair-a');
  await offerForm.locator('[name="offerDate"]').fill(day);
  await offerForm.locator('[name="offerTime"]').fill('14:00');
  await offerForm.locator('[name="offerDuration"]').fill('30');
  await offerForm.getByRole('button', { name: 'Offri ai pazienti in attesa' }).click();
  await planning.getByText(/Offerta inviata a: Bruno Attesa/).waitFor();
  await planning.locator('[data-close]').click();
  await openActions(page);
  await page.locator('#waitlist-open').click();
  await planning.getByRole('button', { name: 'Offerte inviate' }).click();
  await planning.getByText(/Aperta/).waitFor();
  await planning.getByRole('button', { name: 'Annulla offerta' }).click();
  await planning.getByText('Offerta annullata.').waitFor();
  await planning.locator('li > p').filter({ hasText: 'Annullata' }).first().waitFor();
  const offers = (await api('/api/agenda/asap-offers')).offers;
  assert.equal(offers.length, 2);
  assert.deepEqual(offers.map(item => item.status).sort(), ['assigned', 'cancelled']);
  assert.deepEqual(errors, []);
});
