// Stampa, copia ed esportazione delle immagini come si vedono: regolazioni, ritaglio e disegni.
import { printSheet } from './agenda-print.mjs';
import { paintDrawings } from './image-drawing.mjs';
import { applyLevels, drawView, neutralView, sourceSize } from './image-view.mjs';
import { t } from './i18n.mjs';

const largestSide = 6000;

/** Immagine o montaggio già caricato, con regolazioni e disegni, su un nuovo canvas. */
export function composeImage(source, { view = neutralView, entries = [], largest = largestSide } = {}) {
  const { naturalWidth: width, naturalHeight: height } = sourceSize(source);
  const canvas = document.createElement('canvas');
  drawView(canvas, source, view, largest);
  applyLevels(canvas, view);
  const pen = canvas.getContext('2d');
  pen.translate(-width / 2, -height / 2);
  paintDrawings(pen, entries, { width, height }, view);
  return canvas;
}

export async function loadImage(source) {
  const image = new Image();
  image.src = source;
  await image.decode();
  return image;
}

const toBlob = canvas => new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob)
  : reject(new Error(t('Impossibile creare l’immagine da esportare.'))), 'image/png'));

/** TIFF di una pagina, compresso senza perdita (Deflate): grigi se l'immagine non ha colori, altrimenti RGB. */
export async function encodeTiff(canvas) {
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
  let gray = true;
  for (let index = 0; gray && index < data.length; index += 4) gray = data[index] === data[index + 1] && data[index] === data[index + 2];
  const samples = gray ? 1 : 3;
  const pixels = new Uint8Array(width * height * samples);
  for (let from = 0, to = 0; from < data.length; from += 4) for (let sample = 0; sample < samples; sample++) pixels[to++] = data[from + sample];
  const packed = new Uint8Array(await new Response(new Blob([pixels]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  const tags = [[256, 4, width], [257, 4, height], [258, 3, 8], [259, 3, 8], [262, 3, gray ? 1 : 2], [273, 4, 0], [277, 3, samples], [278, 4, height],
    [279, 4, packed.length]];
  const depths = 8 + 2 + tags.length * 12 + 4;
  const start = depths + 6;
  const head = new DataView(new ArrayBuffer(start));
  [0x4949, 42].forEach((value, index) => head.setUint16(index * 2, value, true));
  head.setUint32(4, 8, true);
  head.setUint16(8, tags.length, true);
  tags.forEach(([tag, type, value], index) => {
    const at = 10 + index * 12;
    const many = tag === 258 && !gray;
    head.setUint16(at, tag, true);
    head.setUint16(at + 2, type, true);
    head.setUint32(at + 4, many ? 3 : 1, true);
    head.setUint32(at + 8, many ? depths : tag === 273 ? start : value, true);
  });
  for (let sample = 0; sample < 3; sample++) head.setUint16(depths + sample * 2, 8, true);
  return new Blob([head, packed], { type: 'image/tiff' });
}

/** Scarica un canvas in PNG o TIFF, con il nome dell'allegato. */
export async function exportCanvas(canvas, name, format = 'png') {
  const file = await (format === 'tiff' ? encodeTiff(canvas) : toBlob(canvas));
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = (name.replace(/\.[^.]+$/, '').replace(/[^\p{L}\p{N} _-]+/gu, '_') || 'immagine') + (format === 'tiff' ? '.tif' : '.png');
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

export async function copyCanvas(canvas) {
  if (!navigator.clipboard?.write || !globalThis.ClipboardItem) throw new Error(t('Il browser non consente di copiare immagini: serve una connessione HTTPS o locale.'));
  // La copia va avviata subito, dentro il clic: il contenuto può arrivare dopo.
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': toBlob(canvas) })]);
}

/** Una pagina per immagine: { title, details, note, canvas }. */
export function printImages(patient, pages) {
  const node = (tag, text, className) => Object.assign(document.createElement(tag), { textContent: text, ...(className && { className }) });
  printSheet('documents', root => root.append(...pages.map(({ title, details, note, canvas }) => {
    const page = document.createElement('section');
    page.append(node('h1', patient, 'print-title'), node('p', [title, ...details].filter(Boolean).join(' · '), 'print-subtitle'), canvas);
    if (note) page.append(node('p', note));
    return page;
  })));
}
