import { locale, t, translateMarkup } from './i18n.mjs';
import { today, zonedFormat } from './studio-zone.mjs';

const states = {
  draft: 'Da inviare', sent: 'Inviato al laboratorio', received: 'Ricevuto', completed: 'Consegnato', cancelled: 'Annullato',
};
const actions = { draft: 'Registra invio', sent: 'Registra ricezione', received: 'Registra consegna' };
const next = { draft: 'sent', sent: 'received', received: 'completed' };
const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });

// Etichette di stato condivise con l'indicatore dell'Agenda.
export function laboratoryStatusLabel(status) {
  return states[status] ? t(states[status]) : status;
}

function node(tag, value) {
  const element = document.createElement(tag);
  if (value !== undefined) element.textContent = value;
  return element;
}

export function mountLaboratory({ request, container, canWrite, onChange }) {
  container.innerHTML = translateMarkup(`
    <details class="clinical-card">
      <summary>Casi di laboratorio</summary>
      <form class="clinical-tooth-form">
        <label>Laboratorio <input name="lab" maxlength="100" required></label>
        <label>Lavorazione <input name="work" maxlength="300" required></label>
        <label>Consegna prevista <input name="dueDate" type="date"></label>
        <label>Appuntamento <select name="appointmentId"></select></label>
        <label>Nota <input name="note" maxlength="300"></label>
        <button type="submit" class="primary">Registra caso</button>
      </form>
      <p class="feedback" role="status" hidden></p>
      <ul class="clinical-history"></ul>
    </details>`);
  const details = container.querySelector('details');
  const form = container.querySelector('form');
  const list = container.querySelector('ul');
  const feedback = container.querySelector('p');
  form.hidden = !canWrite;
  let endpoint;
  let generation = 0;
  let saving = false;

  function notice(text = '', error = false) {
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
    feedback.hidden = !text;
  }

  function render({ cases, appointments }) {
    const format = zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' });
    const visits = new Map(appointments.map(visit => [visit.id, format.format(visit.startMinute * 60_000)]));
    const appointment = form.elements.appointmentId;
    const current = appointment.value;
    appointment.replaceChildren(new Option(t('Nessun appuntamento'), ''), ...[...visits].map(([id, label]) => new Option(label, id)));
    if (visits.has(current)) appointment.value = current;
    list.replaceChildren(...cases.map(item => {
      const { id, lab, work, status, dueDate, version, events, appointmentId } = item;
      const row = node('li');
      row.append(node('strong', lab + ' · ' + work));
      const parts = [laboratoryStatusLabel(status)];
      if (dueDate) {
        parts.push(t('Consegna prevista') + ' ' + day.format(new Date(dueDate + 'T12:00:00Z')));
        if (next[status] && dueDate < today()) parts.push(t('In ritardo'));
      }
      if (visits.has(appointmentId)) parts.push(t('Appuntamento') + ' ' + visits.get(appointmentId));
      row.append(node('p', parts.join(' · ')));
      const history = node('details');
      const historyRows = node('ul');
      history.append(node('summary', t('Storia del caso')), historyRows);
      historyRows.append(...events.map(event => node('li',
        [laboratoryStatusLabel(event.status), format.format(new Date(event.occurredAt)), event.actor, event.note].filter(Boolean).join(' · '))));
      row.append(history);
      if (canWrite && next[status]) {
        const transition = node('form');
        transition.className = 'clinical-tooth-form';
        const label = node('label', t('Nota di aggiornamento'));
        const note = node('input');
        note.maxLength = 300;
        label.append(note);
        const advance = node('button', t(actions[status]));
        advance.type = 'submit';
        const cancel = node('button', t('Annulla caso'));
        cancel.type = 'button';
        transition.append(label, advance, cancel);
        transition.addEventListener('submit', event => {
          event.preventDefault();
          load({ suffix: '/' + id, method: 'PATCH', body: { status: next[status], version, note: note.value } });
        });
        cancel.addEventListener('click', () => {
          if (!note.value.trim()) {
            notice(t('Indica il motivo dell’annullamento del caso.'), true);
            note.focus();
            return;
          }
          load({ suffix: '/' + id, method: 'PATCH', body: { status: 'cancelled', version, note: note.value } });
        });
        row.append(transition);
      }
      return row;
    }));
    return cases.length;
  }

  async function load({ suffix = '', method = 'GET', body } = {}) {
    if (!endpoint || (method !== 'GET' && saving)) return;
    const token = ++generation;
    saving = method !== 'GET';
    notice(t('Caricamento…'));
    try {
      const data = await request(endpoint + suffix, method === 'GET' ? undefined : { method, body });
      if (token !== generation) return;
      if (method === 'POST') form.reset();
      const count = render(data);
      if (method !== 'GET') onChange?.();
      notice(method !== 'GET' ? t('Caso aggiornato.') : count === 0 ? t('Nessun caso di laboratorio.') : '');
    } catch (error) {
      if (token === generation) notice(error.message, true);
    } finally {
      if (token === generation) saving = false;
    }
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    load({ method: 'POST', body: Object.fromEntries(new FormData(form)) });
  });
  details.addEventListener('toggle', () => { if (details.open && !saving) load(); });
  return {
    select(patient) {
      generation++;
      saving = false;
      endpoint = patient ? '/api/patients/' + encodeURIComponent(patient.id) + '/clinical/laboratory' : null;
      details.open = false;
      form.reset();
      list.replaceChildren();
      notice();
    },
  };
}
