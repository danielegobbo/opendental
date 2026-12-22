// Decodifica dei fotogrammi DICOM compressi senza perdita: RLE (PS3.5, allegato G) e JPEG lossless (ITU-T T.81, processo 14).
// Il risultato ha la stessa disposizione dei pixel non compressi: campioni interlacciati, Little Endian.
const maxPixels = 36_000_000;

function invalid() {
  throw new TypeError('Il file DICOM è incompleto o non valido.');
}

function unsupported() {
  throw new TypeError('Questa compressione DICOM non è supportata.');
}

export function checkPixels(width, height) {
  if (!width || !height || width * height > maxPixels) unsupported();
}

export function decodeRle(data, { width, height, samples, sampleBytes }) {
  checkPixels(width, height);
  const planes = samples * sampleBytes;
  if (data.length < 64 || data.readUInt32LE(0) !== planes) invalid();
  const count = width * height;
  const pixels = Buffer.alloc(count * planes);
  for (let plane = 0; plane < planes; plane++) {
    let offset = data.readUInt32LE(4 + plane * 4);
    const end = plane + 1 < planes ? data.readUInt32LE(8 + plane * 4) : data.length;
    if (offset < 64 || end > data.length || offset > end) invalid();
    // I segmenti di ogni campione vanno dal byte più significativo al meno significativo.
    const sample = Math.floor(plane / sampleBytes);
    let target = sample * sampleBytes + sampleBytes - 1 - plane % sampleBytes;
    let written = 0;
    while (written < count && offset < end) {
      const control = data.readInt8(offset++);
      if (control === -128) continue;
      const length = Math.min(control >= 0 ? control + 1 : 1 - control, count - written);
      if (offset + (control >= 0 ? length : 1) > end) invalid();
      for (let index = 0; index < length; index++) {
        pixels[target] = data[control >= 0 ? offset + index : offset];
        target += planes;
      }
      offset += control >= 0 ? control + 1 : 1;
      written += length;
    }
    if (written !== count) invalid();
  }
  return pixels;
}

// Scorre i segmenti JPEG fino ai dati compressi; visit riceve marcatore e contenuto. Restituisce la posizione dei dati.
function readSegments(data, visit) {
  if (data.length < 4 || data.readUInt16BE(0) !== 0xffd8) invalid();
  let offset = 2;
  while (offset + 4 <= data.length) {
    if (data[offset] !== 0xff) invalid();
    const marker = data[offset + 1];
    if (marker === 0xff) { offset++; continue; }
    const length = data.readUInt16BE(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > data.length) invalid();
    visit(marker, data.subarray(offset + 4, end));
    offset = end;
    if (marker === 0xda) return offset;
  }
  return invalid();
}

const frameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

// JPEG baseline a 8 bit: il fotogramma è già un'immagine che il browser sa mostrare. Verifica solo processo e dimensioni.
export function checkBaseline(data, { width, height, samples }) {
  let found = false;
  readSegments(data, (marker, body) => {
    if (!frameMarkers.has(marker)) return;
    if (marker > 0xc1 || body.length < 6 || body[0] !== 8) unsupported();
    if (body.readUInt16BE(1) !== height || body.readUInt16BE(3) !== width || body[5] !== samples) invalid();
    found = true;
  });
  if (!found) invalid();
}

function huffmanTable(body, offset) {
  const counts = body.subarray(offset, offset + 16);
  const total = counts.reduce((sum, count) => sum + count, 0);
  const values = body.subarray(offset + 16, offset + 16 + total);
  if (counts.length !== 16 || values.length !== total) invalid();
  const largest = new Int32Array(17).fill(-1);
  const shift = new Int32Array(17);
  let code = 0;
  let index = 0;
  for (let length = 1; length <= 16; length++) {
    const count = counts[length - 1];
    if (count) {
      shift[length] = index - code;
      code += count;
      index += count;
      if (code > 2 ** length) invalid();
      largest[length] = code - 1;
    }
    code <<= 1;
  }
  return { table: { largest, shift, values }, end: offset + 16 + total };
}

