import { locale, t, translateMarkup } from './i18n.mjs';
import { today as studioToday } from './studio-zone.mjs';
import { definitionLabel, definitionOptions } from './definitions.mjs';

const day = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const formatDay = value => day.format(new Date(value + 'T00:00:00Z'));
const historyLabels = {
  created: 'Nucleo creato', joined: 'Aggiunta al nucleo', left: 'Uscita dal nucleo', 'moved-in': 'Arrivo da un altro nucleo',
  'moved-out': 'Spostamento in un altro nucleo', contact: 'Nuovo referente', guarantor: 'Nuovo garante dal {0}', dissolved: 'Nucleo sciolto',
};
const guarantorStatus = { current: 'in vigore', scheduled: 'programmato', past: 'concluso', superseded: 'sostituito' };

const typeLabels = { family: 'Familiare', guardian: 'Tutore', emergency: 'Contatto di emergenza' };
// Grado di parentela dei collegamenti (GuardianRelationship del desktop).
export const degreeLabels = {
  father: 'Padre', mother: 'Madre', stepfather: 'Patrigno', stepmother: 'Matrigna', grandfather: 'Nonno', grandmother: 'Nonna',
  grandparent: 'Nonno o nonna', parent: 'Genitore', guardian: 'Tutore legale', caregiver: 'Assistente familiare', sitter: 'Baby-sitter',
  sibling: 'Fratello o sorella', child: 'Figlio o figlia', spouse: 'Coniuge', other: 'Altro',
};
export const positionLabels = { single: 'Celibe o nubile', married: 'Coniugato', child: 'Figlio', widowed: 'Vedovo', divorced: 'Divorziato' };
// Voci di Gestione › Definizioni (gradi e posizioni dello studio); senza Definizioni caricate, quelle predefinite.
export const degreeName = key => definitionLabel('relationship-degree', key, t(degreeLabels[key] ?? key));
export const positionName = key => definitionLabel('household-position', key, t(positionLabels[key] ?? key));
function listOptions(category, labels, current) {
  const options = definitionOptions(category, current);
  return options.length ? options : Object.entries(labels).map(([value, text]) => new Option(t(text), value));
}
const memberStatusLabels = { active: 'Attivo', inactive: 'Inattivo', archived: 'Archiviato', deceased: 'Deceduto' };
const sexShort = { female: 'F', male: 'M', other: 'Altro', unknown: '' };
// Età in anni compiuti alla data odierna dello studio.
function ageOf(birthDate) {
  if (!birthDate) return null;
  const now = studioToday();
  let age = Number(now.slice(0, 4)) - Number(birthDate.slice(0, 4));
  if (now.slice(5) < birthDate.slice(5)) age -= 1;
  return age >= 0 ? age : null;
}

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
  const { kind, mode, query, relatedId, name, phone, email, degree } = form.elements;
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
    degree.replaceChildren(new Option(t('Non indicato'), ''), ...listOptions('relationship-degree', degreeLabels, relationship?.degree ?? ''));
    if (relationship) {
      kind.value = relationship.kind;
      degree.value = relationship.degree ?? '';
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
      ? { kind: kind.value, relatedId: relatedId.value, degree: degree.value }
      : { kind: kind.value, name: name.value, phone: phone.value, email: email.value, degree: degree.value };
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
        const info = [t(label), relationship.name, relationship.degree && degreeName(relationship.degree),
          relationship.phone, relationship.email,
          relationship.archivedAt && t('Archiviato')].filter(Boolean).join(' · ');
        row.append(document.createTextNode(info));
        const controls = document.createElement('div');
        controls.className = 'patient-actions';
        if (relationship.patientId) controls.append(button('Apri scheda', () => onSelect(relationship.patientId)));
        if (canWrite && !relationship.patientId) controls.append(button('Modifica contatto', () => open(relationship)));
        // Con un paziente collegato si cambia solo il grado di parentela.
        if (canWrite && relationship.patientId && relationship.direction === 'outgoing') {
          const select = document.createElement('select');
          select.setAttribute('aria-label', t('Grado di parentela di {0}', relationship.name));
          select.append(new Option(t('Non indicato'), ''), ...listOptions('relationship-degree', degreeLabels, relationship.degree ?? ''));
          select.value = relationship.degree ?? '';
          select.addEventListener('change', async () => {
            try {
              await request('/api/patients/' + id + '/relationships/' + relationship.id, {
                method: 'PATCH', body: { degree: select.value, version: relationship.version },
              });
              await refresh(id);
            } catch (error) {
              showMessage(feedback, error.message);
            }
          });
          controls.append(select);
        }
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
  // Strumenti del nucleo creati qui: aggiungi familiari, «Uguale per tutta la famiglia» e tutori predefiniti.
  const tools = document.createElement('div');
  tools.className = 'household-tools';
  tools.innerHTML = translateMarkup(`
    <details data-add-family>
      <summary>Aggiungi familiari</summary>
      <p class="muted">Schede nuove con cognome, indirizzo, telefono di casa, listino e operatori della scheda aperta.</p>
      <form class="fields">
        <div data-rows></div>
        <div class="patient-actions"><button type="button" data-row>Altro familiare</button> <button type="submit">Registra familiari</button></div>
      </form>
    </details>
    <details data-share>
      <summary>Uguale per tutta la famiglia</summary>
      <p class="muted">Copia i dati scelti da questa scheda agli altri membri attivi del nucleo.</p>
      <form class="fields">
        <label><input type="checkbox" name="group" value="address"> Indirizzo</label>
        <label><input type="checkbox" name="group" value="phoneHome"> Telefono di casa</label>
        <label><input type="checkbox" name="group" value="billing"> Tipo di fatturazione e listino</label>
        <label><input type="checkbox" name="group" value="providers"> Operatori primario e secondario</label>
        <label><input type="checkbox" name="group" value="language"> Lingua di contatto</label>
        <button type="submit">Applica a tutta la famiglia</button>
      </form>
    </details>
    <div class="patient-actions"><button type="button" data-guardians>Tutori predefiniti</button></div>`);
  panel.insertBefore(tools, feedback);
  const familyForm = tools.querySelector('[data-add-family] form');
  const familyRows = familyForm.querySelector('[data-rows]');
  const shareForm = tools.querySelector('[data-share] form');
  const guardiansButton = tools.querySelector('[data-guardians]');
  let patientId;
  let household;
  let busy = false;
  let sequence = 0;
  let targetSequence = 0;

  function message(text = '') {
    feedback.hidden = !text;
    feedback.textContent = text;
  }

  async function change(method, body, path = '', done) {
    if (!patientId || busy) return;
    const id = patientId;
    busy = true;
    panel.setAttribute('aria-busy', 'true');
    message();
    try {
      const result = await request('/api/patients/' + id + '/household' + path, { method, body });
      await refresh(id);
      if (done && id === patientId) message(done(result));
    } catch (error) {
      if (id === patientId) message(error.message);
    } finally {
      busy = false;
      panel.removeAttribute('aria-busy');
    }
  }

  function familyRow() {
    const row = document.createElement('div');
    row.className = 'inline-fields';
    row.innerHTML = translateMarkup(`
      <label>Nome <input name="firstName" maxlength="60" required></label>
      <label>Cognome <input name="lastName" maxlength="60"></label>
      <label>Data di nascita <input name="birthDate" type="date"></label>
      <label>Sesso <select name="sex"><option value="">Non indicato</option><option value="female">Femmina</option><option value="male">Maschio</option><option value="other">Altro</option></select></label>
      <label>Posizione <select name="position"><option value="">Non indicata</option><option value="single">Celibe o nubile</option><option value="married">Coniugato</option><option value="child">Figlio</option><option value="widowed">Vedovo</option><option value="divorced">Divorziato</option></select></label>`);
    row.querySelector('[name="position"]').replaceChildren(new Option(t('Non indicata'), ''), ...listOptions('household-position', positionLabels, ''));
    familyRows.append(row);
    return row;
  }
  tools.querySelector('[data-row]').addEventListener('click', () => {
    if (familyRows.children.length < 10) familyRow().querySelector('input').focus();
  });
  familyForm.addEventListener('submit', event => {
    event.preventDefault();
    const members = [...familyRows.children].map(row => Object.fromEntries(['firstName', 'lastName', 'birthDate', 'sex', 'position']
      .map(key => [key, row.querySelector('[name="' + key + '"]').value])));
    change('POST', { members, version: household?.version }, '/members', () => t('Familiari registrati: {0}.', members.length));
  });
  shareForm.addEventListener('submit', event => {
    event.preventDefault();
    const groups = [...shareForm.querySelectorAll('input:checked')].map(box => box.value);
    if (household) change('POST', { groups, version: household.version }, '/share', result => t('Schede aggiornate: {0}.', result.updated.length));
  });
  guardiansButton.addEventListener('click', () => {
    if (household && window.confirm(t('Assegnare a ogni figlio come tutori l’adulto maschio e la femmina più anziani del nucleo?'))) {
      change('POST', { version: household.version }, '/guardians', result => t('Tutori aggiunti o aggiornati: {0}.', result.added));
    }
  });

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
      tools.hidden = !canWrite || !patient || Boolean(patient.archivedAt);
      shareForm.closest('details').hidden = guardiansButton.parentElement.hidden = !value;
      familyRows.replaceChildren();
      familyRow().querySelector('[name="lastName"]').placeholder = patient?.lastName ?? '';
      shareForm.reset();
      memberId.replaceChildren(new Option(t('Seleziona un paziente'), ''));
      message();
      renderGuarantor(value);
      list.replaceChildren(...(value?.members ?? []).map(member => {
        const row = document.createElement('li');
        const name = member.firstName + ' ' + member.lastName;
        const contact = member.id === value.contactId;
        const age = ageOf(member.birthDate);
        row.append(document.createTextNode([name, member.position && positionName(member.position), sexShort[member.sex] && t(sexShort[member.sex]),
          age !== null && t('{0} anni', age), member.status !== 'active' && t(memberStatusLabels[member.status]),
          member.nextRecall && t('Richiamo {0}', formatDay(member.nextRecall)),
          contact && t('Referente del nucleo'), member.id === value.guarantor?.id && t('Garante')].filter(Boolean).join(' · ')));
        const controls = document.createElement('div');
        controls.className = 'patient-actions';
        if (member.id !== patient.id) controls.append(button('Apri scheda', () => onSelect(member.id)));
        if (canWrite) {
          if (!contact && !member.archivedAt) controls.append(button('Imposta come referente',
            () => change('PATCH', { action: 'contact', memberId: member.id, version: value.version })));
          if (!contact || value.members.length === 1) controls.append(button('Rimuovi dal nucleo',
            () => change('PATCH', { action: 'remove', memberId: member.id, version: value.version })));
          const position = document.createElement('select');
          position.setAttribute('aria-label', t('Posizione nel nucleo di {0}', name));
          position.append(new Option(t('Posizione non indicata'), ''), ...listOptions('household-position', positionLabels, member.position ?? ''));
          position.value = member.position ?? '';
          position.addEventListener('change', () => change('PATCH', { action: 'position', memberId: member.id, position: position.value, version: value.version }));
          controls.append(position);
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
