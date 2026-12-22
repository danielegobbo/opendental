// Vista di un'immagine con le regolazioni salvate: ribaltamento, rotazione in senso orario, ritaglio, luminosità e contrasto.
// Il ritaglio è in frazioni del rettangolo che contiene l'immagine già ruotata. Il file originale non cambia mai.
export const neutralView = Object.freeze({ rotation: 0, flipped: false, crop: null, brightness: 100, contrast: 100, invert: false });
const whole = { x: 0, y: 0, width: 1, height: 1 };
const round = value => Math.round(Math.max(0, Math.min(1, value)) * 100_000) / 100_000;
const area = (x, y, width, height) => ({ x: round(x), y: round(y), width: round(Math.min(width, 1 - x)), height: round(Math.min(height, 1 - y)) });

const signature = view => JSON.stringify([view.rotation, view.flipped, view.crop && [view.crop.x, view.crop.y, view.crop.width, view.crop.height],
  view.brightness, view.contrast, view.invert]);
export const sameView = (first, second) => signature(first) === signature(second);

/** Ruota di 90 gradi in senso orario per il numero di volte indicato; il ritaglio segue l'immagine. */
export function turnView(view, quarters) {
  let { crop } = view;
  for (let turn = 0; crop && turn < quarters; turn++) crop = area(1 - crop.y - crop.height, crop.x, crop.height, crop.width);
  return { ...view, rotation: (view.rotation + quarters * 90) % 360, crop };
}

/** Ribalta in orizzontale quello che si vede. */
export function flipView(view) {
  const { crop } = view;
  return { ...view, flipped: !view.flipped, rotation: (360 - view.rotation) % 360,
    crop: crop && area(1 - crop.x - crop.width, crop.y, crop.width, crop.height) };
}

/** Ritaglio scelto dentro la parte già visibile. */
export function cropView(view, { x, y, width, height }) {
  const from = view.crop ?? whole;
  return { ...view, crop: area(from.x + x * from.width, from.y + y * from.height, width * from.width, height * from.height) };
}

/** Rettangolo che contiene l'immagine ruotata e parte ritagliata, in pixel dell'originale. */
export function viewBounds(view, width, height) {
  const angle = view.rotation * Math.PI / 180;
  // Con 90 e 270 gradi il coseno non è esattamente zero: senza arrotondamento il riquadro crescerebbe di una frazione di pixel.
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)].map(value => Math.abs(Math.round(value * 1e9) / 1e9));
  const box = { width: width * cos + height * sin, height: width * sin + height * cos };
  const crop = view.crop ?? whole;
  return { box, x: crop.x * box.width, y: crop.y * box.height, width: crop.width * box.width, height: crop.height * box.height };
}

export function viewFilter({ brightness, contrast, invert }) {
  return brightness === 100 && contrast === 100 && !invert ? ''
    : `brightness(${brightness}%) contrast(${contrast}%)` + (invert ? ' invert(1)' : '');
}

// Dimensioni vere di un'immagine o di un montaggio composto su canvas.
export const sourceSize = source => ({ naturalWidth: source.naturalWidth ?? source.width, naturalHeight: source.naturalHeight ?? source.height });

function drawView(canvas, image, view, largest) {
  const { naturalWidth, naturalHeight } = image;
  const bounds = viewBounds(view, naturalWidth, naturalHeight);
  const scale = Math.min(1, largest / Math.max(bounds.width, bounds.height));
  canvas.width = Math.max(1, Math.round(bounds.width * scale));
  canvas.height = Math.max(1, Math.round(bounds.height * scale));
  const pen = canvas.getContext('2d');
  pen.scale(canvas.width / bounds.width, canvas.height / bounds.height);
  pen.translate(bounds.box.width / 2 - bounds.x, bounds.box.height / 2 - bounds.y);
  pen.rotate(view.rotation * Math.PI / 180);
  if (view.flipped) pen.scale(-1, 1);
  pen.drawImage(image, -naturalWidth / 2, -naturalHeight / 2);
}

/** Immagine da mostrare in un elenco o in una casella: resta un'immagine semplice se non ha regolazioni. */
export function viewedImage(source, alternative, view = neutralView, { largest = 480 } = {}) {
  const image = document.createElement('img');
  image.alt = alternative;
  image.style.filter = viewFilter(view);
  if (!view.rotation && !view.flipped && !view.crop) {
    image.loading = 'lazy';
    image.src = source;
    return image;
  }
  const canvas = document.createElement('canvas');
  canvas.className = 'viewed-image';
  if (alternative) {
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', alternative);
  } else canvas.setAttribute('aria-hidden', 'true');
  canvas.style.filter = viewFilter(view);
  image.addEventListener('load', () => {
    drawView(canvas, image, view, largest);
    canvas.dataset.ready = '';
  }, { once: true });
  // Si scarica solo quando sta per comparire, come le immagini semplici.
  const observer = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    image.src = source;
  }, { rootMargin: '200px' });
  observer.observe(canvas);
  return canvas;
}

