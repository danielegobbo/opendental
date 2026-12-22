import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { formatLength, insertPoint, lineLength, moveEntry, pointsOf, thinned, withPoints } from '../agenda/public/image-drawing.mjs';
import { builtinLayouts } from '../agenda/public/mount-layouts.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const picture = { name: 'Radiografia.png', category: 'image', mimeType: 'image/png', contentBase64: png };
const scale = { value: 12.5, units: 'mm', decimals: 1 };
const points = [{ x: .1, y: .1 }, { x: .5, y: .1 }, { x: .5, y: .4 }];
const drawings = [
  { kind: 'line', points, color: '#ff0000' }, { kind: 'pen', points }, { kind: 'polygon', points, color: '#00ff00' },
  { kind: 'text', x: .2, y: .3, text: 'Nota', size: .05, background: '#000000', color: '#ffffff' }, { kind: 'point', x: 1, y: 0, color: '#0000ff' },
];

async function demo(context) {
  const store = createAgendaStore();
  const [patient, other] = ['Ana', 'Bia'].map(firstName => store.patients.create({ firstName, lastName: 'Demo' }));
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const call = async (path, method = 'GET', body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/patients/${path}?include=annotations`,
      { method, headers: { 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  };
  return { store, patient, other, call };
}

test('keeps strokes, colors, text style and the measuring scale of an image', async context => {
  const { store, patient, call } = await demo(context);
  const { id } = store.documents.add(patient.id, picture);
  const path = `${patient.id}/documents/${id}`;
  assert.deepEqual(await call(path, 'PATCH', { version: 1, annotations: drawings, scale }), { status: 200, data: { version: 2, annotations: drawings, scale } });
  // Senza indicarla la scala resta; null la toglie.
  assert.deepEqual((await call(path, 'PATCH', { version: 2, annotations: [] })).data, { version: 3, annotations: [], scale });
  assert.deepEqual((await call(path, 'PATCH', { version: 3, annotations: [], scale: null })).data, { version: 4, annotations: [] });

  const { version } = store.documents.imageDefaults.get();
  store.documents.imageDefaults.save({ brightness: 100, contrast: 100, invert: false, scale, version });
  assert.deepEqual(store.documents.getView(patient.id, id).defaultScale, scale);
  assert.equal(store.documents.imageDefaults.save({ brightness: 90, contrast: 100, invert: false, version: version + 1 }).scale.value, 12.5);
  assert.equal(Object.hasOwn(store.documents.getView(patient.id, store.documents.add(patient.id, { ...picture, folder: 'radiografie' }).id).view, 'scale'), false);

  const [line, , polygon, text] = drawings;
  for (const invalid of [{ ...line, color: 'red' }, { ...line, points: [points[0]] }, { ...line, points: [points[0], points[0]] },
    { ...line, points: [{ x: 2, y: 0 }, points[0]] }, { ...line, points: Array(501).fill(points).flat() }, { ...line, points: 'x' },
    { ...polygon, points: points.slice(1) }, { ...text, size: .5 }, { ...text, background: '' }, { kind: 'arrow', points }, null]) {
    assert.equal((await call(path, 'PATCH', { version: 4, annotations: [invalid] })).status, 400, JSON.stringify(invalid)?.slice(0, 80));
  }
  const long = { kind: 'pen', points: Array.from({ length: 500 }, (_, index) => ({ x: index / 1000, y: .1234 })) };
  assert.equal((await call(path, 'PATCH', { version: 4, annotations: Array(11).fill(long) })).status, 400);
  for (const invalid of [{ ...scale, value: 0 }, { ...scale, units: '' }, { ...scale, decimals: 6 }, 3]) {
    assert.equal((await call(path, 'PATCH', { version: 4, annotations: [], scale: invalid })).status, 400);
  }
  assert.equal((await call(path, 'PATCH', { version: 4, annotations: Array(10).fill(long) })).status, 200);
});

test('draws over a mount with the version shared with its slots', async context => {
  const { store, patient, other, call } = await demo(context);
  const mount = store.mounts.create(patient.id, { title: 'Controllo', layout: 'periapical-4' });
  const path = `${patient.id}/documents/mounts/${mount.id}`;
  assert.deepEqual((await call(path)).data, { version: 1, annotations: [] });
  assert.deepEqual((await call(path, 'PATCH', { version: 1, annotations: drawings, scale })).data, { version: 2, annotations: drawings, scale });
  assert.equal((await call(path, 'PATCH', { version: 1, annotations: [] })).status, 409);
  assert.equal((await call(path, 'PATCH', { annotations: [] })).status, 400);
  assert.equal((await call(path, 'DELETE')).status, 405);
  assert.equal((await call(`${other.id}/documents/mounts/${mount.id}`)).status, 404);
  assert.throws(() => store.mounts.update(patient.id, mount.id, { version: 1, slots: [null, null, null, null] }), { status: 409 });
  store.mounts.update(patient.id, mount.id, { version: 2, slots: [null, null, null, null] });
  assert.equal(store.mounts.getAnnotations(patient.id, mount.id).annotations.length, drawings.length);
  // Le misure degli schemi iniziali non cambiano: i disegni dei montaggi già salvati ci fanno conto.
  assert.deepEqual([builtinLayouts['periapical-4'].design.width, builtinLayouts['periapical-4'].design.height], [996, 756]);
  assert.deepEqual([builtinLayouts['fmx-18'].design.width, builtinLayouts['fmx-18'].design.height], [3456, 1128]);
});

test('moves, measures and edits the points of a drawing', () => {
  const size = { width: 200, height: 100 };
  const old = { kind: 'line', x: 0, y: 0, endX: .3, endY: .8, color: '#ff0000' };
  assert.equal(lineLength(old, size), 100);
  assert.equal(lineLength({ kind: 'line', points }, size), 110);
  assert.equal(formatLength(100, scale), '8,0 mm');
  assert.equal(formatLength(100, null), '100 pixel');
  assert.deepEqual(withPoints(old, points), { kind: 'line', points, color: '#ff0000' });
  // Il disegno si ferma al bordo senza deformarsi.
  assert.deepEqual(pointsOf(moveEntry(old, .9, -.5)), [{ x: .7, y: 0 }, { x: 1, y: .8 }]);
  assert.deepEqual(moveEntry({ kind: 'text', x: .5, y: .5, text: 'a' }, .1, .1), { kind: 'text', x: .6, y: .6, text: 'a' });
  const { entry, index } = insertPoint({ kind: 'line', points }, { x: .5, y: .3 }, size);
  assert.deepEqual([index, entry.points.length, entry.points[2]], [2, 4, { x: .5, y: .3 }]);
  const many = Array.from({ length: 2000 }, (_, position) => position);
  const less = thinned(many);
  assert.deepEqual([less.length, less[0], less.at(-1)], [500, 0, 1999]);
});
