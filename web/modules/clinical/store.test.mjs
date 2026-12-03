import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { attachPatientStore } from '../patients/store.mjs';
import { attachClinicalStore } from './store.mjs';

function openChart(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const patients = attachPatientStore(db);
  const first = patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const second = patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  return { chart: attachClinicalStore(db), first, second };
}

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