// Luminosità, contrasto e negativo scritti nei pixel: il filtro del canvas non esiste in tutti i browser.
function applyLevels(canvas, { brightness, contrast, invert }) {
  if (brightness === 100 && contrast === 100 && !invert) return;
  const pen = canvas.getContext('2d');
  const image = pen.getImageData(0, 0, canvas.width, canvas.height);
  const limit = value => Math.max(0, Math.min(255, value));
  const table = Array.from({ length: 256 }, (_, value) => {
    const level = limit((limit(value * brightness / 100) - 127.5) * contrast / 100 + 127.5);
    return Math.round(invert ? 255 - level : level);
  });
  for (let index = 0; index < image.data.length; index++) if (index % 4 !== 3) image.data[index] = table[image.data[index]];
  pen.putImageData(image, 0, 0);
}

// Misure fisse: i disegni e la scala di un montaggio sono salvati sulle coordinate di questa composizione.
const mountCell = { width: 480, height: 360, gap: 12 };
export const mountSize = rows => ({
  width: Math.max(...rows.map(row => row.length)) * (mountCell.width + mountCell.gap) + mountCell.gap,
  height: rows.length * (mountCell.height + mountCell.gap) + mountCell.gap,
});

/** Compone un montaggio in un'unica immagine; pictures ha per ogni casella { source, view } oppure null. */
export async function composeMount(rows, pictures) {
  const canvas = Object.assign(document.createElement('canvas'), mountSize(rows));
  const loaded = await Promise.all(pictures.map(async picture => {
    if (!picture) return null;
    const image = new Image();
    image.src = picture.source;
    await image.decode();
    const drawn = document.createElement('canvas');
    drawView(drawn, image, picture.view ?? neutralView, mountCell.width);
    applyLevels(drawn, picture.view ?? neutralView);
    return drawn;
  }));
  const pen = canvas.getContext('2d');
  pen.fillStyle = '#111';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  let index = 0;
  for (const [line, row] of rows.entries()) {
    const start = (canvas.width - row.length * (mountCell.width + mountCell.gap) + mountCell.gap) / 2;
    for (let column = 0; column < row.length; column++) {
      const [x, y] = [start + column * (mountCell.width + mountCell.gap), mountCell.gap + line * (mountCell.height + mountCell.gap)];
      const picture = loaded[index++];
      pen.fillStyle = picture ? '#000' : '#222';
      pen.fillRect(x, y, mountCell.width, mountCell.height);
      if (!picture) continue;
      const scale = Math.min(mountCell.width / picture.width, mountCell.height / picture.height);
      const [width, height] = [picture.width * scale, picture.height * scale];
      pen.drawImage(picture, x + (mountCell.width - width) / 2, y + (mountCell.height - height) / 2, width, height);
    }
  }
  return canvas;
}

const zoomLimits = [0.25, 8];

/**
 * Riquadro interattivo: zoom con la rotella attorno al puntatore, spostamento con il mouse o le frecce, ritaglio trascinando.
 * layers sono gli elementi da sovrapporre all'immagine; onChange segnala ogni cambio di zoom o di regolazioni.
 */
