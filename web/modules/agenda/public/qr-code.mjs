// Encoder QR minimale senza dipendenze: modalità byte, correzione d’errore M, versioni 1–10.
// Segue la norma ISO/IEC 18004: bit dei codeword, blocchi Reed-Solomon, interleaving,
// disposizione a zig-zag, mascheramento con scelta della penalità minima.
const errorCorrection = { L: 1, M: 0, Q: 3, H: 2 };
// Codeword di correzione per blocco e numero di blocchi per versione, solo per il livello M (indice 0 = versione 0).
const eccCodewordsPerBlockM = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
const numBlocksM = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
const alignmentPositions = [
  [], [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
];
const maxVersion = 10;

function rawDataModules(version) {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const count = Math.floor(version / 7) + 2;
    result -= (25 * count - 10) * count - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}

function dataCodewords(version, level) {
  if (level !== 'M') throw new RangeError('Correzione d’errore non supportata: usa M.');
  const total = Math.floor(rawDataModules(version) / 8);
  return total - eccCodewordsPerBlockM[version] * numBlocksM[version];
}

function appendBits(bits, value, length) {
  for (let i = length - 1; i >= 0; i--) bits.push(((value >>> i) & 1) !== 0);
}

function gfMultiply(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function reedSolomonDivisor(degree) {
  const result = new Uint8Array(degree);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gfMultiply(result[j], root);
      if (j + 1 < degree) result[j] ^= result[j + 1];
    }
    root = gfMultiply(root, 0x02);
  }
  return result;
}

function reedSolomonRemainder(data, divisor) {
  const result = new Uint8Array(divisor.length);
  for (const byte of data) {
    const factor = byte ^ result[0];
    result.copyWithin(0, 1);
    result[result.length - 1] = 0;
    for (let i = 0; i < divisor.length; i++) result[i] ^= gfMultiply(divisor[i], factor);
  }
  return result;
}

function encodeDataBytes(bytes, version) {
  const capacityBits = dataCodewords(version, 'M') * 8;
  const countBits = version <= 9 ? 8 : 16;
  const bits = [];
  appendBits(bits, 0x4, 4);
  appendBits(bits, bytes.length, countBits);
  for (const byte of bytes) appendBits(bits, byte, 8);
  appendBits(bits, 0, Math.min(4, capacityBits - bits.length));
  appendBits(bits, 0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) appendBits(bits, pad, 8);
  const result = new Uint8Array(bits.length / 8);
  for (let i = 0; i < result.length; i++) {
    let value = 0;
    for (let j = 0; j < 8; j++) value = (value << 1) | (bits[i * 8 + j] ? 1 : 0);
    result[i] = value;
  }
  return result;
}

function addErrorCorrection(data, version) {
  const blockCount = numBlocksM[version];
  const eccLength = eccCodewordsPerBlockM[version];
  const rawCodewords = Math.floor(rawDataModules(version) / 8);
  const shortBlockCount = blockCount - (rawCodewords % blockCount);
  const shortBlockLength = Math.floor(rawCodewords / blockCount);
  const divisor = reedSolomonDivisor(eccLength);
  const blocks = [];
  let offset = 0;
  for (let i = 0; i < blockCount; i++) {
    const dataLength = shortBlockLength - eccLength + (i < shortBlockCount ? 0 : 1);
    const block = Array.from(data.slice(offset, offset + dataLength));
    offset += dataLength;
    const ecc = reedSolomonRemainder(block, divisor);
    if (i < shortBlockCount) block.push(0);
    blocks.push(block.concat(Array.from(ecc)));
  }
  const result = [];
  for (let i = 0; i < blocks[0].length; i++) {
    for (let j = 0; j < blocks.length; j++) {
      if (i !== shortBlockLength - eccLength || j >= shortBlockCount) result.push(blocks[j][i]);
    }
  }
  return result;
}

function chooseVersion(byteLength) {
  for (let version = 1; version <= maxVersion; version++) {
    const countBits = version <= 9 ? 8 : 16;
    const neededBits = 4 + countBits + byteLength * 8;
    if (neededBits <= dataCodewords(version, 'M') * 8) return version;
  }
  throw new RangeError('Testo troppo lungo per un codice QR di livello M (massimo ' + dataCodewords(maxVersion, 'M') * 8 + ' bit).');
}

