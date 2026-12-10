import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../modules/auth/local.mjs';
import { base32Decode, generateTotpSecret, totpCode } from '../modules/auth/totp.mjs';
import { startDemo } from './harness.mjs';

test('an invalid reminder link shows feedback and removes the confirmation button', async context => {
  const { page, errors } = await startDemo(context);
  const status = page.getByRole('status');
  const confirm = page.getByRole('button', { name: 'Conferma la visita' });

  await page.goto('/confirm-appointment');
  await status.getByText('Link di conferma non valido o scaduto.').waitFor();
  assert.equal(await confirm.count(), 0);

  await page.goto('/confirm-appointment?lang=it#' + randomBytes(32).toString('base64url'));
  await confirm.click();
  await status.getByText('Link di conferma non valido o scaduto.').waitFor();
  assert.equal(await confirm.count(), 0);
  assert.deepEqual(errors, []);
});

test('two-step login and idle expiry: code after password, warning, stay connected, expiry back to login', async context => {
  const password = randomBytes(18).toString('base64url');
  const totpSecret = generateTotpSecret();
  let serverTime = Date.parse('2026-12-08T09:00:00Z');
  const localAuth = createLocalAuth([{
    username: 'e2e-clinico', name: 'Clinico E2E', roles: ['reception', 'clinico'],
    passwordHash: await hashLocalPassword(password), totpSecret,
  }], { now: () => serverTime, idleTimeout: 5 * 60_000, requireMfa: true });
  const { page, errors } = await startDemo(context, { localAuth });
  const advance = async ms => {
    serverTime += ms;
    await page.clock.runFor(ms);
  };
  await page.clock.install({ time: serverTime });

  await page.goto('/');
  await page.waitForURL('**/login');
  await page.getByLabel('Nome utente').fill('e2e-clinico');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.getByText('Inserisci il codice di verifica.').waitFor();
  await page.getByLabel('Codice di verifica').fill('000000');
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.getByText('Codice di verifica non valido.').waitFor();
  await page.getByLabel('Codice di verifica').fill(totpCode(base32Decode(totpSecret), Math.floor(serverTime / 30_000)));
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL(url => url.pathname === '/');
  await page.getByText('Clinico E2E').first().waitFor();

  const warning = page.locator('.session-idle-warning');
  await advance(3 * 60_000 + 10_000);
  await warning.getByText(/La sessione scade per inattività tra \d+ s\./).waitFor();
  await warning.getByRole('button', { name: 'Resta connesso' }).click();
  await advance(6_000);
  await assert.doesNotReject(warning.waitFor({ state: 'hidden' }));

  await advance(5 * 60_000 + 10_000);
  await page.waitForURL('**/login?expired=idle');
  await page.getByText('Sessione scaduta per inattività. Accedi di nuovo.').waitFor();
  assert.equal((await page.request.get('/api/session')).status(), 401);
  assert.deepEqual(errors, []);
});
