const dateTime = new Intl.DateTimeFormat('it-IT', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'UTC',
});

function fullName(patient) {
  return patient.firstName + ' ' + patient.lastName;
}

export function mountPatients({ request, onSelect, onAppointment }) {
  const search = document.querySelector('#patient-search');
  const query = document.querySelector('#patient-query');
  const searchStatus = document.querySelector('#patient-search-status');
  const results = document.querySelector('#patient-results');
  const name = document.querySelector('#patient-name');
  const details = document.querySelector('#patient-details');
  const historyTitle = document.querySelector('#patient-history-title');
  const history = document.querySelector('#patient-history');
  const dialog = document.querySelector('#patient-dialog');
  const form = document.querySelector('#patient-form');
  const save = document.querySelector('#save-patient');
  const close = document.querySelector('#close-patient');
  const error = document.querySelector('#patient-form-error');
  let selectedId;
  let searchSequence = 0;
  let profileSequence = 0;

  async function loadResults() {
    const sequence = ++searchSequence;
    searchStatus.textContent = 'Ricerca in corso…';
    try {
      const { patients } = await request('/api/patients?' + new URLSearchParams({ q: query.value }));
      if (sequence !== searchSequence) return;
      results.replaceChildren(...patients.map(patient => {
        const row = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.patient = patient.id;
        button.textContent = [fullName(patient), patient.birthDate, patient.phone].filter(Boolean).join(' · ');
        button.setAttribute('aria-pressed', String(patient.id === selectedId));
        button.addEventListener('click', () => select(patient.id));
        row.append(button);
        return row;
      }));
      searchStatus.textContent = patients.length > 0 ? '' : 'Nessun paziente trovato.';
    } catch (failure) {
      if (sequence === searchSequence) searchStatus.textContent = failure.message;
    }
  }

  async function select(id) {
    const sequence = ++profileSequence;
    const changing = selectedId !== id;
    selectedId = id;
    if (changing) {
      onSelect(null);
      name.textContent = 'Caricamento scheda…';
      details.textContent = '';
      historyTitle.hidden = true;
      history.replaceChildren();
    }
    for (const button of results.querySelectorAll('button[data-patient]')) {
      button.setAttribute('aria-pressed', String(button.dataset.patient === id));
    }
    try {
      const { patient, appointments } = await request('/api/patients/' + encodeURIComponent(id));
      if (sequence !== profileSequence) return;
      name.textContent = fullName(patient);
      details.textContent = [
        patient.birthDate && 'Data di nascita ' + patient.birthDate,
        patient.phone && 'Telefono ' + patient.phone,
      ].filter(Boolean).join(' · ');
      historyTitle.hidden = false;
      history.replaceChildren(...appointments.map(appointment => {
        const row = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = dateTime.format(appointment.startMinute * 60_000) + ' UTC'
          + (appointment.status === 'broken' ? ' · Disdetto' : ' · Prenotato');
        button.addEventListener('click', () => onAppointment(appointment));
        row.append(button);
        return row;
      }));
      if (appointments.length === 0) {
        const empty = document.createElement('li');
        empty.textContent = 'Nessun appuntamento.';
        history.append(empty);
      }
      onSelect(patient);
    } catch (failure) {
      if (sequence !== profileSequence) return;
      details.textContent = failure.message;
      if (changing) name.textContent = 'Scheda non disponibile';
    }
  }

  search.addEventListener('submit', event => {
    event.preventDefault();
    loadResults();
  });
  document.querySelector('#new-patient').addEventListener('click', () => {
    form.reset();
    error.hidden = true;
    dialog.showModal();
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => {
    if (save.disabled) event.preventDefault();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (save.disabled) return;
    save.disabled = true;
    close.disabled = true;
    error.hidden = true;
    try {
      const body = Object.fromEntries(new FormData(form));
      const { patient } = await request('/api/patients', { method: 'POST', body });
      dialog.close();
      query.value = fullName(patient);
      await Promise.all([select(patient.id), loadResults()]);
    } catch (failure) {
      error.textContent = failure.message;
      error.hidden = false;
    } finally {
      save.disabled = false;
      close.disabled = false;
    }
  });

  return { select, refresh: () => selectedId ? select(selectedId) : undefined };
}
