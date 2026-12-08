import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { attachPatientStore } from '../patients/store.mjs';
import { attachRecallStore } from './store.mjs';

function openRecalls(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const patients = attachPatientStore(db);
  const first = patients.create({ firstName: 'Ana', lastName: 'Demo' });
  const second = patients.create({ firstName: 'Bia', lastName: 'Demo' });
  return { store: attachRecallStore(db), first, second };
}

test('lists pending recalls through an inclusive date in due-date order with patient names', t => {
  const { store, first, second } = openRecalls(t);
  store.addRecall(first.id, { dueDate: '2024-03-01', title: 'Successivo alla data' });
  const atCutoff = store.addRecall(second.id, { dueDate: '2024-02-29', title: ' Richiamo fittizio ' });
  const past = store.addRecall(first.id, { dueDate: '2000-01-01', title: 'Già scaduto' });
  assert.equal(atCutoff.title, 'Richiamo fittizio');
  assert.deepEqual(store.queue('2024-02-29'), [
    { ...past, firstName: first.firstName, lastName: first.lastName },
    { ...atCutoff, firstName: second.firstName, lastName: second.lastName },
  ]);
  assert.deepEqual(store.get(second.id), { recalls: [atCutoff], communications: [] });
});

test('closes only pending patient recalls with a matching version and retains their status', t => {
  const { store, first, second } = openRecalls(t);
  const recall = store.addRecall(first.id, { dueDate: '2024-03-01', title: 'Da completare' });
  const cancelled = store.addRecall(first.id, { dueDate: '2024-03-02', title: 'Da annullare' });
  assert.equal(store.transitionRecall(second.id, recall.id, { status: 'completed', version: 1 }), 'missing');
  assert.equal(store.transitionRecall(first.id, recall.id, { status: 'completed', version: 2 }), 'stale');
  assert.equal(store.transitionRecall(first.id, recall.id, { status: 'completed', version: 1 }), 'updated');
  assert.equal(store.transitionRecall(first.id, recall.id, { status: 'cancelled', version: 2 }), 'stale');
  assert.equal(store.transitionRecall(first.id, cancelled.id, { status: 'cancelled', version: 1 }), 'updated');
  assert.deepEqual(store.queue('2024-03-02'), []);
  assert.deepEqual(store.get(first.id).recalls, [
    { ...recall, status: 'completed', version: 2 },
    { ...cancelled, status: 'cancelled', version: 2 },
  ]);
});

test('records communication outcomes with optional links only within the same patient', t => {
  const { store, first, second } = openRecalls(t);
  const recall = store.addRecall(first.id, { dueDate: '2024-03-01', title: 'Richiamo' });
  const linked = store.addCommunication(first.id, { channel: 'phone', outcome: 'no-response', note: ' Nessuna risposta ', recallId: recall.id });
  const unlinked = store.addCommunication(first.id, { channel: 'in-person', outcome: 'reached' });
  assert.equal(linked.note, 'Nessuna risposta');
  assert.equal(unlinked.recallId, null);
  assert.equal(unlinked.note, '');
  assert.deepEqual(store.get(first.id).communications, [unlinked, linked]);
  assert.deepEqual(store.get(second.id).communications, []);
  assert.throws(() => store.addCommunication(second.id, { channel: 'sms', outcome: 'message-left', recallId: recall.id }), TypeError);
  assert.throws(() => store.addCommunication('unknown', { channel: 'other', outcome: 'other' }), /FOREIGN KEY constraint failed/);
});

test('rejects invalid recall dates, statuses, communication channels and text lengths', t => {
  const { store, first } = openRecalls(t);
  const recall = store.addRecall(first.id, { dueDate: '2099-12-31', title: 'Richiamo fittizio' });
  for (const dueDate of ['1999-12-31', '2100-01-01', '2023-02-29', '2024-2-29']) {
    assert.throws(() => store.addRecall(first.id, { dueDate, title: 'Richiamo' }), TypeError);
    assert.throws(() => store.queue(dueDate), TypeError);
  }
  assert.throws(() => store.addRecall(first.id, { dueDate: '2024-02-29', title: 'A'.repeat(121) }), TypeError);
  assert.throws(() => store.transitionRecall(first.id, recall.id, { status: 'pending', version: 1 }), TypeError);
  assert.throws(() => store.transitionRecall(first.id, recall.id, { status: 'completed', version: 0 }), TypeError);
  for (const invalid of [{ channel: 'unknown' }, { outcome: 'unknown' }, { note: 'A'.repeat(1001) }]) {
    assert.throws(() => store.addCommunication(first.id, { channel: 'phone', outcome: 'reached', ...invalid }), TypeError);
  }
  assert.deepEqual(store.get(first.id), { recalls: [recall], communications: [] });
});

