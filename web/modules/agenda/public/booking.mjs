import { locale, t } from './i18n.mjs';

// Pagina pubblica di prenotazione: il token del link personale resta nel frammento e non arriva nei log del server.
const token = location.hash.slice(1) || undefined;
history.replaceState(null, '', location.pathname + location.search);
const form = document.querySelector('#booking-form');
const intro = document.querySelector('#booking-intro');
const feedback = document.querySelector('#booking-feedback');
const slots = document.querySelector('#booking-slots');
const slotsState = document.querySelector('#booking-slots-state');
const contact = document.querySelector('#booking-contact');
const submit = form.querySelector('[type="submit"]');
let timeZone;
let generation = 0;

async function call(path, body) {
  let response;
  try {
    response = await fetch('/book/' + path, {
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

async function loadSlots() {
  const current = ++generation;
  const { typeId, date } = form.elements;
  slots.replaceChildren();
  submit.disabled = true;
  if (!typeId.value || !date.value) return;
  slotsState.textContent = t('Ricerca degli orari…');
  try {
    const { slots: times } = await call('slots', { typeId: typeId.value, date: date.value });
    if (current !== generation) return;
    const format = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', timeZone });
    slots.replaceChildren(...times.map(minute => {
      const label = document.createElement('label');
      const choice = document.createElement('input');
      choice.type = 'radio';
      choice.name = 'startMinute';
      choice.value = minute;
      choice.required = true;
      label.append(choice, format.format(minute * 60_000));
      return label;
    }));
    slotsState.textContent = times.length ? '' : t('Nessun orario libero in questo giorno. Prova un’altra data.');
    submit.disabled = times.length === 0;
  } catch (error) {
    if (current === generation) slotsState.textContent = error.message;
  }
}

form.elements.typeId.addEventListener('change', loadSlots);
form.elements.date.addEventListener('change', loadSlots);
form.addEventListener('submit', async event => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form));
  submit.disabled = true;
  fail();
  try {
    const { when } = await call('request', { ...data, startMinute: Number(data.startMinute) });
    form.remove();
    intro.textContent = t('Richiesta inviata per {0}. L’appuntamento vale solo dopo la conferma dello studio.', when);
    intro.tabIndex = -1;
    intro.focus();
  } catch (error) {
    fail(error.message);
    await loadSlots();
  }
});

try {
  const start = await call('start', {});
  timeZone = start.timeZone;
  intro.textContent = [start.studio, start.firstName ? t('Ciao {0}, scegli giorno e orario.', start.firstName) : t('Scegli giorno e orario.')]
    .filter(Boolean).join(' · ');
  form.elements.typeId.replaceChildren(...start.types.map(type => new Option(type.name + ' · ' + t('{0} min', type.minutes), type.id)));
  Object.assign(form.elements.date, { min: start.from, max: start.to, value: start.from });
  contact.hidden = !start.general;
  contact.disabled = !start.general;
  for (const name of ['firstName', 'lastName']) form.elements[name].required = start.general;
  form.hidden = false;
  await loadSlots();
} catch (error) {
  intro.textContent = '';
  fail(error.message);
}
