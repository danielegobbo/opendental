import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { attachPatientStore } from '../patients/store.mjs';
import { attachPerioStore, summarize } from './perio.mjs';
import { AllergyWarning, allergyMatches, attachPrescriptionStore } from './prescriptions.mjs';
import { attachClinicalStore } from './store.mjs';

function open(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const patients = attachPatientStore(db);
  const clinical = attachClinicalStore(db);
  const patient = patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const other = patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  return {
    clinical, patient, other,
    perio: attachPerioStore(db),
    prescriptions: attachPrescriptionStore(db, { readAllergies: id => clinical.get(id).profile.allergies }),
  };
}

const tooth = (id, depths, extra = {}) => ({ tooth: id, depths, bleeding: depths.map(depth => depth >= 4), ...extra });

test('summarizes probing depths, bleeding and attachment loss', () => {
  const summary = summarize([
    { ...tooth('16', [3, 4, 6, 2, 2, 3]), recession: [1, 0, 2, 0, 0, null] },
    { ...tooth('11', [2, 2, 2, null, null, null]), recession: Array(6).fill(null) },
  ]);
  assert.deepEqual(summary, {
    teeth: 2, sites: 9, meanDepthTenths: 29, sites4to5: 1, sites6plus: 1,
    bleedingSites: 2, bleedingPercent: 22, maxAttachmentLoss: 8,
  });
});

test('records perio exams, compares with the previous one and rejects invalid measurements', t => {
  const { perio, patient, other } = open(t);
  perio.add(patient, { date: '2026-01-10', teeth: [tooth('16', [5, 5, 6, 4, 4, 5], { mobility: 1, furcation: 2 })] }, 'Igienista demo');
  const secondId = perio.add(patient, { date: '2026-06-10', teeth: [tooth('16', [3, 3, 4, 3, 3, 3])], note: 'Rivalutazione' });
  const [latest, first] = perio.list(patient);
  assert.equal(latest.id, secondId);
  assert.equal(first.recordedBy, 'Igienista demo');
  assert.equal(first.teeth[0].mobility, 1);
  assert.deepEqual(latest.change, { previousId: first.id, meanDepthTenths: -16, deepSites: -5, bleedingPercent: -83 });
  assert.equal('change' in first, false);
  assert.deepEqual(perio.list(other), []);

  for (const invalid of [
    { teeth: [] }, { teeth: [tooth('19', [1, 1, 1, 1, 1, 1])] }, { teeth: [tooth('16', [1, 1, 1])] },
    { teeth: [tooth('16', [1, 1, 1, 1, 1, 16])] }, { teeth: [tooth('16', [1, 1, 1, 1, 1, 1.5])] },
    { teeth: [tooth('16', [1, 1, 1, 1, 1, 1]), tooth('16', [1, 1, 1, 1, 1, 1])] },
    { teeth: [tooth('16', [1, 1, 1, 1, 1, 1], { mobility: 4 })] },
    { teeth: [tooth('16', [1, 1, 1, 1, 1, 1], { bleeding: [true] })] },
    { date: '2999-01-01' }, { date: '2026-02-30' },
  ]) {
    assert.throws(() => perio.add(patient, { date: '2026-06-11', teeth: [tooth('16', [1, 1, 1, 1, 1, 1])], ...invalid }), TypeError);
  }
  assert.equal(perio.list(patient).length, 2);
  assert.equal(perio.edit(patient, secondId, { date: '2026-06-10', teeth: [tooth('17', [2, 2, 2, 2, 2, 2])], version: 1 }), 'updated');
  assert.equal(perio.edit(patient, secondId, { date: '2026-06-10', teeth: [tooth('17', [2, 2, 2, 2, 2, 2])], version: 1 }), 'stale');
  assert.equal(perio.edit(other, secondId, { date: '2026-06-10', teeth: [tooth('17', [2, 2, 2, 2, 2, 2])], version: 2 }), 'missing');
});

test('matches allergies by drug class keywords, ignoring case and accents', () => {
  assert.deepEqual(allergyMatches('Amoxicillina 1 g compresse', 'Allergia alla PENICILLINA'), ['penicillin']);
  assert.deepEqual(allergyMatches('Paracetamolo 1000 mg compresse', 'Penicillina'), []);
  assert.deepEqual(allergyMatches('Ketoprofene sale di lisina', 'reazione al ketoprofène'), ['ketoprof']);
  assert.deepEqual(allergyMatches('Ibuprofene 600 mg compresse', ''), []);
});

