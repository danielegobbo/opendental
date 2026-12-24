import { definitionLabel, definitionOptions } from './definitions.mjs';
import { t, translateMarkup } from './i18n.mjs';

const path = '/api/tables/imaging-devices';
const kindLabels = { dicom: 'DICOM in rete', folder: 'Cartella dello scanner' };

/** Gestione: sensori, apparecchi e scanner da cui acquisire in Documenti e immagini. */
export function mountImagingDevices({ request, container, writable }) {
  container.innerHTML = translateMarkup(`
    <details class="price-tools" id="studio-imaging-devices">
      <summary>Dispositivi di acquisizione</summary>
      <p class="muted">Un apparecchio DICOM si riconosce dal titolo AE con cui trasmette. Uno scanner salva in una sottocartella della cartella configurata sul server; lasciala vuota per usare la cartella principale. Un dispositivo disattivato non può più inviare immagini.</p>
      <ul class="documents-devices" data-services></ul>
      <form class="documents-controls">
        <label>Nome del dispositivo <input name="name" maxlength="80" required></label>
        <label>Tipo di dispositivo <select name="kind"></select></label>
        <label><span data-source></span> <input name="source" maxlength="60"></label>
        <label>Cartella di destinazione <select name="folder" required></select></label>
        <button type="submit"></button>
        <button type="button" data-cancel hidden>Annulla</button>
      </form>
      <ul class="documents-list"></ul>
      <p class="feedback" role="status" hidden></p>
    </details>`);
  const section = container.querySelector('#studio-imaging-devices');
  const form = section.querySelector('form');
  const list = section.querySelector('.documents-list');
  const status = section.querySelector('[role="status"]');
  const submit = form.querySelector('[type="submit"]');
  const cancel = form.querySelector('[data-cancel]');
  const fields = form.elements;
  let editing = null;
  form.hidden = !writable;
  fields.kind.append(...Object.entries(kindLabels).map(([value, label]) => new Option(t(label), value)));

  function labels() {
    const dicom = fields.kind.value === 'dicom';
    form.querySelector('[data-source]').textContent = t(dicom ? 'Titolo AE' : 'Sottocartella (facoltativa)');
    fields.source.required = dicom;
    submit.textContent = t(editing ? 'Salva dispositivo' : 'Aggiungi dispositivo');
    cancel.hidden = !editing;
  }
  function edit(item) {
    editing = item;
    fields.folder.replaceChildren(...definitionOptions('document-folder', item?.folder));
    fields.name.value = item?.name ?? '';
    fields.kind.value = item?.kind ?? 'dicom';
    fields.source.value = item?.source ?? '';
    fields.folder.value = item?.folder ?? 'radiografie';
    labels();
  }

  async function run(body, message = '') {
    status.classList.remove('error');
    try {
      const { devices, services } = await request(path, body && { method: 'PUT', body });
      paint(devices, services);
      status.textContent = message;
      return true;
    } catch (error) {
      status.textContent = error.message;
      status.classList.add('error');
      return false;
    } finally {
      status.hidden = !status.textContent;
    }
  }

  function paint(devices, { dicom, scanner }) {
    section.querySelector('[data-services]').replaceChildren(...[
      dicom ? t('Servizio DICOM {0} attivo su {1}:{2}.', dicom.aeTitle, dicom.host, dicom.port) : t('Servizio DICOM spento: il server va avviato con OPENDENTAL_DICOM_PORT.'),
      scanner ? t('Cartella dello scanner attiva.') : t('Cartella dello scanner spenta: il server va avviato con OPENDENTAL_SCANNER_DIR.'),
    ].map(text => Object.assign(document.createElement('li'), { textContent: text })));
    list.replaceChildren(...devices.map((item, index) => {
      const row = document.createElement('li');
      const text = document.createElement('span');
      text.textContent = [item.name, t(kindLabels[item.kind]), item.source || t('cartella principale'), definitionLabel('document-folder', item.folder), !item.active && t('Disattivato')]
        .filter(Boolean).join(' · ');
      row.append(text);
      if (!writable) return row;
      const key = { id: item.id, version: item.version };
      const button = (label, title, action, disabled = false) => {
        const node = document.createElement('button');
        Object.assign(node, { type: 'button', textContent: label, disabled });
        node.setAttribute('aria-label', title);
        node.addEventListener('click', action);
        return node;
      };
      const actions = document.createElement('div');
      actions.className = 'documents-actions';
      actions.append(
        button('↑', t('Sposta su {0}', item.name), () => run({ ...key, move: -1 }), index === 0),
        button('↓', t('Sposta giù {0}', item.name), () => run({ ...key, move: 1 }), index === devices.length - 1),
        button(t('Modifica'), t('Modifica {0}', item.name), () => { edit(item); fields.name.focus(); }),
        button(t(item.active ? 'Disattiva' : 'Attiva'), t(item.active ? 'Disattiva {0}' : 'Attiva {0}', item.name), () => run({ ...key, active: !item.active }, t('Dispositivo aggiornato.'))),
        button(t('Elimina'), t('Elimina {0}', item.name), () => {
          if (window.confirm(t('Eliminare il dispositivo «{0}»? Le immagini già ricevute restano.', item.name))) run({ ...key, remove: true }, t('Dispositivo eliminato.'));
        }));
      row.append(actions);
      return row;
    }));
  }

  fields.kind.addEventListener('change', labels);
  cancel.addEventListener('click', () => edit(null));
  section.addEventListener('toggle', () => {
    if (!section.open) return;
    edit(null);
    run();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const body = Object.fromEntries(['name', 'kind', 'source', 'folder'].map(name => [name, fields[name].value]));
    if (await run({ ...(editing && { id: editing.id, version: editing.version }), ...body }, t(editing ? 'Dispositivo aggiornato.' : 'Dispositivo aggiunto.'))) edit(null);
  });
}
