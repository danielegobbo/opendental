import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { cropView, flipView, neutralView, turnView, viewBounds } from '../agenda/public/image-view.mjs';
import { dicomIdentity, dicomPreview } from './dicom.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const picture = { name: 'Radiografia.png', category: 'image', mimeType: 'image/png', contentBase64: png };
const adjusted = { rotation: 90, flipped: true, crop: { x: .1, y: .2, width: .5, height: .6 }, brightness: 120, contrast: 90, invert: true };

async function demo(context) {
  const store = createAgendaStore();
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' });
  const other = store.patients.create({ firstName: 'Bia', lastName: 'Demo' });
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = `http://127.0.0.1:${server.address().port}/api/patients/`;
  const call = async (path, method = 'GET', body) => {
    const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  };
  return { store, patient, other, call };
}

test('saves image adjustments beside the unchanged file, with one version shared with the annotations', async context => {
  const { store, patient, other, call } = await demo(context);
  const { id } = store.documents.add(patient.id, picture);
  const path = `${patient.id}/documents/${id}`;
  assert.deepEqual((await call(path + '?include=view')).data, { version: 1, annotations: [], view: neutralView });
  assert.deepEqual(await call(path + '?include=view', 'PATCH', { version: 1, view: adjusted }), { status: 200, data: { version: 2, view: adjusted } });
  assert.equal((await call(path + '?include=view', 'PATCH', { version: 1, view: neutralView })).status, 409);
  assert.equal((await call(path + '?include=annotations', 'PATCH', { version: 2, annotations: [{ kind: 'point', x: .5, y: .5 }] })).status, 200);
  const { data } = await call(path + '?include=view');
  assert.deepEqual([data.version, data.view, data.annotations.length], [3, adjusted, 1]);
  assert.equal(Buffer.from(store.documents.get(patient.id, id).content).toString('base64'), png);
  assert.equal((await call(`${other.id}/documents/${id}?include=view`, 'PATCH', { version: 3, view: neutralView })).status, 404);

  const listed = async () => (await call(`${patient.id}/documents?include=edit`)).data.documents[0];
  assert.deepEqual((await listed()).view, adjusted);
  assert.equal(Object.hasOwn((await call(`${patient.id}/documents`)).data.documents[0], 'view'), false);
  assert.deepEqual((await call(`${patient.id}/clinical/summary`)).data.images[0].view, adjusted);
  // Tornando all'originale non resta nessuna regolazione.
  assert.equal((await call(path + '?include=view', 'PATCH', { version: 3, view: neutralView })).status, 200);
  assert.equal(Object.hasOwn(await listed(), 'view'), false);

  for (const change of [{ rotation: 360 }, { rotation: 1.5 }, { flipped: 1 }, { brightness: 49 }, { contrast: 201 }, { invert: null }, { crop: undefined },
    { crop: { x: .6, y: 0, width: .5, height: 1 } }, { crop: { x: 0, y: 0, width: 0, height: 1 } }, { crop: { x: 0, y: '0', width: 1, height: 1 } }]) {
    assert.equal((await call(path + '?include=view', 'PATCH', { version: 4, view: { ...adjusted, ...change } })).status, 400, JSON.stringify(change));
  }
  const pdf = store.documents.add(patient.id, { name: 'Scheda.pdf', category: 'document', mimeType: 'application/pdf', contentBase64: Buffer.from('%PDF-1.7').toString('base64') });
  assert.equal((await call(`${patient.id}/documents/${pdf.id}?include=view`)).status, 415);
});

test('gives new radiographs the studio defaults and leaves photos and DICOM files alone', async context => {
  const { store, patient } = await demo(context);
  const { imageDefaults } = store.documents;
  const initial = imageDefaults.get();
  assert.deepEqual(initial, { brightness: 100, contrast: 100, invert: false, scale: null, version: 1 });
  assert.deepEqual(imageDefaults.save({ brightness: 110, contrast: 140, invert: false, version: 1 }), { brightness: 110, contrast: 140, invert: false, scale: null, version: 2 });
  assert.throws(() => imageDefaults.save(initial), { status: 409 });
  assert.throws(() => imageDefaults.save({ ...initial, version: 2, contrast: 10 }), TypeError);
  const view = file => store.documents.getView(patient.id, store.documents.add(patient.id, file).id).view;
  assert.deepEqual(view({ ...picture, folder: 'radiografie' }), { ...neutralView, brightness: 110, contrast: 140 });
  assert.deepEqual(view({ ...picture, folder: 'foto' }), neutralView);
  assert.deepEqual(view({ name: 'Rx.dcm', category: 'image', mimeType: 'application/dicom', folder: 'radiografie',
    contentBase64: dicom({ pixels: Buffer.from([0, 85, 170, 255]) }).toString('base64') }), neutralView);
});

