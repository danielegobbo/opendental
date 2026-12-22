import { inflateSync } from 'node:zlib';
import { encodePng } from './dicom.mjs';

// Anteprima PNG della prima pagina di un TIFF: i browser non lo mostrano. Copre i file di scanner e fotocamere (bianco e nero, grigi,
// tavolozza, RGB) non compressi o in PackBits, LZW, Deflate e CCITT gruppo 4. Le altre varianti si conservano senza anteprima.
const maxPixels = 40_000_000;
const typeSizes = { 1: 1, 3: 2, 4: 4 };

function invalid() {
  throw new TypeError('Il file TIFF è incompleto o non valido.');
}

function readTags(data) {
  const little = data.toString('latin1', 0, 2) === 'II';
  const short = offset => offset + 2 > data.length ? invalid() : little ? data.readUInt16LE(offset) : data.readUInt16BE(offset);
  const long = offset => offset + 4 > data.length ? invalid() : little ? data.readUInt32LE(offset) : data.readUInt32BE(offset);
  if (short(2) !== 42) invalid();
  const start = long(4);
  const tags = new Map();
  for (let index = 0, total = short(start); index < total; index++) {
    const entry = start + 2 + index * 12;
    const size = typeSizes[short(entry + 2)];
    const count = long(entry + 4);
    if (!size || count > 1_000_000) continue;
    const from = count * size <= 4 ? entry + 8 : long(entry + 8);
    tags.set(short(entry), Array.from({ length: count }, (_, item) => {
      const at = from + item * size;
      return size === 1 ? data[at] ?? invalid() : size === 2 ? short(at) : long(at);
    }));
  }
  return { tags, little };
}

function unpackBits(data, length) {
  const output = Buffer.alloc(length);
  let to = 0;
  for (let from = 0; from < data.length && to < length;) {
    const count = data.readInt8(from++);
    if (count >= 0) {
      data.copy(output, to, from, from + count + 1);
      from += count + 1;
      to += count + 1;
    } else if (count !== -128) {
      output.fill(data[from++] ?? 0, to, Math.min(length, to + 1 - count));
      to += 1 - count;
    }
  }
  return output;
}

function unpackLzw(data, length) {
  const output = Buffer.alloc(length);
  // Ogni voce è un tratto già scritto: inizio e lunghezza.
  const starts = new Uint32Array(4097);
  const lengths = new Uint32Array(4097);
  let to = 0;
  let next = 258;
  let width = 9;
  let previous = null;
  let bits = 0;
  let held = 0;
  for (let from = 0; to < length;) {
    while (bits < width) {
      if (from >= data.length) return output;
      held = (held << 8 | data[from++]) & 0xffffff;
      bits += 8;
    }
    const code = held >> bits - width & (1 << width) - 1;
    bits -= width;
    if (code === 257) return output;
    if (code === 256) {
      [next, width, previous] = [258, 9, null];
      continue;
    }
    const at = to;
    if (code < 256) output[to++] = code;
    else if (previous && code <= next) {
      const [start, size] = code < next ? [starts[code], lengths[code]] : [previous.at, previous.size + 1];
      for (let index = 0; index < size && to < length; index++) output[to++] = output[start + index];
    } else invalid();
    if (previous && next < 4096) {
      starts[next] = previous.at;
      lengths[next++] = previous.size + 1;
    }
    previous = { at, size: to - at };
    width = next >= 2047 ? 12 : next >= 1023 ? 11 : next >= 511 ? 10 : 9;
  }
  return output;
}