export function createViewport({ image, layers = [], label, view = neutralView, onChange = () => {} }) {
  const host = document.createElement('div');
  host.className = 'image-viewport';
  host.tabIndex = 0;
  host.setAttribute('role', 'group');
  host.setAttribute('aria-label', label);
  const frame = document.createElement('div');
  frame.className = 'image-viewport-frame';
  const stage = document.createElement('div');
  stage.className = 'documents-image-stage';
  const selection = document.createElement('div');
  selection.className = 'image-viewport-selection';
  selection.hidden = true;
  stage.append(image, ...layers);
  frame.append(stage);
  host.append(frame, selection);
  let zoom = 1;
  let pan = { x: 0, y: 0 };
  let cropping = false;
  let drag = null;

  function layout() {
    const { naturalWidth, naturalHeight } = sourceSize(image);
    const { clientWidth, clientHeight } = host;
    if (!naturalWidth || !clientWidth || !clientHeight) return;
    const bounds = viewBounds(view, naturalWidth, naturalHeight);
    const scale = Math.min(clientWidth / bounds.width, clientHeight / bounds.height) * zoom;
    const width = bounds.width * scale;
    const height = bounds.height * scale;
    // Lo spostamento serve solo quando l'immagine esce dal riquadro.
    const limit = (value, room) => Math.max(-room, Math.min(room, value));
    pan = { x: limit(pan.x, Math.max(0, (width - clientWidth) / 2)), y: limit(pan.y, Math.max(0, (height - clientHeight) / 2)) };
    Object.assign(frame.style, { width: width + 'px', height: height + 'px',
      left: (clientWidth - width) / 2 + pan.x + 'px', top: (clientHeight - height) / 2 + pan.y + 'px' });
    Object.assign(stage.style, { width: naturalWidth * scale + 'px', height: naturalHeight * scale + 'px',
      left: ((bounds.box.width - naturalWidth) / 2 - bounds.x) * scale + 'px', top: ((bounds.box.height - naturalHeight) / 2 - bounds.y) * scale + 'px',
      transform: `rotate(${view.rotation}deg)` + (view.flipped ? ' scaleX(-1)' : '') });
    image.style.filter = viewFilter(view);
    host.classList.toggle('can-pan', width > clientWidth + 1 || height > clientHeight + 1);
  }

  function setZoom(value, center = { x: 0, y: 0 }) {
    const next = Math.max(zoomLimits[0], Math.min(zoomLimits[1], value));
    const ratio = next / zoom;
    pan = { x: center.x - (center.x - pan.x) * ratio, y: center.y - (center.y - pan.y) * ratio };
    zoom = next;
    layout();
    onChange();
  }

  function setCropping(value) {
    cropping = value;
    host.classList.toggle('is-cropping', value);
    selection.hidden = true;
    drag = null;
  }

  host.addEventListener('wheel', event => {
    event.preventDefault();
    const { left, top, width, height } = host.getBoundingClientRect();
    setZoom(zoom * Math.exp(-Math.max(-300, Math.min(300, event.deltaY)) / 600), { x: event.clientX - left - width / 2, y: event.clientY - top - height / 2 });
  }, { passive: false });
  // Punto del puntatore in frazioni della parte visibile dell'immagine.
  function position(event) {
    const { left, top, width, height } = frame.getBoundingClientRect();
    return { x: round((event.clientX - left) / width), y: round((event.clientY - top) / height) };
  }
  function selected(event) {
    const end = position(event);
    return { x: Math.min(drag.start.x, end.x), y: Math.min(drag.start.y, end.y), width: Math.abs(end.x - drag.start.x), height: Math.abs(end.y - drag.start.y) };
  }
  host.addEventListener('pointerdown', event => {
    if (event.button !== 0 || (!cropping && event.target.closest('.is-placing'))) return;
    host.setPointerCapture(event.pointerId);
    drag = cropping ? { start: position(event) } : { x: event.clientX - pan.x, y: event.clientY - pan.y };
  });
  host.addEventListener('pointermove', event => {
    if (!drag) return;
    if (!drag.start) {
      pan = { x: event.clientX - drag.x, y: event.clientY - drag.y };
      return layout();
    }
    const { x, y, width, height } = selected(event);
    const box = frame.getBoundingClientRect();
    const outer = host.getBoundingClientRect();
    selection.hidden = false;
    Object.assign(selection.style, { left: box.left - outer.left - host.clientLeft + x * box.width + 'px', top: box.top - outer.top - host.clientTop + y * box.height + 'px',
      width: width * box.width + 'px', height: height * box.height + 'px' });
  });
  host.addEventListener('pointerup', event => {
    const chosen = drag?.start && selected(event);
    drag = null;
    if (!chosen) return;
    selection.hidden = true;
    // Un clic senza trascinamento non ritaglia.
    if (chosen.width < 0.02 || chosen.height < 0.02) return;
    setCropping(false);
    api.view = cropView(view, chosen);
  });
  host.addEventListener('pointercancel', () => { drag = null; selection.hidden = true; });
  host.addEventListener('keydown', event => {
    if (event.target !== host) return;
    const steps = { ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40] };
    if (event.key === 'Escape' && cropping) {
      setCropping(false);
      onChange();
    } else if (Object.hasOwn(steps, event.key)) {
      pan = { x: pan.x + steps[event.key][0], y: pan.y + steps[event.key][1] };
      layout();
    } else if (event.key === '+' || event.key === '-') setZoom(zoom * (event.key === '+' ? 1.25 : 0.8));
    else return;
    event.preventDefault();
  });
  image.addEventListener('load', layout);
  new ResizeObserver(layout).observe(host);

  const api = {
    host, stage, setZoom, setCropping,
    get zoom() { return zoom; },
    get cropping() { return cropping; },
    get view() { return view; },
    // Cambiando inquadratura si torna all'immagine intera nel riquadro; luminosità e contrasto non spostano la vista.
    set view(next) {
      if (next.rotation !== view.rotation || next.crop !== view.crop) {
        zoom = 1;
        pan = { x: 0, y: 0 };
      }
      view = next;
      layout();
      onChange();
    },
    fit() {
      pan = { x: 0, y: 0 };
      setZoom(1);
    },
  };
  return api;
}
