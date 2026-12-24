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

test('users and groups: the administrator creates a group and a user, who changes the provisional password at first login', async context => {
  const password = randomBytes(18).toString('base64url');
  const provisional = 'Provvisoria-' + randomBytes(9).toString('base64url');
  const chosen = 'Scelta-' + randomBytes(12).toString('base64url');
  const { page, api, errors } = await startDemo(context, async store => {
    store.access.importAccounts([{
      username: 'e2e-admin', name: 'Admin E2E', roles: ['amministratore', 'reception'], passwordHash: await hashLocalPassword(password), totpSecret: null,
    }]);
    return { localAuth: createLocalAuth(store.access.directory, { requireMfa: false, sessionBackend: store.sessions }) };
  });
  const login = async (username, secret) => {
    await page.goto('/login');
    await page.getByLabel('Nome utente').fill(username);
    await page.getByLabel('Password').fill(secret);
    await page.getByRole('button', { name: 'Accedi' }).click();
  };
  await login('e2e-admin', password);
  await page.waitForURL(url => url.pathname === '/');
  await api('/api/patients', { method: 'POST', body: { firstName: 'Ugo', lastName: 'Permessi', birthDate: '1980-01-01', phone: '5550101' } });

  await page.locator('#tables-module').click();
  const panel = page.locator('#access-users');
  await panel.locator('summary').click();
  await panel.locator('[data-users] tr').filter({ hasText: 'Admin E2E (tu)' }).waitFor();
  // Gruppo personalizzato: solo consultazione di pazienti e agenda.
  await panel.locator('[data-group-form] input[name="name"]').fill('Solo consultazione');
  await panel.locator('[data-permissions] input[value="patients:read"]').check();
  await panel.locator('[data-permissions] input[value="agenda:read"]').check();
  await panel.locator('[data-group-form] button[type="submit"]').click();
  await panel.getByText('Gruppo salvato.').waitFor();
  await panel.locator('[data-groups-list] li').filter({ hasText: 'Solo consultazione · 2 permessi' }).waitFor();

  await panel.locator('[data-user-form] input[name="username"]').fill('e2e-lettura');
  await panel.locator('[data-user-form] input[name="name"]').fill('Lettura E2E');
  await panel.locator('[data-groups]').getByLabel('Solo consultazione').check();
  await panel.locator('[data-user-form] input[name="password"]').fill(provisional);
  await panel.locator('[data-user-form] button[type="submit"]').click();
  await panel.getByText('Utente creato. Comunica la password provvisoria di persona.').waitFor();
  await panel.locator('[data-users] tr').filter({ hasText: 'Lettura E2E' }).filter({ hasText: 'Password provvisoria' }).waitFor();
  // Ultimo amministratore: il proprio account non ha i comandi per disattivarsi.
  assert.equal(await panel.locator('[data-users] tr').filter({ hasText: 'Admin E2E (tu)' }).getByRole('button', { name: /Disattiva/ }).count(), 0);
  const audit = await api('/api/audit?limit=50');
  assert.doesNotMatch(JSON.stringify(audit), new RegExp(provisional));

  await page.getByRole('button', { name: 'Esci' }).click();
  await page.waitForURL('**/login**');
  await login('e2e-lettura', provisional);
  // Primo accesso: solo il Profilo, finché la password provvisoria non è cambiata.
  await page.waitForURL(url => url.pathname === '/profile');
  await page.getByText('Stai usando una password provvisoria: scegline una nuova per continuare.').waitFor();
  assert.equal((await page.request.get('/api/patients?q=Ugo')).status(), 403);
  await page.getByLabel('Password attuale').first().fill(provisional);
  await page.getByLabel('Nuova password', { exact: true }).fill(chosen);
  await page.getByLabel('Ripeti la nuova password').fill(chosen);
  await page.getByRole('button', { name: 'Cambia password' }).click();
  await page.waitForURL(url => url.pathname === '/');
  await page.getByText('Lettura E2E').first().waitFor();
  // Comandi senza permesso nascosti: niente nuovo appuntamento né Gestione.
  await page.locator('#agenda-module').waitFor();
  assert.equal(await page.locator('#new-appointment').isVisible(), false);
  assert.equal(await page.locator('#tables-module').isVisible(), false);
  assert.equal((await page.request.get('/api/tables/users')).status(), 403);
  assert.deepEqual(errors, []);
});

test('with two-step verification on, the profile asks for a fresh code to change the password', async context => {
  const password = randomBytes(18).toString('base64url');
  const chosen = 'Scelta-' + randomBytes(12).toString('base64url');
  let serverTime = Date.parse('2026-12-08T09:00:00Z');
  const { page, errors } = await startDemo(context, async store => {
    store.access.importAccounts([{ username: 'e2e-codice', name: 'Codice E2E', roles: ['reception'], passwordHash: await hashLocalPassword(password), totpSecret: null }]);
    return { localAuth: createLocalAuth(store.access.directory, { now: () => serverTime, sessionBackend: store.sessions }) };
  });
  await page.goto('/login');
  await page.getByLabel('Nome utente').fill('e2e-codice');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL(url => url.pathname === '/');
  await page.goto('/profile');
  const passwordForm = page.locator('[data-password-form]');
  const totpForm = page.locator('[data-totp-form]');
  await totpForm.getByText('La verifica in due passaggi non è attiva.').waitFor();
  assert.equal(await passwordForm.getByLabel('Codice attuale').isVisible(), false);

  await totpForm.getByLabel('Password attuale').fill(password);
  await totpForm.getByRole('button', { name: 'Attiva la verifica' }).click();
  const confirmForm = page.locator('[data-confirm-form]');
  await confirmForm.getByLabel('Codice di verifica').waitFor();
  const secret = base32Decode(await confirmForm.getByLabel('Chiave').inputValue());
  const code = () => totpCode(secret, Math.floor(serverTime / 30_000));
  await confirmForm.getByLabel('Codice di verifica').fill(code());
  await confirmForm.getByRole('button', { name: 'Conferma' }).click();
  await page.getByText('Verifica in due passaggi attivata. Le altre sessioni sono state chiuse.').waitFor();

  await passwordForm.getByLabel('Password attuale').fill(password);
  await passwordForm.getByLabel('Nuova password', { exact: true }).fill(chosen);
  await passwordForm.getByLabel('Ripeti la nuova password').fill(chosen);
  await passwordForm.getByLabel('Codice attuale').fill(code());
  await passwordForm.getByRole('button', { name: 'Cambia password' }).click();
  await page.getByText('Codice di verifica non valido.').waitFor();
  serverTime += 60_000;
  await passwordForm.getByLabel('Codice attuale').fill(code());
  await passwordForm.getByRole('button', { name: 'Cambia password' }).click();
  await page.getByText('Password cambiata. Le altre sessioni sono state chiuse.').waitFor();
  assert.deepEqual(errors, []);
});
