import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { answerText } from '../agenda/public/clinical-exam-sheets.mjs';
import { today as zonedToday } from '../agenda/public/studio-zone.mjs';
import { apiRule } from '../auth/permissions.mjs';

const actor = { name: 'Prova' };
const fields = [{ kind: 'heading', label: 'Esame' }, { kind: 'text', label: 'Motivo', required: true }, { kind: 'note', label: 'Osservazioni' },
  { kind: 'number', label: 'Apertura (mm)' }, { kind: 'date', label: 'Ultimo controllo' }, { kind: 'check', label: 'Dolore' },
  { kind: 'choice', label: 'Igiene', options: ['Buona', 'Scarsa'] }];
const answers = ['', 'Controllo', 'Nulla da segnalare', '42.5', '2026-01-10', true, 'Buona'];

function open(context) {
  const store = createAgendaStore();
  context.after(() => store.close());
  return { store, sheets: store.examSheets, id: store.patients.create({ firstName: 'Ada', lastName: 'Scheda' }).id };
}
const conflict = error => error.status === 409;

test('exam templates validate their fields and keep a unique name and a version', context => {
  const { sheets } = open(context);
  const id = sheets.saveTemplate(null, { name: 'Prima visita', fields });
  assert.deepEqual(sheets.templates(), [{ id, name: 'Prima visita', version: 1, fields, active: true }]);
  assert.throws(() => sheets.saveTemplate(null, { name: 'prima VISITA', fields }), conflict);
  sheets.saveTemplate(id, { name: 'Prima visita', fields: fields.slice(1), active: false, version: 1 });
  assert.throws(() => sheets.saveTemplate(id, { name: 'Prima visita', fields, version: 1 }), conflict);
  assert.throws(() => sheets.saveTemplate('00000000-0000-4000-8000-000000000000', { name: 'Altra', fields, version: 1 }), error => error.status === 404);
  for (const change of [{ name: ' ' }, { fields: [] }, { fields: null }, { fields: [fields[0]] }, { fields: [{ kind: 'x', label: 'X' }] }, { fields: [{ kind: 'text', label: '' }] },
    { fields: [{ kind: 'choice', label: 'X', options: ['Solo'] }] }, { fields: [{ kind: 'choice', label: 'X', options: ['A', 'A'] }] },
    { fields: [{ kind: 'text', label: 'X', required: 1 }] }, { fields: [null] }, { active: 1 }]) {
    assert.throws(() => sheets.saveTemplate(null, { name: 'Nuova', fields, ...change }), TypeError);
  }
});

test('a sheet keeps its fields and history, then the signature locks it', context => {
  const { store, sheets, id } = open(context);
  const templateId = sheets.saveTemplate(null, { name: 'Prima visita', fields });
  const sheetId = sheets.add(id, { templateId }, actor);
  sheets.saveTemplate(templateId, { name: 'Rinominata', fields: fields.slice(1), version: 1 });
  const sheet = () => sheets.list(id)[0];
  assert.deepEqual([sheet().name, sheet().fields.length, sheet().missing], ['Prima visita', 7, ['Motivo']]);
  const change = body => sheets.change(id, sheetId, { version: sheet().version, ...body }, actor);
  assert.throws(() => change({ action: 'sign' }), conflict);
  change({ action: 'save', date: '2026-05-04', answers });
  assert.deepEqual([sheet().answers, sheet().date, sheet().history.length, sheet().missing, sheet().version], [answers, '2026-05-04', 1, undefined, 2]);
  change({ action: 'save', date: '2026-05-04', answers });
  assert.equal(sheet().version, 2);
  assert.throws(() => sheets.change(id, sheetId, { action: 'save', date: '2026-05-04', answers, version: 1 }, actor), conflict);
  for (const [index, value] of [[1, 5], [1, 'x'.repeat(201)], [3, 'abc'], [4, '2026-02-30'], [5, 'si'], [6, 'Altra']]) {
    assert.throws(() => change({ action: 'save', date: '2026-05-04', answers: answers.with(index, value) }), TypeError);
  }
  assert.throws(() => change({ action: 'save', date: '2099-01-01', answers }), TypeError);
  assert.throws(() => change({ action: 'save', date: '2026-05-04', answers: answers.slice(1) }), TypeError);
  assert.throws(() => change({ action: 'altro' }), TypeError);
  change({ action: 'sign' });
  assert.equal(sheet().signedBy, 'Prova');
  assert.throws(() => change({ action: 'save', date: '2026-05-04', answers: answers.with(1, 'Altro') }), conflict);
  assert.throws(() => change({ action: 'void', reason: ' ' }), TypeError);
  change({ action: 'void', reason: 'Paziente sbagliato' });
  assert.throws(() => change({ action: 'sign' }), conflict);
  const [entry] = store.timeline(id, ['sheet']);
  assert.deepEqual([entry.title, entry.date, entry.person, entry.voidReason], ['Prima visita', '2026-05-04', 'Prova', 'Paziente sbagliato']);
});

