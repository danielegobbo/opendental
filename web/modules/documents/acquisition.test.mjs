import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { imagesToPdf } from '../agenda/public/image-pdf.mjs';
import { placeRect, tileRects } from '../agenda/public/image-windows.mjs';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { apiRule } from '../auth/permissions.mjs';
import { createAcquisitions } from './acquisitions.mjs';
import { createScannerGroup } from './scanner.mjs';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function element(group, number, vr, value) {
  let bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
  if (bytes.length % 2) bytes = Buffer.concat([bytes, Buffer.from(vr === 'UI' ? '\0' : ' ')]);
  const header = Buffer.alloc(vr === 'OB' ? 12 : 8);
  header.writeUInt16LE(group);
  header.writeUInt16LE(number, 2);
  header.write(vr, 4);
  if (vr === 'OB') header.writeUInt32LE(bytes.length, 8); else header.writeUInt16LE(bytes.length, 6);
  return Buffer.concat([header, bytes]);
}
const u16 = value => Buffer.from([value & 255, value >> 8]);
// Radiografia DICOM sintetica 2×2 con i dati del paziente indicati dal dispositivo.
function dicom(instance, { patientId = '', name = '', birthDate = '' } = {}) {
  const body = Buffer.concat([
    element(8, 0x16, 'UI', '1.2.840.10008.5.1.4.1.1.1.3'), element(8, 0x18, 'UI', instance), element(8, 0x60, 'CS', 'IO'),
    element(0x10, 0x10, 'PN', name), element(0x10, 0x20, 'LO', patientId), element(0x10, 0x30, 'DA', birthDate),
    element(0x28, 2, 'US', u16(1)), element(0x28, 4, 'CS', 'MONOCHROME2'), element(0x28, 0x10, 'US', u16(2)), element(0x28, 0x11, 'US', u16(2)),
    element(0x28, 0x100, 'US', u16(8)), element(0x28, 0x101, 'US', u16(8)), element(0x28, 0x102, 'US', u16(7)), element(0x28, 0x103, 'US', u16(0)),
    element(0x7fe0, 0x10, 'OB', Buffer.from([0, 85, 170, 255])),
  ]);
  const meta = Buffer.concat([element(2, 2, 'UI', '1.2.840.10008.5.1.4.1.1.1.3'), element(2, 3, 'UI', instance), element(2, 0x10, 'UI', '1.2.840.10008.1.2.1')]);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(meta.length);
  return Buffer.concat([Buffer.alloc(128), Buffer.from('DICM'), element(2, 0, 'UL', length), meta, body]);
}

function setup(context) {
  const store = createAgendaStore();
  context.after(() => store.close());
  const ada = store.patients.create({ firstName: 'Ada', lastName: 'Demo', birthDate: '1990-02-03' }).id;
  const bea = store.patients.create({ firstName: 'Bea', lastName: 'Demo' }).id;
  const device = body => { store.imagingDevices.save(body); return store.imagingDevices.list().at(-1); };
  let count = 0;
  const scan = (name = `foto-${++count}.png`, more = {}) => store.captures.receive({ source: 'scanner', origin: 'scanner', originKey: name, name, content: png, ...more });
  const main = { id: 'folder:', name: 'Cartella dello scanner', kind: 'folder', source: '', folder: 'altro' };
  const start = (body = {}) => store.acquisitions.start({ patientId: ada, device: main, actor: 'Dott. Demo', owner: 'u1', ...body });
  const files = id => store.documents.list(id, { editable: true, includeArchived: true });
  return { store, ada, bea, device, scan, start, files };
}

