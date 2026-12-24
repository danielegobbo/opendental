import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createReminderSender } from '../modules/agenda/reminders.mjs';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { createSmsGateway } from '../modules/communications/gateways.mjs';
import { runCommunications, signWebhook } from '../modules/communications/routes.mjs';
import { selectPatient, startDemo, today } from './harness.mjs';

// Studio con accesso locale, gateway SMS sintetico che raccoglie i messaggi e webhook delle risposte.
async function startStudio(context) {
  const password = randomBytes(18).toString('base64url');
  const webhookSecret = randomBytes(32).toString('hex');
  const delivered = [];
  const outcome = { status: 200 };
  const gateways = {
    sms: createSmsGateway({
      endpoint: 'https://gateway.invalid/sms', key: randomBytes(16).toString('hex'),
      fetchImpl: async (_, options) => {
        if (outcome.status === 200) delivered.push(JSON.parse(options.body));
        return new Response('{}', { status: outcome.status });
      },
    }),
  };
  const reminderSender = createReminderSender({ ...gateways, replyHint: true });
  const localAuth = createLocalAuth([{
    username: 'e2e-studio', name: 'Studio E2E', roles: ['amministratore', 'reception'], passwordHash: await hashLocalPassword(password),
  }], { requireMfa: false });
  const demo = await startDemo(context, { localAuth, gateways, reminderSender, webhookSecret });
  const { page, origin, store } = demo;
  await page.goto('/');
  await page.waitForURL('**/login');
  await page.getByLabel('Nome utente').fill('e2e-studio');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL(url => url.pathname === '/');
  return {
    ...demo, delivered, outcome,
    dispatch: () => runCommunications(store, { reminderSender, gateways }),
    async incoming(from, text) {
      const body = JSON.stringify({ id: randomBytes(8).toString('hex'), channel: 'sms', from, text });
      const timestamp = String(Math.floor(Date.now() / 1000));
      const response = await fetch(origin + '/webhooks/messages', {
        method: 'POST', body,
        headers: { 'Content-Type': 'application/json', 'X-Webhook-Timestamp': timestamp, 'X-Webhook-Signature': signWebhook(webhookSecret, timestamp, body) },
      });
      assert.ok(response.ok, 'webhook ' + response.status);
    },
  };
}

