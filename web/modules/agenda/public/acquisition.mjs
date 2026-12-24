import { definitionOptions } from './definitions.mjs';
import { t, translateMarkup } from './i18n.mjs';

const deviceKey = 'odw-acquisition-device';
const pollMs = 2000;

function remembered(value) {
  try {
    if (value === undefined) return localStorage.getItem(deviceKey);
    localStorage.setItem(deviceKey, value);
  } catch { /* preferenza non disponibile */ }
  return null;
}

/**
 * Acquisizione da un dispositivo nella scheda aperta o in un montaggio: finché è attiva i file ricevuti non passano dalla coda.
 * endpoint() dà l'indirizzo dei documenti del paziente scelto e session() cambia con il paziente.
 * onReceived(documenti) segue ogni arrivo; onState(acquisizione o null) segue avvio, casella e fine; onMerge unisce le pagine in un PDF.
 */
export function mountAcquisition({ container, request, endpoint, session, onReceived, onState, onMerge }) {
  const panel = document.createElement('div');
  panel.className = 'documents-acquisition';
  panel.innerHTML = translateMarkup(`
    <p class="muted" data-hint></p>
    <div class="documents-controls">
      <label>Dispositivo <select name="deviceId"></select></label>
      <label data-folder>Cartella di destinazione <select name="acquisitionFolder"></select></label>
    </div>
    <div class="documents-actions">
      <button type="button" data-start>Avvia acquisizione</button>
      <button type="button" data-retake hidden>Ripeti scatto</button>
      <button type="button" data-stop hidden>Termina acquisizione</button>
      <button type="button" data-merge hidden>Unisci le pagine in un PDF</button>
    </div>
    <p class="feedback" role="status" hidden></p>
    <ul class="documents-devices" data-problems></ul>`);
  const $ = selector => panel.querySelector(selector);
  const device = $('[name="deviceId"]');
  const folder = $('[name="acquisitionFolder"]');
  const status = $('[role="status"]');
  const [start, retake, stop, merge] = ['start', 'retake', 'stop', 'merge'].map(name => $(`[data-${name}]`));
  container.append(panel);
  let devices = [];
  let mount = null;
  let active = null;
  let pages = [];
  let timer;
  let failures = 0;
  let busy = false;

  const feedback = (message = '', error = false) => {
    status.textContent = message;
    status.hidden = !message;
    status.classList.toggle('error', error);
  };

  function describe() {
    const { received, next, mountId } = active;
    const arrived = received.length ? t('Immagini ricevute: {0}. Ultima: {1}.', received.length, received.at(-1).name) : t('In attesa delle immagini…');
    const cell = !mountId ? '' : next === null ? ' ' + t('Caselle finite: le prossime restano non montate.') : ' ' + t('Prossima casella: {0}.', next + 1);
    feedback(arrived + cell);
    $('[data-problems]').replaceChildren(...active.problems.map(({ name, message }) => Object.assign(document.createElement('li'), { textContent: name + ': ' + t(message) })));
  }

  function controls() {
    for (const field of [device, folder]) field.disabled = Boolean(active);
    $('[data-folder]').hidden = Boolean(mount);
    start.hidden = Boolean(active);
    start.disabled = busy || !devices.length;
    stop.hidden = !active;
    retake.hidden = !active?.mountId;
    retake.disabled = busy || !active?.received.some(item => item.slot !== null) && !retake.dataset.slot;
    merge.hidden = Boolean(active) || pages.length < 2;
    merge.disabled = busy;
    $('[data-hint]').textContent = mount
      ? t('Le immagini del dispositivo riempiono le caselle in sequenza. Scegli una casella per continuare da lì, o uno scatto da ripetere.')
      : t('Finché l’acquisizione è attiva, i file del dispositivo entrano subito in questa scheda. Quelli arrivati prima restano in «Immagini da abbinare».');
  }

  function finish(message = '', error = false) {
    clearTimeout(timer);
    const ended = active;
    active = null;
    if (ended && !ended.mountId) pages = ended.received.filter(item => item.category === 'image').map(item => item.documentId);
    delete retake.dataset.slot;
    controls();
    feedback(message, error);
    if (ended) onState(null);
    return ended;
  }

  async function update(next) {
    const before = active;
    active = { ...next, base: before.base };
    describe();
    controls();
    onState(active);
    if (next.received.length > before.received.length) await onReceived(next.received.slice(before.received.length));
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(poll, pollMs);
  }
  async function poll() {
    const { id, base } = active;
    try {
      const { acquisition } = await request(base + '?id=' + id);
      if (active?.id !== id) return;
      failures = 0;
      await update(acquisition);
    } catch (error) {
      if (active?.id !== id) return;
      // Un problema di rete passeggero non chiude l'acquisizione.
      if (error.status || ++failures > 5) return void finish(error.message, true);
      feedback(error.message, true);
    }
    if (active?.id === id) schedule();
  }

  async function run(work) {
    if (busy) return;
    busy = true;
    controls();
    const token = session();
    try {
      await work();
    } catch (error) {
      if (token !== session()) return;
      if (error.status === 410) finish(error.message, true);
      else feedback(error.message, true);
    } finally {
      busy = false;
      controls();
    }
  }

  start.addEventListener('click', () => run(async () => {
    const token = session();
    const base = endpoint() + '/acquisition';
    if (mount && !await mount.prepare()) return;
    const { acquisition } = await request(base, { method: 'POST', body: { deviceId: device.value,
      ...(mount ? { mountId: mount.id, slot: mount.slot() } : { folder: folder.value }) } });
    if (token !== session()) return void end({ ...acquisition, base });
    remembered(device.value);
    pages = [];
    failures = 0;
    active = { ...acquisition, base };
    describe();
    onState(active);
    schedule();
  }));
  retake.addEventListener('click', () => run(async () => {
    const slot = retake.dataset.slot;
    const { acquisition } = await request(active.base, { method: 'PATCH', body: { id: active.id, action: 'retake', ...(slot && { slot: Number(slot) }) } });
    delete retake.dataset.slot;
    await onReceived([]);
    await update(acquisition);
  }));
  const end = ({ id, base }) => fetch(base + '?id=' + id, { method: 'DELETE', keepalive: true }).catch(() => {});
  function halt(message) {
    if (active) end(finish(message));
  }
  stop.addEventListener('click', () => halt(t('Acquisizione terminata.')));
  merge.addEventListener('click', () => run(async () => {
    feedback(t('Preparazione del PDF…'));
    feedback(await onMerge(pages));
    pages = [];
  }));
  // Chiudendo la pagina il dispositivo torna subito libero e i file tornano alla coda.
  window.addEventListener('pagehide', () => halt());

  async function load() {
    const token = session();
    try {
      const data = await request(endpoint() + '/acquisition');
      if (token !== session()) return;
      ({ devices } = data);
      const chosen = device.value || remembered();
      device.replaceChildren(...devices.map(item => new Option(t(item.name), item.id)));
      if (devices.some(item => item.id === chosen)) device.value = chosen;
      if (!devices.length) {
        device.append(new Option(t('Nessun dispositivo disponibile'), ''));
        feedback(t('Configura i dispositivi in Gestione › Dispositivi di acquisizione e attiva DICOM o la cartella dello scanner sul server.'));
      } else if (!active) feedback();
      chooseFolder();
    } catch (error) {
      if (token === session()) feedback(error.message, true);
    }
    controls();
  }
  function chooseFolder() {
    folder.replaceChildren(...definitionOptions('document-folder'));
    folder.value = devices.find(item => item.id === device.value)?.folder ?? 'altro';
    if (folder.selectedIndex < 0) folder.selectedIndex = 0;
  }
  device.addEventListener('change', chooseFolder);
  container.addEventListener('toggle', () => { if (container.open && !active) show(null); });

  // Il pannello è uno solo: si sposta nel montaggio quando si acquisisce lì.
  function show(target) {
    mount = target;
    pages = [];
    (target?.host ?? container).append(panel);
    controls();
    load();
  }

  return {
    get active() { return active; },
    show,
    /** Casella scelta nel montaggio: una piena si può ripetere, una vuota diventa la prossima. */
    choose(index, filled) {
      if (!active) return;
      if (filled) {
        retake.dataset.slot = index;
        controls();
      } else {
        delete retake.dataset.slot;
        run(async () => update((await request(active.base, { method: 'PATCH', body: { id: active.id, action: 'slot', slot: index } })).acquisition));
      }
    },
    reset() {
      halt();
      pages = [];
      mount = null;
      container.append(panel);
      container.open = false;
      feedback();
      $('[data-problems]').replaceChildren();
      controls();
    },
  };
}