test('configures devices with order, versions and unique sources', context => {
  const { store, device } = setup(context);
  const sensor = device({ name: ' Sensore ', kind: 'dicom', source: 'RX1', folder: 'radiografie' });
  const glass = device({ name: 'Piano', kind: 'folder', source: 'Studio 1', folder: 'altro' });
  assert.deepEqual([sensor.name, sensor.active, glass.version], ['Sensore', true, 1]);
  const refuse = (body, pattern) => assert.throws(() => store.imagingDevices.save(body), pattern);
  refuse({ name: 'X', kind: 'dicom', source: 'RX1', folder: 'altro' }, /titolo AE/);
  refuse({ name: 'X', kind: 'folder', source: 'studio 1', folder: 'altro' }, /sottocartella/);
  for (const source of ['../fuori', 'a/b', 'a\\b', 'importati', 'CON', '.nascosta']) refuse({ name: 'X', kind: 'folder', source, folder: 'altro' }, TypeError);
  refuse({ name: 'X', kind: 'dicom', source: '', folder: 'altro' }, TypeError);
  refuse({ name: 'X', kind: 'dicom', source: 'RX2', folder: 'inesistente' }, TypeError);
  refuse({ id: glass.id, version: 9, active: false }, /è cambiato/);
  store.imagingDevices.save({ id: glass.id, version: 1, move: -1 });
  assert.deepEqual(store.imagingDevices.list().map(item => item.name), ['Piano', 'Sensore']);
  store.imagingDevices.save({ id: sensor.id, version: 1, active: false });
  // Un titolo AE della configurazione disattivato in Gestione non torna utilizzabile.
  assert.deepEqual(store.imagingDevices.usable({ callingAes: ['RX1', 'RX9'], scanner: true }).map(item => item.name), ['Piano', 'RX9', 'Cartella dello scanner']);
  assert.equal(store.imagingDevices.match('dicom', 'rx1'), null);
  store.imagingDevices.save({ id: sensor.id, version: 2, remove: true });
  assert.equal(store.imagingDevices.list().length, 1);
});

test('files received during an acquisition enter the open chart, earlier ones wait in the queue', context => {
  const { store, ada, bea, scan, start, files } = setup(context);
  assert.equal(scan().state, 'pending');
  const session = start({ folder: 'referti' });
  const old = scan('vecchio.png', { seenAt: Date.now() - 5000 });
  assert.equal(old.state, 'pending');
  const result = scan('nuovo.png');
  assert.deepEqual([result.state, result.patientId, result.actor], ['assigned', ada, 'Dott. Demo']);
  assert.deepEqual(files(ada).map(item => [item.name, item.folder]), [['nuovo.png', 'referti']]);
  assert.deepEqual(store.acquisitions.poll(session.id, ada).received.map(item => item.name), ['nuovo.png']);
  // Un solo utente per dispositivo; lo stesso utente riparte da capo e la prima acquisizione finisce.
  assert.throws(() => start({ patientId: bea, owner: 'u2' }), /altro utente/);
  start({ patientId: bea });
  assert.throws(() => store.acquisitions.poll(session.id, ada), error => error.status === 410);
  assert.equal(scan().patientId, bea);
});

test('stops by itself without signs of life or arrivals', context => {
  const { store, ada } = setup(context);
  let clock = 1_000_000;
  const sessions = createAcquisitions({ registry: store.patients, mounts: store.mounts, isFolder: () => true, now: () => clock });
  const device = { id: 'x', name: 'X', kind: 'folder', source: '', folder: 'altro' };
  const claim = () => sessions.claim({ kind: 'folder', source: '', seenAt: clock });
  const first = sessions.start({ patientId: ada, device, actor: 'A', owner: 'a' });
  clock += 80_000;
  sessions.poll(first.id, ada);
  clock += 80_000;
  assert.ok(claim());
  clock += 20_000;
  assert.equal(claim(), null);
  const second = sessions.start({ patientId: ada, device, actor: 'A', owner: 'b' });
  for (let minute = 0; minute < 15; minute++) { clock += 60_000; sessions.poll(second.id, ada); }
  clock += 1000;
  assert.throws(() => sessions.poll(second.id, ada), /terminata/);
});