function getBit(value, index) {
  return ((value >>> index) & 1) !== 0;
}

function buildMatrix(version, codewords, forcedMask = null) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => Array(size).fill(false));
  const functions = Array.from({ length: size }, () => Array(size).fill(false));
  const setFunction = (x, y, dark) => {
    if (x < 0 || x >= size || y < 0 || y >= size) return;
    modules[y][x] = dark;
    functions[y][x] = true;
  };

  // Timing, finder e separatori, allineamento, formato, versione e modulo scuro.
  for (let i = 0; i < size; i++) {
    setFunction(6, i, i % 2 === 0);
    setFunction(i, 6, i % 2 === 0);
  }
  const drawFinder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        setFunction(cx + dx, cy + dy, distance !== 2 && distance !== 4);
      }
    }
  };
  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);
  const positions = alignmentPositions[version];
  for (let i = 0; i < positions.length; i++) {
    for (let j = 0; j < positions.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === positions.length - 1) || (i === positions.length - 1 && j === 0)) continue;
      const cx = positions[i];
      const cy = positions[j];
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) setFunction(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
  }

  const formatBits = mask => {
    const data = (errorCorrection.M << 3) | mask;
    let remainder = data;
    for (let i = 0; i < 10; i++) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
    return ((data << 10) | remainder) ^ 0x5412;
  };
  const placeFormat = (bits, target) => {
    const place = (x, y, dark) => { target[y][x] = dark; };
    for (let i = 0; i <= 5; i++) place(8, i, getBit(bits, i));
    place(8, 7, getBit(bits, 6));
    place(8, 8, getBit(bits, 7));
    place(7, 8, getBit(bits, 8));
    for (let i = 9; i < 15; i++) place(14 - i, 8, getBit(bits, i));
    for (let i = 0; i < 8; i++) place(size - 1 - i, 8, getBit(bits, i));
    for (let i = 8; i < 15; i++) place(8, size - 15 + i, getBit(bits, i));
    place(8, size - 8, true);
  };
  // Prima copia con maschera 0: riserva le posizioni del formato come moduli funzione.
  for (let i = 0; i <= 5; i++) setFunction(8, i, false);
  setFunction(8, 7, false);
  setFunction(8, 8, false);
  setFunction(7, 8, false);
  for (let i = 9; i < 15; i++) setFunction(14 - i, 8, false);
  for (let i = 0; i < 8; i++) setFunction(size - 1 - i, 8, false);
  for (let i = 8; i < 15; i++) setFunction(8, size - 15 + i, false);
  setFunction(8, size - 8, true);

  if (version >= 7) {
    let remainder = version;
    for (let i = 0; i < 12; i++) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
    const bits = (version << 12) | remainder;
    for (let i = 0; i < 18; i++) {
      const dark = getBit(bits, i);
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunction(a, b, dark);
      setFunction(b, a, dark);
    }
  }

  // Dati e correzione disposti a zig-zag dal basso a destra evitando la colonna di timing.
  let bitIndex = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < size; vertical++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vertical : vertical;
        if (!functions[y][x] && bitIndex < codewords.length * 8) {
          modules[y][x] = getBit(codewords[bitIndex >>> 3], 7 - (bitIndex & 7));
          bitIndex++;
        }
      }
    }
  }

  const maskApplies = (mask, x, y) => {
    switch (mask) {
      case 0: return (x + y) % 2 === 0;
      case 1: return y % 2 === 0;
      case 2: return x % 3 === 0;
      case 3: return (x + y) % 3 === 0;
      case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
      case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
      case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
      default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    }
  };
  const applyMask = (matrix, mask) => {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!functions[y][x] && maskApplies(mask, x, y)) matrix[y][x] = !matrix[y][x];
      }
    }
  };

  const finderAddHistory = (runLength, history) => {
    if (history[0] === 0) runLength += size;
    history.pop();
    history.unshift(runLength);
  };
  const finderCount = history => {
    const n = history[1];
    const core = n > 0 && history[2] === n && history[3] === n * 3 && history[4] === n && history[5] === n;
    return (core && history[0] >= n * 4 && history[6] >= n ? 1 : 0)
      + (core && history[6] >= n * 4 && history[0] >= n ? 1 : 0);
  };
  const finderTerminate = (runColor, runLength, history) => {
    if (runColor) {
      finderAddHistory(runLength, history);
      runLength = 0;
    }
    runLength += size;
    finderAddHistory(runLength, history);
    return finderCount(history);
  };
  const penalty = matrix => {
    let result = 0;
    const scanLine = getter => {
      for (let y = 0; y < size; y++) {
        let runColor = false;
        let runLength = 0;
        const history = [0, 0, 0, 0, 0, 0, 0];
        for (let x = 0; x < size; x++) {
          const color = getter(x, y);
          if (color === runColor) {
            runLength++;
            if (runLength === 5) result += 3;
            else if (runLength > 5) result++;
          } else {
            finderAddHistory(runLength, history);
            if (!runColor) result += finderCount(history) * 40;
            runColor = color;
            runLength = 1;
          }
        }
        result += finderTerminate(runColor, runLength, history) * 40;
      }
    };
    scanLine((x, y) => matrix[y][x]);
    scanLine((x, y) => matrix[x][y]);
    for (let y = 0; y < size - 1; y++) {
      for (let x = 0; x < size - 1; x++) {
        const color = matrix[y][x];
        if (color === matrix[y][x + 1] && color === matrix[y + 1][x] && color === matrix[y + 1][x + 1]) result += 3;
      }
    }
    let dark = 0;
    for (const row of matrix) for (const color of row) if (color) dark++;
    const total = size * size;
    result += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
    return result;
  };

  let bestMask = 0;
  let bestPenalty = Infinity;
  let bestMatrix = null;
  for (let mask = forcedMask ?? 0; mask < (forcedMask === null ? 8 : forcedMask + 1); mask++) {
    const candidate = modules.map(row => row.slice());
    applyMask(candidate, mask);
    placeFormat(formatBits(mask), candidate);
    const score = penalty(candidate);
    if (score < bestPenalty) {
      bestPenalty = score;
      bestMask = mask;
      bestMatrix = candidate;
    }
  }
  return { version, size: size, mask: bestMask, modules: bestMatrix };
}

