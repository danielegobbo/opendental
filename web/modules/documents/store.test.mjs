import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { attachPatientStore } from '../patients/store.mjs';
import { attachDocumentStore } from './store.mjs';

const pdfBytes = Buffer.from('%PDF-1.7\n%%EOF\n');
const pdf = { name: 'Scheda fittizia.pdf', category: 'document', mimeType: 'application/pdf', contentBase64: pdfBytes.toString('base64') };
const mib = 1024 ** 2;

function openDocuments(t, options) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const patients = attachPatientStore(db);
  const first = patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const second = patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  return { documents: attachDocumentStore(db, options), db, first, second };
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
  const { documents, first, second } = openDocuments(t, { limits: { documents: 50, bytes: 60 * mib } });
  for (let index = 0; index < 50; index++) documents.add(first, pdf);
  assert.throws(() => documents.add(first, pdf), /limite per paziente/);
  assert.equal(documents.list(first).length, 50);

  const maxBytes = Buffer.alloc(20 * mib);
  pdfBytes.copy(maxBytes);
  const atLimit = { ...pdf, contentBase64: maxBytes.toString('base64') };
  const aboveLimit = { ...pdf, contentBase64: Buffer.concat([maxBytes, Buffer.alloc(1)]).toString('base64') };
  assert.throws(() => documents.add(second, aboveLimit), /20 MiB/);
  for (let index = 0; index < 3; index++) documents.add(second, atLimit);
  assert.throws(() => documents.add(second, pdf), /limite per paziente/);
  assert.deepEqual(documents.list(second).map(row => row.sizeBytes), Array(3).fill(20 * mib));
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

test('acquires mixed files together and preserves the acquisition metadata through edits', t => {
  const { documents, first, second } = openDocuments(t);
  const image = { name: 'Radiografia demo.png', category: 'image', mimeType: 'image/png', contentBase64: signaturePng,
    folder: 'radiografie', acquiredOn: '2024-02-29', teeth: ['85', '12', '11'], description: 'Serie demo' };
  const [firstFile, secondFile] = documents.addBatch(first, [pdf, image]);
  assert.equal(firstFile.createdAt, secondFile.createdAt);
  assert.deepEqual(documents.list(second, { editable: true }), []);
  const listed = () => documents.list(first, { editable: true }).find(item => item.id === secondFile.id);
  assert.equal(listed().acquiredOn, '2024-02-29');
  assert.deepEqual(listed().teeth, ['11', '12', '85']);
  assert.equal(listed().folder, 'radiografie');
  assert.equal(documents.get(second, secondFile.id), null);
  assert.equal(documents.edit(second, secondFile.id, { version: 1, teeth: ['48'] }), 'missing');
  assert.equal(documents.edit(first, secondFile.id, { version: 1, teeth: ['48'] }), 'updated');
  assert.equal(documents.edit(first, secondFile.id, { version: 1, teeth: ['27'] }), 'stale');
  assert.equal(listed().acquiredOn, '2024-02-29');
  assert.deepEqual(listed().teeth, ['48']);
  assert.equal(documents.edit(first, secondFile.id, { version: 2, acquiredOn: '', teeth: [] }), 'updated');
  assert.equal(listed().acquiredOn, undefined);
  assert.equal(listed().teeth, undefined);
});