test('keeps the cropped part in place while the image turns or flips', () => {
  const crop = { x: .1, y: .2, width: .3, height: .5 };
  const view = { ...neutralView, crop };
  const near = (actual, expected) => {
    for (const [key, value] of Object.entries(expected)) assert.ok(Math.abs(actual[key] - value) < 1e-4, key + ' ' + actual[key]);
  };
  near(turnView(view, 1).crop, { x: .3, y: .1, width: .5, height: .3 });
  near(turnView(view, 2).crop, { x: .6, y: .3, width: .3, height: .5 });
  near(turnView(turnView(view, 1), 3).crop, crop);
  assert.equal(turnView(turnView(view, 1), 3).rotation, 0);
  near(flipView(view).crop, { x: .6, y: .2, width: .3, height: .5 });
  assert.deepEqual(flipView(flipView({ ...neutralView, rotation: 30 })), { ...neutralView, rotation: 30 });
  assert.equal(flipView({ ...neutralView, rotation: 30 }).rotation, 330);
  near(cropView(view, { x: .5, y: 0, width: .5, height: .5 }).crop, { x: .25, y: .2, width: .15, height: .25 });
  near(viewBounds({ ...neutralView, rotation: 90 }, 400, 100), { x: 0, y: 0, width: 100, height: 400 });
  near(viewBounds({ ...neutralView, rotation: 90, crop: { x: .5, y: 0, width: .5, height: .25 } }, 400, 100), { x: 50, y: 0, width: 50, height: 100 });
});

// --- File DICOM sintetici, non compressi e compressi.
const u16 = value => { const bytes = Buffer.alloc(2); bytes.writeUInt16LE(value); return bytes; };
const u32 = value => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes; };
const words = values => Buffer.concat(values.map(u16));
const even = (bytes, fill = 0) => bytes.length % 2 ? Buffer.concat([bytes, Buffer.from([fill])]) : bytes;
const item = content => Buffer.concat([Buffer.from([0xfe, 0xff, 0x00, 0xe0]), u32(even(content).length), even(content)]);

function dicom({ syntax = '1.2.840.10008.1.2.1', photo = 'MONOCHROME2', samples = 1, planar, frames, width = 2, height = 2, allocated = 8,
  stored = allocated, pixels, fragments, table = Buffer.alloc(0) }) {
  const element = (group, number, vr, value) => {
    const bytes = even(Buffer.from(value), vr === 'UI' ? 0 : 32);
    return Buffer.concat([u16(group), u16(number), Buffer.from(vr), vr === 'OB' ? Buffer.concat([u16(0), u32(bytes.length)]) : u16(bytes.length), bytes]);
  };
  const short = (number, value) => element(0x28, number, 'US', u16(value));
  return Buffer.concat([
    Buffer.alloc(128), Buffer.from('DICM'), element(2, 0x10, 'UI', syntax), element(0x10, 0x10, 'PN', 'DEMO^ANA'),
    short(2, samples), element(0x28, 4, 'CS', photo), ...(planar === undefined ? [] : [short(6, planar)]),
    ...(frames ? [element(0x28, 8, 'IS', String(frames))] : []), short(0x10, height), short(0x11, width),
    short(0x100, allocated), short(0x101, stored), short(0x102, stored - 1), short(0x103, 0),
    ...(fragments ? [Buffer.from([0xe0, 0x7f, 0x10, 0, 0x4f, 0x42, 0, 0]), u32(0xffffffff), item(table), ...fragments.map(item),
      Buffer.from([0xfe, 0xff, 0xdd, 0xe0]), u32(0)] : [element(0x7fe0, 0x10, 'OB', pixels)]),
  ]);
}

// Righe del PNG senza il byte di filtro, sempre zero.
function pixelsOf(file) {
  const preview = dicomPreview(file);
  const [width, height, channels] = [preview.readUInt32BE(16), preview.readUInt32BE(20), preview[25] === 2 ? 3 : 1];
  const rows = inflateSync(preview.subarray(41, 41 + preview.readUInt32BE(33)));
  return Array.from({ length: height }, (_, y) => [...rows.subarray(y * (width * channels + 1) + 1, (y + 1) * (width * channels + 1))]).flat();
}

