import { locale, t, translateMarkup } from './i18n.mjs';
import { addDays, localDate, today } from './studio-zone.mjs';

const reasonLabels = {
  overlap: 'Sovrapposizione sulla poltrona',
  'inactive-chair': 'Poltrona disattivata o mancante',
  'outside-shift': 'Fuori dal turno dell’operatore o dell’igienista',
  blocked: 'Fascia bloccata o riservata ad altri tipi',
  closed: 'Studio chiuso',
};

function element(tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export function appendConflictNotice(feedback, count, onOpen) {
  if (!count) return;
  const message = count === 1 ? t('Una visita in conflitto nei prossimi 30 giorni.')
    : t('{0} visite in conflitto nei prossimi 30 giorni.', count);
  feedback.append(' ', message);
  feedback.hidden = false;
  if (!onOpen) return;
  const button = element('button', t('Apri conflitti'));
  button.type = 'button';
  button.addEventListener('click', onOpen);
  feedback.append(' ', button);
}

export function mountAgendaConflicts({ dialog, request, onAppointment }) {
  dialog.innerHTML = translateMarkup(`
    <h2 id="conflicts-title">Conflitti dell’agenda</h2>
    <form class="agenda-views">
      <label>Dal <input name="from" type="date" min="2000-01-01" max="2099-12-31" required></label>
      <label>Al <input name="to" type="date" min="2000-01-01" max="2099-12-31" required></label>
      <button type="submit">Mostra</button>
    </form>
    <p class="feedback" role="status"></p>
    <div id="conflicts-results"></div>
    <button id="conflicts-close" type="button">Chiudi</button>
  `);
  const form = dialog.querySelector('form');
  const { from, to } = form.elements;
  const feedback = dialog.querySelector('.feedback');
  const results = dialog.querySelector('#conflicts-results');
  const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' });
  let generation = 0;

  async function load() {
    const current = ++generation;
    results.replaceChildren();
    feedback.textContent = t('Caricamento appuntamenti…');
    feedback.classList.remove('error');
    try {
      const { appointments, timeZone } = await request('/api/agenda/conflicts?' + new URLSearchParams({ from: from.value, to: to.value }));
      if (current !== generation || !dialog.open) return;
      const clock = new Intl.DateTimeFormat(locale, { timeStyle: 'short', timeZone });
      let day;
      let list;
      for (const appointment of appointments) {
        const date = localDate(appointment.startMinute, timeZone);
        if (date !== day) {
          day = date;
          list = element('ul');
          list.className = 'recall-rules-list';
          results.append(element('h3', dayFormat.format(new Date(date + 'T00:00:00Z'))), list);
        }
        const time = clock.format(appointment.startMinute * 60_000);
        const label = [time, appointment.patientName, appointment.operatoryName,
          appointment.providerName, t('{0} min', appointment.duration)].filter(Boolean).join(' · ');
        const button = element('button', t('Apri'));
        button.type = 'button';
        button.setAttribute('aria-label', t('Apri appuntamento di {0} alle {1}', appointment.patientName, time));
        button.addEventListener('click', () => {
          dialog.close();
          onAppointment(date, appointment.id);
        });
        const item = element('li');
        const details = element('div');
        details.append(element('strong', label), element('div', appointment.reasons.map(reason => t(reasonLabels[reason])).join(' · ')));
        item.append(details, button);
        list.append(item);
      }
      feedback.textContent = appointments.length ? '' : t('Nessuna visita in conflitto nel periodo.');
    } catch (error) {
      if (current !== generation || !dialog.open) return;
      feedback.textContent = error.message;
      feedback.classList.add('error');
    }
  }

  form.addEventListener('submit', event => { event.preventDefault(); load(); });
  dialog.querySelector('#conflicts-close').addEventListener('click', () => dialog.close());
  return {
    open(daysAhead = 30) {
      from.value = today();
      const end = addDays(from.value, daysAhead);
      to.value = end <= to.max ? end : to.max;
      dialog.showModal();
      load();
    },
  };
}