test('adds months with end-of-month clamping', async () => {
  const { addMonths } = await import('./store.mjs');
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(addMonths('2026-08-15', 6), '2027-02-15');
  assert.equal(addMonths('2026-12-31', 12), '2027-12-31');
});

test('creates the next recall on completion, shows queue details and logs bulk contacts atomically', async t => {
  const { createAgendaStore } = await import('../agenda/store.mjs');
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const other = store.patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  const recall = store.recalls.addRecall(patient, { title: 'Igiene', dueDate: '2026-03-01', intervalMonths: 6 });
  const plain = store.recalls.addRecall(other, { title: 'Controllo', dueDate: '2026-03-05' });
  assert.equal(recall.intervalMonths, 6);
  assert.throws(() => store.recalls.addRecall(patient, { title: 'X', dueDate: '2026-03-01', intervalMonths: 61 }), TypeError);

  assert.equal(store.recalls.addCommunications({
    entries: [{ patientId: patient, recallId: recall.id }, { patientId: other, recallId: plain.id }],
    channel: 'phone', outcome: 'message-left', note: 'Campagna marzo',
  }), 2);
  assert.throws(() => store.recalls.addCommunications({
    entries: [{ patientId: patient, recallId: recall.id }, { patientId: other, recallId: recall.id }], channel: 'sms', outcome: 'reached',
  }), TypeError);
  assert.equal(store.recalls.get(patient).communications.length, 1, 'failed bulk writes nothing');

  const [first] = store.recalls.queue('2026-03-31', { withDetails: true });
  assert.equal(first.lastOutcome, 'message-left');
  assert.equal(first.contacts, 1);
  assert.equal('lastOutcome' in store.recalls.queue('2026-03-31')[0], false);

  assert.equal(store.recalls.transitionRecall(patient, recall.id, { status: 'completed', version: 1, completedOn: '2026-03-10' }), 'updated');
  const recalls = store.recalls.get(patient).recalls;
  const next = recalls.find(item => item.status === 'pending');
  assert.equal(next.dueDate, '2026-09-10');
  assert.equal(next.intervalMonths, 6);
  assert.equal(recalls.find(item => item.id === recall.id).nextRecallId, next.id);
  assert.equal(store.recalls.transitionRecall(other, plain.id, { status: 'completed', version: 1 }), 'updated');
  assert.equal(store.recalls.get(other).recalls.length, 1, 'no interval, no recurrence');
  assert.equal(store.recalls.transitionRecall(patient, recall.id, { status: 'cancelled', version: 2 }), 'stale');
});

test('recall rules create or move the pending recall when a procedure is recorded', async t => {
  const { createAgendaStore } = await import('../agenda/store.mjs');
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  assert.equal(store.recalls.rules.save({ code: 'DEMO-IGIENE', title: 'Igiene', intervalMonths: 6 }), 'saved');
  assert.throws(() => store.recalls.rules.save({ code: 'DEMO-IGIENE', title: 'Igiene', intervalMonths: 0 }), TypeError);
  store.clinical.addProcedure(patient, { code: 'DEMO-IGIENE', date: '2026-08-31' });
  let pending = store.recalls.get(patient).recalls.filter(item => item.status === 'pending');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].dueDate, '2027-02-28');
  assert.equal(pending[0].intervalMonths, 6);
  assert.match(pending[0].id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  store.clinical.addProcedure(patient, { code: 'DEMO-IGIENE', date: '2026-10-15' });
  pending = store.recalls.get(patient).recalls.filter(item => item.status === 'pending');
  assert.deepEqual(pending.map(item => [item.dueDate, item.version]), [['2027-04-15', 2]]);
  store.clinical.addProcedure(patient, { code: 'DEMO-VISITA', date: '2026-10-15' });
  assert.equal(store.recalls.get(patient).recalls.length, 1, 'codes without rules do nothing');
  const [rule] = store.recalls.rules.list();
  assert.equal(store.recalls.rules.save({ ...rule, intervalMonths: 12, version: 9 }), 'stale');
  assert.equal(store.recalls.rules.remove('DEMO-IGIENE', rule.version), 'removed');
});
