import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { attachPatientStore } from '../patients/store.mjs';
import { attachDocumentStore } from './store.mjs';

const pdfBytes = Buffer.from('%PDF-1.7\n%%EOF\n');
const pdf = { name: 'Scheda fittizia.pdf', category: 'document', mimeType: 'application/pdf', contentBase64: pdfBytes.toString('base64') };
const mib = 1024 ** 2;

function openDocuments(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const patients = attachPatientStore(db);
  const first = patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const second = patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  return { documents: attachDocumentStore(db), first, second };
}

test('returns only metadata in list and add and scopes bytes by patient', t => {
  const { documents, first, second } = openDocuments(t);
  const added = documents.add(first, pdf);
  assert.deepEqual(added, {
    id: added.id, name: pdf.name, category: pdf.category, mimeType: pdf.mimeType,
    sizeBytes: pdfBytes.length, createdAt: added.createdAt,
  });
  assert.deepEqual(documents.list(first), [added]);
  assert.deepEqual(documents.list(second), []);
  const read = documents.get(first, added.id);
  assert.deepEqual(read.metadata, added);
  assert.deepEqual(Buffer.from(read.content), pdfBytes);
  assert.equal(documents.get(second, added.id), null);
  assert.throws(() => documents.add('unknown', pdf), /FOREIGN KEY constraint failed/);
});

test('accepts PNG and JPEG signatures with case-insensitive extensions', t => {
  const { documents, first } = openDocuments(t);
  for (const [mime, name, bytes] of [
    ['image/png', 'Esempio.PNG', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
    ['image/jpeg', 'Esempio.JPEG', [0xff, 0xd8, 0xff, 0xd9]],
    ['image/jpeg', 'Esempio.jpg', [0xff, 0xd8, 0xff, 0xd9]],
  ]) {
    const added = documents.add(first, { name, category: 'image', mimeType: mime, contentBase64: Buffer.from(bytes).toString('base64') });
    assert.equal(added.name, name);
    assert.equal(added.mimeType, mime);
  }
});

test('rejects mismatched type and signature, unsafe filenames and noncanonical Base64', t => {
  const { documents, first } = openDocuments(t);
  for (const invalid of [
    { mimeType: 'image/png' }, { category: 'image' },
    { mimeType: 'image/svg+xml', name: 'Immagine.svg', category: 'image' },
    { name: '../bozza.pdf' }, { name: '..\\bozza.pdf' }, { name: 'bozza.pdf\n' },
    { name: 'bozza:1.pdf' }, { name: '.pdf' }, { name: 'bozza.png' }, { name: 'b'.repeat(157) + '.pdf' },
    { contentBase64: Buffer.from('fake').toString('base64') },
    { contentBase64: 'JVBERi1=' }, { contentBase64: 'JVBERi0' }, { contentBase64: 'JVBE Ri0=' },
  ]) {
    assert.throws(() => documents.add(first, { ...pdf, ...invalid }), TypeError);
  }
  assert.deepEqual(documents.list(first), []);
});

test('enforces decoded size and per-patient file count and storage limits', t => {
  const { documents, first, second } = openDocuments(t);
  for (let index = 0; index < 50; index++) documents.add(first, pdf);
  assert.throws(() => documents.add(first, pdf), /50 allegati/);
  assert.equal(documents.list(first).length, 50);

  const maxBytes = Buffer.alloc(5 * mib);
  pdfBytes.copy(maxBytes);
  const atLimit = { ...pdf, contentBase64: maxBytes.toString('base64') };
  const aboveLimit = { ...pdf, contentBase64: Buffer.concat([maxBytes, Buffer.alloc(1)]).toString('base64') };
  assert.throws(() => documents.add(second, aboveLimit), /5 MiB/);
  for (let index = 0; index < 5; index++) documents.add(second, atLimit);
  assert.throws(() => documents.add(second, pdf), /25 MiB/);
  assert.deepEqual(documents.list(second).map(row => row.sizeBytes), Array(5).fill(5 * mib));
});
