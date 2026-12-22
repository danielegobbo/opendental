import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { attachPatientStore } from '../patients/store.mjs';
import { attachTreatmentStore } from './store.mjs';

const line = Object.freeze({ code: 'DEMO-IGIENE', tooth: '11', priority: 'normal', quantity: 3, unitCents: 1999 });

function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const patients = attachPatientStore(db);
  const store = attachTreatmentStore(db);
  const patient = patients.create({ firstName: 'Ada', lastName: 'Demo' });
  const other = patients.create({ firstName: 'Leo', lastName: 'Esempio' });
  return { db, patient, other, store };
}

test('creates an ordered treatment proposal and computes totals in integer cents', t => {
  const { patient, other, store } = setup(t);
  const plan = store.create(patient.id, {
    title: '  Piano prova  ',
    lines: [line, { ...line, code: 'DEMO-VISITA', tooth: '', priority: 'high', quantity: 1, unitCents: 10 }],
  });
  assert.equal(plan.title, 'Piano prova');
  assert.equal(plan.status, 'proposed');
  assert.equal(plan.version, 1);
  assert.equal(plan.acceptedAt, null);
  assert.equal(plan.totalCents, 6007);
  assert.deepEqual(plan.lines.map(item => item.totalCents), [5997, 10]);
  assert.deepEqual(store.list(patient.id), [plan]);
  assert.deepEqual(store.list(other.id), []);
});

test('accepts a proposal once with the expected version and scoped patient', t => {
  const { patient, other, store } = setup(t);
  const plan = store.create(patient.id, { title: 'Proposta', lines: [line] });
  assert.equal(store.accept(other.id, { planId: plan.id, version: 1 }), 'missing');
  assert.equal(store.accept(patient.id, { planId: plan.id, version: 2 }), 'stale');
  assert.equal(store.accept(patient.id, { planId: plan.id, version: 1 }), 'accepted');
  for (const version of [1, 2]) {
    assert.equal(store.accept(patient.id, { planId: plan.id, version }), 'stale');
  }
  const [accepted] = store.list(patient.id);
  assert.equal(accepted.version, 2);
  // Anche senza canale indicato l'accettazione registra chi l'ha eseguita.
  assert.equal(accepted.acceptedBy, 'Demo locale');
  assert.equal(accepted.acceptanceChannel, undefined);
  assert.equal(accepted.status, 'accepted');
  assert.ok(accepted.acceptedAt);
  assert.equal(accepted.totalCents, plan.totalCents);
});

test('rejects malformed or out-of-range data before writing anything', t => {
  const { patient, store } = setup(t);
  for (const body of [undefined, { title: '' }, { title: 'Piano', lines: [] }, { title: 'Piano', lines: Array(31).fill(line) }]) {
    assert.throws(() => store.create(patient.id, body), TypeError);
  }
  for (const bad of [null, { unitCents: 0 }, { unitCents: 1.1 }, { unitCents: 100_000_001 }, { quantity: -1 },
    { quantity: 1001 }, { tooth: '59' }, { tooth: 11 }, { code: 'CDT' }, { priority: 'now' }]) {
    const invalid = bad ? { ...line, ...bad } : null;
    assert.throws(() => store.create(patient.id, { title: 'Piano', lines: [line, invalid] }), TypeError);
  }
  assert.throws(() => store.accept(patient.id, { planId: 'invalid', version: NaN }), TypeError);
  assert.deepEqual(store.list(patient.id), []);
});

test('rolls back a proposal and its lines when a database write fails mid-save', t => {
  const { db, patient, store } = setup(t);
  db.exec(`
    CREATE TRIGGER reject_second_treatment_line
    BEFORE INSERT ON treatment_plan_lines WHEN NEW.position = 1
    BEGIN SELECT RAISE(ABORT, 'test rejection'); END;
  `);
  assert.throws(() => store.create(patient.id, { title: 'Proposta incompleta', lines: [line, line] }));
  assert.equal(db.prepare('SELECT count(*) AS total FROM treatment_plans').get().total, 0);
  assert.equal(db.prepare('SELECT count(*) AS total FROM treatment_plan_lines').get().total, 0);
});

