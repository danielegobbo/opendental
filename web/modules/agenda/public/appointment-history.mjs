import { appointmentStatusLabel } from './agenda-grid.mjs';
import { confirmationLabel } from './agenda-confirmations.mjs';
import { locale, t } from './i18n.mjs';
import { zonedFormat } from './studio-zone.mjs';

const actionLabels = {
  created: 'Appuntamento creato', updated: 'Appuntamento modificato', deleted: 'Appuntamento eliminato', confirmation: 'Esito della conferma',
};
const fieldLabels = {
  startMinute: 'Orario', operatoryId: 'Poltrona', providerId: 'Operatore', pattern: 'Durata', status: 'Stato', note: 'Note',
  typeId: 'Tipo di appuntamento', confirmation: 'Conferma', brokenKind: 'Motivo dell’annullamento', brokenOutcome: 'Esito dell’annullamento',
  hygienistId: 'Igienista', assistantId: 'Assistente', isHygiene: 'Visita di igiene', color: 'Colore proprio',
  isNewPatient: 'Nuovo paziente', timeLocked: 'Orario bloccato', requestedArrival: 'Arrivo richiesto', arrival: 'Arrivo',
};
const flags = new Set(['isHygiene', 'isNewPatient', 'timeLocked']);
const brokenKinds = { missed: 'Mancato', cancelled: 'Disdetto' };
const brokenOutcomes = { unscheduled: 'Inviato a Da riprogrammare', kept: 'Lasciato in agenda', removed: 'Tolto dall’agenda' };
const arrivalStates = { expected: 'In attesa', arrived: 'In sala d’attesa', seated: 'Accomodato', left: 'Uscito' };
// Orari nel fuso dello studio.
const instant = value => zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(value);

function describePattern(pattern) {
  const assistant = [...pattern].filter(slot => slot === '/').length * 5;
  return t('{0} min', pattern.length * 5) + (assistant ? ' (' + t('Assistente {0} min', assistant) + ')' : '');
}

function describe(field, value, names) {
  if (flags.has(field)) return value ? t('Sì') : t('No');
  if (value === null || value === undefined || value === '') return '—';
  if (field === 'requestedArrival') return instant(value * 60_000);
  if (field === 'startMinute') return instant(value * 60_000);
  if (field === 'pattern') return describePattern(value);
  if (field === 'status') return appointmentStatusLabel(value);
  if (field === 'confirmation') return confirmationLabel(value);
  if (field === 'brokenKind') return t(brokenKinds[value] ?? value);
  if (field === 'brokenOutcome') return t(brokenOutcomes[value] ?? value);
  if (field === 'arrival') return t(arrivalStates[value] ?? value);
  return names[field]?.[value] ?? String(value);
}

function describeCustom(value) {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? t('Sì') : t('No');
  return String(value);
}

// Pannello Storico nel dialogo dell'appuntamento: ogni modifica con autore, data e valori prima e dopo.
export function mountAppointmentHistory({ request, panel }) {
  const list = panel.querySelector('ol');
  const message = panel.querySelector('p');
  let appointmentId = null;
  let generation = 0;

  async function load() {
    const token = ++generation;
    list.replaceChildren();
    message.hidden = false;
    message.textContent = t('Caricamento dello storico…');
    try {
      const { events, names } = await request('/api/agenda/' + encodeURIComponent(appointmentId) + '/history');
      if (token !== generation) return;
      list.replaceChildren(...events.map(event => {
        const item = document.createElement('li');
        const heading = document.createElement('strong');
        heading.textContent = t(actionLabels[event.action]);
        const author = document.createElement('span');
        author.className = 'muted';
        author.textContent = ' · ' + instant(new Date(event.occurredAt)) + ' · ' + event.actorName;
        const changes = document.createElement('ul');
        for (const [field, label] of Object.entries(fieldLabels)) {
          if (!event.changes[field]) continue;
          const [was, now] = event.changes[field];
          const line = document.createElement('li');
          line.textContent = event.action === 'created' ? t('{0}: {1}', t(label), describe(field, now, names))
            : event.action === 'deleted' ? t('{0}: {1}', t(label), describe(field, was, names))
              : t('{0}: {1} → {2}', t(label), describe(field, was, names), describe(field, now, names));
          changes.append(line);
        }
        for (const [fieldId, values] of Object.entries(event.changes.customFields ?? {})) {
          const [was, now] = values;
          const label = names.customFields?.[fieldId] ?? fieldId;
          const line = document.createElement('li');
          line.textContent = event.action === 'created' ? t('{0}: {1}', label, describeCustom(now))
            : event.action === 'deleted' ? t('{0}: {1}', label, describeCustom(was))
              : t('{0}: {1} → {2}', label, describeCustom(was), describeCustom(now));
          changes.append(line);
        }
        item.append(heading, author, changes);
        return item;
      }));
      message.hidden = events.length > 0;
      message.textContent = t('Nessuna modifica registrata: lo storico parte dalle modifiche successive all’aggiornamento.');
    } catch (error) {
      if (token === generation) message.textContent = error.message;
    }
  }

  panel.addEventListener('toggle', () => { if (panel.open && appointmentId) load(); });
  return {
    show(id, expanded = false) {
      generation++;
      appointmentId = id ?? null;
      panel.hidden = !appointmentId;
      const wasOpen = panel.open;
      panel.open = Boolean(appointmentId) && expanded;
      if (panel.open && wasOpen) load();
    },
  };
}
