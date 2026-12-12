import { locale, t } from './i18n.mjs';
import { bindDefinitions, definitionLabel } from './definitions.mjs';
import { addDays, zonedFormat } from './studio-zone.mjs';

const smsLabels = new Map([
  ['off', 'Promemoria disattivato.'], ['pending', 'Promemoria programmato.'], ['sending', 'Promemoria in invio.'],
  ['sent', 'Promemoria inviato.'], ['failed', 'Invio del promemoria non riuscito.'], ['confirmed', 'Conferma dal promemoria'],
  ['expired', 'Promemoria scaduto.'], ['suppressed', 'Visita già confermata.'],
]);
// Orari nel fuso dello studio.
const timestamp = { format: value => zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(value) };

export function confirmationLabel(status) {
  return definitionLabel('confirmation-status', status, t('Da confermare'));
}

export function smsLabel(state) {
  return t(smsLabels.get(state) ?? smsLabels.get('off'));
}

function node(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

export function mountAgendaConfirmations({ dialog, request, onChanged }) {
  const find = id => dialog.querySelector('#' + id);
  const listPanel = find('confirmation-list');
  const detailPanel = find('confirmation-detail');
  const filter = find('confirmation-filter');
  const from = find('confirmation-from');
  const to = find('confirmation-to');
  const chair = find('confirmation-chair');
  const filterStatus = find('confirmation-filter-status');
  const filterSms = find('confirmation-filter-sms');
  const results = find('confirmation-results');
  const feedback = find('confirmation-feedback');
  const back = find('confirmation-back');
  const close = find('confirmation-close');
  const editor = find('confirmation-editor');
  const outcome = find('confirmation-outcome');
  bindDefinitions(filterStatus, 'confirmation-status', { includeInactive: true });
  const outcomes = bindDefinitions(outcome, 'confirmation-status');
  let generation = 0;
  let current;
  let openedFromList = false;
  let editable = false;
  let saving = false;

  function message(text = '', error = false) {
    feedback.textContent = text;
    feedback.hidden = !text;
    feedback.classList.toggle('error', error);
  }

  async function load(operation, render) {
    const token = ++generation;
    message(t('Caricamento conferme…'));
    try {
      const data = await operation();
      if (token !== generation || !dialog.open) return;
      message();
      render(data);
    } catch (error) {
      if (token === generation && dialog.open) message(error.message, true);
    }
  }

  function renderList({ appointments, operatories }) {
    const selected = chair.value;
    chair.replaceChildren(new Option(t('Tutte le poltrone'), ''),
      ...operatories.map(item => new Option(item.name, item.id)));
    chair.value = selected;
    const names = new Map(operatories.map(item => [item.id, item.name]));
    results.replaceChildren(...appointments.map(appointment => {
      const row = node('li', '');
      const description = node('div', '');
      description.append(node('strong', appointment.patientName), node('p',
        [timestamp.format(appointment.startMinute * 60_000), names.get(appointment.operatoryId),
          confirmationLabel(appointment.confirmationStatus),
          ...(appointment.smsState && appointment.smsState !== 'off' ? [smsLabel(appointment.smsState)] : [])].join(' · ')));
      const button = node('button', t('Apri conferma'));
      button.type = 'button';
      button.setAttribute('aria-label', t('Apri conferma per {0}', appointment.patientName));
      button.addEventListener('click', () => openDetail(appointment.id, true));
      row.append(description, button);
      return row;
    }));
    find('confirmation-empty').hidden = appointments.length > 0;
  }

  function loadList() {
    current = undefined;
    detailPanel.hidden = true;
    listPanel.hidden = false;
    back.hidden = true;
    results.replaceChildren();
    find('confirmation-empty').hidden = true;
    const query = new URLSearchParams({ from: from.value, to: to.value, include: 'sms' });
    if (chair.value) query.set('operatoryId', chair.value);
    if (filterStatus.value) query.set('status', filterStatus.value);
    if (filterSms.value) query.set('sms', filterSms.value);
    return load(() => request('/api/agenda/confirmations?' + query), renderList);
  }

  function renderDetail({ appointment, events }) {
    current = appointment;
    find('confirmation-patient').textContent = appointment.patientName;
    find('confirmation-time').textContent = timestamp.format(appointment.startMinute * 60_000);
    find('confirmation-current').textContent = confirmationLabel(appointment.confirmationStatus);
    const historyList = find('confirmation-history');
    historyList.replaceChildren(...events.map(event => node('li', [
      confirmationLabel(event.status), event.actor === 'patient-reminder' ? t('Conferma dal promemoria')
        : event.actor === 'patient-message' ? t('Conferma da messaggio') : event.actorName,
      timestamp.format(new Date(event.occurredAt)),
      ...(event.source === 'rescheduled' ? [t('Orario modificato')] : []),
    ].join(' · '))));
    find('confirmation-no-history').hidden = events.length > 0;
    editor.hidden = !editable || appointment.status !== 'scheduled';
    outcomes.set(appointment.confirmationStatus);
    detailPanel.hidden = false;
  }

  const path = id => '/api/agenda/' + encodeURIComponent(id) + '/confirmation';

  function openDetail(id, fromList) {
    openedFromList = fromList;
    current = undefined;
    listPanel.hidden = true;
    detailPanel.hidden = true;
    back.hidden = !fromList;
    return load(() => request(path(id)), renderDetail);
  }

  filter.addEventListener('submit', event => { event.preventDefault(); loadList(); });
  back.addEventListener('click', loadList);
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { generation++; });
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  editor.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || !current) return;
    saving = true;
    close.disabled = true;
    back.disabled = true;
    editor.querySelector('fieldset').disabled = true;
    const body = { version: current.version, status: outcome.value };
    const endpoint = path(current.id);
    try {
      const data = await request(endpoint, { method: 'PATCH', body });
      renderDetail(data);
      message(t('Conferma aggiornata.'));
      onChanged();
    } catch (error) {
      if (error.status === 409) {
        await openDetail(current.id, openedFromList);
      }
      message(error.message, true);
    } finally {
      saving = false;
      close.disabled = false;
      back.disabled = false;
      editor.querySelector('fieldset').disabled = false;
    }
  });

  return {
    openList(date, canEdit) {
      if (dialog.open) return;
      editable = canEdit;
      from.value = date;
      const next = addDays(date, 1);
      to.value = next <= to.max ? next : date;
      chair.value = '';
      filterStatus.value = 'pending';
      filterSms.value = '';
      dialog.showModal();
      loadList();
    },
    openAppointment(id, canEdit) {
      if (dialog.open) return;
      editable = canEdit;
      dialog.showModal();
      openDetail(id, false);
    },
  };
}
