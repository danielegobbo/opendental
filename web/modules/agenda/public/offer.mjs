import { locale, t } from './i18n.mjs';

// Pagina pubblica dell'offerta ASAP: il token personale resta nel frammento e non arriva nei log del server.
const token = location.hash.slice(1) || undefined;
history.replaceState(null, '', location.pathname + location.search);
const intro = document.querySelector('#offer-intro');
const details = document.querySelector('#offer-details');
const studio = document.querySelector('#offer-studio');
const date = document.querySelector('#offer-date');
const time = document.querySelector('#offer-time');
const duration = document.querySelector('#offer-duration');
const accept = document.querySelector('#offer-accept');
const feedback = document.querySelector('#offer-feedback');
let timeZone;

async function call(path, body) {
  let response;
  try {
    response = await fetch('/offer/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, ...(token && { token }) }),
    });
  } catch {
    throw new Error(t('Connessione non disponibile. Riprova.'));
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.error ?? t('Risposta non disponibile. Riprova.'));
  return data;
}

function fail(message = '') {
  feedback.textContent = message;
  feedback.classList.toggle('booking-error', Boolean(message));
}

function statusText(offer) {
  if (offer.status === 'assigned') return offer.accepted ? t('Hai già accettato: l’appuntamento è confermato.') : t('Posto già assegnato.');
  if (offer.status === 'expired') return t('L’offerta è scaduta.');
  if (offer.status === 'cancelled') return t('L’offerta è stata annullata.');
  return offer.firstName ? t('Ciao {0}, un posto è tornato libero per te.', offer.firstName)
    : t('Un posto è tornato libero: ecco i dettagli.');
}

function render(offer) {
  timeZone = offer.timeZone;
  intro.textContent = statusText(offer);
  studio.textContent = offer.studio || t('Lo studio');
  const moment = offer.startMinute * 60_000;
  date.textContent = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone }).format(moment);
  time.textContent = new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone }).format(moment);
  duration.textContent = t('{0} min', offer.duration);
  details.hidden = false;
  accept.hidden = offer.status !== 'open';
  accept.disabled = false;
}

async function refresh() {
  try {
    render(await call('view', {}));
  } catch (error) {
    intro.textContent = '';
    details.hidden = true;
    fail(error.message);
  }
}

accept.addEventListener('click', async () => {
  accept.disabled = true;
  fail();
  try {
    const { when } = await call('accept', {});
    intro.textContent = t('Appuntamento confermato: {0}.', when);
    accept.hidden = true;
  } catch (error) {
    fail(error.message);
    await refresh();
  }
});

await refresh();