test('messages: campaign through the queue, failed send retried, patient reply read and answered, STOP revokes the consent', async context => {
  const { page, api, errors, delivered, outcome, dispatch, incoming } = await startStudio(context);
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Clio', lastName: 'Prova', birthDate: '1972-02-02', phone: '+39 333 0000011' } });
  await api('/api/patients/' + patient.id + '/recalls', { method: 'POST', body: { title: 'Igiene', dueDate: today(), intervalMonths: 6 } });

  await page.reload();
  await selectPatient(page, 'Clio');
  await page.locator('#recalls-module').click();
  await page.locator('#recall-filter button[type="submit"]').click();
  await page.locator('.recall-campaign summary').first().click();
  await page.locator('#recall-campaign-form button[type="submit"]').click();
  await page.locator('#recall-campaign-feedback').getByText('1 messaggi pronti, 0 esclusi.').waitFor();
  await page.locator('#recall-campaign-send').click();
  await page.locator('#recall-campaign-feedback').getByText('Messaggi in coda: 1.').waitFor();

  // Gateway non disponibile: il messaggio resta in coda con il motivo e si può riprovare dalla coda.
  outcome.status = 503;
  await dispatch();
  await page.locator('#message-queue summary').click();
  const queued = page.locator('#message-queue-list > li').filter({ hasText: 'Clio Prova' });
  await queued.getByText('il gateway ha risposto 503', { exact: false }).waitFor();
  assert.equal((await api('/api/patients/' + patient.id + '/recalls')).communications.length, 0);
  await queued.getByRole('button', { name: 'Annulla il messaggio per Clio Prova' }).click();
  await queued.getByRole('button', { name: 'Riprova il messaggio per Clio Prova' }).click();
  await queued.getByText('In coda', { exact: false }).waitFor();
  outcome.status = 200;
  await dispatch();
  assert.equal(delivered.length, 1);
  await page.locator('#message-queue-refresh').click();
  await queued.getByText('Inviato', { exact: false }).waitFor();
  const { communications } = await api('/api/patients/' + patient.id + '/recalls');
  assert.deepEqual(communications.map(item => item.channel), ['sms']);
  assert.notEqual(communications[0].outcome, 'simulated');

  // La risposta del paziente compare tra i messaggi ricevuti e nella sua scheda.
  await incoming('+393330000011', 'Posso venire di pomeriggio?');
  await page.locator('#message-inbox summary').click();
  await page.locator('#message-inbox-unread').getByRole('button', { name: /Clio Prova · 1 non letti/ }).waitFor();
  await page.reload();
  await selectPatient(page, 'Clio');
  await page.locator('#patients-module').click();
  await page.locator('#patient-messages summary').getByText('Messaggi (1 non letti)').click();
  const thread = page.locator('.message-thread');
  await thread.getByText('Posso venire di pomeriggio?').waitFor();
  await page.locator('#patient-messages summary').getByText('Messaggi', { exact: true }).waitFor();
  await page.locator('#patient-messages textarea').fill('Certo, la richiamiamo.');
  await page.getByRole('button', { name: 'Invia messaggio' }).click();
  await thread.getByText('Certo, la richiamiamo.').waitFor();
  await dispatch();
  assert.equal(delivered.length, 2);

  await incoming('+393330000011', 'STOP');
  await page.getByRole('button', { name: 'Aggiorna conversazione' }).click();
  await thread.getByText('Ha revocato il consenso al canale').waitFor();
  await page.locator('#patient-messages textarea').fill('Ancora un messaggio');
  await page.getByRole('button', { name: 'Invia messaggio' }).click();
  await page.locator('#patient-messages .feedback.error').waitFor();
  assert.equal(delivered.length, 2);
  assert.deepEqual(errors, []);
});