// Codificatore JPEG lossless di prova, scritto dalla specifica: una tabella con codici di 5 bit per le 17 categorie.
function encodeLossless(values, { width, height, samples = 1, precision, predictor = 1, restartRows = 0 }) {
  const segment = (marker, body) => { const length = Buffer.alloc(2); length.writeUInt16BE(body.length + 2); return Buffer.concat([Buffer.from([0xff, marker]), length, body]); };
  const be = value => [value >> 8, value & 255];
  const ids = Array.from({ length: samples }, (_, index) => index + 1);
  const scan = [];
  let bits = '';
  const flush = () => {
    bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, '1');
    for (let index = 0; index < bits.length; index += 8) {
      const byte = parseInt(bits.slice(index, index + 8), 2);
      scan.push(byte, ...(byte === 255 ? [0] : []));
    }
    bits = '';
  };
  const at = (x, y, channel) => values[(y * width + x) * samples + channel];
  for (let y = 0; y < height; y++) {
    const fresh = y === 0 || (restartRows && y % restartRows === 0);
    if (fresh && y) { flush(); scan.push(0xff, 0xd0 + (y / restartRows - 1) % 8); }
    for (let x = 0; x < width; x++) for (const channel of ids.keys()) {
      const [a, b, c] = [x ? at(x - 1, y, channel) : 0, y ? at(x, y - 1, channel) : 0, x && y ? at(x - 1, y - 1, channel) : 0];
      const predicted = fresh ? (x ? a : 2 ** (precision - 1)) : !x ? b
        : [a, b, c, a + b - c, a + ((b - c) >> 1), b + ((a - c) >> 1), (a + b) >> 1][predictor - 1];
      let difference = (at(x, y, channel) - predicted) & 0xffff;
      if (difference > 32768) difference -= 65536;
      const size = difference === 32768 ? 16 : Math.abs(difference).toString(2).length * (difference ? 1 : 0);
      bits += size.toString(2).padStart(5, '0');
      if (size && size < 16) bits += (difference > 0 ? difference : difference + 2 ** size - 1).toString(2).padStart(size, '0');
    }
  }
  flush();
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]), segment(0xc4, Buffer.from([0, 0, 0, 0, 0, 17, ...Array(11).fill(0), ...Array(17).keys()])),
    ...(restartRows ? [segment(0xdd, Buffer.from(be(restartRows * width)))] : []),
    segment(0xc3, Buffer.from([precision, ...be(height), ...be(width), samples, ...ids.flatMap(id => [id, 0x11, 0])])),
    segment(0xda, Buffer.from([samples, ...ids.flatMap(id => [id, 0]), predictor, 0, 0])), Buffer.from(scan), Buffer.from([0xff, 0xd9]),
  ]);
}

const lossless = '1.2.840.10008.1.2.4.70';

test('decodes lossless JPEG radiographs with every predictor, restarts, 16 bits and colour', () => {
  const [width, height] = [13, 9];
  // Valori sintetici con salti ampi, per usare anche le categorie alte.
  const samples = Array.from({ length: width * height }, (_, index) => (index * 7919 + (index % 5) * 30011) % 4096);
  const plain = pixelsOf(dicom({ width, height, allocated: 16, stored: 12, pixels: words(samples) }));
  for (const predictor of [1, 2, 3, 4, 5, 6, 7]) for (const restartRows of [0, 2]) {
    const file = dicom({ syntax: lossless, width, height, allocated: 16, stored: 12,
      fragments: [encodeLossless(samples, { width, height, precision: 12, predictor, restartRows })] });
    assert.deepEqual(pixelsOf(file), plain, `predittore ${predictor}, riavvio ${restartRows}`);
  }
  const extreme = [0, 65535, 32768, 0];
  assert.deepEqual(pixelsOf(dicom({ syntax: lossless, allocated: 16, fragments: [encodeLossless(extreme, { width: 2, height: 2, precision: 16 })] })), [0, 255, 128, 0]);
  const color = [255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30];
  assert.deepEqual(pixelsOf(dicom({ syntax: '1.2.840.10008.1.2.4.57', photo: 'RGB', samples: 3, planar: 0,
    fragments: [encodeLossless(color, { width: 2, height: 2, samples: 3, precision: 8, predictor: 4 })] })), color);
});

