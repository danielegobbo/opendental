// Disegno dell'odontogramma: una sola descrizione (forme e testi) resa come SVG interattivo o su un canvas per l'immagine.
// La descrizione è senza DOM. Coordinate fisse 1000 × 300, le stesse dei segni a mano libera.
export const chartSize = { width: 1000, height: 300 };
const svgNs = 'http://www.w3.org/2000/svg';
const cell = 61;
const millimetre = 4;
// Colore per stato della prestazione, come nel desktop ogni stato ha il suo.
export const workColors = { planned: '#c4362c', done: '#257de0', existing: '#0f7f73', 'existing-other': '#7d4fc0',
  referred: '#8a6d3b', condition: '#e08a1e' };
const statusColors = { unrecorded: ['#f1f5f2', '#83978c'], present: ['#ccebd9', '#267758'], observed: ['#f8ddb9', '#98591f'], missing: ['#ffffff', '#8e665c'] };

export const primaryOf = tooth => String(Number(tooth[0]) + 4) + tooth[1];
export const permanentOf = tooth => tooth[0] > '4' ? String(Number(tooth[0]) - 4) + tooth[1] : tooth;
const teethOf = (quadrants, count) => quadrants.flatMap(quadrant => Array.from({ length: count }, (_, index) => String(quadrant) + (index + 1)));
export const permanentTeeth = teethOf([1, 2, 3, 4], 8);
export const primaryTeeth = teethOf([5, 6, 7, 8], 5);

/** Denti da mostrare in ogni posizione; `unerupted` è un permanente non ancora erotto, senza corona. */
export function visibleTeeth(view, layout = new Map()) {
  const shown = view === 'primary' ? primaryTeeth.map(tooth => ({ tooth })) : permanentTeeth.map(tooth => {
    if (view !== 'mixed' || !layout.get(tooth)?.primary) return { tooth };
    return Number(tooth[1]) <= 5 ? { tooth: primaryOf(tooth) } : { tooth, unerupted: true };
  });
  return shown.filter(({ tooth }) => !layout.get(tooth)?.hidden);
}

function placement(tooth) {
  const quadrant = Number(permanentOf(tooth)[0]);
  const left = quadrant === 1 || quadrant === 4;
  const upper = quadrant <= 2;
  return { x: 500 + (left ? -1 : 1) * (5 + (Number(tooth[1]) - 0.5) * cell), upper,
    mesial: left ? 1 : -1, out: upper ? -1 : 1, edge: upper ? 92 : 226, square: upper ? 116 : 202, label: upper ? 153 : 175 };
}

function silhouette(tooth, upper) {
  const position = Number(tooth[1]);
  const primary = tooth[0] > '4';
  const molar = primary ? position >= 4 : position >= 6;
  const half = (molar ? 21 : position >= 4 ? 15 : position === 3 ? 14 : 13) * (primary ? 0.85 : 1);
  const tall = primary ? 54 : 66;
  // Radici verso l'alto nell'arcata superiore, verso il basso in quella inferiore.
  const at = (x, y) => (Math.round(x * 10) / 10) + ' ' + (upper ? -y : y);
  const crown = `M${at(-half * 0.85, 24)} C${at(-half, 12)} ${at(-half, 2)} ${at(-half * 0.7, 0)} `
    + (molar ? `L${at(-half * 0.35, 3)} L${at(0, 0)} L${at(half * 0.35, 3)} ` : '')
    + `L${at(half * 0.7, 0)} C${at(half, 2)} ${at(half, 12)} ${at(half * 0.85, 24)} Z`;
  const root = molar
    ? `M${at(-half * 0.8, 24)} C${at(-half, 45)} ${at(-half * 0.75, tall)} ${at(-half * 0.55, tall)} C${at(-half * 0.3, tall - 6)} ${at(-4, 40)} ${at(0, 36)} C${at(4, 40)} ${at(half * 0.3, tall - 6)} ${at(half * 0.55, tall)} C${at(half * 0.75, tall)} ${at(half, 45)} ${at(half * 0.8, 24)} Z`
    : `M${at(-half * 0.75, 24)} C${at(-half * 0.65, 48)} ${at(-4, tall)} ${at(0, tall)} C${at(4, tall)} ${at(half * 0.65, 48)} ${at(half * 0.75, 24)} Z`;
  return { crown, root };
}

const faceShapes = { top: 'M-18 -18 L18 -18 L8 -8 L-8 -8 Z', bottom: 'M-18 18 L18 18 L8 8 L-8 8 Z',
  left: 'M-18 -18 L-8 -8 L-8 8 L-18 18 Z', right: 'M18 -18 L8 -8 L8 8 L18 18 Z', center: 'M-8 -8 L8 -8 L8 8 L-8 8 Z' };

