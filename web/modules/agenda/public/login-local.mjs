import { t } from './i18n.mjs';

const form = document.querySelector('.local-login-form');
const button = form.querySelector('button');
const feedback = form.querySelector('[role="status"]');
const codeBlock = form.querySelector('.local-login-code');
const code = form.elements.code;

const expired = new URLSearchParams(location.search).get('expired');
if (expired) {
  feedback.textContent = expired === 'idle' ? t('Sessione scaduta per inattività. Accedi di nuovo.')
    : expired === 'limit' ? t('Sessione scaduta per durata massima. Accedi di nuovo.') : t('Sessione scaduta. Accedi di nuovo.');
}

// Il codice di verifica compare solo per gli account con verifica in due passaggi.
function askForCode() {
  codeBlock.hidden = false;
  code.disabled = false;
  code.required = true;
  code.value = '';
  code.focus();
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  button.disabled = true;
  feedback.textContent = '';
  try {
    const data = Object.fromEntries(new FormData(form));
    const response = await fetch(form.action, {
      method: 'POST',
      mode: 'same-origin',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (response.status === 204) {
      window.location.replace('/');
      return;
    }
    if (response.status === 401) {
      const body = await response.json().catch(() => ({}));
      if (body.mfaRequired) {
        const retry = !codeBlock.hidden && data.code;
        askForCode();
        feedback.textContent = retry ? t('Codice di verifica non valido.') : t('Inserisci il codice di verifica.');
      } else {
        feedback.textContent = t('Nome utente o password non validi.');
        form.elements.password.select();
      }
    } else if (response.status === 429) {
      feedback.textContent = t('Troppi tentativi di accesso. Riprova tra qualche minuto.');
    } else {
      throw new Error(t('Accesso non disponibile'));
    }
  } catch {
    feedback.textContent = t('Accesso non disponibile. Riprova.');
  } finally {
    button.disabled = false;
  }
});
