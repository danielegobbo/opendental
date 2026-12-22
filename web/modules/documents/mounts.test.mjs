import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { builtinLayouts, fillText, generateDesign, imageItems } from '../agenda/public/mount-layouts.mjs';
import { readDesign } from './mount-layouts.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const picture = (name = 'Rx.png') => ({ name, category: 'image', mimeType: 'image/png', contentBase64: png });

function open(context) {
  const store = createAgendaStore();
  context.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo', birthDate: '1990-02-03' });
  const add = (body = {}) => store.documents.add(patient.id, { ...picture(), ...body }).id;
  const document = id => store.documents.list(patient.id, { editable: true, includeArchived: true }).find(item => item.id === id);
  return { store, patient, add, document };
}

test('generates every layout of the desktop inside its own mount', () => {
  const size = { width: 640, height: 480 };
  const counts = { 'fmx-horizontal': 18, 'fmx-vertical': 18, 'bitewing-horizontal': 4, 'bitewing-vertical': 4, compare: 2, blank: 0, grid: 6 };
  for (const [kind, count] of Object.entries(counts)) {
    const design = generateDesign(kind, { ...size, columns: 3, rows: 2 });
    assert.deepEqual(readDesign(design), design, kind);
    assert.equal(imageItems(design).length, count, kind);
    // Nessuna casella ne copre un'altra.
    for (const [index, a] of design.items.entries()) for (const b of design.items.slice(index + 1)) {
      assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, `${kind}: ${JSON.stringify([a, b])}`);
    }
  }
  const full = generateDesign('fmx-horizontal', size);
  assert.deepEqual([full.width, full.height], [4000, 1440]);
  assert.equal(new Set(imageItems(full).slice(4).flatMap(item => item.teeth)).size, 28);
  assert.match(full.items.at(-1).text, /\{paziente\}/);
  assert.throws(() => generateDesign('grid', size), TypeError);
  assert.throws(() => generateDesign('fmx-horizontal', { width: 640, height: NaN }), TypeError);
  for (const { design } of Object.values(builtinLayouts)) assert.deepEqual(readDesign(design), design);
  assert.equal(fillText('{paziente} {altro}!', { paziente: 'Demo Ana' }), 'Demo Ana !');
});

test('edits, orders and removes studio layouts without touching existing mounts', context => {
  const { store, patient } = open(context);
  const { layouts } = store.mounts;
  assert.deepEqual(layouts.list().map(layout => layout.id), ['fmx-18', 'bitewing-4', 'periapical-4', 'grid-6']);
  const design = generateDesign('compare', { width: 640, height: 480 });
  const scale = { value: 20, units: 'mm', decimals: 1 };
  layouts.save({ name: ' Confronto ', folder: 'foto', design, scale });
  const own = layouts.list().at(-1);
  assert.deepEqual([own.name, own.folder, own.scale, own.version], ['Confronto', 'foto', scale, 1]);
  layouts.save({ id: own.id, version: 1, move: -1 });
  assert.equal(layouts.list()[3].id, own.id);
  const mount = store.mounts.create(patient.id, { title: 'Prima e dopo', layout: own.id });
  assert.deepEqual([mount.folder, mount.design, mount.layoutName], ['foto', design, 'Confronto']);
  assert.deepEqual(store.mounts.getAnnotations(patient.id, mount.id).scale, scale);
  assert.throws(() => layouts.save({ id: own.id, version: 9, name: 'X', folder: 'foto', design }), { status: 409 });
  layouts.save({ id: own.id, version: 1, name: 'Altro', folder: 'foto', design: { ...design, items: [] } });
  layouts.save({ id: own.id, version: 2, remove: true });
  assert.equal(layouts.find(own.id), null);
  assert.deepEqual([store.mounts.list(patient.id)[0].design, store.mounts.list(patient.id)[0].layoutName], [design, 'Confronto']);
  assert.throws(() => layouts.save({ id: own.id, version: 3, remove: true }), { status: 404 });

  const [cell] = design.items;
  const text = { x: 0, y: 0, width: 50, height: 50, text: 'Nota', size: 20 };
  for (const items of [[{ ...cell, x: 1000 }], [{ ...cell, width: 1.5 }], [{ ...cell, teeth: ['99'] }], [{ ...cell, rotate: 45 }], [{ ...text, text: '{altro}' }],
    [{ ...text, text: ' ' }], [{ ...text, size: 4 }], Array(61).fill(cell), 'x', [null]]) {
    assert.throws(() => readDesign({ ...design, items }), TypeError, JSON.stringify(items)?.slice(0, 80));
  }
  for (const change of [{ width: 50 }, { width: 12_000, height: 12_000 }, { background: 'nero' }, { textBackground: '' }]) assert.throws(() => readDesign({ ...design, ...change }), TypeError);
  assert.throws(() => layouts.save({ name: 'X', folder: 'inesistente', design }), TypeError);
});

