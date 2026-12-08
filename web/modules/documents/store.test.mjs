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

const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const signaturePng = Buffer.concat([pngHeader, Buffer.alloc(200, 1)]).toString('base64');

test('files documents in folders, edits descriptions and archives without deleting', t => {
  const { documents, first } = openDocuments(t);
  const xray = documents.add(first, { ...pdf, folder: 'referti', description: ' Referto fittizio ' });
  const other = documents.add(first, pdf);
  let [listed] = documents.list(first, { editable: true }).filter(item => item.id === xray.id);
  assert.equal(listed.folder, 'referti');
  assert.equal(listed.description, 'Referto fittizio');
  assert.equal(documents.list(first, { editable: true }).find(item => item.id === other.id).folder, 'altro');
  assert.throws(() => documents.add(first, { ...pdf, folder: 'segreti' }), TypeError);
  assert.throws(() => documents.add(first, { ...pdf, description: 'x'.repeat(501) }), TypeError);

  assert.equal(documents.edit(first, xray.id, { version: 1, archived: true, folder: 'radiografie' }), 'updated');
  assert.deepEqual(documents.list(first).map(item => item.id), [other.id]);
  assert.deepEqual(documents.list(first, { editable: true }).map(item => item.id), [other.id]);
  [listed] = documents.list(first, { editable: true, includeArchived: true }).filter(item => item.id === xray.id);
  assert.equal(listed.folder, 'radiografie');
  assert.match(listed.archivedAt, /^\d{4}-\d\d-\d\dT/);
  assert.ok(documents.get(first, xray.id), 'archived files stay readable');
  assert.throws(() => documents.edit(first, xray.id, { version: 2, archived: 'no' }), TypeError);
  assert.equal(documents.edit(first, xray.id, { version: 2, archived: false }), 'updated');
  assert.equal(documents.list(first).length, 2);
});

test('records a signed consent with the exact text, its SHA-256 and the signature image', async t => {
  const { documents, first, second } = openDocuments(t);
  assert.deepEqual(documents.templates().map(item => item.id), ['trattamento', 'privacy', 'radiografie']);
  const consent = documents.sign(first, { template: 'trattamento', signer: ' Ana Demo ', signatureBase64: signaturePng },
    { patientName: 'Ana Demo', actor: 'Clinico demo' });
  assert.match(consent.text, /^Io sottoscritto\/a Ana Demo, per il paziente Ana Demo,/);
  assert.match(consent.textSha256, /^[0-9a-f]{64}$/);
  const { createHash } = await import('node:crypto');
  assert.equal(consent.textSha256, createHash('sha256').update(consent.text).digest('hex'));
  assert.deepEqual(documents.consents(first), [consent]);
  assert.deepEqual(documents.consents(second), []);
  const image = documents.list(first, { editable: true }).find(item => item.id === consent.documentId);
  assert.equal(image.folder, 'consensi');
  assert.equal(image.mimeType, 'image/png');
  for (const invalid of [
    { template: 'sconosciuto' }, { signer: ' ' }, { signatureBase64: pdf.contentBase64 },
    { signatureBase64: pngHeader.toString('base64') },
  ]) {
    assert.throws(() => documents.sign(first, { template: 'privacy', signer: 'Ana', signatureBase64: signaturePng, ...invalid },
      { patientName: 'Ana Demo' }), TypeError);
  }
  assert.equal(documents.consents(first).length, 1);
  assert.equal(documents.list(first).length, 1);
});