export function decodeJpegLossless(data, { width, height, samples, sampleBytes }) {
  checkPixels(width, height);
  const tables = [];
  let frame;
  let scan;
  let restart = 0;
  let offset = readSegments(data, (marker, body) => {
    if (marker === 0xc4) {
      for (let position = 0; position < body.length;) {
        const { table, end } = huffmanTable(body, position + 1);
        tables[body[position]] = table;
        position = end;
      }
    } else if (marker === 0xdd) {
      if (body.length !== 2) invalid();
      restart = body.readUInt16BE(0);
    } else if (frameMarkers.has(marker)) {
      if (marker !== 0xc3) unsupported();
      if (body.length < 6 + samples * 3 || body.readUInt16BE(1) !== height || body.readUInt16BE(3) !== width || body[5] !== samples) invalid();
      const components = Array.from({ length: samples }, (_, index) => body.subarray(6 + index * 3, 9 + index * 3));
      if (samples > 1 && components.some(component => component[1] !== 0x11)) unsupported();
      frame = { precision: body[0], ids: components.map(component => component[0]) };
    } else if (marker === 0xda) {
      if (!frame || body[0] !== samples || body.length !== 4 + samples * 2) unsupported();
      scan = { predictor: body[1 + samples * 2], point: body[3 + samples * 2] & 15,
        tables: frame.ids.map((id, index) => body[1 + index * 2] === id ? tables[body[2 + index * 2] >> 4] : undefined) };
    }
  });
  const { precision } = frame;
  const { predictor, point } = scan;
  if (precision < 2 || precision > sampleBytes * 8 || predictor < 1 || predictor > 7 || point >= precision || scan.tables.includes(undefined)) invalid();
  // Gli intervalli di riavvio del processo senza perdita comprendono righe intere.
  if (restart % width) unsupported();
  const restartRows = restart / width;

  let bits = 0;
  let available = 0;
  function bit() {
    if (!available) {
      let byte = 0;
      if (offset < data.length && data[offset] !== 0xff) byte = data[offset++];
      else if (offset + 1 < data.length && data[offset + 1] === 0) { byte = 0xff; offset += 2; }
      else invalid();
      bits = byte;
      available = 8;
    }
    return bits >> --available & 1;
  }
  function difference({ largest, shift, values }) {
    let code = 0;
    let length = 0;
    do {
      if (++length > 16) invalid();
      code = code << 1 | bit();
    } while (code > largest[length]);
    const size = values[code + shift[length]];
    if (size === undefined || size > 16) invalid();
    if (size === 0) return 0;
    if (size === 16) return 32768;
    let value = 0;
    for (let index = 0; index < size; index++) value = value << 1 | bit();
    return value < 1 << size - 1 ? value - (1 << size) + 1 : value;
  }

  const stride = width * samples;
  const initial = 1 << precision - point - 1;
  const pixels = Buffer.alloc(stride * height * sampleBytes);
  let above = new Uint16Array(stride);
  let row = new Uint16Array(stride);
  for (let y = 0; y < height; y++) {
    let first = y === 0;
    if (restartRows && y && y % restartRows === 0) {
      available = 0;
      while (offset + 1 < data.length && data[offset] === 0xff && data[offset + 1] === 0xff) offset++;
      if (data[offset] !== 0xff || data[offset + 1] !== 0xd0 + (y / restartRows - 1) % 8) invalid();
      offset += 2;
      first = true;
    }
    for (let x = 0; x < stride; x++) {
      let predicted;
      if (first) predicted = x < samples ? initial : row[x - samples];
      else if (x < samples) predicted = above[x];
      else {
        const left = row[x - samples];
        const up = above[x];
        const corner = above[x - samples];
        predicted = predictor === 1 ? left : predictor === 2 ? up : predictor === 3 ? corner
          : predictor === 4 ? left + up - corner : predictor === 5 ? left + (up - corner >> 1)
            : predictor === 6 ? up + (left - corner >> 1) : left + up >> 1;
      }
      row[x] = predicted + difference(scan.tables[x % samples]);
      const value = row[x] << point & 0xffff;
      if (sampleBytes === 1) pixels[y * stride + x] = value;
      else pixels.writeUInt16LE(value, (y * stride + x) * 2);
    }
    [above, row] = [row, above];
  }
  return pixels;
}
