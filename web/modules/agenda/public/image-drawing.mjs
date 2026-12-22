// Disegni e misure sopra un'immagine o un montaggio: punti, linee, penna, poligoni e testi in frazioni dell'originale.
import { locale, t, translateMarkup } from './i18n.mjs';

export const defaultColor = '#fff3a0';
export const maxDrawings = 200;
const maxStroke = 500;
const defaultSize = 0.04;
const labels = { point: 'Punto', line: 'Linea', pen: 'Penna', polygon: 'Poligono', text: 'Testo' };
const hints = {
  select: 'Scegli un disegno sull’immagine o dall’elenco. Trascinalo per spostarlo; di una linea trascina i punti, fai clic sul tratto per aggiungerne uno, Maiusc+clic per toglierlo. Da tastiera usa Tab, le frecce, Ins e Canc.',
  point: 'Fai clic sull’immagine, oppure usa le frecce e Invio.',
  line: 'Fai clic sull’inizio e sulla fine della linea. Ripartendo dall’ultimo punto di una linea la prolunghi. Da tastiera usa le frecce e Invio.',
  pen: 'Tieni premuto e traccia sull’immagine. Da tastiera Invio aggiunge un punto; un secondo Invio nello stesso posto termina.',
  polygon: 'Tieni premuto e traccia il contorno: al rilascio si chiude e si riempie. Da tastiera Invio aggiunge un vertice; un secondo Invio nello stesso posto termina.',
  text: 'Scrivi il testo, poi fai clic dove metterlo oppure usa le frecce e Invio.',
  erase: 'Fai clic su un disegno per toglierlo.',
};
const svgNs = 'http://www.w3.org/2000/svg';
const clamp = value => Math.round(Math.max(0, Math.min(1, value)) * 10_000) / 10_000;
const same = (first, second) => first.x === second.x && first.y === second.y;

/** Punti di un disegno, qualunque sia la forma in cui è salvato. */
export const pointsOf = entry => entry.points ?? (entry.kind === 'line'
  ? [{ x: entry.x, y: entry.y }, { x: entry.endX, y: entry.endY }] : [{ x: entry.x, y: entry.y }]);

export function withPoints(entry, points) {
  if (!entry.points && entry.kind !== 'line') return { ...entry, ...points[0] };
  const { x, y, endX, endY, ...rest } = entry;
  return { ...rest, points };
}

/** Sposta tutto il disegno senza farlo uscire dall'immagine. */
export function moveEntry(entry, dx, dy) {
  const points = pointsOf(entry);
  const within = (delta, axis) => {
    const values = points.map(point => point[axis]);
    return Math.max(-Math.min(...values), Math.min(1 - Math.max(...values), delta));
  };
  const [x, y] = [within(dx, 'x'), within(dy, 'y')];
  return withPoints(entry, points.map(point => ({ x: clamp(point.x + x), y: clamp(point.y + y) })));
}

/** Lunghezza di una linea in pixel dell'immagine originale, somma dei suoi tratti. */
export function lineLength(entry, { width, height }) {
  const points = pointsOf(entry);
  return points.slice(1).reduce((sum, { x, y }, index) => sum + Math.hypot((x - points[index].x) * width, (y - points[index].y) * height), 0);
}

const rounded = (value, digits) => new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false }).format(value);
export const formatLength = (pixels, scale) => scale
  ? rounded(pixels / scale.value, scale.decimals) + ' ' + scale.units : t('{0} pixel', rounded(pixels, 0));

/** Tratto con meno punti, conservando il primo e l'ultimo. */
export const thinned = (points, limit = maxStroke) => points.length <= limit ? points
  : Array.from({ length: limit }, (_, index) => points[Math.round(index * (points.length - 1) / (limit - 1))]);

