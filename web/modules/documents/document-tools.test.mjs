import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { inflateSync } from 'node:zlib';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { apiRule, permissionsFor } from '../auth/permissions.mjs';
import { attachPatientStore } from '../patients/store.mjs';
import { attachDocumentStore } from './store.mjs';
import { tiffPreview } from './tiff.mjs';

// Disegno sintetico di 203 × 97 pixel in bianco e nero, salvato da Windows in CCITT gruppo 4 e in LZW.
const group4 = Buffer.from('SUkqADQBAAAyBgpxmQMFOMyBgpxmQMFOMyBgpxmQMFOSoM4wQM7CApyJg1jCDO6wU4QYwgzsMFOmMIM7OCnTGmRsGgnBToPGuTgp08aeTgp08aeTgp08fk4KdPGnk4Kfxp5OCn8fk4KdPH5OCn8aeTgp/H5OCn8fk4Kfx+Tgp1xvk4Kfx+Tgp/H5OCn8fk4KdrH5xkcFP6ZoEMI2IYEtaPYiIg/85B/KspBQeR8jxiBRiIiQ7tRaagiwz+VZSCg+aBKho8YiIkO7VV+DOQfyrI8I/f+tiIiQ7//zoP5VlIKDYX95jiIiQ7tEf//RyD+VZSCg2P9jYiIiQ7sL92XofyrKQUGyBWBxI4Kd8bCycFO1jaycFOGFjaycFOGFjDCycFOGFjIuBjJwU4MFjEf//gAgAgANAP4ABAABAAAAAAAAAAABBAABAAAAywAAAAEBBAABAAAAYQAAAAIBAwABAAAAAQAAAAMBAwABAAAABAAAAAYBAwABAAAAAAAAABEBBAABAAAACAAAABUBAwABAAAAAQAAABYBBAABAAAAYQAAABcBBAABAAAAKwEAABoBBQABAAAA1gEAABsBBQABAAAA3gEAACgBAwABAAAAAgAAAAAAAAAAdwEA6AMAAAB3AQDoAwAA', 'base64');
const lzw = Buffer.from('SUkqADgCAACAP+BQOCQWBvwAQmFGCDQ2HQRwQ+HwiFQmGRKMQOIxmCxSKxeORKNyGBR6FySRSiSxWLSqHSOSSaWwRAAAHyqYRQAxKZACQP9gQoPyiYRUDxOWT6DxWdySRvCWH+HT2QOCWD+nQOaxWbw2qQOk0eQxt/UkB0uEg+vv+egC0TaGxt8Um3Su02uoUmpWyFV2CxurUmsXy70mL0Gk0PCXCDRutyyux61YaBXQAWLJXHK3TMX2v2W6WfF36IYuWU3JV+2gDUX3NXPLXabV/YXTZaSNP/a0nb1+83SpZnGv/f3rR77LADg67h4G6VjU5TnYLR5rp1fj9Lk9DmX9/9eK9zCyyGeCFeLGd7zQn0ZPyUDt9Xm/Ho+/1gD29b6Z7tZb8vm/zsvs/a0v1AL6o+4jkuXArhuKqLRkIykHorBibAGso7kAHABoi3aWNkBw8MpD6KxCPJ/nOe5fn277dOSSJjucB8SoY1YAkAQbEJsYcUxXFqIxuRwck4vsdpO0CzE8PMirSfMfEAfAHo2ywByWXj+Pef8qyuz0fRZFx/serklyaAAHD4yj4KSCcyoUB0URVMDANDJcdgeuiLwom0lxmQ8vyAgUSrrAUEtMhS3twgSyLNRK1y2lixPk7yBTG9MEJPRbsNuzSBQevdC0y0ym044awIVSVQpmgUdsVUtKLtUjezUrT01e0qXVNXNcV23Ne19X8w2CmFe2JXdjVzZCXWUnFg0XZ1hV/ZiiWhaanICAAA4A/gAEAAEAAAAAAAAAAAEEAAEAAADLAAAAAQEEAAEAAABhAAAAAgEDAAEAAAABAAAAAwEDAAEAAAAFAAAABgEDAAEAAAABAAAAEQEEAAEAAAAIAAAAFQEDAAEAAAABAAAAFgEEAAEAAABhAAAAFwEEAAEAAAAvAgAAGgEFAAEAAADmAgAAGwEFAAEAAADuAgAAKAEDAAEAAAACAAAAPQEDAAEAAAABAAAAAAAAAAB3AQDoAwAAAHcBAOgDAAA=', 'base64');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const pdf = { name: 'Scheda.pdf', category: 'document', mimeType: 'application/pdf', contentBase64: Buffer.from('%PDF-1.7\n%%EOF\n').toString('base64') };
const input = (name, mimeType, category, content) => ({ name, mimeType, category, contentBase64: content.toString('base64') });
const image = name => input(name, 'image/png', 'image', png);
const signature = Buffer.concat([png, Buffer.alloc(100)]).toString('base64');
const word = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const packageOf = (...parts) => Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), Buffer.from(['[Content_Types].xml', ...parts].join('\n'))]);