test('stores phases and declines a proposal once with a reason', t => {
  const { patient, store } = setup(t);
  const plan = store.create(patient.id, { title: 'Fasi', lines: [{ ...line, phase: 1 }, { ...line, code: 'DEMO-VISITA', phase: 2 }, line] });
  assert.deepEqual(plan.lines.map(item => item.phase), [1, 2, undefined]);
  assert.throws(() => store.create(patient.id, { title: 'X', lines: [{ ...line, phase: 10 }] }), /fase/);
  assert.throws(() => store.decline(patient.id, { planId: plan.id, version: 1, reason: '' }), /motivo/);
  assert.equal(store.decline(patient.id, { planId: plan.id, version: 1, reason: 'Costo' }), 'declined');
  const [listed] = store.list(patient.id);
  assert.deepEqual([listed.status, listed.declineReason, listed.version], ['declined', 'Costo', 2]);
  assert.deepEqual(listed.lines.map(item => item.phase), [1, 2, undefined]);
  assert.equal(store.accept(patient.id, { planId: plan.id, version: 2 }), 'stale');
  assert.equal(store.decline(patient.id, { planId: plan.id, version: 2, reason: 'Di nuovo' }), 'stale');
});

test('preserves proposal snapshots and records who accepted the latest revision', t => {
  const { patient, other, store } = setup(t);
  const initial = store.create(patient.id, { title: 'Prima proposta', lines: [line] });
  const edit = { planId: initial.id, version: 1, title: 'Proposta corretta', lines: [{ ...line, quantity: 2, phase: 9 }] };
  assert.equal(store.revise(other.id, edit, 'Operatore'), 'missing');
  assert.equal(store.revise(patient.id, edit, 'Operatore'), 'revised');
  assert.equal(store.revise(patient.id, edit, 'Operatore'), 'stale');
  assert.equal(store.accept(patient.id, edit), 'stale');
  assert.equal(store.history(other.id, initial.id), null);
  const [{ savedAt, ...revision }] = store.history(patient.id, initial.id);
  assert.ok(savedAt);
  assert.deepEqual(revision, { revision: 1, savedBy: 'Operatore', title: initial.title, lines: initial.lines, totalCents: initial.totalCents });
  assert.throws(() => store.accept(patient.id, { ...edit, version: 2, channel: 'invalid' }), /modalità/);
  assert.equal(store.accept(patient.id, { ...edit, version: 2, channel: 'written' }, 'Secondo operatore'), 'accepted');
  const [accepted] = store.list(patient.id);
  assert.deepEqual([accepted.title, accepted.version, accepted.totalCents, accepted.lines[0].phase], [edit.title, 3, 3998, 9]);
  assert.deepEqual([accepted.acceptedBy, accepted.acceptanceChannel], ['Secondo operatore', 'written']);
  assert.equal(store.revise(patient.id, { ...edit, version: 3 }), 'stale');
});

test('rolls back the snapshot and current version if replacement lines fail to save', t => {
  const { db, patient, store } = setup(t);
  const initial = store.create(patient.id, { title: 'Originale', lines: [line] });
  db.exec(`
    CREATE TRIGGER reject_extra_treatment_line
    BEFORE INSERT ON treatment_plan_lines WHEN NEW.position = 1
    BEGIN SELECT RAISE(ABORT, 'test rejection'); END;
  `);
  assert.throws(() => store.revise(patient.id, { planId: initial.id, version: 1, title: 'Modificato', lines: [line, line] }));
  assert.deepEqual(store.list(patient.id), [initial]);
  assert.deepEqual(store.history(patient.id, initial.id), []);
});

test('links alternatives to a plan for the same patient and accepts one option per group', t => {
  const { patient, other, store } = setup(t);
  const first = store.create(patient.id, { title: 'Prima opzione', lines: [line] });
  const body = { title: 'Altra opzione', lines: [line], alternativeFor: first.id };
  assert.throws(() => store.create(other.id, body), /stesso paziente/);
  const second = store.create(patient.id, body);
  const third = store.create(patient.id, { ...body, alternativeFor: second.id });
  assert.equal(third.alternativeFor, first.id);
  assert.equal(store.accept(patient.id, { planId: second.id, version: 1 }), 'accepted');
  for (const remaining of [first, third]) {
    assert.equal(store.accept(patient.id, { planId: remaining.id, version: 1 }), 'alternative-accepted');
  }
  const separate = store.create(patient.id, { title: 'Piano indipendente', lines: [line] });
  assert.equal(store.accept(patient.id, { planId: separate.id, version: 1 }), 'accepted');
});