const segmentDistance = (point, from, to) => {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const along = Math.max(0, Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(point.x - from.x - along * dx, point.y - from.y - along * dy);
};
/** Aggiunge un punto sul tratto della linea più vicino alla posizione. */
export function insertPoint(entry, position, { width, height }) {
  const points = pointsOf(entry);
  const real = point => ({ x: point.x * width, y: point.y * height });
  let best = 1;
  let shortest = Infinity;
  for (let index = 1; index < points.length; index++) {
    const distance = segmentDistance(real(position), real(points[index - 1]), real(points[index]));
    if (distance < shortest) [best, shortest] = [index, distance];
  }
  return { entry: withPoints(entry, points.toSpliced(best, 0, position)), index: best };
}

/** Disegna le voci salvate su un canvas già in pixel dell'originale; i testi restano dritti se l'immagine è ruotata o ribaltata. */
export function paintDrawings(pen, entries, { width, height }, { rotation = 0, flipped = false } = {}) {
  const unit = Math.max(1, Math.max(width, height) / 1000);
  Object.assign(pen, { lineCap: 'round', lineJoin: 'round', textAlign: 'left', textBaseline: 'alphabetic' });
  entries.forEach((entry, index) => {
    const points = pointsOf(entry).map(({ x, y }) => [x * width, y * height]);
    const [[x, y]] = points;
    pen.strokeStyle = pen.fillStyle = entry.color ?? defaultColor;
    pen.lineWidth = 2 * unit;
    const write = (text, x, y, size, background) => {
      pen.save();
      pen.translate(x, y);
      if (flipped) pen.scale(-1, 1);
      pen.rotate(-rotation * Math.PI / 180);
      pen.font = size + 'px system-ui, sans-serif';
      if (background) {
        pen.fillStyle = background;
        pen.fillRect(-size * .15, 0, pen.measureText(text).width + size * .3, size * 1.25);
      } else {
        pen.strokeStyle = '#1c2723';
        pen.lineWidth = size * .12;
        pen.strokeText(text, 0, size * .95);
      }
      pen.fillStyle = entry.color ?? defaultColor;
      pen.fillText(text, 0, size * .95);
      pen.restore();
    };
    if (entry.kind === 'text') return write(entry.text, x, y, (entry.size ?? defaultSize) * height, entry.background);
    pen.beginPath();
    if (entry.kind === 'point') {
      pen.arc(x, y, 5 * unit, 0, Math.PI * 2);
      pen.fill();
      return write(String(index + 1), x + (flipped ? -8 : 8) * unit, y - 22 * unit, 16 * unit);
    }
    pen.moveTo(x, y);
    for (const point of points.slice(1)) pen.lineTo(...point);
    if (entry.kind === 'polygon') pen.fill();
    else pen.stroke();
  });
}

function svg(tag, attributes = {}, ...children) {
  const node = document.createElementNS(svgNs, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

/** Pannello dei disegni: strumenti, elemento scelto, scala ed elenco. context è l'immagine aperta, con le sue voci e la sua scala. */
export function mountDrawing({ panel, canEdit, onSave, onReload }) {
  panel.innerHTML = translateMarkup(`
    <h3 id="documents-annotations-title">Annotazioni immagine</h3>
    <label class="documents-check"><input id="documents-annotations-visible" type="checkbox" checked> Mostra disegni</label>
    <div class="documents-viewer-tools" id="documents-annotation-controls" hidden>
      <label>Strumento annotazione <select id="documents-annotation-kind">
        <option value="">Nessuno: sposta l’immagine</option><option value="select">Scegli e modifica</option>
        <option value="point">Punto</option><option value="line">Linea</option><option value="pen">Penna</option>
        <option value="polygon">Poligono</option><option value="text">Testo</option><option value="erase">Gomma</option>
      </select></label>
      <label>Colore <input id="documents-annotation-color" type="color" value="${defaultColor}"></label>
      <span id="documents-annotation-text-label" class="documents-viewer-tools" hidden>
        <label>Testo <input id="documents-annotation-text" maxlength="120"></label>
        <label>Grandezza (% dell’altezza) <input id="documents-annotation-size" type="number" min="1" max="30" step="0.5" value="4"></label>
        <label class="documents-check"><input id="documents-annotation-filled" type="checkbox"> Sfondo</label>
        <label>Colore dello sfondo <input id="documents-annotation-background" type="color" value="#000000"></label>
      </span>
      <button type="button" id="documents-annotation-measure" hidden>Scrivi la misura</button>
      <button type="button" id="documents-annotation-delete" hidden>Elimina disegno</button>
      <button type="button" class="primary" id="documents-annotations-save" disabled>Salva annotazioni</button>
    </div>
    <p id="documents-annotation-hint" class="muted" hidden></p>
    <details id="documents-scale" hidden>
      <summary></summary>
      <form class="documents-controls">
        <label id="documents-scale-known">Lunghezza vera della linea scelta <input name="known" type="number" min="0.001" step="any"></label>
        <label>Pixel per unità <input name="value" type="number" min="0.001" max="100000" step="any" required></label>
        <label>Unità di misura <input name="units" maxlength="10" required></label>
        <label>Decimali <input name="decimals" type="number" min="0" max="5" required></label>
        <button type="submit">Applica scala</button>
        <button type="button" data-clear>Togli scala</button>
      </form>
    </details>
    <p id="documents-annotation-state" class="feedback" role="status" hidden></p>
    <button type="button" id="documents-annotations-reload" hidden>Ricarica immagine</button>
    <ol id="documents-annotation-list"></ol>`);
  const $ = selector => panel.querySelector(selector);
  const [controls, tool, color, textFields, text, size, filled, background, measure, remove, save, hint, state, reload, list, visible] = [
    'annotation-controls', 'annotation-kind', 'annotation-color', 'annotation-text-label', 'annotation-text', 'annotation-size', 'annotation-filled',
    'annotation-background', 'annotation-measure', 'annotation-delete', 'annotations-save', 'annotation-hint', 'annotation-state', 'annotations-reload',
    'annotation-list', 'annotations-visible'].map(name => $('#documents-' + name));
  const scaleBox = $('#documents-scale');
  const scaleForm = scaleBox.querySelector('form');
  const overlay = svg('svg', { preserveAspectRatio: 'none', class: 'documents-image-overlay', role: 'group', 'aria-label': t('Disegni sull’immagine'), tabindex: '-1' });
  let context = null;
  let selected = null;
  let draft = null;
  let drag = null;
  let cursor = { x: .5, y: .5 };
  let drawnFor = '';

  const feedback = (message = '', error = false) => {
    state.textContent = message;
    state.hidden = !message;
    state.classList.toggle('error', error);
  };
  const editable = () => canEdit && Boolean(context?.ready) && context.version !== null;
  const working = () => editable() && !context.busy && !context.conflict;
  const activeTool = () => working() && visible.checked ? tool.value : '';
  const placing = () => !['', 'select', 'erase'].includes(activeTool());
  const scaleInUse = () => context.scale ?? context.defaultScale ?? null;
  const chosen = () => context?.entries[selected];
  // Pixel dello schermo per pixel dell'immagine: punti, maniglie ed etichette restano della stessa grandezza a ogni zoom.
  function ratio() {
    const matrix = overlay.getScreenCTM();
    return matrix ? Math.hypot(matrix.a, matrix.b) || 1 : 1;
  }

  function write(index, entry) {
    context.entries[index] = entry;
    context.dirty = true;
  }

  function upright(x, y) {
    const { rotation, flipped } = context.viewport.view;
    return `translate(${x} ${y})` + (flipped ? ' scale(-1 1)' : '') + (rotation ? ` rotate(${-rotation})` : '');
  }

  const dot = (x, y, attributes) => svg('path', { d: `M${x} ${y}h0`, ...attributes });

  function label(x, y, content, fontSize, fill, back) {
    const words = svg('text', { x: 0, y: fontSize * .95, 'font-size': fontSize, fill });
    words.textContent = content;
    const box = svg('rect', { x: -fontSize * .15, y: 0, width: 0, height: fontSize * 1.25, fill: back ?? 'transparent' });
    if (!back) words.classList.add('has-outline');
    const group = svg('g', { transform: upright(x, y) }, box, words);
    return { group, fit: () => box.setAttribute('width', words.getComputedTextLength() + fontSize * .3) };
  }

  function draw() {
    overlay.replaceChildren();
    if (!context?.ready) return;
    const { width, height } = context.size;
    overlay.setAttribute('viewBox', `0 0 ${width} ${height}`);
    const mode = activeTool();
    overlay.classList.toggle('is-placing', placing());
    overlay.classList.toggle('is-choosing', ['select', 'erase'].includes(mode));
    overlay.tabIndex = placing() ? 0 : -1;
    const { rotation, flipped } = context.viewport.view;
    drawnFor = [rotation, flipped, context.viewport.zoom].join();
    if (!visible.checked) return;
    const unit = 1 / ratio();
    const at = ({ x, y }) => [x * width, y * height];
    const path = points => points.map(point => at(point).join()).join(' ');
    const fits = [];
    const append = (parent, made) => { parent.append(made.group); fits.push(made.fit); };
    const paint = (entry, index) => {
      const { kind, color: tint = defaultColor } = entry;
      const points = pointsOf(entry);
      const [x, y] = at(points[0]);
      const active = index === selected;
      const group = svg('g', { 'data-entry': index, class: active ? 'is-selected' : '' });
      if (kind === 'line' || kind === 'pen') {
        group.append(svg('polyline', { points: path(points), stroke: tint, class: 'drawing-line' }), svg('polyline', { points: path(points), class: 'drawing-hit' }));
      } else if (kind === 'polygon') group.append(svg('polygon', { points: path(points), fill: tint, stroke: tint, class: 'drawing-area' }));
      else if (kind === 'point') {
        group.append(dot(x, y, { class: 'drawing-dot-edge' }), dot(x, y, { class: 'drawing-dot', stroke: tint }));
        append(group, label(x + (flipped ? -1 : 1) * 9 * unit, y - 24 * unit, String(index + 1), 17 * unit, tint));
      } else append(group, label(x, y, entry.text, (entry.size ?? defaultSize) * height, tint, entry.background));
      if (kind === 'line') {
        const length = formatLength(lineLength(entry, context.size), scaleInUse());
        const title = svg('title');
        title.textContent = length;
        group.append(title);
        if (active || index === undefined) {
          const [endX, endY] = at(points.at(-1));
          append(group, label(endX + 10 * unit, endY + 10 * unit, length, 15 * unit, '#ffffff', '#1c2723'));
        }
      }
      overlay.append(group);
      if (!active || mode !== 'select' || kind !== 'line') return;
      for (const [position, point] of points.entries()) {
        const [left, top] = at(point);
        const handle = dot(left, top, { class: 'drawing-handle', 'data-point': position, tabindex: 0, role: 'button', 'aria-label': t('Punto {0} della linea', position + 1) });
        overlay.append(handle);
      }
    };
    // Le voci scartate dall'eliminazione non lasciano buchi: l'indice è sempre quello dell'elenco.
    context.entries.forEach((entry, index) => { if (index !== draft?.extending) paint(entry, index); });
    if (draft) paint({ ...draft, color: context.entries[draft.extending]?.color ?? color.value });
    if (placing()) {
      const [x, y] = at(cursor);
      overlay.append(svg('circle', { cx: x, cy: y, r: 11 * unit, class: 'documents-annotation-cursor' }));
    }
    for (const fit of fits) fit();
  }

  const describe = entry => entry.text ?? t(labels[entry.kind]) + (entry.kind === 'line' ? ' · ' + formatLength(lineLength(entry, context.size), scaleInUse()) : '');

  function drawList() {
    list.replaceChildren(...context.entries.map((entry, index) => {
      const item = document.createElement('li');
      if (!context.ready) return item;
      if (!editable()) {
        item.textContent = describe(entry);
        return item;
      }
      const pick = document.createElement('button');
      const drop = document.createElement('button');
      pick.type = drop.type = 'button';
      pick.textContent = describe(entry);
      pick.setAttribute('aria-pressed', String(index === selected));
      drop.textContent = t('Rimuovi');
      drop.setAttribute('aria-label', t('Rimuovi annotazione {0}', index + 1));
      pick.disabled = drop.disabled = !working();
      pick.addEventListener('click', () => {
        tool.value = 'select';
        visible.checked = true;
        choose(index === selected ? null : index);
        list.children[index]?.querySelector('button').focus();
      });
      drop.addEventListener('click', () => { erase(index); save.focus(); });
      item.append(pick, ' ', drop);
      return item;
    }));
  }

  function render() {
    if (!context) return;
    if (selected !== null && !context.entries[selected]) selected = null;
    const able = working();
    const entry = chosen();
    const mode = activeTool();
    controls.hidden = !editable();
    for (const field of controls.querySelectorAll('input, select, button')) field.disabled = !able;
    save.disabled = !able || !context.dirty;
    hint.hidden = !mode;
    hint.textContent = mode ? t(hints[mode]) : '';
    textFields.hidden = mode !== 'text' && entry?.kind !== 'text';
    background.disabled = !able || !filled.checked;
    remove.hidden = !entry;
    measure.hidden = entry?.kind !== 'line';
    reload.hidden = !context.conflict && context.version !== null || context.busy;
    scaleBox.hidden = !editable();
    if (editable()) drawScale(entry);
    drawList();
    draw();
  }

  function drawScale(entry) {
    const scale = scaleInUse();
    scaleBox.querySelector('summary').textContent = !scale ? t('Scala delle misure: non impostata')
      : t(context.scale ? 'Scala delle misure: {0} pixel per {1}' : 'Scala delle misure: {0} pixel per {1} (predefinita dello studio)',
        new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(scale.value), scale.units);
    $('#documents-scale-known').hidden = entry?.kind !== 'line';
    for (const field of scaleForm.elements) field.disabled = !working();
    scaleForm.querySelector('[data-clear]').disabled = !working() || !context.scale;
  }

  function fillScale() {
    const { value, units, decimals } = (context && scaleInUse()) ?? { value: '', units: 'mm', decimals: 1 };
    for (const [name, content] of Object.entries({ known: '', value, units, decimals })) scaleForm.elements[name].value = content;
  }

  function choose(index) {
    selected = index;
    draft = null;
    const entry = chosen();
    if (entry) {
      color.value = entry.color ?? defaultColor;
      if (entry.kind === 'text') {
        text.value = entry.text;
        size.value = Math.round((entry.size ?? defaultSize) * 1000) / 10;
        filled.checked = Boolean(entry.background);
        if (entry.background) background.value = entry.background;
      }
    }
    scaleForm.elements.known.value = '';
    feedback();
    render();
  }

  function erase(index) {
    context.entries.splice(index, 1);
    context.dirty = true;
    choose(null);
  }

  const textStyle = () => ({ size: Math.max(1, Math.min(30, size.valueAsNumber || defaultSize * 100)) / 100, ...(filled.checked && { background: background.value }) });

  function add(entry) {
    if (context.entries.length >= maxDrawings) {
      feedback(t('Sono consentite al massimo 200 annotazioni per immagine.'), true);
      return false;
    }
    context.entries.push({ ...entry, color: color.value });
    context.dirty = true;
    return true;
  }

  // Colore, testo e sfondo valgono per i prossimi disegni e, se ce n'è uno scelto, subito anche per quello.
  function restyle() {
    const entry = chosen();
    if (!entry || !working()) return render();
    if (entry.kind !== 'text') write(selected, { ...entry, color: color.value });
    else {
      const { background: previous, ...rest } = entry;
      const words = text.value.trim();
      feedback(words ? '' : t('Scrivi il testo dell’annotazione.'), !words);
      write(selected, { ...rest, color: color.value, text: words || entry.text, ...textStyle() });
    }
    render();
  }

  function position(event) {
    const matrix = overlay.getScreenCTM();
    if (!matrix) return null;
    const { x, y } = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return { x: clamp(x / context.size.width), y: clamp(y / context.size.height) };
  }
  const near = (first, second, pixels) => Math.hypot((first.x - second.x) * context.size.width, (first.y - second.y) * context.size.height) * ratio() <= pixels;

  function finishLine() {
    const { points, extending } = draft;
    if (same(points.at(-1), points.at(-2))) return feedback(t('Scegli un secondo punto diverso dal primo.'), true);
    draft = null;
    if (extending !== undefined) write(extending, withPoints(context.entries[extending], points));
    if (extending !== undefined || add({ kind: 'line', points })) feedback();
    render();
  }

  function finishStroke() {
    const { kind, points } = draft;
    draft = null;
    const distinct = points.filter((point, index) => !index || !same(point, points[index - 1]));
    if (distinct.length >= (kind === 'polygon' ? 3 : 2)) {
      if (add({ kind, points: thinned(distinct) })) feedback();
    } else feedback(t('Tratto troppo corto: tieni premuto e traccia sull’immagine.'), true);
    render();
  }

  function place(point, { keyboard = false } = {}) {
    const kind = activeTool();
    if (kind === 'point' || kind === 'text') {
      const words = text.value.trim();
      if (kind === 'text' && !words) {
        text.focus();
        return feedback(t('Scrivi il testo dell’annotazione.'), true);
      }
      if (add({ kind, ...point, ...(kind === 'text' && { text: words, ...textStyle() }) })) feedback();
      return render();
    }
    if (kind === 'line') {
      if (draft) {
        draft.points[draft.points.length - 1] = point;
        return finishLine();
      }
      const extending = context.entries.findIndex(entry => entry.kind === 'line' && pointsOf(entry).length < maxStroke && near(pointsOf(entry).at(-1), point, 8));
      draft = extending < 0 ? { kind, points: [point, point] } : { kind, points: [...pointsOf(context.entries[extending]), point], extending };
      feedback(t('Seleziona il secondo punto della linea.'));
    } else if (!keyboard) draft = { kind, points: [point] };
    else if (!draft) draft = { kind, points: [point, point] };
    else if (same(draft.points.at(-2), point)) return finishStroke();
    else draft.points.push(point);
    selected = null;
    render();
  }

  overlay.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !activeTool() || drag) return;
    const mode = activeTool();
    const point = position(event);
    if (!point) return;
    if (placing()) {
      event.preventDefault();
      cursor = point;
      overlay.focus({ preventScroll: true });
      overlay.setPointerCapture(event.pointerId);
      // Il secondo clic chiude una linea già iniziata; negli altri casi si può anche trascinare.
      const started = mode === 'line' && Boolean(draft);
      place(point);
      if (mode === 'text' && !text.value.trim()) return text.focus();
      drag = !started && draft ? { type: 'draw', start: point } : null;
      return;
    }
    const target = event.target.closest('[data-point], [data-entry]');
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    if (mode === 'erase') {
      if (target.dataset.entry !== undefined) erase(Number(target.dataset.entry));
      return;
    }
    overlay.setPointerCapture(event.pointerId);
    if (target.dataset.point !== undefined) {
      const index = Number(target.dataset.point);
      if (event.shiftKey) return dropPoint(index);
      drag = { type: 'point', index };
      return;
    }
    const index = Number(target.dataset.entry);
    const already = index === selected;
    if (!already) choose(index);
    drag = { type: 'move', start: point, from: chosen(), already, moved: false };
  });

  overlay.addEventListener('pointermove', event => {
    if (!context?.ready || !activeTool()) return;
    const point = (drag || draft) && position(event);
    if (!point) return;
    if (draft?.kind === 'line') draft.points[draft.points.length - 1] = point;
    else if (drag?.type === 'draw' && draft) {
      if (near(draft.points.at(-1), point, 2)) return;
      draft.points.push(point);
    } else if (drag?.type === 'point') {
      const points = [...pointsOf(chosen())];
      if (same(points[drag.index], point)) return;
      points[drag.index] = point;
      write(selected, withPoints(chosen(), points));
    } else if (drag?.type === 'move') {
      if (!drag.moved && near(drag.start, point, 3)) return;
      drag.moved = true;
      write(selected, moveEntry(drag.from, point.x - drag.start.x, point.y - drag.start.y));
    } else return;
    draw();
  });

  function release(event) {
    const ended = drag;
    drag = null;
    if (!ended || !context?.ready) return;
    const point = position(event);
    if (ended.type === 'draw' && draft) {
      if (draft.kind !== 'line') return finishStroke();
      if (!near(ended.start, point, 8)) finishLine();
      return;
    }
    // Un clic senza spostamento sul tratto di una linea già scelta aggiunge un punto.
    if (ended.type === 'move' && ended.already && !ended.moved && chosen()?.kind === 'line' && pointsOf(chosen()).length < maxStroke) {
      write(selected, insertPoint(chosen(), point, context.size).entry);
    }
    render();
  }
  overlay.addEventListener('pointerup', release);
  overlay.addEventListener('pointercancel', () => {
    drag = null;
    draft = null;
    render();
  });
  overlay.addEventListener('dblclick', () => { if (activeTool() === 'select' && chosen()?.kind === 'text') text.select(); });

  function dropPoint(index) {
    const points = pointsOf(chosen()).toSpliced(index, 1);
    if (points.length < 2) return erase(selected);
    write(selected, withPoints(chosen(), points));
    render();
  }

  const steps = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  // Le frecce seguono quello che si vede, anche se l'immagine è ruotata o ribaltata.
  function step(key, amount) {
    const { rotation, flipped } = context.viewport.view;
    const angle = -rotation * Math.PI / 180;
    const [right, down] = steps[key];
    const { width, height } = context.size;
    const pixels = amount * Math.max(width, height);
    const along = right * Math.cos(angle) - down * Math.sin(angle);
    return [(flipped ? -along : along) * pixels / width, (right * Math.sin(angle) + down * Math.cos(angle)) * pixels / height];
  }

  overlay.addEventListener('keydown', event => {
    const mode = activeTool();
    if (!mode) return;
    const { key } = event;
    const handle = event.target.closest('[data-point]');
    if (key === 'Escape' && (draft || selected !== null)) {
      event.preventDefault();
      return choose(null);
    }
    if (placing()) {
      if (key === 'Enter' || key === ' ') place(cursor, { keyboard: true });
      else if (Object.hasOwn(steps, key)) {
        const [dx, dy] = step(key, event.shiftKey ? .002 : .02);
        cursor = { x: clamp(cursor.x + dx), y: clamp(cursor.y + dy) };
        if (draft?.kind === 'line') draft.points[draft.points.length - 1] = cursor;
        draw();
      } else return;
      return event.preventDefault();
    }
    if (!handle) return;
    const index = Number(handle.dataset.point);
    const points = [...pointsOf(chosen())];
    let next = index;
    if (Object.hasOwn(steps, key)) {
      const [dx, dy] = step(key, event.shiftKey ? .002 : .01);
      points[index] = { x: clamp(points[index].x + dx), y: clamp(points[index].y + dy) };
    } else if (key === 'Insert' && points.length < maxStroke) {
      const other = points[index + 1] ?? points[index - 1];
      next = points[index + 1] ? index + 1 : index;
      points.splice(next, 0, { x: clamp((points[index].x + other.x) / 2), y: clamp((points[index].y + other.y) / 2) });
    } else if (key === 'Delete') {
      event.preventDefault();
      dropPoint(index);
      return overlay.querySelector(`[data-point="${Math.max(0, index - 1)}"]`)?.focus();
    } else return;
    event.preventDefault();
    write(selected, withPoints(chosen(), points));
    render();
    overlay.querySelector(`[data-point="${next}"]`)?.focus();
  });
  // Dall'elenco le frecce spostano tutto il disegno scelto e Canc lo toglie.
  list.addEventListener('keydown', event => {
    if (selected === null || !working() || event.target.getAttribute('aria-pressed') !== 'true') return;
    const index = selected;
    if (event.key === 'Delete') erase(index);
    else if (Object.hasOwn(steps, event.key)) {
      write(index, moveEntry(chosen(), ...step(event.key, event.shiftKey ? .002 : .01)));
      render();
    } else return;
    event.preventDefault();
    (list.children[Math.min(index, list.children.length - 1)]?.querySelector('button') ?? save).focus();
  });

  tool.addEventListener('change', () => {
    if (tool.value) visible.checked = true;
    choose(null);
  });
  visible.addEventListener('change', () => {
    if (!visible.checked) tool.value = '';
    choose(null);
  });
  for (const field of [color, text, size, filled, background]) field.addEventListener('input', restyle);
  remove.addEventListener('click', () => { erase(selected); save.focus(); });
  measure.addEventListener('click', () => {
    const entry = chosen();
    if (!scaleInUse()) {
      scaleBox.open = true;
      feedback(t('Imposta prima la scala delle misure.'), true);
      return;
    }
    const points = pointsOf(entry);
    const middle = Math.ceil(points.length / 2);
    const added = { kind: 'text', x: clamp((points[middle - 1].x + points[middle].x) / 2), y: clamp((points[middle - 1].y + points[middle].y) / 2),
      text: formatLength(lineLength(entry, context.size), scaleInUse()), ...textStyle() };
    if (!add(added)) return;
    choose(context.entries.length - 1);
    text.focus();
  });

  const calculate = () => {
    const known = scaleForm.elements.known.valueAsNumber;
    if (known > 0 && chosen()?.kind === 'line') scaleForm.elements.value.value = Number((lineLength(chosen(), context.size) / known).toFixed(4));
  };
  scaleForm.elements.known.addEventListener('input', calculate);
  scaleForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!working()) return;
    const { value, units, decimals } = scaleForm.elements;
    if (!units.value.trim()) return units.focus();
    context.scale = { value: value.valueAsNumber, units: units.value.trim(), decimals: decimals.valueAsNumber };
    context.dirty = true;
    feedback(t('Scala applicata. Salva le annotazioni per conservarla.'));
    render();
  });
  scaleForm.querySelector('[data-clear]').addEventListener('click', () => {
    context.scale = null;
    context.dirty = true;
    fillScale();
    render();
  });
  save.addEventListener('click', onSave);
  reload.addEventListener('click', onReload);

  function reset() {
    selected = null;
    draft = null;
    drag = null;
  }
  return {
    get shown() { return visible.checked ? context?.entries ?? [] : []; },
    overlay, render, feedback,
    open(next) {
      context = next;
      reset();
      cursor = { x: .5, y: .5 };
      tool.value = '';
      if (context.color) color.value = context.color;
      text.value = '';
      scaleBox.open = false;
      panel.hidden = false;
      feedback();
      render();
    },
    close() {
      context = null;
      reset();
      panel.hidden = true;
      overlay.replaceChildren();
    },
    // Dopo una lettura dal server gli elementi scelti non sono più quelli.
    reset() {
      reset();
      fillScale();
    },
    // Testi ed etichette restano dritti e leggibili quando cambia l'inquadratura.
    refresh() {
      if (!context?.ready) return;
      const { view, zoom } = context.viewport;
      if ([view.rotation, view.flipped, zoom].join() !== drawnFor) draw();
    },
  };
}
