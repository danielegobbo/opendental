import { t } from './i18n.mjs';

const button = document.querySelector('button');
const feedback = document.querySelector('[role="status"]');
const token = location.hash.slice(1);
history.replaceState(null, '', location.pathname + location.search);
button.addEventListener('click', async () => {
  button.disabled = true;
  try {
    const response = await fetch('/confirm-appointment', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
    });
    if (response.status === 404) {
      feedback.textContent = t('Link di conferma non valido o scaduto.');
      return;
    }
    if (!response.ok) throw new Error();
    feedback.textContent = t('Appuntamento confermato.');
  } catch {
    feedback.textContent = t('Conferma non disponibile. Riprova.');
    button.disabled = false;
  }
});
