import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { captureName, samePerson } from './captures.mjs';
import { captureDevicesFromEnv } from './devices.mjs';
import { createDicomListener, dataPdus, decodeCommand, dimseStatus, encodeCommand, verificationClass } from './dicom-network.mjs';
import { dicomIdentity } from './dicom.mjs';
import { createScannerFolder } from './scanner.mjs';

const intraoral = '1.2.840.10008.5.1.4.1.1.1.3';
const explicit = '1.2.840.10008.1.2.1';
const implicit = '1.2.840.10008.1.2';
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const u16 = value => { const bytes = Buffer.alloc(2); bytes.writeUInt16LE(value); return bytes; };

// Oggetto DICOM sintetico 2×2 nella sintassi indicata.
function dataSet({ syntax = explicit, sopClass = intraoral, instance = '1.2.3.4.1', patientId = '', name = '', birthDate = '', frames,
  pixels = [0, 85, 170, 255], studyDate = '20260105' } = {}) {
  const element = (group, number, vr, value) => {
    let bytes = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
    if (bytes.length % 2) bytes = Buffer.concat([bytes, Buffer.from(vr === 'UI' ? '\0' : ' ')]);
    const wide = syntax === explicit && vr === 'OB';
    const header = Buffer.alloc(wide ? 12 : 8);
    header.writeUInt16LE(group);
    header.writeUInt16LE(number, 2);
    if (syntax === explicit) header.write(vr, 4);
    if (syntax !== explicit) header.writeUInt32LE(bytes.length, 4);
    else if (wide) header.writeUInt32LE(bytes.length, 8);
    else header.writeUInt16LE(bytes.length, 6);
    return Buffer.concat([header, bytes]);
  };
  return Buffer.concat([
    element(8, 5, 'CS', 'ISO_IR 192'), element(8, 0x16, 'UI', sopClass), element(8, 0x18, 'UI', instance), element(8, 0x20, 'DA', studyDate),
    element(8, 0x60, 'CS', 'IO'), element(0x10, 0x10, 'PN', name), element(0x10, 0x20, 'LO', patientId), element(0x10, 0x30, 'DA', birthDate),
    element(0x28, 2, 'US', u16(1)), element(0x28, 4, 'CS', 'MONOCHROME2'), ...(frames ? [element(0x28, 8, 'IS', frames)] : []),
    element(0x28, 0x10, 'US', u16(2)), element(0x28, 0x11, 'US', u16(2)), element(0x28, 0x100, 'US', u16(8)), element(0x28, 0x101, 'US', u16(8)),
    element(0x28, 0x102, 'US', u16(7)), element(0x28, 0x103, 'US', u16(0)), element(0x7fe0, 0x10, 'OB', Buffer.from(pixels)),
  ]);
}

const part = (type, body) => {
  const header = Buffer.from([type, 0, 0, 0]);
  header.writeUInt16BE(body.length, 2);
  return Buffer.concat([header, body]);
};
const frame = (type, body) => {
  const header = Buffer.alloc(6);
  header[0] = type;
  header.writeUInt32BE(body.length, 2);
  return Buffer.concat([header, body]);
};
const title = value => Buffer.from(value.padEnd(16));

function associateRequest({ calling = 'SENSORE', called = 'OPENDENTALWEB', contexts, maxLength = 16_384, application = '1.2.840.10008.3.1.1.1' }) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(maxLength);
  return frame(1, Buffer.concat([
    Buffer.from([0, 1, 0, 0]), title(called), title(calling), Buffer.alloc(32), part(0x10, Buffer.from(application)),
    ...contexts.map(({ id, abstract, transfer }) => part(0x20, Buffer.concat([Buffer.from([id, 0, 0, 0]), part(0x30, Buffer.from(abstract)),
      ...transfer.map(value => part(0x40, Buffer.from(value)))]))),
    part(0x50, part(0x51, length)),
  ]));
}