test('rolls back the full acquisition after storage errors and rejects invalid batches and quota overflow', t => {
  const { documents, db, first, second } = openDocuments(t, { limits: { documents: 50, bytes: 60 * mib } });
  db.exec(`CREATE TRIGGER reject_test_file BEFORE INSERT ON patient_documents
    WHEN NEW.name = 'Secondo documento.pdf'
    BEGIN SELECT RAISE(ABORT, 'errore sintetico'); END`);
  assert.throws(() => documents.addBatch(first, [pdf, { ...pdf, name: 'Secondo documento.pdf' }]), /errore sintetico/);
  const atLimit = Buffer.alloc(20 * mib);
  pdfBytes.copy(atLimit);
  const large = { ...pdf, contentBase64: atLimit.toString('base64') };
  assert.throws(() => documents.addBatch(first, [large, large, pdf]), /40 MiB/);
  for (const files of [[], [pdf, { ...pdf, teeth: ['11', '11'] }], [pdf, { ...pdf, teeth: ['86'] }],
    [pdf, { ...pdf, acquiredOn: '2023-02-29' }], [pdf, { ...pdf, acquiredOn: '9999-12-31' }], Array(11).fill(pdf)]) {
    assert.throws(() => documents.addBatch(first, files), TypeError);
  }
  assert.deepEqual(documents.list(first), []);
  assert.equal(documents.addBatch(first, [large, large]).length, 2);
  for (let count = 0; count < 49; count++) documents.add(second, pdf);
  assert.throws(() => documents.addBatch(second, [pdf, pdf]), /limite per paziente/);
  assert.equal(documents.list(second).length, 49);
});

test('accepts a complete acquisition through the patient documents API and leaves legacy metadata opt-in', async t => {
  const { createAgendaServer } = await import('../agenda/server.mjs');
  const { createAgendaStore } = await import('../agenda/store.mjs');
  const store = createAgendaStore();
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' });
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const url = `http://127.0.0.1:${server.address().port}/api/patients/${patient.id}/documents`;
  const post = files => fetch(url + '?include=edit', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files }),
  });
  const invalid = await post([pdf, { ...pdf, teeth: ['99'] }]);
  assert.equal(invalid.status, 400);
  assert.deepEqual((await (await fetch(url)).json()).documents, []);
  const uploaded = await post([pdf, { ...pdf, name: 'Serie 02.pdf', teeth: ['11'], acquiredOn: '2024-04-15' }]);
  assert.equal(uploaded.status, 201);
  const { documents } = await uploaded.json();
  assert.equal(documents.length, 2);
  assert.deepEqual(documents.find(item => item.name === 'Serie 02.pdf').teeth, ['11']);
  assert.equal((await (await fetch(url)).json()).documents.some(item => Object.hasOwn(item, 'teeth')), false);

  const image = { name: 'Immagine fittizia.png', category: 'image', mimeType: 'image/png', contentBase64: signaturePng };
  const response = await post([image]);
  const imageId = (await response.json()).documents.find(file => file.name === image.name).id;
  const target = `${url}/${imageId}`;
  const annotationsUrl = target + '?include=annotations';
  const patch = body => fetch(annotationsUrl, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const point = { kind: 'point', x: .2, y: .5 };
  assert.deepEqual(await (await fetch(annotationsUrl)).json(), { version: 1, annotations: [] });
  const written = await patch({ version: 1, annotations: [point] });
  assert.equal(written.status, 200);
  assert.deepEqual(await written.json(), { version: 2, annotations: [point] });
  assert.equal((await patch({ version: 1, annotations: [] })).status, 409);
  const pdfId = documents.find(file => file.name === pdf.name).id;
  assert.equal((await fetch(`${url}/${pdfId}?include=annotations`)).status, 415);
  assert.equal(Buffer.from(await (await fetch(target)).arrayBuffer()).toString('base64'), signaturePng);
});

