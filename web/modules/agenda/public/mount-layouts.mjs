// Schemi dei montaggi radiografici: misure in pixel del montaggio, caselle per le immagini e caselle di testo.
// L'ordine delle caselle immagine nell'elenco è il loro numero, cioè la sequenza con cui si riempiono.
export const mountCell = { width: 480, height: 360, gap: 12 };
export const darkColors = { background: '#111111', color: '#ffffff', textBackground: null };
const lightColors = { background: '#ffffff', color: '#000000', textBackground: null };

export const isText = item => item.text !== undefined;
export const imageItems = design => design.items.filter(item => !isText(item));

/** Schema a righe di caselle uguali, centrate; ogni voce è [etichetta, ...denti FDI]. */
export function designFromRows(rows) {
  const { width, height, gap } = mountCell;
  const design = { width: Math.max(...rows.map(row => row.length)) * (width + gap) + gap, height: rows.length * (height + gap) + gap, ...darkColors, items: [] };
  for (const [line, row] of rows.entries()) {
    const start = (design.width - row.length * (width + gap) + gap) / 2;
    for (const [column, [label, ...teeth]] of row.entries()) {
      design.items.push({ x: start + column * (width + gap), y: gap + line * (height + gap), width, height, label, teeth, rotate: 0 });
    }
  }
  return design;
}

export const builtinLayouts = {
  'fmx-18': {
    name: 'Status radiografico completo (18)',
    design: designFromRows([
      [['18-17', '18', '17'], ['16-15', '16', '15'], ['14-13', '14', '13'], ['12-22', '12', '11', '21', '22'], ['23-24', '23', '24'], ['25-26', '25', '26'], ['27-28', '27', '28']],
      [['Bitewing destro molari', '17', '16', '46', '47'], ['Bitewing destro premolari', '15', '14', '44', '45'],
        ['Bitewing sinistro premolari', '24', '25', '34', '35'], ['Bitewing sinistro molari', '26', '27', '36', '37']],
      [['48-47', '48', '47'], ['46-45', '46', '45'], ['44-43', '44', '43'], ['42-32', '42', '41', '31', '32'], ['33-34', '33', '34'], ['35-36', '35', '36'], ['37-38', '37', '38']],
    ]),
  },
  'bitewing-4': {
    name: 'Bitewing (4)',
    design: designFromRows([[['Destro molari', '17', '16', '46', '47'], ['Destro premolari', '15', '14', '44', '45'],
      ['Sinistro premolari', '24', '25', '34', '35'], ['Sinistro molari', '26', '27', '36', '37']]]),
  },
  'periapical-4': {
    name: 'Endorali di controllo (4)',
    design: designFromRows([[['Superiore destro'], ['Superiore sinistro']], [['Inferiore destro'], ['Inferiore sinistro']]]),
  },
  'grid-6': { name: 'Griglia libera (6)', design: designFromRows([[['1'], ['2'], ['3']], [['4'], ['5'], ['6']]]) },
};

export const generatorKinds = {
  'fmx-horizontal': 'Status completo, bitewing orizzontali',
  'fmx-vertical': 'Status completo, bitewing verticali',
  'bitewing-horizontal': '4 bitewing orizzontali',
  'bitewing-vertical': '4 bitewing verticali',
  compare: 'Confronto di due immagini',
  blank: 'Vuoto',
  grid: 'Griglia di foto',
};
const caption = 'Paziente: {paziente}\nNato il: {nascita}\nData: {data}\nOperatore: {operatore}';

/** Genera le caselle di uno schema dalla misura di una casella orizzontale; per la griglia servono anche colonne e righe. */
export function generateDesign(kind, { width: w, height: h, columns = 0, rows = 0 }) {
  if (!Object.hasOwn(generatorKinds, kind)) throw new TypeError('Scegli un tipo di schema da generare.');
  if (![w, h].every(value => Number.isInteger(value) && value >= 20)) throw new TypeError('Le misure delle caselle vanno indicate in pixel interi, da 20 in su.');
  const items = [];
  const cell = (x, y, width, height, rotate = 0, ...teeth) => items.push({ x, y, width, height, label: '', teeth: teeth.map(String), rotate });
  const design = (width, height, colors = darkColors) => ({ width, height, ...colors, items });
  if (kind.startsWith('fmx')) {
    const vertical = kind === 'fmx-vertical';
    const middle = vertical ? w : h;
    const right = 2 * w + 3 * h;
    const lower = h + middle;
    // Prima le bitewing, poi le endorali posteriori e gli anteriori, nella sequenza di scatto del desktop.
    const bite = (x, rotate, ...teeth) => vertical ? cell(x + Math.round((w - h) / 2), h, h, w, 90, ...teeth) : cell(x, h, w, h, rotate, ...teeth);
    bite(0, 0, 17, 16, 46, 47);
    bite(w, 0, 15, 14, 44, 45);
    bite(right + w, 180, 26, 27, 36, 37);
    bite(right, 180, 24, 25, 34, 35);
    cell(0, 0, w, h, 0, 17, 16);
    cell(w, 0, w, h, 0, 15, 14);
    cell(right + w, lower, w, h, 180, 37, 36);
    cell(right, lower, w, h, 180, 35, 34);
    cell(0, lower, w, h, 0, 46, 47);
    cell(w, lower, w, h, 0, 44, 45);
    cell(right + w, 0, w, h, 180, 26, 27);
    cell(right, 0, w, h, 180, 24, 25);
    cell(2 * w, 0, h, w, 90, 13, 12);
    cell(2 * w + h, 0, h, w, 90, 11, 21);
    cell(2 * w + 2 * h, 0, h, w, 90, 22, 23);
    const total = 2 * h + middle;
    cell(2 * w, total - w, h, w, 270, 42, 43);
    cell(2 * w + h, total - w, h, w, 270, 31, 41);
    cell(2 * w + 2 * h, total - w, h, w, 270, 32, 33);
    const room = total - 2 * w;
    if (room >= 20) items.push({ x: 2 * w + h, y: w, width: h, height: room, text: caption, size: Math.max(8, Math.min(400, Math.round(Math.min(room / 6, h / 16)))) });
    return design(4 * w + 3 * h, total);
  }
  if (kind === 'bitewing-horizontal' || kind === 'bitewing-vertical') {
    const vertical = kind === 'bitewing-vertical';
    const [width, height] = vertical ? [h, w] : [w, h];
    // Nelle verticali resta una colonna libera al centro, come sul desktop.
    const last = vertical ? 4 : 3;
    cell(0, 0, width, height, 0, 17, 16, 46, 47);
    cell(width, 0, width, height, 0, 15, 14, 44, 45);
    cell(last * width, 0, width, height, 180, 26, 27, 36, 37);
    cell((last - 1) * width, 0, width, height, 180, 24, 25, 34, 35);
    return design((last + 1) * width, height);
  }
  if (kind === 'compare') {
    cell(0, 0, w, h);
    cell(w, 0, w, h);
    return design(2 * w, h);
  }
  if (kind === 'blank') return design(w, h);
  if (![columns, rows].every(value => Number.isInteger(value) && value >= 1)) throw new TypeError('Indica quante colonne e quante righe ha la griglia.');
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) cell(column * w, row * h, w, h);
  return design(columns * w, rows * h, lightColors);
}

export const textFields = ['paziente', 'nascita', 'data', 'operatore', 'titolo', 'studio'];
export const fillText = (text, values) => text.replace(/\{([a-z]+)\}/g, (token, name) => values[name] ?? '');