function setup(context) {
  const store = createAgendaStore();
  context.after(() => store.close());
  const person = (firstName, lastName) => store.patients.create({ firstName, lastName }).id;
  return { store, ada: person('Ada', 'Demo'), bea: person('Bea', 'Demo') };
}
const listOf = (store, id) => store.documents.list(id, { editable: true, includeArchived: true });

test('shows group 4 and LZW TIFF files as the same picture and keeps other variants for download', context => {
  const pixels = preview => {
    assert.deepEqual([preview.readUInt32BE(16), preview.readUInt32BE(20)], [203, 97]);
    return inflateSync(preview.subarray(41, preview.length - 16));
  };
  const picture = pixels(tiffPreview(group4));
  assert.ok(picture.equals(pixels(tiffPreview(lzw))));
  // Bianco in alto a sinistra, nero al centro del cerchio.
  assert.deepEqual([picture[1], picture[204 * 45 + 1 + 50]], [255, 0]);
  for (let length = 0; length < group4.length; length += 7) {
    try { tiffPreview(group4.subarray(0, length)); } catch (error) { assert.ok(error instanceof TypeError, String(error)); }
  }

  const { store, ada } = setup(context);
  const shown = store.documents.add(ada, input('Scansione.tif', 'image/tiff', 'image', group4));
  assert.deepEqual([shown.mimeType, shown.category, shown.sizeBytes], ['image/tiff', 'image', group4.length]);
  assert.ok(Buffer.from(store.documents.get(ada, shown.id).content).equals(group4));
  const preview = store.documents.get(ada, shown.id, { preview: true });
  assert.deepEqual([preview.metadata.mimeType, preview.metadata.name], ['image/png', 'Scansione.png']);
  // Compressione JPEG: valida, ma non si può mostrare.
  const unknown = Buffer.from(lzw);
  const entries = unknown.readUInt32LE(4);
  for (let index = 0; index < unknown.readUInt16LE(entries); index++) {
    if (unknown.readUInt16LE(entries + 2 + index * 12) === 259) unknown.writeUInt16LE(7, entries + 10 + index * 12);
  }
  const kept = store.documents.add(ada, input('Altro.tiff', 'image/tiff', 'image', unknown));
  assert.deepEqual([kept.category, listOf(store, ada)[0].kind], ['document', 'file']);
});

test('accepts WebP, Word and Excel, rejecting macros and mismatched contents', context => {
  const { store, ada } = setup(context);
  const add = (...values) => store.documents.add(ada, input(...values));
  add('Foto.webp', 'image/webp', 'image', Buffer.from('RIFF\0\0\0\0WEBPVP8 '));
  add('Lettera.docx', word, 'document', packageOf('word/document.xml'));
  add('Conti.xls', 'application/vnd.ms-excel', 'document', Buffer.from('d0cf11e0a1b11ae100', 'hex'));
  assert.deepEqual(listOf(store, ada).map(item => item.kind).sort(), ['file', 'file', 'photo']);
  for (const content of [packageOf('xl/workbook.xml'), packageOf('word/document.xml', 'word/vbaProject.bin'), Buffer.from('testo')]) {
    assert.throws(() => add('Lettera.docx', word, 'document', content), /non corrisponde al formato/);
  }
  assert.throws(() => add('Lettera.docm', word, 'document', packageOf('word/document.xml')), /estensione/);
  assert.throws(() => add('Foto.webp', 'image/webp', 'image', Buffer.from('RIFF\0\0\0\0WAVE')), TypeError);
});

