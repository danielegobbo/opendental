import { locale, t } from './i18n.mjs';
import { today as studioToday } from './studio-zone.mjs';

const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const formatDay = value => day.format(new Date(value + 'T00:00:00Z'));
const historyLabels = {
  created: 'Nucleo creato', joined: 'Aggiunta al nucleo', left: 'Uscita dal nucleo', 'moved-in': 'Arrivo da un altro nucleo',
  'moved-out': 'Spostamento in un altro nucleo', contact: 'Nuovo referente', guarantor: 'Nuovo garante dal {0}', dissolved: 'Nucleo sciolto',
};
const guarantorStatus = { current: 'in vigore', scheduled: 'programmato', past: 'concluso', superseded: 'sostituito' };

const typeLabels = { family: 'Familiare', guardian: 'Tutore', emergency: 'Contatto di emergenza' };

function button(text, action) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = t(text);
  element.addEventListener('click', action);
  return element;
}

export function mountPatientRelationships({ request, canWrite, onSelect, refresh }) {
  const panel = document.querySelector('#patient-relationships');
  const list = document.querySelector('#patient-relationship-list');
  const add = document.querySelector('#patient-add-relationship');
  const feedback = document.querySelector('#patient-relationship-feedback');
  const dialog = document.querySelector('#patient-relationship-dialog');
  const form = dialog.querySelector('form');
  const { kind, mode, query, relatedId, name, phone, email } = form.elements;
  const title = dialog.querySelector('h2');
  const modeLabel = dialog.querySelector('#patient-relationship-mode');
  const searchGroup = dialog.querySelector('#patient-related-search');
  const contactGroup = dialog.querySelector('#patient-related-contact');
  const search = dialog.querySelector('[data-search]');
  const save = dialog.querySelector('[data-save]');
  const close = dialog.querySelector('[data-close]');
  const message = dialog.querySelector('[role="status"]');
  let patientId;
  let editing;
  let loading = false;
  let busy = false;
  let searchSequence = 0;

  function showMessage(node, text = '') {
    node.textContent = text;
    node.hidden = !text;
  }

  function syncMode() {
    const external = mode.value === 'external';
    searchGroup.hidden = external;
    contactGroup.hidden = !external;
    for (const element of [search, query, relatedId]) element.disabled = external;
    for (const element of [name, phone, email]) element.disabled = !external;
    relatedId.required = !external;
    name.required = external;
    save.disabled = busy || (!external && loading);
  }

  async function searchPatients() {
    const token = ++searchSequence;
    if (busy) return;
    loading = true;
    syncMode();
    showMessage(message);
    relatedId.replaceChildren(new Option(t('Seleziona un paziente'), ''));
    try {
      const { patients } = await request('/api/patients?' + new URLSearchParams({ q: query.value }));
      if (token !== searchSequence || !dialog.open || mode.value !== 'patient') return;
      const matches = patients.filter(patient => patient.id !== patientId);
      relatedId.append(...matches.map(patient => new Option(
        [patient.firstName + ' ' + patient.lastName, patient.birthDate, patient.phone].filter(Boolean).join(' · '),
        patient.id,
      )));
      if (!matches.length) showMessage(message, t('Nessun paziente trovato.'));
    } catch (error) {
      if (token === searchSequence && dialog.open) showMessage(message, error.message);
    } finally {
      if (token === searchSequence) {
        loading = false;
        syncMode();
      }
    }
  }

  function open(relationship) {
    if (!patientId || !canWrite || busy || dialog.open) return;
    editing = relationship;
    form.reset();
    title.textContent = t(relationship ? 'Modifica contatto' : 'Aggiungi collegamento');
    modeLabel.hidden = Boolean(relationship);
    mode.value = relationship ? 'external' : 'patient';
    if (relationship) {
      kind.value = relationship.kind;
      name.value = relationship.name;
      phone.value = relationship.phone;
      email.value = relationship.email;
    }
    showMessage(message);
    syncMode();
    dialog.showModal();
    if (!relationship) searchPatients();
  }

  mode.addEventListener('change', () => {
    syncMode();
    showMessage(message);
    if (mode.value === 'patient') searchPatients();
  });
  query.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    searchPatients();
  });
  search.addEventListener('click', searchPatients);
  add.addEventListener('click', () => open());
  close.addEventListener('click', () => { if (!busy) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => { searchSequence++; loading = false; });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!patientId || busy || (mode.value === 'patient' && loading)) return;
    const id = patientId;
    const body = mode.value === 'patient'
      ? { kind: kind.value, relatedId: relatedId.value }
      : { kind: kind.value, name: name.value, phone: phone.value, email: email.value };
    if (editing) body.version = editing.version;
    const endpoint = '/api/patients/' + id + '/relationships' + (editing ? '/' + editing.id : '');
    busy = true;
    close.disabled = true;
    syncMode();
    showMessage(message);
    try {
      await request(endpoint, { method: editing ? 'PATCH' : 'POST', body });
      dialog.close();
      await refresh(id);
    } catch (error) {
      showMessage(message, error.message);
    } finally {
      busy = false;
      close.disabled = false;
      syncMode();
    }
  });

  return {
    render(id, relationships = []) {
      patientId = id;
      panel.hidden = !id;
      add.hidden = !canWrite;
      showMessage(feedback);
      list.replaceChildren(...relationships.map(relationship => {
        const row = document.createElement('li');
        const label = relationship.direction === 'incoming' && relationship.kind !== 'family'
          ? (relationship.kind === 'guardian' ? 'Persona sotto tutela' : 'Contatto per')
          : typeLabels[relationship.kind];
        const info = [t(label), relationship.name, relationship.phone, relationship.email,
          relationship.archivedAt && t('Archiviato')].filter(Boolean).join(' · ');
        row.append(document.createTextNode(info));
        const controls = document.createElement('div');
        controls.className = 'patient-actions';
        if (relationship.patientId) controls.append(button('Apri scheda', () => onSelect(relationship.patientId)));
        if (canWrite && !relationship.patientId) controls.append(button('Modifica contatto', () => open(relationship)));
        if (canWrite) controls.append(button('Rimuovi collegamento', async event => {
          const control = event.currentTarget;
          control.disabled = true;
          try {
            await request('/api/patients/' + id + '/relationships/' + relationship.id, {
              method: 'DELETE', body: { version: relationship.version },
            });
            await refresh(id);
          } catch (error) {
            showMessage(feedback, error.message);
          } finally {
            control.disabled = false;
          }
        }));
        if (controls.childElementCount) row.append(controls);
        return row;
      }));
      if (id && !relationships.length) {
        const empty = document.createElement('li');
        empty.textContent = t('Nessun collegamento registrato.');
        list.append(empty);
      }
    },
  };
}