function toothShapes({ tooth, unerupted }, { status, work = {}, movement = {}, planned, problem }) {
  const place = placement(tooth);
  const { x, upper, mesial, out } = place;
  const label = { text: tooth, x, y: place.label, size: 13, color: unerupted ? '#83978c' : '#213832' };
  if (unerupted) return [{ d: 'M-6 0 A6 6 0 1 0 6 0 A6 6 0 1 0 -6 0', x, y: place.square, stroke: '#83978c', width: 1.2, dash: [3, 2] }, label];
  const { shiftM = 0, shiftO = 0, shiftB = 0, rotate = 0, tipM = 0, tipB = 0 } = movement;
  const [fill, stroke] = statusColors[status] ?? statusColors.unrecorded;
  const missing = status === 'missing';
  const dash = missing ? [3, 2] : undefined;
  const dx = mesial * shiftM * millimetre;
  const shapes = [];
  if (!missing) {
    const { crown, root } = silhouette(tooth, upper);
    // Vista laterale: l'inclinazione mesiale ruota attorno al centro della radice, la corona va verso la linea mediana.
    const side = { x: x + dx, y: place.edge - out * shiftO * millimetre, angle: (upper ? -1 : 1) * mesial * tipM, pivot: out * 45 };
    const whole = workColors[work.whole];
    shapes.push({ d: root, ...side, fill: '#fbf6ea', stroke: '#a2987f', width: 1 }, { d: crown, ...side, fill: whole ?? fill, stroke: whole ?? stroke, width: 1 });
  }
  // Vista occlusale: spostamento e inclinazione vestibolare verso l'esterno, rotazione in senso orario.
  const above = { x: x + dx, y: place.square + out * (shiftB * millimetre + Math.sin(tipB * Math.PI / 180) * 12), angle: rotate };
  const sides = { O: 'center', B: upper ? 'top' : 'bottom', L: upper ? 'bottom' : 'top', M: mesial > 0 ? 'right' : 'left', D: mesial > 0 ? 'left' : 'right' };
  for (const [face, side] of Object.entries(sides)) {
    const color = workColors[work.faces?.[face]];
    shapes.push({ d: faceShapes[side], ...above, fill: color ?? fill, stroke: color ? '#ffffff' : stroke, width: 1, dash: color ? undefined : dash });
  }
  if (missing) shapes.push({ d: 'M-16 -16 L16 16 M16 -16 L-16 16', ...above, stroke: '#8e665c', width: 1.6 });
  if (missing && work.whole) shapes.push({ d: 'M-5 0 A5 5 0 1 0 5 0 A5 5 0 1 0 -5 0 Z', ...above, fill: workColors[work.whole], stroke: '#ffffff', width: 1.2 });
  if (planned) shapes.push({ d: 'M-21 -21 L21 -21 L21 21 L-21 21 Z', ...above, stroke: workColors.planned, width: 1.5 });
  if (problem) shapes.push({ d: 'M-4.5 0 A4.5 4.5 0 1 0 4.5 0 A4.5 4.5 0 1 0 -4.5 0 Z', x: x + 19, y: place.square - 19, fill: '#e08a1e', stroke: '#ffffff', width: 1.2 });
  return [...shapes, label];
}

/** Descrizione completa: denti nell'ordine dell'arcata, poi i segni a mano libera. */
export function odontogramScene({ view = 'permanent', teeth = [], odontogram = [], layout = [], marks = [], sides = ['', ''] }) {
  const layouts = new Map(layout.map(item => [item.tooth, item]));
  const statuses = new Map(teeth.map(item => [item.tooth, item.status]));
  const overlay = new Map(odontogram.map(item => [item.tooth, item]));
  const column = ({ tooth }) => placement(tooth).x + (placement(tooth).upper ? 0 : chartSize.width);
  return {
    captions: [{ text: sides[0], x: 250, y: 16, size: 12, color: '#526760' }, { text: sides[1], x: 750, y: 16, size: 12, color: '#526760' }],
    teeth: visibleTeeth(view, layouts).sort((a, b) => column(a) - column(b)).map(item => {
      const marksOf = overlay.get(item.tooth) ?? {};
      return { ...item, x: placement(item.tooth).x, upper: placement(item.tooth).upper,
        shapes: toothShapes(item, { status: statuses.get(item.tooth), work: marksOf, movement: layouts.get(item.tooth),
          planned: Boolean(marksOf.planned), problem: Boolean(marksOf.problems) }) };
    }),
    marks: marks.map(mark => mark.kind === 'text'
      ? { id: mark.id, text: mark.text, x: mark.x, y: mark.y, size: 14, color: mark.color, anchor: 'start' }
      : { id: mark.id, d: 'M' + mark.points.map(point => point.join(' ')).join(' L'), x: 0, y: 0, stroke: mark.color, width: 2.5, round: true }),
  };
}