test('stores normalized non-destructive image annotations and validates revisions and patient scope', t => {
  const { documents, first, second } = openDocuments(t);
  const image = documents.add(first, { name: 'Immagine fittizia.png', category: 'image', mimeType: 'image/png', contentBase64: signaturePng });
  const read = () => documents.getAnnotations(first, image.id);
  const write = (version, annotations) => documents.annotate(first, image.id, { version, annotations });
  const bytes = documents.get(first, image.id).content;
  const point = { kind: 'point', x: 0, y: 1 };
  const line = { kind: 'line', x: 0, y: 0, endX: 1, endY: 1 };
  const text = { kind: 'text', x: .75, y: .25, text: 'Nota fittizia' };
  assert.deepEqual(read(), { status: 'ok', version: 1, annotations: [] });
  assert.deepEqual(documents.getAnnotations(second, image.id), { status: 'missing' });
  assert.deepEqual(documents.annotate(second, image.id, { version: 1, annotations: [line] }), { status: 'missing' });
  assert.deepEqual(write(1, [point, line, { ...text, text: ' Nota fittizia ' }]),
    { status: 'ok', version: 2, annotations: [point, line, text] });
  assert.equal(documents.edit(first, image.id, { version: 1, description: 'Descrizione fittizia' }), 'stale');
  assert.equal(documents.edit(first, image.id, { version: 2, description: 'Descrizione fittizia' }), 'updated');
  assert.deepEqual(write(2, []), { status: 'stale' });
  for (const invalid of [[{ ...point, x: -1 }], [{ ...point, x: Infinity }], [{ ...point, y: '0' }],
    [{ ...line, endX: 0, endY: 0 }], [{ ...line, endX: 1.1 }], [{ ...text, text: ' ' }],
    [{ ...text, text: 'a'.repeat(121) }], [{ ...text, text: 'test\u0000' }], Array(201).fill(point)]) {
    assert.throws(() => write(3, invalid), TypeError);
  }
  assert.deepEqual(read(), { status: 'ok', version: 3, annotations: [point, line, text] });
  assert.deepEqual(write(3, []), { status: 'ok', version: 4, annotations: [] });
  assert.deepEqual(documents.get(first, image.id).content, bytes);
  assert.equal(documents.list(first, { editable: true }).some(file => Object.hasOwn(file, 'annotations')), false);
});

test('renders letter templates and stores them as text PDFs through the patient letters API', async t => {
  const { renderLetter, textPdf } = await import('./letters.mjs');
  const patient = { firstName: 'Ana', lastName: 'Rossi', birthDate: '1990-02-03' };
  assert.throws(() => renderLetter('referral', { patient, date: '2026-12-08', recipient: '', note: 'x', author: 'Dr. Demo' }), /Destinatario/);
  assert.throws(() => renderLetter('unknown', { patient, date: '2026-12-08', author: 'Dr. Demo' }), TypeError);
  const letter = renderLetter('attendance', { patient, date: '2026-12-08', recipient: '', note: '', author: 'Dr. Demo' });
  assert.match(letter.paragraphs.join(' '), /Ana Rossi, nato\/a il 03\/02\/1990 .* 08\/12\/2026/);
  const pdf = textPdf('Titolo (prova) €', Array.from({ length: 120 }, (_, index) => 'Riga ' + index));
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.match(pdf.toString('latin1'), /\/Count 3 /);
  const slash = String.fromCharCode(92);
  assert.ok(pdf.toString('latin1').includes('Titolo ' + slash + '(prova' + slash + ') ' + String.fromCharCode(0x80)));

  const { once } = await import('node:events');
  const { createAgendaServer } = await import('../agenda/server.mjs');
  const { createAgendaStore } = await import('../agenda/store.mjs');
  const store = createAgendaStore();
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const created = await (await fetch(base + '/api/patients', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ firstName: 'Ana', lastName: 'Rossi', birthDate: '1990-02-03', phone: '5550001' }) })).json();
  const id = created.patient.id;
  const preview = await fetch(base + '/api/patients/' + id + '/letters?template=postop');
  assert.equal(preview.status, 200);
  assert.equal((await preview.json()).title, 'Istruzioni post-intervento');
  const saved = await fetch(base + '/api/patients/' + id + '/letters', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ template: 'referral', recipient: 'Dr. Bianchi', note: 'Valutazione ortodontica' }) });
  assert.equal(saved.status, 201);
  const [document] = (await saved.json()).documents;
  assert.deepEqual([document.mimeType, document.folder, document.description], ['application/pdf', 'referti', 'Destinatario: Dr. Bianchi']);
  const file = Buffer.from(await (await fetch(base + '/api/patients/' + id + '/documents/' + document.id)).arrayBuffer());
  assert.equal(file.subarray(0, 5).toString(), '%PDF-');
});
