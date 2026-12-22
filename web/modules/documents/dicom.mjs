import { crc32, deflateSync } from 'node:zlib';
import { checkBaseline, checkPixels, decodeJpegLossless, decodeRle } from './dicom-codecs.mjs';

const longVr = new Set(['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'SV', 'UC', 'UN', 'UR', 'UT', 'UV']);
const imageTags = new Set([
  0x00280002, 0x00280004, 0x00280006, 0x00280008, 0x00280010, 0x00280011, 0x00280100,
  0x00280101, 0x00280102, 0x00280103, 0x00281050, 0x00281051, 0x00281052, 0x00281053,
]);

export const implicitLittleEndian = '1.2.840.10008.1.2';
export const explicitLittleEndian = '1.2.840.10008.1.2.1';
const jpegBaseline = '1.2.840.10008.1.2.4.50';
const jpegLossless = new Set(['1.2.840.10008.1.2.4.57', '1.2.840.10008.1.2.4.70']);
const rleLossless = '1.2.840.10008.1.2.5';
export const compressedSyntaxes = [...jpegLossless, jpegBaseline, rleLossless];
export const transferSyntaxes = [explicitLittleEndian, implicitLittleEndian, ...compressedSyntaxes];

function invalid() {
  throw new TypeError('Il file DICOM è incompleto o non valido.');
}

function unsupported() {
  throw new TypeError('Usa un file DICOM in scala di grigi o a colori, non compresso oppure compresso in RLE, JPEG baseline o JPEG senza perdita.');
}

function readElement(data, offset, explicit) {
  if (offset + 8 > data.length) invalid();
  const group = data.readUInt16LE(offset);
  const tag = group * 0x10000 + data.readUInt16LE(offset + 2);
  const vr = explicit && group !== 0xfffe ? data.toString('ascii', offset + 4, offset + 6) : '';
  if (vr && !/^[A-Z]{2}$/.test(vr)) invalid();
  const wide = longVr.has(vr);
  const value = offset + (wide ? 12 : 8);
  if (value > data.length) invalid();
  const length = wide ? data.readUInt32LE(offset + 8)
    : vr ? data.readUInt16LE(offset + 6) : data.readUInt32LE(offset + 4);
  if (length !== 0xffffffff && (length % 2 !== 0 || value + length > data.length)) invalid();
  return { tag, length, value, end: value + length };
}

function skipUndefined(data, offset, explicit, delimiter, depth = 0) {
  if (depth >= 16) invalid();
  while (offset < data.length) {
    const element = readElement(data, offset, explicit);
    if (element.tag === delimiter && element.length === 0) return element.end;
    if (element.tag === 0xfffee00d || element.tag === 0xfffee0dd) invalid();
    offset = element.length === 0xffffffff
      ? skipUndefined(data, element.value, explicit, element.tag === 0xfffee000 ? 0xfffee00d : 0xfffee0dd, depth + 1)
      : element.end;
  }
  invalid();
}

function pngChunk(type, value) {
  const chunk = Buffer.alloc(value.length + 12);
  chunk.writeUInt32BE(value.length);
  chunk.write(type, 4);
  value.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

// Apre un file DICOM Part 10: verifica il prefisso, legge la sintassi di trasferimento e la posizione dei dati.
function openFile(data) {
  if (data.toString('ascii', 128, 132) !== 'DICM') invalid();
  let offset = 132;
  let syntax;
  while (offset + 8 <= data.length && data.readUInt16LE(offset) === 2) {
    const { tag, value, length, end } = readElement(data, offset, true);
    if (length === 0xffffffff) invalid();
    if (tag === 0x00020010) syntax = data.toString('ascii', value, end).replace(/\0+$/, '').trim();
    offset = end;
  }
  if (!syntax) invalid();
  if (!transferSyntaxes.includes(syntax)) unsupported();
  return { offset, syntax, explicit: syntax !== implicitLittleEndian };
}

// Pixel incapsulati: tabella degli offset dei fotogrammi seguita dai frammenti compressi.
function readFragments(data, offset) {
  const fragments = [];
  while (offset < data.length) {
    const { tag, length, value, end } = readElement(data, offset, true);
    if (tag === 0xfffee0dd) return fragments;
    if (tag !== 0xfffee000 || length === 0xffffffff) invalid();
    fragments.push({ start: offset, content: data.subarray(value, end) });
    offset = end;
  }
  return invalid();
}

// Frammenti del primo fotogramma, uniti.
function firstFrame([table, ...fragments], frames) {
  if (!table || !fragments.length) invalid();
  let own = fragments;
  if (frames > 1) {
    if (table.content.length >= 8) {
      const next = fragments[0].start + table.content.readUInt32LE(4);
      own = fragments.filter(({ start }) => start < next);
    } else if (fragments.length === frames) own = fragments.slice(0, 1);
    else unsupported();
  }
  return Buffer.concat(own.map(({ content }) => content));
}

// Legge gli elementi richiesti fino ai pixel; le sequenze vengono saltate.
function readValues(data, wanted) {
  let { offset, syntax, explicit } = openFile(data);
  const compressed = compressedSyntaxes.includes(syntax);
  const values = new Map();
  let pixels;
  while (offset < data.length) {
    const { tag, value, length, end } = readElement(data, offset, explicit);
    if (tag === 0x7fe00010) {
      if (compressed !== (length === 0xffffffff)) invalid();
      pixels = compressed ? readFragments(data, value) : data.subarray(value, end);
      break;
    }
    if (wanted.has(tag)) {
      if (length === 0xffffffff || values.has(tag)) invalid();
      values.set(tag, data.subarray(value, end));
    }
    offset = length === 0xffffffff ? skipUndefined(data, value, explicit, 0xfffee0dd) : end;
  }
  return { values, pixels, syntax };
}

const identityTags = new Map([
  [0x00080005, 'charset'], [0x00080016, 'sopClass'], [0x00080018, 'sopInstance'], [0x00080020, 'studyDate'],
  [0x00080022, 'acquisitionDate'], [0x00080060, 'modality'], [0x00100010, 'patientName'], [0x00100020, 'patientId'], [0x00100030, 'birthDate'],
]);
const identitySet = new Set(identityTags.keys());
const isoDate = value => {
  const [, year, month, day] = /^(\d{4})[.]?(\d{2})[.]?(\d{2})$/.exec(value) ?? [];
  if (!year) return '';
  const date = year + '-' + month + '-' + day;
  const time = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? date : '';
};

// Dati identificativi dell'oggetto: classe e istanza SOP, date e paziente come indicati dal dispositivo.
// Caratteri: UTF-8 se dichiarato (ISO_IR 192), altrimenti ISO 8859-1, che comprende l'ASCII predefinito.
export function dicomIdentity(data) {
  const { values } = readValues(data, identitySet);
  const raw = {};
  for (const [tag, name] of identityTags) raw[name] = values.get(tag);
  const encoding = /ISO_IR 192/.test(raw.charset?.toString('latin1') ?? '') ? 'utf8' : 'latin1';
  const text = name => (raw[name]?.toString(encoding) ?? '').replace(/\0+$/, '').replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ').trim();
  // Nome DICOM (PN): gruppo alfabetico, componenti cognome^nome^secondo nome.
  const [lastName = '', firstName = '', middleName = ''] = text('patientName').split('=')[0].split('^').map(part => part.trim());
  return {
    sopClass: text('sopClass'), sopInstance: text('sopInstance'), modality: text('modality').slice(0, 16),
    acquiredOn: isoDate(text('acquisitionDate')) || isoDate(text('studyDate')),
    patientId: text('patientId').slice(0, 64), lastName: lastName.slice(0, 64), firstName: firstName.slice(0, 64), middleName: middleName.slice(0, 64),
    birthDate: isoDate(text('birthDate')),
  };
}

// Immagine mostrabile dal browser: PNG ricavato dai pixel del primo fotogramma, oppure il fotogramma stesso se è JPEG baseline.
export function dicomPreview(data) {
  const { values, pixels: source, syntax } = readValues(data, imageTags);
  const word = tag => {
    const bytes = values.get(tag);
    if (bytes?.length !== 2) invalid();
    return bytes.readUInt16LE();
  };
  const string = tag => values.get(tag)?.toString('ascii').replace(/\0+$/, '').trim();
  const number = tag => {
    const first = string(tag)?.split('\\')[0].trim();
    return first ? Number(first) : NaN;
  };
  const photo = string(0x00280004);
  const frames = Number(string(0x00280008) || 1);
  const allocated = word(0x00280100);
  const samples = word(0x00280002);
  const width = word(0x00280011), height = word(0x00280010);
  const stored = word(0x00280101), highBit = word(0x00280102), signed = word(0x00280103);
  if (!Number.isInteger(frames) || frames < 1 || !width || !height || !source
    || stored < 1 || stored > allocated || highBit !== stored - 1 || signed > 1) invalid();
  const mono = samples === 1 && (photo === 'MONOCHROME1' || photo === 'MONOCHROME2');
  const color = samples === 3 && allocated === 8 && stored === 8 && !signed && ['RGB', 'YBR_FULL', 'YBR_FULL_422'].includes(photo);
  if ((!mono && !color) || (allocated !== 8 && allocated !== 16)) unsupported();
  if (syntax === jpegBaseline) {
    if (photo === 'MONOCHROME1' || allocated !== 8) unsupported();
    checkPixels(width, height);
    const frame = firstFrame(source, frames);
    checkBaseline(frame, { width, height, samples });
    return frame;
  }
  if (photo === 'YBR_FULL_422') unsupported();
  const sampleBytes = allocated / 8;
  const count = width * height;
  const expected = count * samples * sampleBytes;
  const shape = { width, height, samples, sampleBytes };
  let pixels;
  if (syntax === rleLossless) pixels = decodeRle(firstFrame(source, frames), shape);
  else if (jpegLossless.has(syntax)) pixels = decodeJpegLossless(firstFrame(source, frames), shape);
  else {
    const total = expected * frames;
    if (source.length !== total + total % 2) invalid();
    pixels = source.subarray(0, expected);
  }
  // Solo nei pixel non compressi i colori possono essere separati per piano.
  const planar = color && !compressedSyntaxes.includes(syntax) && values.has(0x00280006) && word(0x00280006) === 1;
  return color ? encodePng(width, height, 2, colorRows(pixels, width, height, { planar, ybr: photo === 'YBR_FULL' }))
    : encodePng(width, height, 0, grayRows(pixels, width, height, { sampleBytes, stored, signed, inverted: photo === 'MONOCHROME1',
      center: number(0x00281050), windowWidth: number(0x00281051), intercept: number(0x00281052), slope: number(0x00281053) }));
}

function colorRows(pixels, width, height, { planar, ybr }) {
  const count = width * height;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0, target = 0; y < height; y++) {
    target++;
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      const [first, second, third] = [0, 1, 2].map(channel => pixels[planar ? channel * count + index : index * 3 + channel]);
      const value = ybr ? [first + 1.402 * (third - 128), first - .344136 * (second - 128) - .714136 * (third - 128), first + 1.772 * (second - 128)]
        : [first, second, third];
      for (const channel of value) rows[target++] = Math.max(0, Math.min(255, Math.round(channel)));
    }
  }
  return rows;
}

function grayRows(pixels, width, height, { sampleBytes, stored, signed, inverted, center, windowWidth, intercept, slope }) {
  const range = 2 ** stored;
  const minimum = signed ? -range / 2 : 0;
  const hasWindow = Number.isFinite(center) && Number.isFinite(windowWidth) && windowWidth >= 1;
  const rows = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const position = (y * width + x) * sampleBytes;
      const raw = sampleBytes === 1 ? pixels[position] : pixels.readUInt16LE(position);
      let sample = raw & (range - 1);
      if (signed && sample >= range / 2) sample -= range;
      let level = (sample - minimum) / (range - 1);
      if (hasWindow) {
        const scaled = sample * (Number.isFinite(slope) && slope !== 0 ? slope : 1)
          + (Number.isFinite(intercept) ? intercept : 0);
        const relative = scaled - (center - 0.5);
        level = windowWidth === 1 ? Number(relative > 0) : relative / (windowWidth - 1) + 0.5;
      }
      const gray = Math.round(Math.max(0, Math.min(1, level)) * 255);
      rows[y * (width + 1) + 1 + x] = inverted ? 255 - gray : gray;
    }
  }
  return rows;
}

export function encodePng(width, height, colorType, rows) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = colorType;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(rows)), pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