test('copies the teeth of the cell unless they were changed by hand, and keeps archived images', context => {
  const { store, patient, add, document } = open(context);
  const mount = store.mounts.create(patient.id, { title: 'Bite', layout: 'bitewing-4' });
  const [plain, marked] = [add(), add({ teeth: ['11'] })];
  const change = body => store.mounts.update(patient.id, mount.id, { version: store.mounts.list(patient.id).find(item => item.id === mount.id).version, ...body });
  change({ slots: [plain, marked, null, null] });
  assert.deepEqual([document(plain).teeth, document(marked).teeth], [['16', '17', '46', '47'], ['11']]);
  change({ slots: [null, marked, plain, null] });
  assert.deepEqual(document(plain).teeth, ['24', '25', '34', '35']);

  // Un'immagine archiviata resta nel montaggio e non ne blocca il salvataggio, ma non entra in uno nuovo.
  store.documents.edit(patient.id, plain, { version: document(plain).version, archived: true });
  assert.deepEqual(change({ title: 'Bitewing', slots: [null, marked, plain, null] }).slots, [null, marked, plain, null]);
  assert.deepEqual(change({ slots: [null, marked, null, null], unmounted: [plain] }).unmounted, [plain]);
  const second = store.mounts.create(patient.id, { title: 'Altro', layout: 'bitewing-4' });
  assert.throws(() => store.mounts.update(patient.id, second.id, { version: 1, slots: [plain, null, null, null] }), TypeError);
  assert.throws(() => change({ unmounted: [marked] }), TypeError, 'già in una casella');
  assert.throws(() => change({ unmounted: [plain, plain] }), TypeError);
});