test('rebuilds the tables of a previous archive once, keeping rows, links and new limits', context => {
  const db = new DatabaseSync(':memory:');
  context.after(() => db.close());
  const patient = attachPatientStore(db).create({ firstName: 'Ada', lastName: 'Demo' }).id;
  db.exec(`CREATE TABLE patient_documents (id TEXT PRIMARY KEY NOT NULL, patient_id TEXT NOT NULL REFERENCES patients(id), name TEXT NOT NULL,
      category TEXT NOT NULL, mime_type TEXT NOT NULL CHECK (mime_type IN ('application/pdf', 'image/png', 'image/jpeg')),
      size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880 AND size_bytes = length(content)), created_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1, content BLOB NOT NULL, folder TEXT NOT NULL DEFAULT 'altro', description TEXT NOT NULL DEFAULT '',
      archived_at TEXT, acquired_on TEXT NOT NULL DEFAULT '', teeth TEXT NOT NULL DEFAULT '[]', annotations TEXT NOT NULL DEFAULT '[]', scale TEXT) STRICT;
    CREATE TABLE patient_document_dicom (document_id TEXT PRIMARY KEY NOT NULL REFERENCES patient_documents(id) ON DELETE CASCADE,
      content BLOB NOT NULL CHECK (length(content) BETWEEN 1 AND 5242880)) STRICT;
    CREATE TABLE linked (document_id TEXT NOT NULL REFERENCES patient_documents(id))`);
  const insert = db.prepare(`INSERT INTO patient_documents (id, patient_id, name, category, mime_type, size_bytes, created_at, version, content, folder, teeth)
    VALUES (?, ?, ?, ?, ?, ?, '2026-01-01T00:00:00Z', 3, ?, ?, '["11"]')`);
  insert.run('a', patient, 'a.dcm', 'image', 'image/png', png.length, png, 'radiografie');
  insert.run('b', patient, 'b.pdf', 'document', 'application/pdf', 5, Buffer.from('%PDF-'), 'referti');
  insert.run('c', patient, 'c.png', 'image', 'image/png', png.length, png, 'altro');
  db.prepare('INSERT INTO patient_document_dicom VALUES (?, ?)').run('a', Buffer.alloc(700, 1));
  db.exec("INSERT INTO linked VALUES ('a')");
  for (let turn = 0; turn < 2; turn++) {
    const documents = attachDocumentStore(db);
    assert.deepEqual(documents.list(patient, { editable: true }).map(({ id, kind, mimeType, sizeBytes, version, teeth }) => [id, kind, mimeType, sizeBytes, version, teeth]), [
      ['c', 'photo', 'image/png', png.length, 3, ['11']], ['b', 'document', 'application/pdf', 5, 3, ['11']], ['a', 'radiograph', 'application/dicom', 700, 3, ['11']]]);
    assert.equal(documents.get(patient, 'a').content.length, 700);
  }
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.throws(() => db.exec("INSERT INTO linked VALUES ('x')"), /FOREIGN KEY/);
  const big = Buffer.alloc(6 * 1024 ** 2);
  big.write('%PDF-');
  attachDocumentStore(db).add(patient, { ...pdf, contentBase64: big.toString('base64') });
  // Il contenuto resta l'ultima colonna: l'elenco non deve scorrere i file.
  assert.equal(db.prepare('PRAGMA table_info(patient_documents)').all().at(-1).name, 'content');
});

test('stores time, provider and type, and signs the note until it changes', context => {
  const { store, ada } = setup(context);
  store.availability.addProvider('Dott.ssa Demo');
  const [provider] = store.availability.providers();
  const { id } = store.documents.add(ada, { ...pdf, acquiredOn: '2026-01-02', acquiredTime: '09:30', providerId: provider.id });
  const item = () => listOf(store, ada)[0];
  assert.deepEqual([item().acquiredTime, item().providerId, item().kind], ['09:30', provider.id, 'document']);
  assert.equal(store.documents.edit(ada, id, { version: 1, kind: 'radiograph', acquiredTime: '', providerId: null }), 'updated');
  assert.deepEqual([item().acquiredTime, item().providerId, item().kind], [undefined, undefined, 'radiograph']);
  for (const wrong of [{ acquiredTime: '25:00' }, { providerId: 'x' }, { kind: 'x' }]) {
    assert.throws(() => store.documents.edit(ada, id, { version: 2, ...wrong }), TypeError);
  }

  const sign = (version, note, value) => store.documents.setSignature(ada, id, { version, note, signature: value }, 'Prova');
  assert.throws(() => sign(2, 'Letto', { signer: 'Ada Demo', imageBase64: png.toString('base64') }), /Aggiungi la firma/);
  assert.equal(sign(2, 'Letto', { signer: 'Ada Demo', imageBase64: signature }), 'updated');
  assert.equal(sign(2, 'Letto', null), 'stale');
  assert.deepEqual([item().note, item().signature, store.documents.getSignature(ada, id).signature.valid], ['Letto', 'valid', true]);
  sign(3, 'Letto e corretto');
  assert.deepEqual([item().signature, store.documents.getSignature(ada, id).signature.valid], ['changed', false]);
  sign(4, 'Letto');
  assert.equal(store.documents.getSignature(ada, id).signature.valid, true);
  sign(5, '', null);
  assert.deepEqual([item().note, item().signature, store.documents.getSignature(ada, id).signature], [undefined, undefined, null]);
});