test('images whose device data name another person never enter the acquisition', context => {
  const { store, ada, start, files } = setup(context);
  const sensor = { id: 'dicom:RX1', name: 'RX1', kind: 'dicom', source: 'RX1', folder: 'radiografie' };
  const session = start({ device: sensor });
  const send = (instance, identity) => store.captures.receive({ source: 'dicom', origin: 'RX1', originKey: instance, content: dicom(instance, identity) });
  assert.equal(send('1.2.3.1', { name: 'Rossi^Bea' }).state, 'pending');
  assert.equal(send('1.2.3.2', { birthDate: '19800101' }).state, 'pending');
  assert.equal(send('1.2.3.3', { name: 'Demo^Ada', birthDate: '19900203' }).state, 'assigned');
  // Senza dati del paziente vale la scheda aperta.
  assert.equal(send('1.2.3.4').state, 'assigned');
  // Rimasta in coda da prima e trasmessa di nuovo: entra nella scheda; già abbinata: solo un avviso.
  store.acquisitions.stop(session.id, ada);
  assert.equal(send('1.2.3.5').state, 'pending');
  const again = start({ device: sensor });
  assert.equal(send('1.2.3.5').state, 'assigned');
  assert.equal(send('1.2.3.5').document, undefined);
  assert.match(store.acquisitions.poll(again.id, ada).problems[0].message, /già stata ricevuta/);
  assert.equal(files(ada).length, 3);
  assert.equal(store.captures.counts().pending, 2);
});

test('fills mount cells in sequence, repeats a shot and leaves the rest unmounted', context => {
  const { store, ada, scan, start } = setup(context);
  const mount = store.mounts.create(ada, { title: 'Bite', layout: 'bitewing-4' });
  const current = () => store.mounts.list(ada).find(item => item.id === mount.id);
  const session = start({ mountId: mount.id, slot: 1 });
  const ids = [1, 2].map(() => scan().document.id);
  assert.deepEqual(current().slots, [null, ids[0], ids[1], null]);
  const { index, view } = store.acquisitions.retake(session.id, ada);
  assert.deepEqual([index, view.next, current().unmounted], [2, 2, [ids[1]]]);
  const repeated = scan().document.id;
  assert.equal(current().slots[2], repeated);
  // Dopo l'ultima casella si torna alla prima libera; finite le caselle l'immagine resta non montata.
  const last = [1, 2, 3].map(() => scan().document.id);
  assert.deepEqual(current().slots, [last[1], ids[0], repeated, last[0]]);
  assert.deepEqual(current().unmounted, [ids[1], last[2]]);
  assert.equal(store.acquisitions.poll(session.id, ada).next, null);
  assert.throws(() => store.acquisitions.select(session.id, ada, 9), TypeError);
  assert.throws(() => start({ mountId: 'assente' }), /Montaggio non trovato/);
});

