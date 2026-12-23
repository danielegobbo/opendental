import { t } from './i18n.mjs';

// Profilo dell'utente collegato con account locale: password, verifica in due passaggi e sessioni.
// Al primo accesso (password provvisoria o verifica obbligatoria) è l'unica pagina disponibile.
const find = selector => document.querySelector(selector);
const feedback = find('[data-feedback]');
const passwordForm = find('[data-password-form]');
const totpForm = find('[data-totp-form]');
const confirmForm = find('[data-confirm-form]');
let profile = null;
let busy = false;

async function request(path, method = 'GET', body) {
  const options = { method, mode: 'same-origin', credentials: 'same-origin' };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error(t('Connessione non disponibile. Riprova.'));
  }
  if (response.status === 401) {
    window.location.replace('/login?expired=session');
    throw new Error(t('Sessione scaduta. Accedi di nuovo.'));
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error || t('Risposta non disponibile. Riprova.'));
  return data;
}

function show(message, error = false) {
  feedback.textContent = message;
  feedback.classList.toggle('error', error);
}

function render(next) {
  profile = next;
  find('[data-who]').textContent = t('Accesso come {0} ({1}).', profile.name, profile.username);
  const setup = find('[data-setup]');
  setup.hidden = !profile.setup;
  setup.textContent = profile.setup === 'password' ? t('Stai usando una password provvisoria: scegline una nuova per continuare.')
    : profile.setup === 'mfa' ? t('In questo studio la verifica in due passaggi è obbligatoria: attivala per continuare.') : '';
  totpForm.hidden = profile.setup === 'password';
  const passwordCode = profile.totp && profile.setup !== 'password';
  find('[data-password-code]').hidden = !passwordCode;
  passwordForm.elements.code.required = passwordCode;
  find('[data-totp-state]').textContent = profile.totp ? t('La verifica in due passaggi è attiva.') : t('La verifica in due passaggi non è attiva.');
  find('[data-current-code]').hidden = !profile.totp;
  totpForm.elements.code.required = profile.totp;
  find('[data-totp-start]').textContent = profile.totp ? t('Cambia dispositivo') : t('Attiva la verifica');
  find('[data-totp-disable]').hidden = !profile.totp || profile.totpRequired;
  find('[data-back]').hidden = Boolean(profile.setup);
  find('[data-close-sessions]').hidden = Boolean(profile.setup);
}

async function perform(operation, message) {
  if (busy) return;
  busy = true;
  document.body.setAttribute('aria-busy', 'true');
  try {
    const wasSetup = profile?.setup;
    const result = await operation();
    if (result.username) render(result);
    show(message);
    // Primo accesso completato: si torna all'agenda.
    if (wasSetup && !profile.setup) window.location.replace('/');
  } catch (error) {
    show(error.message, true);
  } finally {
    busy = false;
    document.body.setAttribute('aria-busy', 'false');
  }
}

passwordForm.addEventListener('submit', event => {
  event.preventDefault();
  const { currentPassword, newPassword, repeatPassword, code } = passwordForm.elements;
  if (newPassword.value !== repeatPassword.value) {
    show(t('Le due password non coincidono.'), true);
    repeatPassword.focus();
    return;
  }
  perform(async () => {
    const result = await request('/api/profile/password', 'POST', { currentPassword: currentPassword.value, newPassword: newPassword.value, code: code.value });
    passwordForm.reset();
    return result;
  }, t('Password cambiata. Le altre sessioni sono state chiuse.'));
});

totpForm.addEventListener('submit', event => {
  event.preventDefault();
  const { currentPassword, code } = totpForm.elements;
  perform(async () => {
    const { secret, uri } = await request('/api/profile/totp', 'POST', { action: 'start', currentPassword: currentPassword.value, code: code.value });
    totpForm.reset();
    find('[data-secret]').value = secret;
    find('[data-uri]').value = uri;
    confirmForm.hidden = false;
    confirmForm.elements.code.focus();
    return {};
  }, t('Chiave generata: conferma entro 10 minuti con il codice dell’app.'));
});

find('[data-totp-disable]').addEventListener('click', () => {
  const { currentPassword, code } = totpForm.elements;
  if (!totpForm.reportValidity()) return;
  perform(async () => {
    const result = await request('/api/profile/totp', 'POST', { action: 'disable', currentPassword: currentPassword.value, code: code.value });
    totpForm.reset();
    return result;
  }, t('Verifica in due passaggi disattivata.'));
});

confirmForm.addEventListener('submit', event => {
  event.preventDefault();
  perform(async () => {
    const result = await request('/api/profile/totp', 'POST', { action: 'confirm', code: confirmForm.elements.code.value });
    confirmForm.reset();
    confirmForm.hidden = true;
    return result;
  }, t('Verifica in due passaggi attivata. Le altre sessioni sono state chiuse.'));
});

find('[data-close-sessions]').addEventListener('click', () => perform(() => request('/api/profile/sessions', 'DELETE'), t('Le altre sessioni sono state chiuse.')));

perform(() => request('/api/profile'), '');
