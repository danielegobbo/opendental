import { t } from './i18n.mjs';

const form = document.querySelector('.local-login-form');
const button = form.querySelector('button');
const feedback = form.querySelector('[role="status"]');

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
      feedback.textContent = t('Nome utente o password non validi.');
      form.elements.password.select();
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