test('watches device subfolders and keeps files seen before the start out of the chart', async context => {
  const directory = mkdtempSync(join(tmpdir(), 'odw-acq-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const { store, ada, device, files } = setup(context);
  const glass = device({ name: 'Piano', kind: 'folder', source: 'piano', folder: 'referti' });
  const server = createAgendaServer(store);
  const group = createScannerGroup({ directory, folders: server.captures.folders, onFile: server.captures.receiveScan, settleMs: 0 });
  server.captures.connect({ scanner: group });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const call = async (method, query = '', body) => {
    const response = await fetch(`${origin}/api/patients/${ada}/documents/acquisition${query}`, { method, headers: { origin, 'content-type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }) });
    return [response.status, await response.json()];
  };
  await group.scan();
  assert.ok(existsSync(join(directory, 'piano')));
  writeFileSync(join(directory, 'piano', 'prima.png'), png);
  assert.deepEqual((await call('GET'))[1].devices.map(item => item.name), ['Piano', 'Cartella dello scanner']);
  const [status, { acquisition }] = await call('POST', '', { deviceId: glass.id });
  assert.equal(status, 201);
  writeFileSync(join(directory, 'piano', 'dopo.png'), png);
  writeFileSync(join(directory, 'altrove.png'), png);
  const poll = async () => (await call('GET', '?id=' + acquisition.id))[1].acquisition;
  const events = store.audit.latest().length;
  for (let turn = 0; turn < 3; turn++) await poll();
  assert.deepEqual((await poll()).received.map(item => item.name), ['dopo.png']);
  assert.deepEqual(files(ada).map(item => [item.name, item.folder, item.description]), [['dopo.png', 'referti', 'Acquisita da Piano']]);
  assert.deepEqual(store.captures.list().map(item => item.name).sort(), ['altrove.png', 'prima.png']);
  // Nel registro solo i tre arrivi, non il segno di vita della pagina.
  assert.equal(store.audit.latest().length - events, 3);
  const arrival = store.audit.latest().find(event => event.operation === 'documents:receive' && event.targetId === ada);
  assert.deepEqual(arrival.changes['avviata da'], [null, 'Demo locale']);
  assert.equal((await call('PATCH', '', { id: acquisition.id, action: 'retake' }))[0], 400);
  assert.equal((await call('DELETE', '?id=' + acquisition.id))[0], 200);
  assert.equal((await call('GET', '?id=' + acquisition.id))[0], 410);
  assert.equal((await call('POST', '', { deviceId: 'dicom:RX1' }))[0], 409);
  assert.equal(server.captures.allows('RX1', false), false);
  mkdirSync(join(directory, 'vuota'));
});

test('requires permissions and remembers the list of each user', context => {
  const { store } = setup(context);
  const patient = '/api/patients/00000000-0000-4000-8000-000000000001/documents/acquisition';
  assert.equal(apiRule(patient, 'POST').functions[0], 'documents:create');
  assert.match(apiRule(patient, 'GET').permission, /^documents:/);
  assert.equal(apiRule('/api/documents/preferences', 'PUT').permission, 'documents:read');
  assert.match(apiRule('/api/tables/imaging-devices', 'PUT').permission, /^tables:/);
  const { documentPreferences: preferences } = store;
  assert.deepEqual(preferences.get('a'), { grouped: true, thumbnails: true, collapsed: [] });
  preferences.save('a', { grouped: true, thumbnails: false, collapsed: ['foto', 'foto'] });
  assert.deepEqual(preferences.get('a'), { grouped: true, thumbnails: false, collapsed: ['foto'] });
  assert.deepEqual(preferences.get('b').collapsed, []);
  assert.throws(() => preferences.save('a', { grouped: 1, thumbnails: true, collapsed: [] }), TypeError);
  assert.throws(() => preferences.save('a', { grouped: true, thumbnails: true, collapsed: ['<x>'] }), TypeError);
});

test('places windows on the screen and joins pages in a valid PDF', () => {
  const screen = { left: 100, top: 20, width: 1600, height: 900 };
  assert.deepEqual(placeRect('half-right', screen), { left: 900, top: 20, width: 800, height: 900 });
  assert.deepEqual(placeRect('bottom-left', screen), { left: 100, top: 470, width: 800, height: 450 });
  assert.deepEqual(tileRects(3, screen).map(item => [item.left, item.top]), [[100, 20], [900, 20], [100, 470]]);
  assert.deepEqual(tileRects(0, screen), []);

  const data = Buffer.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
  const pdf = Buffer.from(imagesToPdf([{ data, width: 1000, height: 1400 }, { data, width: 1400, height: 1000 }])).toString('latin1');
  assert.match(pdf, /^%PDF-1\.\d/);
  assert.match(pdf, /\/Count 2/);
  const start = Number(/startxref\n(\d+)/.exec(pdf)[1]);
  assert.ok(pdf.startsWith('xref', start));
  // Ogni riga della tabella porta all'inizio del proprio oggetto.
  const offsets = [...pdf.slice(start).matchAll(/(\d{10}) 00000 n/g)].map(match => Number(match[1]));
  assert.ok(offsets.length >= 8);
  for (const [index, offset] of offsets.entries()) assert.ok(pdf.startsWith(index + 1 + ' 0 obj', offset));
});
