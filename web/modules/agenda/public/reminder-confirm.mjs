import { t } from './i18n.mjs';

const button = document.querySelector('button');
const feedback = document.querySelector('[role="status"]');
const token = location.hash.slice(1);
history.replaceState(null, '', location.pathname + location.search);

function showInvalidLink() {
  feedback.textContent = t('Link di conferma non valido o scaduto.');
  button.remove();
}

async function confirmVisit() {
  button.disabled = true;
  try {
    const response = await fetch('/confirm-appointment', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
    });
    if (response.status === 404) {
      showInvalidLink();
      return;
    }
    if (!response.ok) throw new Error();
    feedback.textContent = t('Appuntamento confermato.');
  } catch {
    feedback.textContent = t('Conferma non disponibile. Riprova.');
    button.disabled = false;
  }
}

if (/^[A-Za-z0-9_-]{43}$/.test(token)) button.addEventListener('click', confirmVisit);
else showInvalidLink();
