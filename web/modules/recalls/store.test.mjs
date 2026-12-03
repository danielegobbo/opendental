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