test('links a demonstration signature to the accepted quote and rolls back a failed signature write', t => {
  const { db, patient, other, store } = setup(t);
  const plan = store.create(patient.id, { title: 'Preventivo', lines: [line] });
  const acceptance = { planId: plan.id, version: 1, channel: 'in_person', signature: {
    signer: 'Paziente sintetico', strokes: [[[30, 40], [130, 170], [220, 100]]],
  } };
  assert.throws(() => store.accept(patient.id, { ...acceptance, channel: 'phone' }), /di persona/);
  assert.throws(() => store.accept(patient.id, { ...acceptance, signature: { ...acceptance.signature, strokes: [[[0, 0]]] } }), /firma valida/);
  db.exec(`CREATE TRIGGER reject_test_signature BEFORE INSERT ON treatment_plan_signatures
    BEGIN SELECT RAISE(ABORT, 'signature rejected'); END;`);
  assert.throws(() => store.accept(patient.id, acceptance), /signature rejected/);
  assert.equal(store.list(patient.id)[0].status, 'proposed');
  db.exec('DROP TRIGGER reject_test_signature');
  assert.equal(store.accept(patient.id, acceptance, 'Operatore'), 'accepted');
  const accepted = store.list(patient.id)[0];
  assert.equal(accepted.hasSignature, true);
  assert.equal(accepted.signer, undefined);
  assert.equal(store.signature(other.id, plan.id), null);
  const signature = store.signature(patient.id, plan.id);
  assert.deepEqual(signature.strokes, acceptance.signature.strokes);
  assert.equal(signature.quotedRevision, 1);
  assert.equal(signature.acceptedBy, 'Operatore');
  assert.match(signature.quoteHash, /^[a-f0-9]{64}$/);
});

test('keeps provider, prognosis, diagnosis, date and discount per line, also after acceptance, with history', t => {
  const { db, patient, store } = setup(t);
  db.exec("CREATE TABLE agenda_providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1); INSERT INTO agenda_providers VALUES ('dr-a', 'Dott. A', 1), ('dr-old', 'Dott. Vecchio', 0)");
  const details = { providerId: 'dr-a', prognosis: 'good', diagnosis: 'caries', date: '2026-12-21' };
  const plan = store.create(patient.id, { title: 'Dettagli', lines: [{ ...line, ...details }, { ...line, code: 'DEMO-VISITA', tooth: '', quantity: 1, unitCents: 5000 }] });
  assert.deepEqual(store.list(patient.id)[0].lines[0], { code: 'DEMO-IGIENE', label: 'Igiene', tooth: '11', priority: 'normal', quantity: 3,
    unitCents: 1999, totalCents: 5997, ...details });
  for (const [field, value, message] of [['providerId', 'dr-old', /operatore attivo/], ['prognosis', 'nessuna', /prognosi/],
    ['diagnosis', 'x', /diagnosi/], ['date', '2026-02-30', /data valida/], ['discountBps', 10000, /sconto/]]) {
    assert.throws(() => store.create(patient.id, { title: 'Errata', lines: [{ ...line, [field]: value }] }), message);
  }

  // Sconto del 10% sulla prima voce: netto per unità 1799, sconto 3 × 200.
  assert.equal(store.discount(patient.id, { planId: plan.id, version: 1, positions: [0], discountBps: 1000 }), 'revised');
  let [current] = store.list(patient.id);
  assert.deepEqual([current.version, current.lines[0].unitCents, current.lines[0].feeCents, current.lines[0].discountCents, current.discountCents, current.totalCents],
    [2, 1799, 1999, 600, 600, 5397 + 5000]);
  assert.equal(current.lines[0].providerId, 'dr-a');
  assert.throws(() => store.discount(patient.id, { planId: plan.id, version: 2, positions: [5], discountBps: 1000 }), /voci del piano/);
  assert.equal(store.discount(patient.id, { planId: plan.id, version: 1, positions: [0], discountBps: 0 }), 'stale');

  assert.equal(store.accept(patient.id, { planId: plan.id, version: 2 }), 'accepted');
  // Nel piano accettato si modifica la singola voce: operatore tolto, prezzo e dente nuovi, sconto conservato.
  assert.equal(store.editLine(patient.id, { planId: plan.id, version: 3, position: 0,
    line: { providerId: null, tooth: '21', unitCents: 2000, prognosis: 'fair' } }), 'revised');
  [current] = store.list(patient.id);
  assert.equal(current.status, 'accepted');
  assert.deepEqual([current.lines[0].tooth, current.lines[0].feeCents, current.lines[0].unitCents, current.lines[0].prognosis, current.lines[0].providerId],
    ['21', 2000, 1800, 'fair', undefined]);
  assert.throws(() => store.editLine(patient.id, { planId: plan.id, version: 4, position: 0, line: { code: 'DEMO-VISITA' } }), /non validi/);

  // Aggiorna onorari: prezzi dal listino (Igiene 60,00, Visita 40,00), sconto del 10% sulla prima voce mantenuto.
  assert.equal(store.updateFees(patient.id, { planId: plan.id, version: 4 }), 'revised');
  [current] = store.list(patient.id);
  assert.deepEqual(current.lines.map(item => [item.feeCents, item.unitCents]), [[6000, 5400], [undefined, 4000]]);
  assert.deepEqual(store.history(patient.id, plan.id).map(item => item.revision), [4, 3, 1]);
  assert.equal(store.history(patient.id, plan.id)[0].lines[0].unitCents, 1800);

  const declined = store.create(patient.id, { title: 'Rifiutato', lines: [line] });
  store.decline(patient.id, { planId: declined.id, version: 1, reason: 'Prova' });
  assert.equal(store.updateFees(patient.id, { planId: declined.id, version: 2 }), 'stale');
});

