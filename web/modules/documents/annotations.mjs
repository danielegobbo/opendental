import { createHash } from 'node:crypto';

// Disegni sopra un'immagine o un montaggio. Le coordinate sono frazioni dell'immagine originale, prima di rotazione e ritaglio.
export const maxAnnotations = 200;
const maxStroke = 500;
const maxPoints = 5000;
const coordinate = number => typeof number === 'number' && Number.isFinite(number) && number >= 0 && number <= 1;
const isColor = value => typeof value === 'string' && /^#[0-9a-f]{6}$/.test(value);
const plainText = (value, longest) => typeof value === 'string' && Boolean(value.trim()) && value.trim().length <= longest
  && value.isWellFormed() && !/[\p{Cc}\p{Bidi_Control}]/u.test(value);

// Tratto: la linea ha almeno due punti distinti, la penna due, il poligono tre.
function readPoints(kind, points) {
  if (!Array.isArray(points) || points.length < (kind === 'polygon' ? 3 : 2) || points.length > maxStroke) {
    throw new TypeError('Un disegno a tratto va da 2 a 500 punti; il poligono ne richiede almeno 3.');
  }
  const read = points.map(point => {
    if (!coordinate(point?.x) || !coordinate(point.y)) throw new TypeError('Coordinate dell’annotazione non valide.');
    return { x: point.x, y: point.y };
  });
  if (read.every(({ x, y }) => x === read[0].x && y === read[0].y)) throw new TypeError('Coordinate dell’annotazione non valide.');
  return read;
}

function readShape(annotation) {
  const { kind, x, y, endX, endY, text, points } = annotation;
  if (['pen', 'polygon'].includes(kind) || (kind === 'line' && points !== undefined)) return { kind, points: readPoints(kind, points) };
  if (!coordinate(x) || !coordinate(y)) throw new TypeError('Coordinate dell’annotazione non valide.');
  if (kind === 'point') return { kind, x, y };
  if (kind === 'line' && coordinate(endX) && coordinate(endY) && (x !== endX || y !== endY)) return { kind, x, y, endX, endY };
  if (kind === 'text' && plainText(text, 120)) {
    const { size, background } = annotation;
    if (size !== undefined && !(typeof size === 'number' && size >= 0.01 && size <= 0.3)) {
      throw new TypeError('La grandezza del testo va dall’1 al 30% dell’altezza dell’immagine.');
    }
    if (background !== undefined && !isColor(background)) throw new TypeError('Il colore deve essere nel formato #RRGGBB.');
    return { kind, x, y, text: text.trim(), ...(size !== undefined && { size }), ...(background !== undefined && { background }) };
  }
  throw new TypeError('Annotazione non valida. Un testo può avere al massimo 120 caratteri.');
}

export function readAnnotations(value) {
  if (!Array.isArray(value) || value.length > maxAnnotations) throw new TypeError('Sono consentite al massimo 200 annotazioni per immagine.');
  const read = value.map(annotation => {
    const shape = readShape(annotation ?? {});
    const { color } = annotation;
    if (color === undefined) return shape;
    if (!isColor(color)) throw new TypeError('Il colore deve essere nel formato #RRGGBB.');
    return { ...shape, color };
  });
  if (read.reduce((sum, { points }) => sum + (points?.length ?? 0), 0) > maxPoints) {
    throw new TypeError('I disegni di questa immagine hanno troppi punti. Togline qualcuno prima di salvare.');
  }
  return read;
}

// Scala per le misure: quanti pixel dell'immagine originale (o del montaggio composto) valgono un'unità; null la toglie.
export function readScale(body) {
  if (body === null) return null;
  const { value, units, decimals } = body ?? {};
  if (!(typeof value === 'number' && value >= 0.001 && value <= 100_000) || !plainText(units, 10)
    || !Number.isInteger(decimals) || decimals < 0 || decimals > 5) {
    throw new TypeError('La scala richiede i pixel per unità, un’unità fino a 10 caratteri e da 0 a 5 decimali.');
  }
  return { value, units: units.trim(), decimals };
}

// Per l'audit un campo per disegno: i valori lunghi vengono tagliati, quindi un tratto lungo si riassume con il numero dei punti e l'impronta.
export function auditDrawings(id, { annotations = [], scale }) {
  const fields = annotations.map(({ points, ...rest }, index) => [`disegno ${index + 1}`, JSON.stringify(points?.length > 6
    ? { ...rest, points: points.length, sha256: createHash('sha256').update(JSON.stringify(points)).digest('hex').slice(0, 16) }
    : { ...rest, ...(points && { points }) })]);
  return [{ id, scale, ...Object.fromEntries(fields) }];
}
