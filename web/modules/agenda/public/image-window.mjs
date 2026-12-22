// Finestra staccata con un'immagine o un montaggio. Le regolazioni fatte qui servono a guardare e non si salvano.
import { loadDefinitions } from './definitions.mjs';
import { loadImage } from './document-output.mjs';
import { t } from './i18n.mjs';
import { paintDrawings } from './image-drawing.mjs';
import { composeMount, createViewport, flipView, neutralView, sourceSize, turnView } from './image-view.mjs';
import { moveWindow, placeRect, screenArea, windowPlaces } from './image-windows.mjs';
import { mountTexts } from './mounts.mjs';

const $ = selector => document.querySelector(selector);
const status = $('#image-window-status');
const tools = document.querySelector('.documents-viewer-tools');
const params = new URLSearchParams(window.location.search);
const base = '/api/patients/' + encodeURIComponent(params.get('patient') ?? '') + '/documents';

function feedback(message = '', error = false) {
  status.textContent = message;
  status.hidden = !message;
  status.classList.toggle('error', error);
}
async function request(url) {
  const response = await fetch(url);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? t('Anteprima non disponibile.'));
  return data;
}

async function load() {
  const mountId = params.get('mount');
  const { documents } = await request(base + '?include=edit&archived=1');
  if (!mountId) {
    const id = params.get('document');
    const item = documents.find(entry => entry.id === id);
    if (!item) throw new Error(t('Allegato non trovato.'));
    const url = base + '/' + encodeURIComponent(id);
    const [image, { view, annotations }] = await Promise.all([loadImage(url + '?preview=1'), request(url + '?include=view')]);
    image.alt = item.name;
    return { image, view, annotations, name: item.name };
  }
  await loadDefinitions(request);
  const { mounts } = await request(base + '/mounts');
  const mount = mounts.find(entry => entry.id === mountId);
  if (!mount) throw new Error(t('Montaggio non trovato.'));
  const { annotations } = await request(base + '/mounts/' + encodeURIComponent(mountId) + '?include=annotations');
  const pictures = mount.slots.map((id, index) => id && { source: base + '/' + encodeURIComponent(id) + '?preview=1',
    view: documents.find(entry => entry.id === id)?.view, placement: mount.placements[index] });
  const image = await composeMount(mount.design, pictures, mountTexts(mount));
  image.setAttribute('role', 'img');
  image.setAttribute('aria-label', mount.title);
  return { image, view: neutralView, annotations, name: mount.title };
}

async function start() {
  const { image, view, annotations, name } = await load();
  // Il nome del paziente viene dalla pagina che ha aperto la finestra.
  const patient = window.opener?.document.querySelector('#documents-subject')?.textContent;
  document.title = [patient, name].filter(Boolean).join(' · ');
  $('#image-window-title').textContent = document.title;
  const layer = document.createElement('canvas');
  const { naturalWidth: width, naturalHeight: height } = sourceSize(image);
  const scale = Math.min(1, 4000 / Math.max(width, height));
  layer.width = Math.round(width * scale);
  layer.height = Math.round(height * scale);
  layer.className = 'image-window-drawings';
  let painted;
  // I testi restano dritti: si ridisegnano solo quando cambia il verso dell'immagine.
  function draw({ rotation, flipped }) {
    if (painted === rotation + '|' + flipped) return;
    painted = rotation + '|' + flipped;
    const pen = layer.getContext('2d');
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.clearRect(0, 0, layer.width, layer.height);
    pen.setTransform(scale, 0, 0, scale, 0, 0);
    paintDrawings(pen, annotations, { width, height }, { rotation, flipped });
  }
  const viewport = createViewport({ image, layers: [layer], label: name, view, onChange: () => draw(viewport.view) });
  draw(view);
  $('#image-window-content').append(viewport.host);
  for (const key of ['brightness', 'contrast']) tools.querySelector(`[data-tool="${key}"]`).value = view[key];
  tools.querySelector('[data-tool="invert"]').checked = view.invert;
  tools.querySelector('[data-tool="drawings"]').parentElement.hidden = !annotations.length;
  feedback();
  const actions = {
    'zoom-in': () => viewport.setZoom(viewport.zoom * 1.25), 'zoom-out': () => viewport.setZoom(viewport.zoom * .8), fit: () => viewport.fit(),
    'rotate-left': () => { viewport.view = turnView(viewport.view, 3); }, 'rotate-right': () => { viewport.view = turnView(viewport.view, 1); },
    flip: () => { viewport.view = flipView(viewport.view); },
  };
  tools.addEventListener('click', event => actions[event.target.closest('button')?.dataset.tool]?.());
  tools.addEventListener('input', event => {
    const { tool } = event.target.dataset;
    if (tool === 'drawings') layer.hidden = !event.target.checked;
    else if (tool) viewport.view = { ...viewport.view, [tool]: tool === 'invert' ? event.target.checked : event.target.valueAsNumber };
  });
}

const place = $('#image-window-place');
place.append(...Object.entries(windowPlaces).map(([value, [label]]) => new Option(t(label), value)));
place.addEventListener('change', () => {
  if (place.value) moveWindow(window, placeRect(place.value, screenArea(window.screen)));
  place.value = '';
});
tools.addEventListener('click', async event => {
  const tool = event.target.closest('button')?.dataset.tool;
  if (tool === 'show-all' || tool === 'close-others') window.opener?.postMessage('image-windows:' + tool, window.location.origin);
  if (tool !== 'screen') return;
  feedback();
  try {
    // Il browser chiede una volta il permesso di usare gli altri schermi.
    if (!window.getScreenDetails) throw new Error(t('Questo browser non può spostare la finestra: trascinala sull’altro schermo.'));
    const { screens, currentScreen } = await window.getScreenDetails();
    const other = screens.find(screen => screen !== currentScreen);
    if (!other) throw new Error(t('È collegato un solo schermo.'));
    moveWindow(window, placeRect('full', screenArea(other)));
  } catch (error) {
    feedback(error.name === 'NotAllowedError' ? t('Il browser non ha consentito l’uso degli altri schermi.') : error.message, true);
  }
});
// La finestra non sopravvive alla pagina che l'ha aperta: dopo l'uscita non restano immagini a schermo.
setInterval(() => { if (window.opener?.closed) window.close(); }, 1000);

start().catch(error => feedback(error instanceof DOMException ? t('Anteprima non disponibile.') : error.message, true));
