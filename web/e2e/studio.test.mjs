import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { selectPatient, startDemo, today } from './harness.mjs';
import { localMinuteOfDay } from '../modules/agenda/public/studio-zone.mjs';

test('studio configuration: chair and appointment type from Tabelle, typed booking in the studio time zone', async context => {
  // Le Tabelle richiedono un accesso autenticato: utente locale sintetico con ruoli amministratore e reception.
  const password = randomBytes(18).toString('base64url');
  const localAuth = createLocalAuth([{
    username: 'e2e-studio', name: 'Studio E2E', roles: ['amministratore', 'reception'], passwordHash: await hashLocalPassword(password),
  }], { requireMfa: false });
  const { page, api, errors } = await startDemo(context, { localAuth });
  await page.goto('/');
  await page.waitForURL('**/login');
  await page.getByLabel('Nome utente').fill('e2e-studio');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL(url => url.pathname === '/');
  await api('/api/patients', { method: 'POST', body: { firstName: 'Eva', lastName: 'Prova', birthDate: '1985-05-05', phone: '5550002' } });

  await page.locator('#tables-module').click();
  await page.locator('#studio-types summary').click();
  await page.locator('#studio-type-name').fill('Igiene');
  await page.locator('#studio-type-minutes').fill('45');
  await page.locator('#studio-types-form button[type="submit"]').click();
  await page.locator('#studio-types-list li').filter({ hasText: 'Igiene · 45 min' }).waitFor();
  await page.locator('#studio-operatories summary').click();
  await page.locator('#studio-operatory-name').fill('Chirurgia');
  await page.locator('#studio-operatory-position').fill('4');
  await page.locator('#studio-operatories-form button[type="submit"]').click();
  await page.locator('#studio-operatories-list li').filter({ hasText: '4. Chirurgia' }).waitFor();
  await page.locator('#studio-settings summary').click();
  await page.waitForFunction(() => document.querySelector('#studio-time-zone').value === 'Europe/Rome');
  // Orari di apertura: domenica chiusa, sabato mattina.
  await page.locator('#studio-opening-hours [data-day="6"] [data-field="open"]').uncheck();
  await page.locator('#studio-opening-hours [data-day="5"] [data-field="end"]').fill('13:00');
  await page.locator('#studio-settings-form button[type="submit"]').click();
  await page.locator('#studio-settings-feedback').getByText(/Impostazioni salvate/).waitFor();
  const { settings } = await api('/api/tables/studio');
  assert.deepEqual(settings.openingHours.slice(5), [{ start: 480, end: 780 }, null]);
  // Definizioni configurabili e dati dello studio.
  await page.locator('#definitions-payment-method summary').click();
  await page.locator('#definitions-payment-method-list li').filter({ hasText: '1. Contanti' }).waitFor();
  await page.locator('#definitions-payment-method-name').fill('Buono welfare');
  await page.locator('#definitions-payment-method-position').fill('6');
  await page.locator('#definitions-payment-method-form button[type="submit"]').click();
  await page.locator('#definitions-payment-method-list li').filter({ hasText: '6. Buono welfare' }).waitFor();
  await page.locator('#studio-profile summary').click();
  await page.locator('#studio-profile-form input[name="name"]').fill('Studio Fittizio E2E');
  await page.locator('#studio-profile-form input[name="province"]').fill('rm');
  await page.locator('#studio-profile-form button[type="submit"]').click();
  await page.locator('#studio-profile-feedback').getByText('Dati dello studio salvati.').waitFor();
  const { profile } = await api('/api/tables/studio-profile');
  assert.deepEqual([profile.name, profile.province], ['Studio Fittizio E2E', 'RM']);

  await page.locator('#agenda-module').click();
  await page.locator('#date').fill(today());
  await page.locator('.agenda-grid__heading').filter({ hasText: 'Chirurgia' }).waitFor();
  await selectPatient(page, 'Eva');
  await page.locator('#new-appointment').click();
  assert.match(await page.locator('#appointment-zone').textContent(), /Europe\/Rome/);
  await page.locator('#operatory').selectOption({ label: 'Chirurgia' });
  await page.locator('#appointment-type').selectOption({ label: 'Igiene · 45 min' });
  assert.equal(await page.locator('#duration').inputValue(), '45');
  await page.locator('#assistant-before').fill('10');
  await page.locator('#appointment-date').fill(today());
  await page.locator('#appointment-time').fill('10:00');
  await page.locator('#save-appointment').click();
  await page.locator('#feedback').getByText('Appuntamento creato.').waitFor();
  await page.locator('.agenda-grid__event--typed').filter({ hasText: 'Eva Prova' }).locator('.agenda-grid__assistant').first().waitFor({ state: 'attached' });
  assert.ok(await page.locator('.agenda-grid__closed').count() > 0, 'closed hours are shaded');

  const day = await api('/api/agenda?date=' + today());
  const booked = day.appointments.find(item => item.patientName === 'Eva Prova');
  assert.equal(booked.pattern, '//' + 'X'.repeat(7));
  assert.equal(booked.typeId, day.appointmentTypes[0].id);
  assert.equal(localMinuteOfDay(booked.startMinute, 'Europe/Rome'), 600);
  assert.equal(booked.operatoryId, day.operatories.find(item => item.name === 'Chirurgia').id);
  assert.deepEqual(errors, []);
});