// Codici ITU-T T.4: lunghezza dei tratti, prima i valori 0–63, poi i multipli di 64.
const whiteCodes = `00110101 000111 0111 1000 1011 1100 1110 1111 10011 10100 00111 01000 001000 000011 110100 110101
101010 101011 0100111 0001100 0001000 0010111 0000011 0000100 0101000 0101011 0010011 0100100 0011000 00000010 00000011 00011010
00011011 00010010 00010011 00010100 00010101 00010110 00010111 00101000 00101001 00101010 00101011 00101100 00101101 00000100 00000101 00001010
00001011 01010010 01010011 01010100 01010101 00100100 00100101 01011000 01011001 01011010 01011011 01001010 01001011 00110010 00110011 00110100
11011 10010 010111 0110111 00110110 00110111 01100100 01100101 01101000 01100111 011001100 011001101 011010010 011010011 011010100 011010101
011010110 011010111 011011000 011011001 011011010 011011011 010011000 010011001 010011010 011000 010011011`;
const blackCodes = `0000110111 010 11 10 011 0011 0010 00011 000101 000100 0000100 0000101 0000111 00000100 00000111 000011000
0000010111 0000011000 0000001000 00001100111 00001101000 00001101100 00000110111 00000101000 00000010111 00000011000 000011001010 000011001011 000011001100 000011001101 000001101000 000001101001
000001101010 000001101011 000011010010 000011010011 000011010100 000011010101 000011010110 000011010111 000001101100 000001101101 000011011010 000011011011 000001010100 000001010101 000001010110 000001010111
000001100100 000001100101 000001010010 000001010011 000000100100 000000110111 000000111000 000000100111 000000101000 000001011000 000001011001 000000101011 000000101100 000001011010 000001100110 000001100111
0000001111 000011001000 000011001001 000001011011 000000110011 000000110100 000000110101 0000001101100 0000001101101 0000001001010 0000001001011 0000001001100 0000001001101 0000001110010 0000001110011 0000001110100
0000001110101 0000001110110 0000001110111 0000001010010 0000001010011 0000001010100 0000001010101 0000001011010 0000001011011 0000001100100 0000001100101`;
const longCodes = `00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101 000000010110 000000010111 000000011100 000000011101 000000011110 000000011111`;
const codeKey = code => (1 << code.length) | parseInt(code, 2);
const runTable = codes => new Map([
  ...codes.split(/\s+/).map((code, index) => [codeKey(code), index < 64 ? index : (index - 63) * 64]),
  ...longCodes.split(' ').map((code, index) => [codeKey(code), 1792 + index * 64]),
]);
const runs = [runTable(whiteCodes), runTable(blackCodes)];
const modes = new Map([['1', 0], ['011', 1], ['000011', 2], ['0000011', 3], ['010', -1], ['000010', -2], ['0000010', -3], ['001', 'horizontal'], ['0001', 'pass']]
  .map(([code, mode]) => [codeKey(code), mode]));

/** CCITT gruppo 4: ogni riga è descritta rispetto alla precedente. Risultato: un bit per pixel, 1 per il nero. */
function unpackFax(data, width, height) {
  const stride = Math.ceil(width / 8);
  const output = Buffer.alloc(stride * height);
  let position = 0;
  const read = (table, longest) => {
    let key = 1;
    for (let length = 1; length <= longest; length++) {
      if (position >= data.length * 8) return null;
      key = key << 1 | data[position >> 3] >> 7 - (position & 7) & 1;
      position++;
      if (table.has(key)) return table.get(key);
    }
    return null;
  };
  const run = color => {
    for (let total = 0;;) {
      const part = read(runs[color], 13);
      if (part === null) return null;
      total += part;
      if (part < 64) return total;
    }
  };
  // Posizioni dei cambi di colore della riga precedente: indici pari da bianco a nero.
  let reference = [];
  for (let y = 0; y < height; y++) {
    const changes = [];
    let at = -1;
    let color = 0;
    let next = 0;
    while (at < width) {
      while (next > 0 && reference[next - 1] > at) next--;
      while (next < reference.length && (reference[next] <= at || next % 2 !== color)) next++;
      const b1 = reference[next] ?? width;
      const mode = read(modes, 7);
      if (mode === null) return y ? output : invalid();
      if (mode === 'pass') {
        at = reference[next + 1] ?? width;
      } else if (mode === 'horizontal') {
        const [first, second] = [run(color), run(1 - color)];
        if (first === null || second === null) return y ? output : invalid();
        const start = Math.max(at, 0) + first;
        changes.push(Math.min(start, width), Math.min(start + second, width));
        at = start + second;
      } else {
        at = Math.min(Math.max(b1 + mode, 0), width);
        changes.push(at);
        color = 1 - color;
      }
    }
    for (let index = 0; index < changes.length; index += 2) {
      for (let x = changes[index], end = changes[index + 1] ?? width; x < end; x++) output[y * stride + (x >> 3)] |= 0x80 >> (x & 7);
    }
    reference = changes;
  }
  return output;
}

const reversedBits = Uint8Array.from({ length: 256 }, (_, value) => parseInt(value.toString(2).padStart(8, '0').split('').reverse().join(''), 2));

