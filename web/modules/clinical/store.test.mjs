import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { attachPatientStore } from '../patients/store.mjs';
import { attachClinicalStore } from './store.mjs';
import { clinicalProgressEntries } from '../agenda/public/clinical.mjs';
import { fillNoteTemplate } from '../agenda/public/clinical-note-templates.mjs';

test('clinical print history uses saved dates, inclusive filters and stable reverse order', () => {
  const notes = [{ id: 'previous', createdAt: '2024-01-03T20:01:00Z' },
    { id: 'today', createdAt: '2024-01-04T18:35:00Z', validatedAt: '2024-01-05T00:00:00Z' }];
  const procedures = [{ id: 'backdated', date: '2024-01-02', createdAt: '2024-01-05T18:00:00Z' },
    { id: 'visit', date: '2024-01-04', createdAt: '2024-01-04T10:00:00Z', tooth: '26', surfaces: 'MOD' }];
  const chart = { notes, procedures };
  assert.deepEqual(clinicalProgressEntries(chart).map(({ entry }) => entry.id), ['today', 'visit', 'previous', 'backdated']);
  assert.deepEqual(clinicalProgressEntries(chart, { from: '2024-01-04', to: '2024-01-04' }), [
    { kind: 'note', date: '2024-01-04', entry: notes[1] }, { kind: 'procedure', date: '2024-01-04', entry: procedures[1] },
  ]);
  assert.deepEqual(clinicalProgressEntries(chart, { from: '2024-01-05' }), []);
  assert.deepEqual(clinicalProgressEntries(chart, { to: '2024-01-02' }).map(({ entry }) => entry.id), ['backdated']);
});

function openChart(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const patients = attachPatientStore(db);
  const first = patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const second = patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  return { chart: attachClinicalStore(db), first, second };
}

test('stores versioned, archivable note templates and fills the draft only after every prompt has a response', t => {
  const { chart, first, second } = openChart(t);
  const { noteTemplates } = chart;
  const body = { name: 'Visita fittizia', text: 'Osservazione: [[Osservazione]]\nVerifica: [[Verifica]]\nRipresa: [[Osservazione]]' };
  for (const text of ['manca [[Verifica]', '[[<tag>]]', '[[ ]]', '[[Campo]]\u0000',
    Array.from({ length: 11 }, (_, index) => `[[Campo ${index}]]`).join(' ')]) {
    assert.throws(() => noteTemplates.create({ ...body, text }), TypeError);
  }
  noteTemplates.create(body);
  // Un modello di solo testo fisso è ammesso e si inserisce senza risposte.
  noteTemplates.create({ name: 'Testo fisso', text: 'Igiene eseguita senza complicanze.' });
  const fixed = noteTemplates.list().find(item => item.name === 'Testo fisso');
  assert.deepEqual(fixed.prompts, []);
  assert.equal(fillNoteTemplate(fixed, new Map()), 'Igiene eseguita senza complicanze.');
  const template = noteTemplates.list().find(item => item.name === body.name);
  assert.deepEqual(template, { ...body, id: template.id, active: true, version: 1, prompts: ['Osservazione', 'Verifica'] });
  assert.equal(fillNoteTemplate(template, new Map([['Osservazione', 'Fittizia']])), null);
  assert.equal(fillNoteTemplate(template, new Map([['Osservazione', ' '], ['Verifica', 'Sì']])), null);
  const draft = fillNoteTemplate(template, new Map([['Osservazione', ' $& fittizia '], ['Verifica', ' Sì ']]));
  assert.equal(draft, 'Osservazione: $& fittizia\nVerifica: Sì\nRipresa: $& fittizia');
  assert.deepEqual(chart.get(first).notes, []);
  assert.deepEqual(chart.get(second).notes, []);
  assert.equal(noteTemplates.update(template.id, { ...body, active: false, version: 1 }), 'updated');
  assert.equal(noteTemplates.update(template.id, { ...body, version: 1 }), 'stale');
  assert.equal(noteTemplates.update('unknown', { ...body, version: 1 }), 'missing');
  assert.equal(noteTemplates.list().find(item => item.id === template.id).active, false);
  assert.equal(noteTemplates.update(template.id, { ...body, active: true, version: 2 }), 'updated');
  assert.equal(noteTemplates.list().find(item => item.id === template.id).version, 3);
});