// Dispositivo simulato: apre la connessione e legge le PDU di risposta una alla volta.
function device(port) {
  const socket = createConnection({ host: '127.0.0.1', port });
  let buffer = Buffer.alloc(0);
  const waiting = [];
  const ready = [];
  let closed = false;
  socket.on('data', chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 6 && buffer.length >= 6 + buffer.readUInt32BE(2)) {
      const end = 6 + buffer.readUInt32BE(2);
      const pdu = { type: buffer[0], body: buffer.subarray(6, end) };
      buffer = buffer.subarray(end);
      if (waiting.length) waiting.shift()(pdu); else ready.push(pdu);
    }
  });
  socket.on('error', () => {});
  socket.on('close', () => { closed = true; waiting.splice(0).forEach(resolve => resolve(null)); });
  const next = () => ready.length ? Promise.resolve(ready.shift()) : closed ? Promise.resolve(null) : new Promise(resolve => waiting.push(resolve));
  const send = data => socket.write(data);
  // Ricompone la risposta anche quando arriva in più PDU.
  async function response() {
    const parts = [];
    for (;;) {
      const { type, body } = await next();
      assert.equal(type, 4);
      parts.push(body.subarray(6));
      if (body[5] & 2) return { context: body[4], pdus: parts.length, ...decodeCommand(Buffer.concat(parts)) };
    }
  }
  return {
    next, send, response,
    async open(options) {
      send(associateRequest(options));
      return next();
    },
    command(context, fields) {
      for (const pdu of dataPdus(context, encodeCommand(fields), { command: true })) send(pdu);
    },
    async store(context, data, { sopClass = intraoral, instance = '1.2.3.4.1', maxLength = 16_384 } = {}) {
      this.command(context, [[2, sopClass], [0x100, 1], [0x110, 7], [0x700, 0], [0x800, 1], [0x1000, instance]]);
      for (const pdu of dataPdus(context, data, { command: false, maxLength })) send(pdu);
      return response();
    },
  };
}