test('moves documents and whole mounts to another record with their tasks', context => {
  const { store, ada, bea } = setup(context);
  const first = store.documents.add(ada, image('a.png'));
  const second = store.documents.add(ada, image('b.png'));
  const task = store.tasks.create({ title: 'Controlla', documentId: first.id }, 'Prova');
  assert.deepEqual([task.patientId, store.tasks.list({ documentId: first.id }).length, store.tasks.list({ documentId: second.id }).length], [ada, 1, 0]);
  assert.throws(() => store.tasks.create({ title: 'Altro', documentId: first.id, patientId: bea }, 'Prova'), /altro paziente/);
  const move = (id, body) => store.documentMoves.document(ada, id, body);
  assert.throws(() => move(first.id, { version: 9, patientId: bea }), { status: 409 });
  assert.throws(() => move(first.id, { version: 1, patientId: ada }), TypeError);
  assert.throws(() => move(first.id, { version: 1, patientId: 'x' }), { status: 404 });
  move(first.id, { version: 1, patientId: bea });
  assert.deepEqual([listOf(store, ada).map(item => item.name), listOf(store, bea).map(item => item.name), store.tasks.get(task.id).patientId],
    [['b.png'], ['a.png'], bea]);

  const mount = store.mounts.create(ada, { title: 'Controllo', layout: 'bitewing-4' });
  const { version } = store.mounts.update(ada, mount.id, { version: 1, slots: [second.id, null, null, null] });
  assert.throws(() => move(second.id, { version: 2, patientId: bea }), /montaggio/);
  store.documentMoves.mount(ada, mount.id, { version, patientId: bea });
  assert.deepEqual([listOf(store, ada).length, store.mounts.list(ada).length, store.mounts.list(bea)[0].slots[0]], [0, 0, second.id]);

  const consent = store.documents.sign(ada, { template: 'privacy', signer: 'Ada Demo', signatureBase64: signature }, { patientName: 'Ada Demo' });
  assert.throws(() => move(consent.documentId, { version: 1, patientId: bea }), /consenso/);
});

test('copies the studio forms into a record', context => {
  const { store, ada } = setup(context);
  const forms = store.documentForms;
  const id = forms.create({ ...pdf, folder: 'amministrativi' });
  assert.throws(() => forms.create({ ...pdf, folder: 'x' }), TypeError);
  assert.equal(forms.insert(ada, id).name, pdf.name);
  assert.equal(listOf(store, ada)[0].folder, 'amministrativi');
  forms.update(id, { version: 1, active: false });
  assert.deepEqual([forms.list().length, forms.list({ activeOnly: true }).length], [1, 0]);
  assert.throws(() => forms.insert(ada, id), { status: 404 });
  assert.throws(() => forms.remove(id, 1), { status: 409 });
  forms.remove(id, 2);
  assert.deepEqual([forms.list().length, listOf(store, ada).length], [0, 1]);
});

test('serves history, moves and signatures over HTTP and separates creation and export', async context => {
  const { store, ada, bea } = setup(context);
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const call = async (path, method = 'GET', body) => {
    const response = await fetch(origin + '/api/patients/' + path, { method, headers: { Origin: origin, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }) });
    return { status: response.status, data: response.headers.get('content-type').startsWith('application/json') ? await response.json() : null };
  };
  const base = ada + '/documents';
  const { data } = await call(base + '?include=edit', 'POST', pdf);
  const { id } = data.documents[0];
  assert.deepEqual(data.providers, []);
  assert.equal((await call(`${base}/${id}`, 'PATCH', { version: 1, description: 'Esito' })).status, 200);
  assert.equal((await call(`${base}/${id}/signature`, 'PATCH', { version: 2, note: 'Letto', signature: { signer: 'Ada', imageBase64: signature } })).data.signature.valid, true);
  assert.equal((await call(`${base}/${id}/signature?image=1`)).status, 200);
  assert.equal((await call(`${base}/${id}/move`, 'POST', { version: 3, patientId: bea })).status, 200);
  assert.equal((await call(`${base}/${id}/history`)).status, 404);
  const { events } = (await call(`${bea}/documents/${id}/history`)).data;
  assert.deepEqual(events.map(event => [event.kind, ...Object.keys(event.changes)].slice(0, 2)), [
    ['changed', 'paziente'], ['changed', 'note'], ['changed', 'description'], ['created', 'id']]);

  const uuid = '11111111-1111-4111-8111-111111111111';
  const functions = (path, method) => apiRule(`/api/patients/${uuid}/documents${path}`, method).functions;
  assert.deepEqual([functions('', 'POST'), functions('/forms', 'POST'), functions('/mounts/' + uuid, 'POST'), functions('/mounts', 'POST')],
    [['documents:create'], ['documents:create'], ['documents:create'], []]);
  assert.deepEqual(functions(`/${uuid}/move`, 'POST'), ['documents:archive', 'documents:create']);
  assert.ok(['documents:create', 'documents:export'].every(name => permissionsFor(['clinico']).includes(name) && !permissionsFor(['reception']).includes(name)));
});