test('merging two records moves the sheets', context => {
  const { store, sheets, id } = open(context);
  const target = store.patients.create({ firstName: 'Ada', lastName: 'Scheda' }).id;
  const templateId = sheets.saveTemplate(null, { name: 'Prima visita', fields });
  sheets.add(id, { templateId }, actor);
  sheets.add(target, { templateId }, actor);
  const preview = store.patientMerge.preview(id, target);
  store.patientMerge.merge(id, preview.source.version, target, preview.target.version, actor);
  assert.deepEqual([sheets.list(target).length, sheets.list(id).length], [2, 0]);
});

test('HTTP: templates, sheets and permissions', async context => {
  const { store, id } = open(context);
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const send = async (method, path, body) => {
    const response = await fetch(origin + path, { method, headers: { origin, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const templates = '/api/clinical/exam-templates';
  const base = `/api/patients/${id}/clinical/exam-sheets`;
  const template = await send('POST', templates, { name: 'Prima visita', fields });
  assert.deepEqual([template.status, template.body.templates.length], [201, 1]);
  assert.equal((await send('PUT', templates + '/' + template.body.id, { name: 'Visita', fields, version: 1 })).status, 200);
  assert.equal((await send('PUT', templates + '/' + template.body.id, { name: 'Visita', fields, version: 1 })).status, 409);
  const created = await send('POST', base, { templateId: template.body.id });
  assert.deepEqual([created.status, created.body.sheets[0].date], [201, zonedToday(store.studio.settings.get().timeZone)]);
  const sheet = base + '/' + created.body.id;
  assert.equal((await send('PATCH', sheet, { action: 'save', date: '2026-05-04', answers, version: 1 })).status, 200);
  assert.equal((await send('PATCH', sheet, { action: 'save', date: '2026-05-04', answers: [], version: 2 })).status, 400);
  assert.equal((await send('PATCH', sheet, { action: 'sign', version: 2 })).body.sheets[0].signedAt !== undefined, true);
  assert.equal((await send('PATCH', base + '/00000000-0000-4000-8000-000000000000', { action: 'sign', version: 1 })).status, 404);
  assert.equal((await send('PUT', base, {})).status, 405);
  const timeline = await send('GET', `/api/patients/${id}/clinical/timeline`);
  assert.equal(timeline.body.entries.find(entry => entry.type === 'sheet').title, 'Visita');
  assert.equal(apiRule(templates, 'POST').permission, 'clinical:write');
  assert.equal(apiRule(base, 'GET').permission, 'clinical:read');
});

test('answers are readable in print and history', () => {
  assert.equal(answerText({ kind: 'check' }, true), 'Sì');
  assert.equal(answerText({ kind: 'number' }, '42.5'), '42,5');
  assert.equal(answerText({ kind: 'text' }, ''), '—');
});