function node(tag, attributes = {}) {
  const element = document.createElementNS(svgNs, tag);
  for (const [name, value] of Object.entries(attributes)) if (value !== undefined) element.setAttribute(name, value);
  return element;
}

function shapeNode(shape) {
  if (shape.text !== undefined) {
    const text = node('text', { x: shape.x, y: shape.y, 'font-size': shape.size, fill: shape.color, 'text-anchor': shape.anchor ?? 'middle' });
    text.textContent = shape.text;
    return text;
  }
  return node('path', { d: shape.d, transform: `translate(${shape.x} ${shape.y}) rotate(${shape.angle ?? 0} 0 ${shape.pivot ?? 0})`,
    fill: shape.fill ?? 'none', stroke: shape.stroke, 'stroke-width': shape.width, 'stroke-dasharray': shape.dash?.join(' '),
    'stroke-linejoin': 'round', 'stroke-linecap': shape.round ? 'round' : undefined });
}

/** SVG della scena. `describe` rende ogni dente un pulsante con etichetta, selezione e suggerimento. */
export function renderSvg(svg, scene, describe) {
  svg.setAttribute('viewBox', `0 0 ${chartSize.width} ${chartSize.height}`);
  const focused = svg.contains(document.activeElement) ? document.activeElement.dataset?.tooth : null;
  svg.replaceChildren(...scene.captions.map(shapeNode), ...scene.teeth.map(item => {
    const group = node('g', { class: 'clinical-tooth' });
    group.append(node('rect', { class: 'clinical-tooth-area', x: item.x - 29, y: item.upper ? 22 : 161, width: 58, height: 135, rx: 6 }), ...item.shapes.map(shapeNode));
    if (describe) {
      const { label, selected } = describe(item);
      group.dataset.tooth = item.tooth;
      for (const [name, value] of [['role', 'button'], ['tabindex', '0'], ['aria-pressed', String(selected)], ['aria-label', label]]) group.setAttribute(name, value);
      const title = node('title');
      title.textContent = label;
      group.prepend(title);
    }
    return group;
  }), ...scene.marks.map(mark => {
    const element = shapeNode(mark);
    element.dataset.mark = mark.id;
    element.setAttribute('class', 'clinical-mark');
    return element;
  }));
  if (focused) svg.querySelector(`[data-tooth="${focused}"]`)?.focus();
}

/** Immagine della scena su sfondo bianco, con un titolo in alto. */
export function drawCanvas(canvas, scene, { title = '', scale = 2 } = {}) {
  const top = 34;
  canvas.width = chartSize.width * scale;
  canvas.height = (chartSize.height + top) * scale;
  const pen = canvas.getContext('2d');
  pen.setTransform(scale, 0, 0, scale, 0, 0);
  pen.fillStyle = '#ffffff';
  pen.fillRect(0, 0, chartSize.width, chartSize.height + top);
  const write = ({ text, x, y, size, color, anchor }) => {
    pen.font = `${size}px sans-serif`;
    pen.textAlign = anchor === 'start' ? 'left' : 'center';
    pen.fillStyle = color;
    pen.fillText(text, x, y);
  };
  write({ text: title, x: 12, y: 23, size: 16, color: '#213832', anchor: 'start' });
  for (const shape of [...scene.captions, ...scene.teeth.flatMap(item => item.shapes), ...scene.marks]) {
    pen.setTransform(scale, 0, 0, scale, 0, top * scale);
    if (shape.text !== undefined) {
      write(shape);
      continue;
    }
    const pivot = shape.pivot ?? 0;
    pen.translate(shape.x, shape.y + pivot);
    pen.rotate((shape.angle ?? 0) * Math.PI / 180);
    pen.translate(0, -pivot);
    const path = new Path2D(shape.d);
    pen.lineWidth = shape.width;
    pen.lineJoin = 'round';
    pen.lineCap = shape.round ? 'round' : 'butt';
    pen.setLineDash(shape.dash ?? []);
    if (shape.fill) {
      pen.fillStyle = shape.fill;
      pen.fill(path);
    }
    pen.strokeStyle = shape.stroke;
    pen.stroke(path);
  }
  return canvas;
}