test('requires an explicit acknowledgement for allergy conflicts and voids prescriptions with a reason', t => {
  const { prescriptions, clinical, patient, other } = open(t);
  clinical.updateProfile(patient, { medicalHistory: '', allergies: 'Penicillina (orticaria)', version: 0 });
  const rx = { date: '2026-06-01', drug: 'Amoxicillina 1 g compresse', sig: '1 cp ogni 12 ore', quantity: '12 compresse' };
  assert.throws(() => prescriptions.add(patient, rx), error => error instanceof AllergyWarning && error.matches[0] === 'penicillin');
  assert.deepEqual(prescriptions.list(patient), []);
  const id = prescriptions.add(patient, { ...rx, acknowledgeAllergy: true, refills: 1 }, 'Clinico demo');
  const other_ = prescriptions.add(other, rx);
  let [saved] = prescriptions.list(patient);
  assert.equal(saved.prescriber, 'Clinico demo');
  assert.equal(saved.allergyOverride, 'penicillin');
  assert.equal(saved.refills, 1);
  for (const invalid of [{ drug: ' ' }, { refills: 12 }, { date: '2999-01-01' }, { sig: 'x'.repeat(401) }]) {
    assert.throws(() => prescriptions.add(other, { ...rx, ...invalid }), TypeError);
  }
  assert.throws(() => prescriptions.cancel(patient, id, { version: 1, reason: ' ' }), TypeError);
  assert.equal(prescriptions.cancel(patient, id, { version: 1, reason: 'Dosaggio errato' }), 'voided');
  assert.equal(prescriptions.cancel(patient, id, { version: 2, reason: 'Ancora' }), 'stale');
  assert.equal(prescriptions.cancel(patient, other_, { version: 1, reason: 'Altro paziente' }), 'missing');
  [saved] = prescriptions.list(patient);
  assert.equal(saved.voidReason, 'Dosaggio errato');
  assert.ok(saved.voidedAt);
  assert.ok(prescriptions.drugs().every(drug => !('allergyKeywords' in drug)));
});

test('records tooth surfaces on procedures', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const patients = attachPatientStore(db);
  const clinical = attachClinicalStore(db, code => code === 'DEMO-RESTAURO' ? { label: 'Restauro' } : undefined);
  const patient = patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const entry = clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '36', surfaces: 'MOD', date: '2026-06-01' });
  assert.equal(entry.surfaces, 'MOD');
  assert.equal(clinical.get(patient).procedures[0].surfaces, 'MOD');
  for (const surfaces of ['MM', 'X', 'MODBLV', 7]) {
    assert.throws(() => clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '36', surfaces, date: '2026-06-01' }), TypeError);
  }
  assert.throws(() => clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', surfaces: 'O', date: '2026-06-01' }), TypeError);
  assert.equal('surfaces' in clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', date: '2026-06-01' }), false);
});

test('keeps a problem list with resolution and reactivation by version', async t => {
  const { createAgendaStore } = await import('../agenda/store.mjs');
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  assert.throws(() => store.problems.add(patient, { description: '', onset: '2026-01-01' }, 'Dr. Demo'), /Problema/);
  assert.throws(() => store.problems.add(patient, { description: 'Carie', tooth: '19', onset: '2026-01-01' }, 'Dr. Demo'), /FDI/);
  const id = store.problems.add(patient, { description: 'Carie', tooth: '16', onset: '2026-01-01', note: 'Distale' }, 'Dr. Demo');
  store.problems.add(patient, { description: 'Bruxismo', onset: '2025-06-01' }, 'Dr. Demo');
  assert.deepEqual(store.problems.list(patient).map(item => [item.description, item.status]), [['Carie', 'active'], ['Bruxismo', 'active']]);
  assert.equal(store.problems.setStatus(patient, id, { action: 'resolve', version: 1, date: '2026-02-01' }), 'updated');
  assert.equal(store.problems.setStatus(patient, id, { action: 'resolve', version: 2 }), 'stale');
  const resolved = store.problems.list(patient).find(item => item.id === id);
  assert.deepEqual([resolved.status, resolved.resolvedOn], ['resolved', '2026-02-01']);
  assert.equal(store.problems.setStatus(patient, id, { action: 'reactivate', version: 2 }), 'updated');
  assert.equal(store.problems.list(patient).find(item => item.id === id).status, 'active');
});

test('prescription templates feed the drug list and add allergy keywords for the same drug', t => {
  const { prescriptions, clinical, patient } = open(t);
  clinical.updateProfile(patient, { medicalHistory: '', allergies: 'Reazione alla fittizina', version: 0 });
  const template = { title: 'Analgesico sintetico', drug: 'Farmaco Fittizio 500 mg', sig: '1 cp al bisogno', quantity: '10 cp',
    refills: 0, note: '', allergyKeywords: ['Fittizina'] };
  assert.throws(() => prescriptions.templates.create({ ...template, allergyKeywords: ['ab'] }), TypeError);
  const id = prescriptions.templates.create(template);
  assert.ok(prescriptions.drugs().some(drug => drug.id === id && drug.title === 'Analgesico sintetico'));
  const rx = { date: '2026-06-01', drug: 'farmaco fittizio 500 MG', sig: '1 cp', quantity: '10 cp' };
  assert.throws(() => prescriptions.add(patient, rx), error => error instanceof AllergyWarning && error.matches.includes('fittizina'));
  assert.equal(prescriptions.templates.update(id, { archived: true, version: 2 }), 'stale');
  assert.equal(prescriptions.templates.update(id, { archived: true, version: 1 }), 'saved');
  assert.ok(prescriptions.drugs().every(drug => drug.id !== id), 'archived templates are not proposed');
});