async function listener(context, options = {}) {
  const server = createDicomListener({ aeTitle: 'OPENDENTALWEB', callingAes: ['SENSORE'], onStore: () => 0, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => server.closeAll());
  return server.address().port;
}

// Server dell'app con un token API per ruolo.
async function app(context) {
  const store = createAgendaStore();
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const tokens = Object.fromEntries(['clinico', 'reception'].map(role => [role, store.apiTokens.create({ name: role, roles: [role], days: 1 }).token]));
  const call = async (path, { role = 'clinico', method = 'GET', body } = {}) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + path, { method,
      headers: { Authorization: 'Bearer ' + tokens[role], ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
    const type = response.headers.get('content-type') ?? '';
    return { status: response.status, type, data: type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer()) };
  };
  return { store, server, call };
}
const patientOf = (store, extra = {}) => store.patientRegistry.register({ firstName: 'Ada', lastName: 'D’Arco', birthDate: '1990-02-03', phone: '', reference: 'A-12', ...extra });

test('reads device identity and compares it prudently with the patient record', () => {
  const patient = { firstName: 'Niccolò', lastName: 'De Luca', birthDate: '1990-02-03' };
  const identity = { lastName: 'DE LUCA', firstName: 'NICCOLO', middleName: '', birthDate: '1990-02-03' };
  assert.ok(samePerson(identity, patient));
  assert.ok(samePerson({ ...identity, birthDate: '' }, patient));
  assert.ok(samePerson({ lastName: 'De Luca Niccolò', firstName: '', middleName: '', birthDate: '' }, patient));
  assert.equal(samePerson({ ...identity, birthDate: '1990-02-04' }, patient), false);
  assert.equal(samePerson({ ...identity, firstName: 'NICOLA' }, patient), false);
  assert.equal(captureName('a:b/c.PDF'), 'a_b_c.PDF');
  assert.equal(captureName('x'.repeat(300) + '.png').length, 160);
});

test('negotiates presentation contexts, answers C-ECHO and releases the association', async context => {
  const scu = device(await listener(context));
  const accepted = await scu.open({ contexts: [
    { id: 1, abstract: verificationClass, transfer: [implicit] }, { id: 3, abstract: intraoral, transfer: ['1.2.840.10008.1.2.4.50', implicit, explicit] },
    { id: 5, abstract: intraoral, transfer: ['1.2.840.10008.1.2.4.90'] }, { id: 7, abstract: '1.2.840.10008.5.1.4.1.1.2', transfer: [implicit] },
    { id: 9, abstract: intraoral, transfer: ['1.2.840.10008.1.2.4.70'] },
  ] });
  assert.equal(accepted.type, 2);
  assert.equal(accepted.body.toString('latin1', 4, 36), 'OPENDENTALWEB   SENSORE         ');
  const results = [];
  for (let offset = 68; offset < accepted.body.length;) {
    const end = offset + 4 + accepted.body.readUInt16BE(offset + 2);
    if (accepted.body[offset] === 0x21) results.push([accepted.body[offset + 4], accepted.body[offset + 6], accepted.body.toString('latin1', offset + 12, end)]);
    offset = end;
  }
  assert.deepEqual(results, [[1, 0, implicit], [3, 0, explicit], [5, 4, implicit], [7, 3, implicit], [9, 0, '1.2.840.10008.1.2.4.70']]);
  scu.command(1, [[2, verificationClass], [0x100, 0x30], [0x110, 9], [0x800, 0x101]]);
  const echo = await scu.response();
  assert.deepEqual([echo.context, echo.field, echo.status, echo.sopClass], [1, 0x8030, 0, verificationClass]);
  scu.command(1, [[2, verificationClass], [0x100, 0x20], [0x110, 10], [0x800, 0x101]]);
  assert.equal((await scu.response()).status, dimseStatus.unrecognizedOperation);
  scu.send(frame(5, Buffer.alloc(4)));
  assert.equal((await scu.next()).type, 6);
  assert.equal(await scu.next(), null);
});

test('rejects unknown AE titles and aborts protocol errors with the standard reasons', async context => {
  const refused = [];
  const port = await listener(context, { onRefused: entry => refused.push(entry.reason) });
  const contexts = [{ id: 1, abstract: verificationClass, transfer: [implicit] }];
  for (const [options, expected] of [[{ calling: 'ALTRO' }, [0, 1, 1, 3]], [{ called: 'SBAGLIATO' }, [0, 1, 1, 7]], [{ application: '1.2.3' }, [0, 1, 1, 2]]]) {
    const answer = await device(port).open({ contexts, ...options });
    assert.deepEqual([answer.type, [...answer.body]], [3, expected]);
  }
  assert.deepEqual(refused, [3, 7, 2]);
  const aborts = async (data, options) => {
    const scu = device(port);
    if (options) await scu.open(options);
    scu.send(data);
    const { type, body } = await scu.next();
    return [type, ...body];
  };
  assert.deepEqual(await aborts(frame(4, Buffer.from([0, 0, 0, 2, 1, 3]))), [7, 0, 0, 2, 2], 'dati prima dell’associazione');
  assert.deepEqual(await aborts(Buffer.from('GET / HTTP/1.1\r\n\r\n')), [7, 0, 0, 2, 1], 'PDU sconosciuta');
  assert.deepEqual(await aborts(Buffer.from([4, 0, 0x7f, 0xff, 0xff, 0xff]), { contexts }), [7, 0, 0, 2, 6], 'PDU troppo lunga');
  assert.equal((await device(port).open({ contexts: [{ ...contexts[0], id: 2 }] })).type, 7, 'identificativo del contesto pari');
  assert.throws(() => createDicomListener({ aeTitle: 'X', callingAes: [], onStore() {} }), /OPENDENTAL_DICOM_CALLING_AES/);
});

test('stores objects over the network: automatic match, pending queue, duplicates and status codes', async context => {
  const { store, server } = await app(context);
  const ada = patientOf(store);
  const scu = device(await listener(context, { onStore: server.captures.receiveDicom }));
  await scu.open({ maxLength: 64, contexts: [{ id: 1, abstract: intraoral, transfer: [explicit] }, { id: 3, abstract: intraoral, transfer: [implicit] }] });
  const matching = dataSet({ patientId: 'a-12', name: 'D\'ARCO^ADA', birthDate: '19900203' });
  // PDV piccoli nei due sensi: oggetto e risposta arrivano in più frammenti.
  const stored = await scu.store(1, matching, { maxLength: 40 });
  assert.deepEqual([stored.field, stored.status, stored.sopInstance], [0x8001, 0, '1.2.3.4.1']);
  assert.ok(stored.pdus > 1);
  const [document] = store.documents.list(ada.id, { editable: true });
  assert.deepEqual([document.mimeType, document.folder, document.acquiredOn, document.description], ['application/dicom', 'radiografie', '2026-01-05', 'Acquisita da SENSORE']);
  const original = Buffer.from(store.documents.get(ada.id, document.id).content);
  assert.ok(original.subarray(-matching.length).equals(matching), 'i dati restano quelli trasmessi');
  assert.equal(dicomIdentity(original).sopInstance, '1.2.3.4.1');
  assert.equal((await scu.store(1, matching)).status, 0);
  assert.equal(store.documents.list(ada.id).length, 1, 'la ritrasmissione non crea doppioni');

  // Data di nascita discordante, Implicit VR: in coda con un suggerimento.
  const doubtful = dataSet({ syntax: implicit, instance: '1.2.3.4.2', patientId: 'A-12', name: 'D\'ARCO^ADA', birthDate: '19910203' });
  assert.equal((await scu.store(3, doubtful, { instance: '1.2.3.4.2' })).status, 0);
  const [pending] = store.captures.list();
  assert.deepEqual([pending.origin, pending.devicePatientId, pending.deviceBirthDate, pending.suggestion.id], ['SENSORE', 'A-12', '1991-02-03', ada.id]);

  const status = async (data, options) => (await scu.store(1, data, options)).status;
  assert.equal(await status(dataSet({ instance: '1.2.9' }), { instance: '1.2.8' }), dimseStatus.dataSetMismatch);
  assert.equal(await status(dataSet({ frames: '2' })), dimseStatus.cannotUnderstand);
  assert.equal(await status(Buffer.from('corrotto!!')), dimseStatus.cannotUnderstand);
  assert.equal(await status(dataSet(), { sopClass: '1.2.840.10008.5.1.4.1.1.7' }), dimseStatus.classNotSupported);
  assert.equal(await status(dataSet(), { instance: 'non-uid' }), dimseStatus.invalidInstance);
  assert.equal(await status(Buffer.alloc(20 * 1024 * 1024 + 2)), dimseStatus.outOfResources);
  assert.equal(await status(matching), 0, 'l’associazione resta utilizzabile dopo gli errori');
  assert.equal(store.captures.list().length, 1);

  const receipts = store.audit.latest().filter(event => event.operation === 'documents:receive');
  assert.ok(receipts.every(event => event.actor === 'dicom:SENSORE'));
  assert.ok(receipts.some(event => event.status === 201 && event.targetId === ada.id));
});

test('the queue API previews, assigns, discards and restores with permissions, versions and audit', async context => {
  const { store, server, call } = await app(context);
  const ada = patientOf(store);
  const closed = patientOf(store, { firstName: 'Bea', reference: 'B-1' });
  store.patientRegistry.changeStatus(closed.id, 1, true);
  const base = '/api/documents/captures';
  const receive = (name, content) => server.captures.receiveScan({ name, originKey: name, content });
  const { id } = receive('foto 1.png', png);
  const pdf = receive('referto.pdf', Buffer.from('%PDF-1.4 sintetico'));
  assert.throws(() => receive('finto.png', Buffer.from('%PDF-1.4')), /non corrisponde al formato/);

  assert.equal((await call(base, { role: 'reception' })).status, 403);
  assert.equal((await call(base + '/scan', { role: 'reception', method: 'POST' })).status, 403);
  assert.equal((await call(base + '/scan', { method: 'POST' })).status, 409);
  assert.equal((await call(base + '?state=x')).status, 400);
  const { data } = await call(base);
  assert.deepEqual(data.captures.map(item => item.name), ['referto.pdf', 'foto 1.png']);
  assert.deepEqual([data.counts, data.devices], [{ pending: 2 }, { dicom: null, scanner: null }]);
  assert.equal('content' in data.captures[0], false);
  const image = await call(base + '/' + id + '?preview=1');
  assert.deepEqual([image.type, image.data.equals(png)], ['image/png', true]);

  const patch = (target, body, role) => call(base + '/' + target, { method: 'PATCH', role, body });
  assert.equal((await patch(id, { action: 'assign', version: 1, patientId: ada.id }, 'reception')).status, 403);
  assert.equal((await patch(id, { action: 'assign', version: 1, patientId: 'x' })).status, 404);
  assert.equal((await patch(id, { action: 'assign', version: 1, patientId: closed.id })).status, 409);
  assert.equal((await patch(id, { action: 'assign', version: 1, patientId: ada.id, teeth: ['99'] })).status, 400);
  assert.equal((await patch(id, { action: 'assign', version: 2, patientId: ada.id })).status, 409);
  const assigned = await patch(id, { action: 'assign', version: 1, patientId: ada.id, folder: 'foto', teeth: ['11'], acquiredOn: '2026-01-02', description: 'Sorriso' });
  assert.equal(assigned.status, 200);
  const [document] = store.documents.list(ada.id, { editable: true });
  assert.deepEqual([document.folder, document.teeth, document.acquiredOn, document.description], ['foto', ['11'], '2026-01-02', 'Sorriso']);
  assert.equal((await call(base + '/' + id)).status, 404, 'il contenuto abbinato si legge solo dalla scheda');
  assert.equal((await call(base + '?state=assigned')).data.captures[0].patientId, ada.id);
  const event = store.audit.latest().find(item => item.operation === 'documents:write' && item.status === 200);
  assert.equal(event.targetId, ada.id);
  assert.deepEqual(event.changes.stato, ['pending', 'assigned']);

  assert.equal((await patch(pdf.id, { action: 'discard', version: 1 })).status, 400);
  assert.equal((await patch(pdf.id, { action: 'discard', version: 1, reason: 'Prova di scansione' })).status, 200);
  assert.equal((await call(base + '?state=discarded')).data.captures[0].note, 'Prova di scansione');
  assert.equal((await patch(pdf.id, { action: 'restore', version: 2 })).data.counts.pending, 1);
  assert.equal((await call(base + '/' + pdf.id)).data.toString(), '%PDF-1.4 sintetico');
});

test('keeps an image in the queue when the matched patient has no room left', context => {
  const store = createAgendaStore();
  context.after(() => store.close());
  const ada = patientOf(store);
  for (let index = 0; index < 500; index++) {
    store.documents.add(ada.id, { name: index + '.png', category: 'image', mimeType: 'image/png', contentBase64: png.toString('base64') });
  }
  const content = Buffer.concat([Buffer.alloc(128), Buffer.from('DICM'), Buffer.from([2, 0, 0x10, 0]), Buffer.from('UI'), u16(20),
    Buffer.from(explicit + '\0'), dataSet({ patientId: 'A-12', name: 'D’Arco^Ada' })]);
  assert.equal(store.captures.receive({ source: 'scanner', origin: 'scanner', name: 'rx.dcm', originKey: 'rx', content }).state, 'pending');
  const [pending] = store.captures.list();
  assert.match(pending.note, /limite per paziente/);
  store.documents.edit(ada.id, store.documents.list(ada.id)[0].id, { version: 1, archived: true });
  store.captures.assign(pending.id, { version: pending.version, patientId: ada.id }, 'Prova');
  assert.equal(store.captures.counts().assigned, 1);
});

test('merging two records moves the captures already assigned', context => {
  const store = createAgendaStore();
  context.after(() => store.close());
  const source = patientOf(store);
  const target = patientOf(store, { reference: 'A-13', duplicateIds: [source.id] });
  const { id } = store.captures.receive({ source: 'scanner', origin: 'scanner', originKey: 'k', name: 'a.png', content: png });
  store.captures.assign(id, { version: 1, patientId: source.id }, 'Prova');
  store.patientMerge.merge(source.id, source.version, target.id, target.version);
  assert.equal(store.captures.get(id).patientId, target.id);
});

test('the scanner folder imports only stable regular files and moves them after the import', async context => {
  const directory = mkdtempSync(join(tmpdir(), 'odw-scanner-'));
  const outside = mkdtempSync(join(tmpdir(), 'odw-fuori-'));
  context.after(() => { for (const path of [directory, outside]) rmSync(path, { recursive: true, force: true }); });
  const { store, server, call } = await app(context);
  let clock = Date.now();
  let suspended = true;
  const folder = createScannerFolder({ directory, now: () => clock, onFile: file => suspended ? null : server.captures.receiveScan(file) });
  server.captures.connect({ scanner: folder });
  const put = (name, content) => writeFileSync(join(directory, name), content);
  put('pagina.png', png);
  put('vuoto.png', '');
  put('note.txt', 'testo');
  put('finto.png', 'non è un PNG');
  put('in-corso.png.part', png);
  mkdirSync(join(directory, 'cartella'));
  writeFileSync(join(outside, 'segreto.png'), png);
  linkSync(join(outside, 'segreto.png'), join(directory, 'hard.png'));
  let symbolic = true;
  try {
    symlinkSync(join(outside, 'segreto.png'), join(directory, 'soft.png'));
  } catch {
    symbolic = false; // Windows senza il privilegio per i link simbolici.
  }
  await folder.scan();
  clock += 1000;
  await folder.scan();
  assert.equal(store.captures.list().length, 0, 'il file non è ancora stabile');
  clock += 5000;
  await folder.scan();
  assert.equal(store.captures.list().length, 0, 'importazione sospesa');
  assert.ok(existsSync(join(directory, 'pagina.png')));

  suspended = false;
  put('finto.png', 'non è un PNG, riscritto');
  await folder.scan();
  assert.deepEqual(store.captures.list().map(item => item.name), ['pagina.png'], 'il file riscritto attende di nuovo');
  assert.equal(existsSync(join(directory, 'pagina.png')), false);
  assert.match(readdirSync(join(directory, 'importati'))[0], /^\d{8}T\d{6}-[0-9a-f]{8}-pagina\.png$/);
  clock += 5000;
  const { data } = await call('/api/documents/captures/scan', { method: 'POST' });
  const { rejected, waiting, problem } = data.devices.scanner;
  assert.deepEqual(rejected.map(item => item.name).sort(), ['finto.png', 'hard.png', 'note.txt', ...(symbolic ? ['soft.png'] : [])]);
  assert.match(rejected.find(item => item.name === 'finto.png').reason, /non corrisponde/);
  assert.deepEqual([waiting, problem], [1, '']);
  assert.ok(existsSync(join(outside, 'segreto.png')));
  assert.ok(existsSync(join(directory, 'finto.png')), 'i file rifiutati restano al loro posto');

  // Spostamento impossibile: nessuna perdita e nessun doppione, nemmeno dopo un riavvio.
  rmSync(join(directory, 'importati'), { recursive: true });
  put('importati', 'non è una cartella');
  put('seconda.png', Buffer.concat([png, Buffer.from('2')]));
  await folder.scan();
  clock += 5000;
  await folder.scan();
  assert.match(folder.status().problem, /non è stato possibile spostarli/);
  assert.ok(existsSync(join(directory, 'seconda.png')));
  const restarted = createScannerFolder({ directory, now: () => clock, after: 'delete', onFile: server.captures.receiveScan });
  await restarted.scan();
  clock += 5000;
  await restarted.scan();
  assert.equal(store.captures.list().filter(item => item.name === 'seconda.png').length, 1);
  assert.equal(existsSync(join(directory, 'seconda.png')), false);
  rmSync(directory, { recursive: true });
  await folder.scan();
  assert.match(folder.status().problem, /non è disponibile/);
});

test('reads the device configuration from the environment and stays off by default', () => {
  assert.deepEqual(captureDevicesFromEnv({ OPENDENTAL_DICOM_PORT: '', OPENDENTAL_SCANNER_DIR: '' }), { dicom: null, scanner: null });
  const { dicom } = captureDevicesFromEnv({ OPENDENTAL_DICOM_PORT: '11112', OPENDENTAL_DICOM_CALLING_AES: 'RX1, RX2' });
  assert.deepEqual(dicom, { host: '127.0.0.1', port: 11112, callingAes: ['RX1', 'RX2'], aeTitle: 'OPENDENTALWEB' });
  // Senza titoli AE valgono solo i dispositivi di Gestione.
  assert.deepEqual(captureDevicesFromEnv({ OPENDENTAL_DICOM_PORT: '11112' }).dicom.callingAes, []);
  assert.throws(() => captureDevicesFromEnv({ OPENDENTAL_DICOM_PORT: '0', OPENDENTAL_DICOM_CALLING_AES: 'RX' }), /porta TCP/);
  assert.throws(() => captureDevicesFromEnv({ OPENDENTAL_DICOM_PORT: '1', OPENDENTAL_DICOM_CALLING_AES: 'TITOLO-TROPPO-LUNGO' }), /16 caratteri/);
  assert.throws(() => captureDevicesFromEnv({ OPENDENTAL_SCANNER_AFTER: 'x' }), /move o delete/);
});