test('decodes RLE, colour, planar and multi-frame files and shows the first frame', () => {
  const color = [255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30];
  const planes = [0, 1, 2].flatMap(channel => [0, 1, 2, 3].map(index => color[index * 3 + channel]));
  assert.deepEqual(pixelsOf(dicom({ photo: 'RGB', samples: 3, planar: 0, pixels: Buffer.from(color) })), color);
  assert.deepEqual(pixelsOf(dicom({ photo: 'RGB', samples: 3, planar: 1, pixels: Buffer.from(planes) })), color);
  assert.deepEqual(pixelsOf(dicom({ photo: 'YBR_FULL', samples: 3, planar: 0, pixels: Buffer.from([76, 85, 255, 128, 128, 128, 0, 128, 128, 255, 128, 128]) })),
    [254, 0, 0, 128, 128, 128, 0, 0, 0, 255, 255, 255]);
  assert.deepEqual(pixelsOf(dicom({ frames: 2, pixels: Buffer.from([1, 2, 3, 4, 9, 9, 9, 9]) })), [1, 2, 3, 4]);
  assert.throws(() => dicomPreview(dicom({ frames: 3, pixels: Buffer.from([1, 2, 3, 4, 9, 9, 9, 9]) })), TypeError);

  const rle = (...segments) => {
    const header = Buffer.alloc(64);
    header.writeUInt32LE(segments.length);
    let offset = 64;
    segments.forEach((segment, index) => { header.writeUInt32LE(offset, 4 + index * 4); offset += segment.length; });
    return Buffer.concat([header, ...segments.map(segment => Buffer.from(segment))]);
  };
  const syntax = '1.2.840.10008.1.2.5';
  // 254 ripete tre volte; 128 non produce nulla.
  const first = rle([128, 254, 7, 0, 200]);
  const second = rle([3, 1, 1, 1, 1, 0]);
  assert.deepEqual(pixelsOf(dicom({ syntax, fragments: [first] })), [7, 7, 7, 200]);
  // Con 16 bit il primo segmento porta i byte più significativi.
  assert.deepEqual(pixelsOf(dicom({ syntax, allocated: 16, fragments: [rle([3, 0, 128, 255, 1, 0], [253, 0])] })), [0, 128, 254, 1]);
  assert.deepEqual(pixelsOf(dicom({ syntax, frames: 2, fragments: [first, second] })), [7, 7, 7, 200]);
  const offsets = Buffer.concat([u32(0), u32(even(first).length + 8)]);
  assert.deepEqual(pixelsOf(dicom({ syntax, frames: 2, table: offsets, fragments: [first, second] })), [7, 7, 7, 200]);
  assert.throws(() => dicomPreview(dicom({ syntax, fragments: [rle([0, 7])] })), TypeError);
  assert.throws(() => dicomPreview(dicom({ syntax, fragments: [first.subarray(0, 40)] })), TypeError);
});

test('passes baseline JPEG frames through and rejects damaged, oversized or unsupported files', async context => {
  const syntax = '1.2.840.10008.1.2.4.50';
  const jpeg = (width, height, marker = 0xc0) => Buffer.from([0xff, 0xd8, 0xff, marker, 0, 11, 8, 0, height, 0, width, 1, 1, 0x11, 0,
    0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x55, 0xff, 0xd9]);
  const file = dicom({ syntax, fragments: [jpeg(2, 2)] });
  assert.deepEqual(dicomPreview(file), jpeg(2, 2));
  assert.equal(dicomIdentity(file).lastName, 'DEMO');
  assert.throws(() => dicomPreview(dicom({ syntax, fragments: [jpeg(3, 2)] })), /non valido/);
  assert.throws(() => dicomPreview(dicom({ syntax, fragments: [jpeg(2, 2, 0xc2)] })), /non è supportata/);
  assert.throws(() => dicomPreview(dicom({ syntax, photo: 'MONOCHROME1', fragments: [jpeg(2, 2)] })), TypeError);
  assert.throws(() => dicomPreview(dicom({ syntax: '1.2.840.10008.1.2.4.90', fragments: [jpeg(2, 2)] })), TypeError);
  const whole = encodeLossless([1, 2, 3, 4], { width: 2, height: 2, precision: 8 });
  assert.throws(() => dicomPreview(dicom({ syntax: lossless, width: 60_000, height: 60_000, fragments: [whole] })), /non è supportata/);
  assert.throws(() => dicomPreview(dicom({ syntax: lossless, fragments: [whole.subarray(0, -6)] })), TypeError);

  const { store, patient } = await demo(context);
  const { id } = store.documents.add(patient.id, { name: 'Panoramica.dcm', category: 'image', mimeType: 'application/dicom', contentBase64: file.toString('base64') });
  assert.deepEqual(Buffer.from(store.documents.get(patient.id, id).content), file);
  const { metadata } = store.documents.get(patient.id, id, { preview: true });
  assert.deepEqual([metadata.mimeType, metadata.name], ['image/jpeg', 'Panoramica.jpg']);
});
