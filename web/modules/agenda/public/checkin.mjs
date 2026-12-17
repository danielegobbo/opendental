import { locale, t } from './i18n.mjs';

// Pagina pubblica dell'accettazione: il token personale resta nel frammento e non arriva nei log del server.
const token = location.hash.slice(1) || undefined;
history.replaceState(null, '', location.pathname + location.search);
const intro = document.querySelector('#checkin-intro');
const pinForm = document.querySelector('#checkin-pin-form');
const details = document.querySelector('#checkin-details');
const confirmForm = document.querySelector('#checkin-confirm-form');
const studio = document.querySelector('#checkin-studio');
const date = document.querySelector('#checkin-date');
const time = document.querySelector('#checkin-time');
const feedback = document.querySelector('#checkin-feedback');
const submit = document.querySelector('#checkin-arrive');
let identifier = token ? { token } : null;
let timeZone = 'UTC';

async function call(path, body) {
  let response;
  try {
    response = await fetch('/checkin/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch {
    throw new Error(t('Connessione non disponibile. Riprova.'));
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    const error = new Error(data?.error ?? t('Risposta non disponibile. Riprova.'));
    error.status = response.status;
    error.details = data ?? {};
    throw error;
  }
  return data;
}

function fail(message = '') {
  feedback.textContent = message;
  feedback.classList.toggle('booking-error', Boolean(message));
}

function render(code) {
  timeZone = code.timeZone || 'UTC';
  fail();
  if (code.status !== 'open' && code.status !== 'used') {
    intro.textContent = '';
    details.hidden = true;
    pinForm.hidden = true;
    const messages = {
      expired: 'Il codice di accettazione è scaduto.',
      locked: 'Il codice è bloccato per troppi tentativi errati. Chiedi un nuovo codice allo studio.',
      unavailable: 'Il codice di accettazione non è più valido.',
    };
    fail(t(messages[code.status] ?? 'Il codice di accettazione non è più valido.'));
    return;
  }
  studio.textContent = code.studio || t('Lo studio');
  const moment = code.startMinute * 60_000;
  date.textContent = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone }).format(moment);
  time.textContent = new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone }).format(moment);
  details.hidden = false;
  pinForm.hidden = true;
  if (code.status === 'used') {
    intro.textContent = t('L’arrivo è già stato registrato.');
    confirmForm.hidden = true;
    return;
  }
  intro.textContent = code.firstName
    ? t('Ciao {0}, conferma la tua data di nascita per registrare l’arrivo.', code.firstName)
    : t('Conferma la tua data di nascita per registrare l’arrivo.');
  confirmForm.hidden = false;
  submit.disabled = false;
}

async function viewPin(pin) {
  const code = await call('view', { pin });
  identifier = { pin };
  render(code);
}

pinForm.addEventListener('submit', async event => {
  event.preventDefault();
  const pin = pinForm.elements.pin.value.trim();
  if (!/^\d{6}$/.test(pin)) {
    fail(t('Inserisci le 6 cifre del codice di sblocco.'));
    return;
  }
  pinForm.querySelector('button').disabled = true;
  fail();
  try {
    await viewPin(pin);
  } catch (error) {
    fail(error.message);
  } finally {
    pinForm.querySelector('button').disabled = false;
  }
});

confirmForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!identifier) return;
  const birthDate = confirmForm.elements.birthDate.value;
  submit.disabled = true;
  fail();
  try {
    await call('confirm', { ...identifier, birthDate });
    details.hidden = true;
    pinForm.hidden = true;
    confirmForm.hidden = true;
    intro.textContent = t('Arrivo registrato. Ti aspettiamo in sala d’attesa.');
    intro.tabIndex = -1;
    intro.focus();
  } catch (error) {
    const message = error.status === 400 && error.details?.attemptsLeft > 0
      ? error.message + ' ' + t('Tentativi rimasti: {0}.', error.details.attemptsLeft)
      : error.message;
    fail(message);
    if (error.details?.locked || /bloccato/i.test(error.message)) confirmForm.hidden = true;
    else submit.disabled = false;
  }
});

if (token) {
  try {
    render(await call('view', { token }));
  } catch (error) {
    intro.textContent = '';
    fail(error.message);
  }
} else {
  intro.textContent = t('Inserisci il codice di sblocco di 6 cifre mostrato dallo studio.');
  pinForm.hidden = false;
}
