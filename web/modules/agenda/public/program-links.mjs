import { t, translateMarkup } from './i18n.mjs';

const locationLabels = { patient: 'Scheda paziente', clinical: 'Cartella clinica', documents: 'Documenti e immagini' };
const kindLabels = { url: 'URL in una nuova scheda', protocol: 'Protocollo personalizzato', file: 'File di avvio' };

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function showMessage(node, text = '', error = false) {
  node.textContent = text;
  node.classList.toggle('error', error);
  node.hidden = !text;
}

function clickLink(properties) {
  const link = Object.assign(document.createElement('a'), properties);
  document.body.append(link);
  link.click();
  link.remove();
}

// Il server compone l'indirizzo o il file con i dati del paziente e registra l'avvio nell'audit.
async function launch(link, patient, location, request) {
  const path = '/api/patients/' + patient.id + '/program-links/' + link.id + '/launch?location=' + location;
  if (link.kind !== 'file') {
    const { url } = await request(path);
    if (link.kind === 'url') clickLink({ href: url, target: '_blank', rel: 'noopener noreferrer' });
    else clickLink({ href: url });
    return;
  }
  let response;
  try {
    response = await fetch(path);
  } catch {
    throw new Error(t('Connessione non disponibile. Riprova.'));
  }
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error || t('Risposta non disponibile. Riprova.'));
  }
  const url = URL.createObjectURL(await response.blob());
  clickLink({ href: url, download: link.fileName });
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// Pulsanti dei programmi nelle schermate indicate: targets è { posizione: contenitore }.
export function mountProgramLinks({ request, targets }) {
  let links = [];
  let patient = null;

  function render() {
    for (const [location, container] of Object.entries(targets)) {
      const shown = patient ? links.filter(link => link.locations.includes(location)) : [];
      container.hidden = shown.length === 0;
      const feedback = element('p', undefined, 'feedback');
      feedback.setAttribute('role', 'status');
      feedback.hidden = true;
      container.replaceChildren(...shown.map(link => {
        const button = element('button', link.name);
        button.type = 'button';
        button.dataset.programLink = link.id;
        button.title = t('Avvia {0} con i dati del paziente', link.name);
        const current = patient;
        button.addEventListener('click', async () => {
          button.disabled = true;
          showMessage(feedback);
          try {
            await launch(link, current, location, request);
            showMessage(feedback, t(link.kind === 'file' ? 'File di avvio di {0} scaricato.' : '{0} avviato.', link.name));
          } catch (error) {
            showMessage(feedback, error.message, true);
          } finally {
            button.disabled = false;
          }
        });
        return button;
      }), feedback);
    }
  }

  async function refresh() {
    try {
      ({ links } = await request('/api/program-links'));
    } catch {
      links = [];
    }
    render();
  }

  refresh();
  return { refresh, select(selected) { patient = selected; render(); } };
}

