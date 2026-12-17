import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { attachPatientStore } from './store.mjs';

function openPatients(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  return attachPatientStore(db);
}

test('creates distinct patient IDs and retains trimmed values and defaults', t => {
  const patients = openPatients(t);
  const record = patients.create({ firstName: '  Ana  ', lastName: 'Silva ' });
  assert.deepEqual(patients.get(record.id), {
    id: record.id, patientNumber: 1, firstName: 'Ana', lastName: 'Silva', birthDate: '', phone: '',
  });
  assert.notEqual(patients.create(record).id, record.id);
  assert.equal(patients.get('missing'), null);
});

test('rejects invalid patient details and retains an actual leap day', t => {
  const patients = openPatients(t);
  const valid = { firstName: 'Ana', lastName: 'Silva', phone: ' +39 000 000 ' };
  for (const invalid of [
    { firstName: '' }, { lastName: 25 }, { firstName: 'A'.repeat(61) }, { phone: '5'.repeat(41) },
    { phone: '5\u00001' }, { birthDate: '2001-02-29' }, { birthDate: '9999-12-31' },
    { birthDate: '0000-01-01' }, { birthDate: '2000-2-29' },
  ]) {
    assert.throws(() => patients.create({ ...valid, ...invalid }), TypeError);
  }
  const patient = patients.create({ ...valid, birthDate: '2000-02-29' });
  assert.equal(patient.phone, '+39 000 000');
  assert.equal(patient.birthDate, '2000-02-29');
  assert.deepEqual(patients.search(), [patient]);
});

test('search folds Unicode case and treats SQL wildcard characters literally', t => {
  const patients = openPatients(t);
  const first = patients.create({ firstName: 'Élia', lastName: 'Straße', phone: '+39 000 123' });
  const second = patients.create({ firstName: 'Ana', lastName: 'Percent%' });
  assert.deepEqual(patients.search('e\u0301lia STRASSE'), [first]);
  assert.deepEqual(patients.search('strasse élia'), [first]);
  assert.deepEqual(patients.search('000 123'), [first]);
  assert.deepEqual(patients.search('%'), [second]);
  assert.deepEqual(patients.search("' OR 1=1 --"), []);
});

test('limits and orders search results', t => {
  const patients = openPatients(t);
  for (let index = 29; index >= 0; index--) {
    patients.create({ firstName: 'Fittizio', lastName: `Demo${String(index).padStart(2, '0')}` });
  }
  const result = patients.search('demo');
  assert.equal(result.length, 25);
  assert.equal(result[0].lastName, 'Demo00');
  assert.equal(result.at(-1).lastName, 'Demo24');
});

test('keeps up to ten active patient alerts ordered by severity and archives them by version', async t => {
  const { createAgendaStore } = await import('../agenda/store.mjs');
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  store.patientAlerts.add(patient, { text: 'Preferisce appuntamenti al mattino' }, 'Demo');
  const medical = store.patientAlerts.add(patient, { text: 'Anticoagulanti', severity: 'medical' }, 'Demo');
  assert.throws(() => store.patientAlerts.add(patient, { text: ' ' }, 'Demo'), TypeError);
  assert.throws(() => store.patientAlerts.add(patient, { text: 'x', severity: 'urgent' }, 'Demo'), TypeError);
  assert.deepEqual(store.patientAlerts.list(patient).map(alert => alert.severity), ['medical', 'info']);
  assert.equal(store.patientAlerts.archive(patient, medical, 2), 'stale');
  assert.equal(store.patientAlerts.archive(patient, medical, 1), 'archived');
  assert.equal(store.patientAlerts.list(patient).length, 1);
  for (let index = 0; index < 9; index++) store.patientAlerts.add(patient, { text: 'Avviso ' + index }, 'Demo');
  assert.throws(() => store.patientAlerts.add(patient, { text: 'Troppi' }, 'Demo'), /10 avvisi/);
});
