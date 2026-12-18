import { t, translateMarkup } from './i18n.mjs';
import { formatCents } from './agenda-production.mjs';

function button(text, action) {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = t(text);
  element.addEventListener('click', action);
  return element;
}
const fullName = person => person ? person.firstName + ' ' + person.lastName : '';

// Super famiglia (Add, Remove, Disband, «Included in Super Family Billing») e cloni (Add Clone, Sync, Break),
// sotto il nucleo familiare della scheda.
export function mountPatientFamilyLinks({ request, canWrite, onSelect, refresh, providers }) {
  const anchor = document.querySelector('#patient-household');
  const panel = document.createElement('div');
  panel.className = 'patient-family-links';
  panel.hidden = true;
  panel.innerHTML = translateMarkup(`
    <details data-super-family>
      <summary>Super famiglia</summary>
      <p class="muted" data-super-summary></p>
      <ul class="patient-relationship-list"></ul>
      <form class="fields" data-super-add hidden>
        <label>Cerca paziente di un altro nucleo <input type="search" name="query" maxlength="120"></label>
        <button type="button" data-search>Cerca</button>
        <label>Nucleo da aggiungere <select name="targetId"><option value="">Seleziona un paziente</option></select></label>
        <button type="submit">Aggiungi alla super famiglia</button>
      </form>
      <div class="patient-actions" data-super-tools hidden><button type="button" data-disband>Sciogli super famiglia</button></div>
    </details>
    <details data-clones>
      <summary>Cloni</summary>
      <p class="muted" data-clone-summary></p>
      <ul class="patient-relationship-list"></ul>
      <form class="fields" data-clone-add hidden>
        <label>Operatore primario del clone <select name="primaryProviderId"></select></label>
        <button type="submit">Crea clone</button>
      </form>
      <div class="patient-actions" data-clone-tools hidden><button type="button" data-sync>Sincronizza dati anagrafici</button></div>
    </details>
    <p class="status-message" role="status" hidden></p>`);
  anchor.after(panel);
  const feedback = panel.querySelector('[role="status"]');
  const superBox = panel.querySelector('[data-super-family]');
  const superList = superBox.querySelector('ul');
  const superAdd = superBox.querySelector('[data-super-add]');
  const superTools = superBox.querySelector('[data-super-tools]');
  const cloneBox = panel.querySelector('[data-clones]');
  const cloneList = cloneBox.querySelector('ul');
  const cloneAdd = cloneBox.querySelector('[data-clone-add]');
  const cloneTools = cloneBox.querySelector('[data-clone-tools]');
  let patientId;
  let group;
  let busy = false;
  let sequence = 0;

  function message(text = '') {
    feedback.hidden = !text;
    feedback.textContent = text;
  }
  async function send(path, method, body, done) {
    if (!patientId || busy) return;
    const id = patientId;
    busy = true;
    panel.setAttribute('aria-busy', 'true');
    message();
    try {
      const result = await request('/api/patients/' + id + path, { method, body });
      await refresh(id);
      if (done && id === patientId) message(done(result));
    } catch (error) {
      if (id === patientId) message(error.message);
    } finally {
      busy = false;
      panel.removeAttribute('aria-busy');
    }
  }
  const changeGroup = (body, done) => send('/super-family', 'PATCH', { ...body, version: group?.version }, done);

  async function searchTargets() {
    const token = ++sequence;
    const { query, targetId } = superAdd.elements;
    targetId.replaceChildren(new Option(t('Seleziona un paziente'), ''));
    message();
    try {
      const { patients } = await request('/api/patients?' + new URLSearchParams({ q: query.value }));
      if (token !== sequence) return;
      const known = new Set((group?.families ?? []).flatMap(family => family.members.map(member => member.id)));
      const available = patients.filter(patient => patient.id !== patientId && !known.has(patient.id));
      for (const patient of available) targetId.add(new Option(t('Nucleo di {0}', fullName(patient)), patient.id));
      if (!available.length) message(t('Nessun paziente trovato.'));
    } catch (error) {
      if (token === sequence) message(error.message);
    }
  }
  superAdd.querySelector('[data-search]').addEventListener('click', searchTargets);
  superAdd.elements.query.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); searchTargets(); }
  });
  superAdd.addEventListener('submit', event => {
    event.preventDefault();
    const targetId = superAdd.elements.targetId.value;
    if (targetId) changeGroup({ action: 'add', targetId });
  });
  superTools.querySelector('[data-disband]').addEventListener('click', () => {
    if (group && window.confirm(t('Sciogliere la super famiglia? I nuclei restano invariati.'))) {
      changeGroup({ action: 'disband' }, () => t('Super famiglia sciolta.'));
    }
  });
  cloneAdd.addEventListener('submit', event => {
    event.preventDefault();
    send('/clones', 'POST', { primaryProviderId: cloneAdd.elements.primaryProviderId.value },
      result => t('Clone creato: {0}.', fullName(result.clone)));
  });
  cloneTools.querySelector('[data-sync]').addEventListener('click', () => {
    send('/clones/sync', 'POST', undefined, result => t('Cloni aggiornati: {0}.', result.updated.length));
  });

  function renderSuperFamily(patient, household, value) {
    group = value;
    superBox.querySelector('[data-super-summary]').textContent = !household
      ? t('Crea prima il nucleo familiare per collegarlo a una super famiglia.')
      : value ? t('Nuclei: {0} · Saldo dei nuclei inclusi nell’estratto conto: {1}', value.families.length, formatCents(Number(value.billingNetCents)))
        : t('Il nucleo non appartiene a una super famiglia.');
    superAdd.hidden = !canWrite || !household || Boolean(patient.archivedAt);
    superAdd.reset();
    superAdd.elements.targetId.replaceChildren(new Option(t('Seleziona un paziente'), ''));
    superTools.hidden = !canWrite || !value;
    superList.replaceChildren(...(value?.families ?? []).map(family => {
      const row = document.createElement('li');
      const people = family.members.map(fullName).join(', ');
      row.append(document.createTextNode([t('Nucleo di {0}', fullName(family.guarantor) || people), family.head && t('Capofila'),
        people, t('Saldo {0}', formatCents(Number(family.netCents)))].filter(Boolean).join(' · ')));
      const controls = document.createElement('div');
      controls.className = 'patient-actions';
      const own = family.members.some(member => member.id === patient.id);
      if (!own && family.contactId) controls.append(button('Apri scheda', () => onSelect(family.contactId)));
      if (canWrite) {
        const label = document.createElement('label');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = family.billing;
        box.addEventListener('change', () => changeGroup({ action: 'billing', targetId: family.contactId, billing: box.checked }));
        label.append(box, ' ' + t('Incluso nell’estratto conto della super famiglia'));
        controls.append(label);
        if (!family.head) controls.append(button('Imposta come capofila', () => changeGroup({ action: 'head', targetId: family.contactId })));
        controls.append(button('Rimuovi dalla super famiglia', () => changeGroup({ action: 'remove', targetId: family.contactId })));
      }
      if (controls.childElementCount) row.append(controls);
      return row;
    }));
  }

  function renderClones(patient, value) {
    const clones = value?.clones ?? [];
    cloneBox.querySelector('[data-clone-summary]').textContent = value?.isClone
      ? t('Questa scheda è un clone di {0}.', fullName(value.master))
      : clones.length ? t('Cloni collegati: {0}', clones.length) : t('Nessun clone collegato.');
    cloneAdd.hidden = !canWrite || Boolean(value?.isClone) || Boolean(patient.archivedAt);
    const select = cloneAdd.elements.primaryProviderId;
    select.replaceChildren(new Option(t('Nessun operatore'), ''), ...providers()
      .filter(person => person.active).map(person => new Option(person.name, person.id)));
    cloneTools.hidden = !canWrite || !clones.length;
    const providerName = id => providers().find(person => person.id === id)?.name ?? '';
    const rows = value?.isClone ? [{ ...value.master, master: true }] : clones;
    cloneList.replaceChildren(...rows.filter(row => row.id !== patient.id).map(row => {
      const item = document.createElement('li');
      item.append(document.createTextNode([fullName(row), row.master && t('Scheda principale'),
        row.primaryProviderId && t('Operatore primario: {0}', providerName(row.primaryProviderId) || row.primaryProviderId),
        row.archived && t('Archiviato')].filter(Boolean).join(' · ')));
      const controls = document.createElement('div');
      controls.className = 'patient-actions';
      controls.append(button('Apri scheda', () => onSelect(row.id)));
      if (canWrite) {
        controls.append(button('Interrompi collegamento', () => {
          if (window.confirm(t('Interrompere il collegamento? Le due schede restano, ma non saranno più sincronizzate.'))) {
            send(value.isClone ? '/clones' : '/clones/' + row.id, 'DELETE', undefined, () => t('Collegamento interrotto.'));
          }
        }));
      }
      item.append(controls);
      return item;
    }));
  }

  return {
    render(patient, profile) {
      sequence++;
      patientId = patient?.id;
      panel.hidden = !patient || Boolean(patient.mergedAt);
      message();
      if (!patient) return;
      renderSuperFamily(patient, profile?.household ?? null, profile?.superFamily ?? null);
      renderClones(patient, profile?.clones ?? null);
    },
  };
}