test('creates a profile once, updates matching versions and leaves other patients untouched', t => {
  const { chart, first, second } = openChart(t);
  const empty = { profile: { medicalHistory: '', allergies: '', version: 0 }, notes: [], teeth: [], procedures: [] };
  assert.deepEqual(chart.get(first), empty);
  const initial = { medicalHistory: ' Anamnesi demo ', allergies: '', version: 0 };
  assert.equal(chart.updateProfile(first, initial), true);
  assert.equal(chart.updateProfile(first, initial), false);
  assert.equal(chart.updateProfile(first, { ...initial, allergies: ' Allergia demo ', version: 1 }), true);
  assert.equal(chart.updateProfile(first, { ...initial, version: 1 }), false);
  assert.throws(() => chart.updateProfile(first, { ...initial, version: -1 }), TypeError);
  assert.deepEqual(chart.get(first).profile, { medicalHistory: 'Anamnesi demo', allergies: 'Allergia demo', version: 2 });
  assert.deepEqual(chart.get(second), empty);
});

test('appends trimmed multiline notes to the correct patient and enforces the foreign key', t => {
  const { chart, first, second } = openChart(t);
  const older = chart.addNote(first, { text: ' Prima nota\nfittizia ' });
  const newer = chart.addNote(first, { text: 'Seconda nota fittizia' });
  assert.equal(older.text, 'Prima nota\nfittizia');
  assert.notEqual(newer.id, older.id);
  assert.deepEqual(chart.get(first).notes, [newer, older]);
  assert.deepEqual(chart.get(second).notes, []);
  assert.throws(() => chart.addNote(first, { text: '  ' }), TypeError);
  assert.throws(() => chart.addNote(first, { text: 'x'.repeat(2001) }), TypeError);
  assert.throws(() => chart.addNote('unknown', { text: 'Demo' }), /FOREIGN KEY constraint failed/);
});

test('records valid permanent and primary teeth and clears a mark when unrecorded', t => {
  const { chart, first, second } = openChart(t);
  chart.setTooth(first, { tooth: '85', status: 'observed' });
  chart.setTooth(first, { tooth: '11', status: 'present' });
  chart.setTooth(first, { tooth: '11', status: 'missing' });
  assert.deepEqual(chart.get(first).teeth, [{ tooth: '11', status: 'missing' }, { tooth: '85', status: 'observed' }]);
  assert.deepEqual(chart.get(second).teeth, []);
  chart.setTooth(first, { tooth: '11', status: 'unrecorded' });
  assert.deepEqual(chart.get(first).teeth, [{ tooth: '85', status: 'observed' }]);
  for (const tooth of ['10', '19', '49', '56', '86', '99', 11]) {
    assert.throws(() => chart.setTooth(first, { tooth, status: 'present' }), TypeError);
  }
  assert.throws(() => chart.setTooth(first, { tooth: '85', status: 'unknown' }), TypeError);
});

test('stores dated demo procedures with optional detail and validates codes, dates and teeth', t => {
  const { chart, first } = openChart(t);
  const checkup = chart.addProcedure(first, { code: 'DEMO-VISITA', date: '2024-02-28' });
  const restoration = chart.addProcedure(first, { code: 'DEMO-RESTAURO', tooth: '28', date: '2024-02-29', note: ' Demo ' });
  assert.equal(checkup.tooth, '');
  assert.equal(checkup.note, '');
  assert.equal(restoration.note, 'Demo');
  assert.deepEqual(chart.get(first).procedures, [restoration, checkup]);
  const valid = { code: 'DEMO-IGIENE', date: '2024-03-01' };
  for (const invalid of [
    { code: 'ALTRO' }, { tooth: '29' }, { date: '2023-02-29' }, { date: '0000-01-01' }, { date: '9999-12-31' },
    { note: 'test\u0000' },
  ]) {
    assert.throws(() => chart.addProcedure(first, { ...valid, ...invalid }), TypeError);
  }
  assert.deepEqual(chart.get(first).procedures, [restoration, checkup]);
});