// Gestione › Collegamenti a programmi: elenco e modulo di configurazione.
export function mountProgramLinkTable({ request, container, onChanged = () => {} }) {
  const details = element('details', undefined, 'price-tools');
  details.id = 'program-links';
  details.innerHTML = translateMarkup(`
    <summary>Collegamenti a programmi</summary>
    <p class="muted">Avviano programmi di imaging, telecamere intraorali o altri gestionali passando i dati del paziente aperto.</p>
    <form id="program-links-form" class="clinical-fields" hidden>
      <label>Nome <input name="name" maxlength="60" required></label>
      <label>Tipo <select name="kind"></select></label>
      <label>Modello <textarea name="template" rows="3" maxlength="8000" required spellcheck="false"></textarea></label>
      <p class="muted" id="program-links-placeholders"></p>
      <p class="muted" id="program-links-schemes"></p>
      <label data-for="address">Codifica dei dati <select name="encoding"><option value="url">Codifica URL</option><option value="none">Nessuna codifica</option></select></label>
      <label data-for="file" hidden>Nome del file <input name="fileName" maxlength="60" placeholder="apri-imaging.bat"></label>
      <p class="muted" data-for="file" hidden>Estensioni ammesse: .bat, .cmd, .txt, .ini, .xml. Nei file .bat e .cmd i dati del paziente perdono i caratteri speciali. Il browser scarica il file: aprilo o salvalo nella cartella letta dal programma.</p>
      <fieldset><legend>Mostra il pulsante in</legend><div id="program-links-locations"></div></fieldset>
      <label>Nota <input name="note" maxlength="200"></label>
      <label><input name="enabled" type="checkbox" checked> Attivo</label>
      <div class="patient-actions"><button type="submit">Salva collegamento</button> <button type="button" data-new>Nuovo collegamento</button></div>
    </form>
    <ul id="program-links-list" class="recall-rules-list" role="list"></ul>
    <p id="program-links-feedback" class="feedback" role="status" hidden></p>`);
  container.append(details);
  const $ = selector => details.querySelector(selector);
  const form = $('form');
  // "name" è anche una proprietà del modulo: i campi si leggono sempre da elements.
  const field = name => form.elements.namedItem(name);
  const feedback = $('#program-links-feedback');
  const path = '/api/tables/program-links';
  let editing = null;

  function showFields() {
    const isFile = field('kind').value === 'file';
    for (const node of details.querySelectorAll('[data-for]')) node.hidden = (node.dataset.for === 'file') !== isFile;
    field('fileName').required = isFile;
    field('template').placeholder = { url: 'https://imaging.example/open?id={id}', protocol: 'myimaging://open?id={id}',
      file: '"C:\\Imaging\\imaging.exe" /id {reference}' }[field('kind').value] ?? '';
  }

  function edit(link = null) {
    editing = link;
    form.reset();
    if (link) {
      for (const key of ['name', 'kind', 'template', 'fileName', 'note']) field(key).value = link[key];
      if (link.kind !== 'file') field('encoding').value = link.encoding;
      field('enabled').checked = link.enabled;
    }
    for (const box of $('#program-links-locations').querySelectorAll('input')) {
      box.checked = (link?.locations ?? ['patient']).includes(box.value);
    }
    showFields();
  }

  function action(label, accessible, run) {
    const button = element('button', label);
    button.type = 'button';
    button.setAttribute('aria-label', accessible);
    button.addEventListener('click', run);
    return button;
  }

  function render(data) {
    if (!field('kind').options.length) {
      field('kind').replaceChildren(...data.kinds.map(kind => new Option(t(kindLabels[kind]), kind)));
      $('#program-links-locations').replaceChildren(...data.locations.map(location => {
        const label = element('label');
        const box = element('input');
        box.type = 'checkbox';
        box.value = location;
        label.append(box, ' ' + t(locationLabels[location]));
        return label;
      }));
      edit();
      form.hidden = false;
    }
    $('#program-links-placeholders').textContent = t('Segnaposto: {0}.', data.placeholders.map(name => '{' + name + '}').join(', '));
    $('#program-links-schemes').textContent = data.allowedSchemes.length
      ? t('Protocolli personalizzati ammessi dal server: {0}.', data.allowedSchemes.map(scheme => scheme + ':').join(', '))
      : t('Nessun protocollo personalizzato ammesso: imposta OPENDENTAL_PROGRAM_LINK_SCHEMES sul server.');
    $('#program-links-list').replaceChildren(...data.links.map(link => {
      const item = element('li');
      const buttons = element('span');
      const toggle = link.enabled ? 'Disattiva' : 'Riattiva';
      buttons.append(
        action(t('Modifica'), t('Modifica collegamento {0}', link.name), () => {
          edit(link);
          showMessage(feedback);
          field('name').focus();
        }), ' ',
        action(t(toggle), t(link.enabled ? 'Disattiva collegamento {0}' : 'Riattiva collegamento {0}', link.name),
          () => call({ method: 'PUT', body: { ...link, enabled: !link.enabled } }, t('Collegamento aggiornato.'), link.id)), ' ',
        action(t('Elimina'), t('Elimina collegamento {0}', link.name), () => {
          if (window.confirm(t('Eliminare il collegamento {0}?', link.name))) {
            call({ method: 'DELETE', body: { version: link.version } }, t('Collegamento eliminato.'), link.id);
          }
        }));
      item.append(element('span', [link.name, t(kindLabels[link.kind]), link.locations.map(name => t(locationLabels[name])).join(', '),
        !link.enabled && t('Disattivato')].filter(Boolean).join(' · ')), buttons);
      return item;
    }));
  }

  async function call(options, message = '', id) {
    try {
      render(await request(id ? path + '/' + id : path, options));
      if (options) {
        edit();
        onChanged();
      }
      showMessage(feedback, message);
    } catch (error) {
      showMessage(feedback, error.message, true);
    }
  }

  details.addEventListener('toggle', () => { if (details.open) call(); });
  field('kind').addEventListener('change', showFields);
  $('[data-new]').addEventListener('click', () => {
    edit();
    showMessage(feedback);
    field('name').focus();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const kind = field('kind').value;
    const body = {
      name: field('name').value, kind, template: field('template').value, note: field('note').value, enabled: field('enabled').checked,
      locations: [...$('#program-links-locations').querySelectorAll('input:checked')].map(box => box.value),
      ...(kind === 'file' ? { fileName: field('fileName').value } : { encoding: field('encoding').value }),
      ...(editing && { version: editing.version }),
    };
    call({ method: editing ? 'PUT' : 'POST', body }, t('Collegamento salvato.'), editing?.id);
  });
}