test('keeps information, positions and drawings while the layout changes', context => {
  const { store, patient, add } = open(context);
  store.availability.addProvider('Dott.ssa Demo');
  const [provider] = store.mounts.providers();
  const mount = store.mounts.create(patient.id, { title: 'Serie', layout: 'periapical-4' });
  assert.match(mount.time, /^\d\d:\d\d$/);
  const id = add();
  const info = { date: '2026-01-15', time: '09:30', folder: 'foto', providerId: provider.id, note: 'Controllo\nannuale' };
  const saved = store.mounts.update(patient.id, mount.id, { version: 1, info, slots: [id, null, null, null], placements: [{ zoom: 1.5, x: .1, y: 0 }, { zoom: 2, x: 0, y: 0 }, null, null] });
  assert.deepEqual([saved.date, saved.time, saved.folder, saved.providerId, saved.note], Object.values(info));
  assert.deepEqual(saved.fields, { paziente: 'Demo Ana', nascita: '1990-02-03', data: '2026-01-15', titolo: 'Serie', operatore: provider.name, studio: saved.fields.studio });
  assert.deepEqual(saved.placements, [{ zoom: 1.5, x: .1, y: 0 }, null, null, null], 'una casella vuota non ha posizione');
  for (const wrong of [{ date: '2999-01-01' }, { date: '2026-02-30' }, { time: '25:00' }, { folder: 'inesistente' }, { providerId: 'x' }, { note: 'a'.repeat(2001) }]) {
    assert.throws(() => store.mounts.update(patient.id, mount.id, { version: 2, info: wrong }), TypeError, JSON.stringify(wrong).slice(0, 60));
  }
  assert.throws(() => store.mounts.update(patient.id, mount.id, { version: 2, placements: [{ zoom: 9, x: 0, y: 0 }, null, null, null] }), TypeError);

  store.mounts.annotate(patient.id, mount.id, { version: 2, annotations: [{ kind: 'point', x: .5, y: .25 }, { kind: 'text', x: .5, y: .5, text: 'A', size: .1 }] });
  const design = { ...saved.design, width: saved.design.width * 2, items: saved.design.items.slice(0, 2) };
  assert.throws(() => store.mounts.update(patient.id, mount.id, { version: 3, design }), TypeError, 'le caselle non corrispondono');
  const changed = store.mounts.update(patient.id, mount.id, { version: 3, design, slots: [null, id] });
  assert.deepEqual([changed.slots, changed.placements], [[null, id], [null, null]]);
  // I disegni restano sugli stessi pixel.
  assert.deepEqual(store.mounts.getAnnotations(patient.id, mount.id).annotations.map(({ x, y }) => [x, y]), [[.25, .25], [.25, .5]]);
  assert.throws(() => store.mounts.remove(patient.id, mount.id, 1), { status: 409 });
  store.mounts.remove(patient.id, mount.id, 4);
  assert.deepEqual([store.mounts.list(patient.id), store.documents.list(patient.id).length], [[], 1]);
});

test('fills free cells in sequence with new files and turns them as the cell asks', async context => {
  const { store, patient } = open(context);
  store.mounts.layouts.save({ name: 'Bite', folder: 'radiografie', design: generateDesign('bitewing-horizontal', { width: 640, height: 480 }) });
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise(resolve => server.close(resolve)));
  const call = async (path, method, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/patients/${patient.id}/documents/mounts${path}`,
      { method, headers: { 'Content-Type': 'application/json' }, ...(body && { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  };
  const mount = store.mounts.create(patient.id, { title: 'Bite', layout: store.mounts.layouts.list().at(-1).id });
  const first = await call('/' + mount.id, 'POST', { version: 1, start: 2, files: [picture('a.png'), picture('b.png'), picture('c.png')] });
  assert.equal(first.status, 201, JSON.stringify(first.data));
  const files = new Map(store.documents.list(patient.id, { editable: true }).map(item => [item.id, item]));
  assert.deepEqual(first.data.mounts[0].slots.map(id => files.get(id)?.name), ['c.png', undefined, 'a.png', 'b.png']);
  const placed = files.get(first.data.mounts[0].slots[2]);
  assert.deepEqual([placed.view.rotation, placed.folder, placed.teeth], [180, 'radiografie', ['26', '27', '36', '37']]);
  assert.equal(files.get(first.data.mounts[0].slots[0]).view, undefined);
  const { data: { mounts: [full] } } = await call('/' + mount.id, 'POST', { version: 2, files: [picture('d.png'), picture('e.png')] });
  assert.deepEqual([full.slots.filter(Boolean).length, full.unmounted.length], [4, 1]);
  // Un rifiuto non lascia file a metà.
  assert.equal((await call('/' + mount.id, 'POST', { version: 2, files: [picture()] })).status, 409);
  assert.equal((await call('/' + mount.id, 'POST', { version: 3, start: 9, files: [picture()] })).status, 400);
  assert.equal((await call('/' + mount.id, 'POST', { version: 3, files: [{ ...picture(), category: 'document' }] })).status, 400);
  assert.equal(store.documents.list(patient.id).length, 5);
  assert.equal((await call('/' + mount.id, 'DELETE')).status, 400);
  const removed = await call('/' + mount.id + '?version=3', 'DELETE');
  assert.deepEqual([removed.status, removed.data.mounts], [200, []]);
});