test('online booking and reminder rule: settings in Gestione, personal link, request approved from Agenda', async context => {
  const { page, api, errors, store, delivered, dispatch } = await startStudio(context);
  const { patient } = await api('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Prova', birthDate: '1980-08-08', phone: '+39 333 0000012' } });
  await api('/api/patients/' + patient.id, { method: 'PATCH', body: { version: 1, consentSms: 'yes', preferredContactChannel: 'sms' } });
  await api('/api/tables/appointment-types', { method: 'PUT', body: { name: 'Controllo', minutes: 30, color: '#247a61' } });

  await page.reload();
  await page.locator('#tables-module').click();
  await page.locator('#automatic-reminders summary').click();
  const reminders = page.locator('#automatic-reminders');
  await reminders.getByText('Gateway SMS: configurato', { exact: false }).waitFor();
  await reminders.getByLabel('Attiva i promemoria automatici').check();
  await reminders.getByLabel('Ore di anticipo').fill('24');
  await reminders.getByRole('button', { name: 'Salva regola' }).click();
  await reminders.getByText('Regola dei promemoria salvata.').waitFor();
  await page.locator('#online-booking summary').click();
  const booking = page.locator('#online-booking');
  await booking.getByLabel('Attiva la prenotazione online').check();
  await booking.getByLabel('Giorni prenotabili').fill('30');
  await booking.getByLabel('Controllo · 30 min').check();
  await booking.getByRole('button', { name: 'Salva prenotazione online' }).click();
  await booking.getByText('Prenotazione online salvata.').waitFor();

  await selectPatient(page, 'Ada');
  await page.locator('#patients-module').click();
  await page.locator('#patient-messages summary').click();
  await page.getByRole('button', { name: 'Crea link' }).click();
  await page.locator('.message-link').waitFor();
  const link = await page.locator('.message-link').innerText();

  // Il paziente apre il link in un browser senza sessione.
  const visitor = await (await page.context().browser().newContext({ locale: 'it-IT' })).newPage();
  visitor.on('pageerror', error => errors.push(error.message));
  await visitor.goto(link);
  await visitor.getByText('Ciao Ada', { exact: false }).waitFor();
  assert.equal(new URL(visitor.url()).hash, '');
  assert.equal(await visitor.getByLabel('Cognome').isVisible(), false);
  const last = await visitor.getByLabel('Giorno').getAttribute('max');
  await visitor.getByLabel('Giorno').fill(last);
  await visitor.locator('.booking-slots label').first().click();
  await visitor.getByLabel('Nota per lo studio (facoltativa)').fill('Sensibilità al freddo');
  await visitor.getByRole('button', { name: 'Invia la richiesta' }).click();
  await visitor.getByText('Richiesta inviata per', { exact: false }).waitFor();

  await page.reload();
  await page.locator('#agenda-module').click();
  await page.getByRole('button', { name: 'Richieste online (1)' }).click();
  const entry = page.locator('.online-requests > li');
  await entry.getByText('Sensibilità al freddo').waitFor();
  await entry.getByRole('button', { name: 'Approva la richiesta di Ada Prova' }).click();
  await page.locator('#online-requests-dialog').getByText('Appuntamento creato. L’avviso al paziente è in coda.').waitFor();
  const day = await api('/api/agenda?date=' + last);
  const visit = day.appointments.find(item => item.patientName === 'Ada Prova');
  assert.equal(visit.pattern, 'XXXXXX');

  // La regola programma il promemoria della nuova visita; l’avviso di conferma parte dalla coda.
  await dispatch();
  assert.equal(delivered.length, 1);
  const reminder = await api('/api/agenda/' + visit.id + '/reminder');
  assert.deepEqual([reminder.source, reminder.channel, reminder.state], ['rule', 'sms', 'pending']);

  // Richiesta dal link generale: senza scheda non si approva; lo staff registra il paziente e poi approva.
  const { appointmentTypes } = await api('/api/tables/appointment-types');
  store.onlineBooking.request({
    link: null, contact: { firstName: 'Nilo', lastName: 'Nuovo', phone: '+393330000013', email: '', birthDate: '1991-01-01' },
    typeId: appointmentTypes[0].id, slot: { startMinute: visit.startMinute + 60, duration: 30, operatoryId: visit.operatoryId, providerId: null }, note: '',
  });
  await page.reload();
  await page.getByRole('button', { name: 'Richieste online (1)' }).click();
  const general = page.locator('.online-requests > li').filter({ hasText: 'link generale' });
  await general.getByRole('button', { name: 'Approva la richiesta di Nilo Nuovo' }).click();
  await page.locator('#online-requests-dialog').getByText('Seleziona o registra il paziente prima di approvare.').waitFor();
  await general.getByRole('button', { name: 'Registra come nuovo paziente' }).click();
  await page.locator('#online-requests-dialog').getByText('Paziente registrato: ora approva la richiesta.').waitFor();
  await general.getByRole('button', { name: 'Approva la richiesta di Nilo Nuovo' }).click();
  await page.locator('#online-requests-dialog').getByText('Appuntamento creato.', { exact: false }).waitFor();
  await page.locator('#online-requests-dialog').getByRole('button', { name: 'Chiudi' }).click();

  // Dalla visita si esclude il promemoria programmato dalla regola, che non lo ricrea.
  await page.locator('#date').fill(last);
  await page.locator('.agenda-grid__event').filter({ hasText: 'Ada Prova' }).first().waitFor();
  await page.getByRole('button', { name: /^Azioni per Ada Prova/ }).first().click();
  await page.getByRole('button', { name: 'Promemoria appuntamento di Ada Prova' }).click();
  const planning = page.getByRole('dialog', { name: 'Promemoria dell’appuntamento' });
  await planning.getByText('Dalla regola automatica dello studio.', { exact: false }).waitFor();
  await planning.getByRole('button', { name: 'Disattiva' }).click();
  await planning.getByText('Promemoria escluso per questa visita', { exact: false }).waitFor();
  await dispatch();
  assert.equal((await api('/api/agenda/' + visit.id + '/reminder')).state, 'off');
  assert.deepEqual(errors, []);
});