/** Anteprima PNG, oppure null se il file è un TIFF valido ma in una variante non mostrabile. */
export function tiffPreview(data) {
  if (data.length < 14) invalid();
  const { tags, little } = readTags(data);
  const tag = (number, fallback) => tags.get(number)?.[0] ?? fallback;
  const [width, height] = [tag(256), tag(257)];
  if (!width || !height) invalid();
  const [compression, photometric, samples] = [tag(259, 1), tag(262, 0), tag(277, 1)];
  const bitDepths = tags.get(258) ?? [1];
  const [bits] = bitDepths;
  const offsets = tags.get(273);
  const sizes = tags.get(279);
  const color = photometric === 2;
  const supported = offsets && sizes?.length === offsets.length && width * height <= maxPixels && [1, 4, 5, 8, 32773, 32946].includes(compression)
    && bitDepths.every(value => value === bits) && [1, 4, 8, 16].includes(bits) && tag(339, 1) === 1 && (samples === 1 || tag(284, 1) === 1)
    && (color ? samples >= 3 && samples <= 5 && bits >= 8 : [0, 1, 3].includes(photometric) && samples <= 2 && (samples === 1 || bits >= 8))
    && (compression !== 4 || (bits === 1 && samples === 1)) && (photometric !== 3 || (samples === 1 && bits <= 8 && tags.get(320)?.length === 3 << bits));
  if (!supported) return null;
  const stride = Math.ceil(width * samples * bits / 8);
  const rowsPerStrip = Math.min(tag(278, height) || height, height);
  if (offsets.length < Math.ceil(height / rowsPerStrip)) invalid();
  const step = bits / 8 * samples;
  const channels = color ? 3 : photometric === 3 ? 3 : 1;
  const rows = Buffer.alloc((width * channels + 1) * height);
  const palette = photometric === 3 && tags.get(320);
  for (let strip = 0; strip * rowsPerStrip < height; strip++) {
    const first = strip * rowsPerStrip;
    const lines = Math.min(rowsPerStrip, height - first);
    let packed = data.subarray(offsets[strip], offsets[strip] + sizes[strip]);
    if (!packed.length) invalid();
    if (tag(266, 1) === 2 && bits === 1) packed = Buffer.from(packed, 0).map(value => reversedBits[value]);
    const length = stride * lines;
    let pixels;
    try {
      pixels = compression === 1 ? packed : compression === 4 ? unpackFax(packed, width, lines) : compression === 5 ? unpackLzw(packed, length)
        : compression === 32773 ? unpackBits(packed, length) : inflateSync(packed, { maxOutputLength: length + 1024 });
    } catch {
      return invalid();
    }
    if (pixels.length < length) invalid();
    if (tag(317, 1) === 2 && [5, 8, 32946].includes(compression)) {
      if (bits < 8) return null;
      for (let y = 0; y < lines; y++) {
        for (let at = y * stride + step; at < (y + 1) * stride; at += bits / 8) {
          if (bits === 8) pixels[at] += pixels[at - step];
          else if (little) pixels.writeUInt16LE(pixels.readUInt16LE(at) + pixels.readUInt16LE(at - step) & 0xffff, at);
          else pixels.writeUInt16BE(pixels.readUInt16BE(at) + pixels.readUInt16BE(at - step) & 0xffff, at);
        }
      }
    } else if (tag(317, 1) > 2) return null;
    // Dei campioni a 16 bit si mostra la parte alta.
    const high = bits === 16 && little ? 1 : 0;
    const top = (1 << Math.min(bits, 8)) - 1;
    for (let y = 0; y < lines; y++) {
      let to = (first + y) * (width * channels + 1) + 1;
      const line = y * stride;
      for (let x = 0; x < width; x++) {
        if (color) {
          for (let channel = 0; channel < 3; channel++) rows[to++] = pixels[line + x * step + channel * bits / 8 + high];
          continue;
        }
        const value = bits >= 8 ? pixels[line + x * step + high] : pixels[line + (x * bits >> 3)] >> 8 - bits - (x * bits & 7) & top;
        if (palette) for (let channel = 0; channel < 3; channel++) rows[to++] = palette[value + (channel << bits)] >> 8;
        else {
          // CCITT: 1 è nero nel flusso, quindi lo zero è bianco; negli altri casi lo indica il file.
          const gray = Math.round(value * 255 / top);
          rows[to++] = photometric === 0 ? 255 - gray : gray;
        }
      }
    }
  }
  return encodePng(width, height, channels === 3 ? 2 : 0, rows);
}