export function mountPatientHouseholds({ request, canWrite, onSelect, refresh }) {
  const panel = document.querySelector('#patient-household');
  const create = panel.querySelector('[data-create]');
  const form = panel.querySelector('form');
  const { query, memberId } = form.elements;
  const search = panel.querySelector('[data-search]');
  const list = panel.querySelector('ul');
  const feedback = panel.querySelector('[role="status"]');
  const guarantorText = panel.querySelector('[data-guarantor]');
  const guarantorForm = panel.querySelector('[data-guarantor-form]');
  const moveForm = panel.querySelector('[data-move-form]');
  const historyPanel = panel.querySelector('[data-history]');
  let patientId;
  let household;
  let busy = false;
  let sequence = 0;
  let targetSequence = 0;

  function message(text = '') {
    feedback.hidden = !text;
    feedback.textContent = text;
  }

  async function change(method, body) {
    if (!patientId || busy) return;
    const id = patientId;
    busy = true;
    panel.setAttribute('aria-busy', 'true');
    message();
    try {
      await request('/api/patients/' + id + '/household', { method, body });
      await refresh(id);
    } catch (error) {
      if (id === patientId) message(error.message);
    } finally {
      busy = false;
      panel.removeAttribute('aria-busy');
    }
  }

  async function searchMembers() {
    const token = ++sequence;
    memberId.replaceChildren(new Option(t('Seleziona un paziente'), ''));
    message();
    try {
      const { patients } = await request('/api/patients?' + new URLSearchParams({ q: query.value }));
      if (sequence !== token) return;
      const existing = new Set(household?.members.map(member => member.id));
      const available = patients.filter(patient => !existing.has(patient.id));
      for (const patient of available) {
        memberId.add(new Option([patient.firstName + ' ' + patient.lastName, patient.birthDate, patient.phone].filter(Boolean).join(' · '), patient.id));
      }
      if (!available.length) message(t('Nessun paziente trovato.'));
    } catch (error) {
      if (token === sequence) message(error.message);
    }
  }

  // Destinazione dello spostamento: il nucleo di un paziente trovato con la ricerca, oppure un nucleo nuovo.
  async function searchTargets() {
    const token = ++targetSequence;
    const { targetId, targetQuery } = moveForm.elements;
    targetId.replaceChildren(new Option(t('Nuovo nucleo familiare'), ''));
    message();
    try {
      const { patients } = await request('/api/patients?' + new URLSearchParams({ q: targetQuery.value }));
      if (targetSequence !== token) return;
      const members = new Set(household?.members.map(member => member.id));
      const available = patients.filter(patient => !members.has(patient.id));
      for (const patient of available) targetId.add(new Option(t('Nucleo di {0}', patient.firstName + ' ' + patient.lastName), patient.id));
      if (!available.length) message(t('Nessun paziente trovato.'));
    } catch (error) {
      if (token === targetSequence) message(error.message);
    }
  }
  guarantorForm.addEventListener('submit', event => {
    event.preventDefault();
    const { guarantorId, validFrom, note } = guarantorForm.elements;
    if (household) change('PATCH', { action: 'guarantor', memberId: guarantorId.value, validFrom: validFrom.value, note: note.value, version: household.version });
  });
  moveForm.elements.targetQuery.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); searchTargets(); }
  });
  moveForm.querySelector('[data-target-search]').addEventListener('click', searchTargets);
  moveForm.addEventListener('submit', event => {
    event.preventDefault();
    const { moveId, targetId } = moveForm.elements;
    if (household && moveId.value) change('PATCH', { action: 'move', memberId: moveId.value, targetId: targetId.value || null, version: household.version });
  });

  function renderGuarantor(value) {
    const name = person => person.firstName + ' ' + person.lastName;
    const parts = [];
    if (value?.guarantor) {
      parts.push(value.guarantor.explicit
        ? t('Garante dei pagamenti: {0} dal {1}', name(value.guarantor), formatDay(value.guarantor.validFrom))
        : t('Garante dei pagamenti: {0} (referente, nessun garante assegnato)', name(value.guarantor)));
    }
    if (value?.scheduledGuarantor) parts.push(t('Dal {0} il garante sarà {1}.', formatDay(value.scheduledGuarantor.validFrom), name(value.scheduledGuarantor)));
    guarantorText.textContent = parts.join(' · ');
    guarantorText.hidden = !parts.length;
    const active = (value?.members ?? []).filter(member => !member.archivedAt);
    guarantorForm.hidden = !canWrite || !value;
    moveForm.hidden = !canWrite || !value;
    if (value) {
      guarantorForm.reset();
      guarantorForm.elements.guarantorId.replaceChildren(...active.map(member => new Option(name(member), member.id)));
      guarantorForm.elements.guarantorId.value = value.guarantor?.id ?? active[0]?.id ?? '';
      guarantorForm.elements.validFrom.value = studioToday();
      moveForm.reset();
      moveForm.elements.moveId.replaceChildren(new Option(t('Seleziona un membro'), ''), ...active.map(member => new Option(name(member), member.id)));
      moveForm.elements.targetId.replaceChildren(new Option(t('Nuovo nucleo familiare'), ''));
    }
    const rows = [
      ...(value?.guarantors ?? []).map(row => t('Garante {0} dal {1} ({2})', name(row), formatDay(row.validFrom), t(guarantorStatus[row.status]))
        + (row.note ? ' · ' + row.note : '') + ' · ' + row.actor),
      ...(value?.history ?? []).map(row => [new Date(row.occurredAt).toLocaleDateString(locale), name(row),
        t(historyLabels[row.action] ?? row.action, row.action === 'guarantor' ? formatDay(row.detail) : ''), row.actor].join(' · ')),
    ];
    historyPanel.querySelector('ul').replaceChildren(...rows.map(text => {
      const item = document.createElement('li');
      item.textContent = text;
      return item;
    }));
    historyPanel.hidden = !rows.length;
  }

  create.addEventListener('click', () => change('POST'));
  search.addEventListener('click', searchMembers);
  query.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); searchMembers(); }
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (household && memberId.value) change('PATCH', { action: 'add', memberId: memberId.value, version: household.version });
  });

  return {
    render(patient, value) {
      sequence++;
      patientId = patient?.id;
      household = value;
      panel.hidden = !patient;
      create.hidden = !patient || !canWrite || Boolean(value) || Boolean(patient.archivedAt);
      form.hidden = !canWrite || !value;
      form.reset();
      memberId.replaceChildren(new Option(t('Seleziona un paziente'), ''));
      message();
      renderGuarantor(value);
      list.replaceChildren(...(value?.members ?? []).map(member => {
        const row = document.createElement('li');
        const name = member.firstName + ' ' + member.lastName;
        const contact = member.id === value.contactId;
        row.append(document.createTextNode([name, contact && t('Referente del nucleo'), member.id === value.guarantor?.id && t('Garante'),
          member.archivedAt && t('Archiviato')].filter(Boolean).join(' · ')));
        const controls = document.createElement('div');
        controls.className = 'patient-actions';
        if (member.id !== patient.id) controls.append(button('Apri scheda', () => onSelect(member.id)));
        if (canWrite) {
          if (!contact && !member.archivedAt) controls.append(button('Imposta come referente',
            () => change('PATCH', { action: 'contact', memberId: member.id, version: value.version })));
          if (!contact || value.members.length === 1) controls.append(button('Rimuovi dal nucleo',
            () => change('PATCH', { action: 'remove', memberId: member.id, version: value.version })));
        }
        if (controls.childElementCount) row.append(controls);
        return row;
      }));
      if (patient && !value) {
        const empty = document.createElement('li');
        empty.textContent = t('Nessun nucleo familiare.');
        list.append(empty);
      }
    },
  };
}