test('keeps note, presenter and presentation date in the plan header and saves dated snapshots', t => {
  const { db, patient, store } = setup(t);
  db.exec("CREATE TABLE agenda_providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1); INSERT INTO agenda_providers VALUES ('dr-a', 'Dott. A', 1), ('dr-old', 'Dott. Vecchio', 0)");
  const plan = store.create(patient.id, { title: 'Intestazione', lines: [line] });
  const header = { planId: plan.id, version: 1, note: '  Rivalutare dopo l’igiene.\r\nSeconda riga  ', presenterId: 'dr-a', presentedOn: '2026-12-22' };
  assert.equal(store.header(patient.id, header), 'revised');
  let [current] = store.list(patient.id);
  assert.deepEqual([current.version, current.note, current.presenterId, current.presentedOn],
    [2, 'Rivalutare dopo l’igiene.\nSeconda riga', 'dr-a', '2026-12-22']);
  assert.equal(store.header(patient.id, header), 'stale');
  for (const [field, value, message] of [['presenterId', 'dr-old', /presentatore/], ['presentedOn', '2026-13-01', /presentazione/],
    ['note', 'x'.repeat(2001), /nota/], ['note', 'a\u0007b', /nota/]]) {
    assert.throws(() => store.header(patient.id, { ...header, version: 2, [field]: value }), message);
  }

  // Piano salvato: copia immutabile, la revisione del piano non cambia.
  assert.equal(store.saveSnapshot(patient.id, { planId: plan.id, version: 2 }, 'Operatore'), 'saved');
  assert.equal(store.saveSnapshot(patient.id, { planId: plan.id, version: 1 }), 'stale');
  [current] = store.list(patient.id);
  assert.deepEqual([current.version, current.snapshotCount], [2, 1]);

  // L'intestazione cambia anche nel piano accettato; la nota vuota si toglie e la revisione precedente resta nello storico.
  assert.equal(store.accept(patient.id, { planId: plan.id, version: 2 }), 'accepted');
  assert.equal(store.header(patient.id, { planId: plan.id, version: 3, note: ' ', presenterId: null, presentedOn: null }), 'revised');
  [current] = store.list(patient.id);
  assert.deepEqual([current.status, current.note, current.presenterId, current.presentedOn], ['accepted', undefined, undefined, undefined]);
  assert.equal(store.history(patient.id, plan.id)[0].note, 'Rivalutare dopo l’igiene.\nSeconda riga');
  const [snapshot] = store.snapshots(patient.id, plan.id);
  assert.deepEqual([snapshot.revision, snapshot.savedBy, snapshot.status, snapshot.note, snapshot.presenterId, snapshot.totalCents],
    [2, 'Operatore', 'proposed', 'Rivalutare dopo l’igiene.\nSeconda riga', 'dr-a', 5997]);
  assert.equal(store.snapshots(patient.id, '00000000-0000-4000-8000-000000000000'), null);

  const declined = store.create(patient.id, { title: 'Rifiutato', lines: [line] });
  store.decline(patient.id, { planId: declined.id, version: 1, reason: 'Prova' });
  assert.equal(store.header(patient.id, { planId: declined.id, version: 2, note: 'Tardi' }), 'stale');
});