// Codifica il testo in UTF-8 in modalità byte e restituisce la matrice dei moduli (true = scuro).
export function encodeQr(text, { level = 'M', mask = null } = {}) {
  if (typeof text !== 'string') throw new TypeError('Il testo del codice QR deve essere una stringa.');
  if (level !== 'M') throw new RangeError('Correzione d’errore non supportata: usa M.');
  if (mask !== null && (!Number.isInteger(mask) || mask < 0 || mask > 7)) throw new RangeError('Maschera QR non valida.');
  const bytes = new TextEncoder().encode(text);
  const version = chooseVersion(bytes.length);
  const data = encodeDataBytes(bytes, version);
  const codewords = addErrorCorrection(data, version);
  return buildMatrix(version, codewords, mask);
}

const escapeXml = value => String(value).replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
})[character]);

// SVG pronto per l’inserimento nella pagina, con la zona silenziosa di 4 moduli.
export function qrCodeSvg(text, { level = 'M', border = 4, label = 'Codice QR' } = {}) {
  const { size, modules } = encodeQr(text, { level });
  const total = size + border * 2;
  const segments = [];
  for (let y = 0; y < size; y++) {
    let x = 0;
    while (x < size) {
      if (!modules[y][x]) {
        x++;
        continue;
      }
      const start = x;
      while (x < size && modules[y][x]) x++;
      segments.push('M' + (start + border) + ' ' + (y + border) + 'h' + (x - start) + 'v1h-' + (x - start) + 'z');
    }
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + total + ' ' + total + '" role="img" aria-label="'
    + escapeXml(label) + '" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/>'
    + '<path d="' + segments.join('') + '" fill="#000"/></svg>';
}