test('records tooth status changes and returns a per-tooth history with procedures', async t => {
  const { createAgendaStore } = await import('../agenda/store.mjs');
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  store.clinical.setTooth(patient, { tooth: '16', status: 'observed' });
  store.clinical.setTooth(patient, { tooth: '16', status: 'observed' });
  store.clinical.setTooth(patient, { tooth: '16', status: 'missing' });
  store.clinical.setTooth(patient, { tooth: '21', status: 'present' });
  const history = store.clinical.toothHistory(patient, '16');
  assert.deepEqual([history.status, history.events.map(event => event.status)], ['missing', ['missing', 'observed']]);
  assert.deepEqual(history.procedures, []);
  assert.throws(() => store.clinical.toothHistory(patient, '99'), TypeError);
});

test('clinical notes keep their author', async t => {
  const { createAgendaStore } = await import('../agenda/store.mjs');
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  store.clinical.addNote(patient, { text: 'Controllo' }, { sub: 'local:dr-demo', name: 'Dr. Demo' });
  store.clinical.addNote(patient, { text: 'Senza accesso' });
  assert.deepEqual(store.clinical.get(patient).notes.map(note => [note.text, note.author]),
    [['Senza accesso', 'Demo locale'], ['Controllo', 'Dr. Demo']]);
});

test('chart procedures become pending charges at list price, can be voided before charging and never twice', async t => {
  const { createAgendaStore } = await import('../agenda/store.mjs');
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const price = store.account.findActiveProcedure('DEMO-RESTAURO').priceCents;
  const kept = store.clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '16', surfaces: 'MO', date: '2026-03-01' });
  const wrong = store.clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '17', date: '2026-03-01' });
  store.clinical.recordProcedure(patient, { code: 'DEMO-VISITA', date: '2026-03-01' });
  assert.deepEqual(store.workflow.pendingCharges(patient).map(item => [item.id, item.unitCents, item.quantity]),
    [[kept.id, price, 1], [wrong.id, price, 1]]);

  assert.throws(() => store.clinical.voidProcedure(patient, wrong.id, { reason: '' }), /motivo/);
  assert.equal(store.clinical.voidProcedure(patient, wrong.id, { reason: 'Dente sbagliato' }, { name: 'Dr. Demo' }), 'voided');
  assert.equal(store.clinical.voidProcedure(patient, wrong.id, { reason: 'Di nuovo' }), 'voided-already');
  store.workflow.charge(patient, kept.id);
  store.workflow.charge(patient, kept.id);
  assert.equal(store.clinical.voidProcedure(patient, kept.id, { reason: 'Tardi' }), 'charged');
  const visitProcedure = store.clinical.get(patient).procedures.find(item => item.code === 'DEMO-VISITA');
  assert.equal(store.clinical.voidProcedure(patient, visitProcedure.id, { reason: 'No' }), 'not-editable');
  assert.equal(store.clinical.voidProcedure(patient, '00000000-0000-4000-8000-000000000000', { reason: 'No' }), 'missing');

  assert.deepEqual(store.workflow.pendingCharges(patient), []);
  const debits = store.account.get(patient).entries.filter(entry => entry.kind === 'debit');
  assert.deepEqual(debits.map(entry => [entry.amountCents, entry.procedureCode]), [[price, 'DEMO-RESTAURO']]);
  const byId = new Map(store.clinical.get(patient).procedures.map(item => [item.id, item]));
  assert.equal(byId.get(kept.id).charged, true);
  assert.deepEqual([byId.get(wrong.id).voidReason, byId.get(wrong.id).voidedBy, byId.get(wrong.id).pendingCharge], ['Dente sbagliato', 'Dr. Demo', undefined]);
  assert.equal(store.reports.get({ from: '2026-03-01', to: '2026-03-01' }).totals.procedures, 2, 'voided procedures are not counted');
});
