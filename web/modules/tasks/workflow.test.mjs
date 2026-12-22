import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';
import { nextDate, readRepeat } from './repeat.mjs';

const ada = { sub: 'local:ada', name: 'Ada' };
const bea = { sub: 'local:bea', name: 'Bea' };
const people = () => [{ id: ada.sub, name: 'Ada' }, { id: bea.sub, name: 'Bea' }];
const today = '2026-03-02';
const options = { people, today };
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]).toString('base64');

function open(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  t.after(() => store.close());
  return store;
}

test('computes the next reminder by day, chosen weekdays, month and year', () => {
  const next = (due, repeat, now = due) => nextDate(due, readRepeat(repeat, due), now);
  assert.equal(next('2026-03-02', { every: 'day', interval: 3 }), '2026-03-05');
  assert.equal(next('2026-03-02', { every: 'day', interval: 3 }, '2026-03-05'), '2026-03-08', 'late: first date after today');
  assert.equal(next('2026-03-02', { every: 'day' }, '2026-02-20'), '2026-03-03', 'early: still after the due date');
  assert.equal(next('2026-03-02', { every: 'week', days: [1, 4] }), '2026-03-05');
  assert.equal(next('2026-03-05', { every: 'week', interval: 2, days: [1, 4] }), '2026-03-16');
  assert.equal(next('2026-03-04', { every: 'week' }), '2026-03-11');
  assert.equal(next('2026-01-31', { every: 'month' }), '2026-02-28');
  assert.equal(next('2024-02-29', { every: 'year' }), '2025-02-28');
  // Il giorno di partenza resta: dopo febbraio si torna al 31.
  const kept = readRepeat({ every: 'month', day: 31 }, '2026-02-28');
  assert.equal(nextDate('2026-02-28', kept, '2026-02-28'), '2026-03-31');
  assert.equal(next('2099-12-31', { every: 'day' }), null);
  for (const [repeat, due] of [[{ every: 'hour' }, today], [{ every: 'day', interval: 0 }, today], [{ every: 'week', days: [] }, today], [{ every: 'week', days: [8] }, today], [{ every: 'day' }, null]]) {
    assert.throws(() => readRepeat(repeat, due), { name: 'TaskError', status: 400 });
  }
});

test('assigns, notifies, replies and tracks what each user has read', t => {
  const { tasks } = open(t);
  const sent = tasks.create({ title: 'Chiamare il laboratorio', assigneeId: bea.sub, priorityId: 'high' }, ada, options);
  assert.deepEqual([sent.assignee, sent.unread], ['Bea', false], 'not new for its author');
  assert.deepEqual(tasks.fresh(bea.sub, today).map(task => task.id), [sent.id]);
  assert.deepEqual(tasks.fresh(ada.sub, today), []);
  tasks.read(sent.id, bea, today);
  assert.deepEqual(tasks.fresh(bea.sub, today), []);

  // Risposta: passa all'autore, che la vede come nuova.
  const replied = tasks.addNote(sent.id, { text: 'Consegna giovedì', reply: true }, bea, options);
  assert.deepEqual([replied.assigneeId, replied.noteCount], [ada.sub, 1]);
  assert.deepEqual(tasks.fresh(ada.sub, today).map(task => task.id), [sent.id]);
  // Chiusa da un collega: lo sa solo chi l'ha aperta.
  tasks.read(sent.id, ada, today);
  tasks.update(sent.id, { version: replied.version, status: 'done' }, bea, options);
  assert.equal(tasks.fresh(ada.sub, today)[0].status, 'done');
  const { notes, history } = tasks.detail(sent.id, { me: ada.sub, today });
  assert.deepEqual([notes[0].author, notes[0].text], ['Bea', 'Consegna giovedì']);
  assert.deepEqual(history.map(entry => entry.action), ['done', 'replied', 'created']);

  assert.throws(() => tasks.create({ title: 'X', assigneeId: 'local:nessuno' }, ada, options), { status: 400 });
  assert.throws(() => tasks.create({ title: 'X', priorityId: 'nessuna' }, ada, options), { status: 400 });
  const own = tasks.create({ title: 'Mia' }, ada, options);
  assert.throws(() => tasks.addNote(own.id, { text: 'x', reply: true }, ada, options), /altra persona/);
});

test('recurring reminders create one successor that becomes new when due', t => {
  const { tasks } = open(t);
  const reminder = tasks.create({ title: 'Test sterilizzatrice', dueDate: today, repeat: { every: 'week' }, assigneeId: bea.sub }, ada, options);
  const done = tasks.update(reminder.id, { version: reminder.version, status: 'done' }, bea, options);
  assert.equal(done.nextDueDate, '2026-03-09');
  const [next] = tasks.list({ me: bea.sub, today });
  assert.deepEqual([next.dueDate, next.assignee, next.createdBy, next.unread], ['2026-03-09', 'Bea', 'Ada', false]);
  assert.deepEqual(tasks.fresh(bea.sub, today), []);
  assert.deepEqual(tasks.fresh(bea.sub, '2026-03-09').map(task => task.id), [next.id]);
  tasks.read(next.id, bea, '2026-03-09');
  assert.deepEqual(tasks.fresh(bea.sub, '2026-03-10'), []);
  // Riaperta e chiusa di nuovo: nessun doppione.
  const again = tasks.update(reminder.id, { version: done.version, status: 'open' }, bea, options);
  assert.equal(tasks.update(reminder.id, { version: again.version, status: 'done' }, bea, options).nextDueDate, undefined);
  assert.equal(tasks.list({ today }).length, 1);
});

test('lists nest, archive and notify their followers, sublists included', t => {
  const { tasks } = open(t);
  const { lists } = tasks;
  const office = lists.create({ name: 'Segreteria' });
  const orders = lists.create({ name: 'Ordini', parentId: office.id });
  assert.throws(() => lists.create({ name: 'segreteria' }), { status: 409 });
  assert.throws(() => lists.update(office.id, { version: 1, parentId: orders.id }), /sé stesso/);
  lists.subscribe(office.id, bea.sub, true);
  const task = tasks.create({ title: 'Ordinare guanti', listId: orders.id }, ada, options);
  assert.deepEqual(tasks.fresh(bea.sub, today).map(item => item.id), [task.id]);
  lists.subscribe(office.id, bea.sub, false);
  assert.deepEqual(tasks.fresh(bea.sub, today), []);
  assert.deepEqual(tasks.list({ listId: office.id, today }).map(item => item.listName), ['Ordini']);
  assert.throws(() => lists.remove(orders.id, 1), { status: 409 });
  assert.throws(() => lists.update(office.id, { version: 1, archived: true }), /sottoelenchi/);
  lists.update(orders.id, { version: 1, archived: true });
  assert.throws(() => tasks.create({ title: 'X', listId: orders.id }, ada, options), /archiviato/);
  const moved = tasks.update(task.id, { version: 1, listId: office.id }, ada, options);
  assert.equal(moved.listName, 'Segreteria');
  assert.equal(lists.remove(orders.id, 2).name, 'Ordini');
  let parentId = office.id;
  for (const name of ['2', '3', '4', '5']) parentId = lists.create({ name, parentId }).id;
  assert.throws(() => lists.create({ name: '6', parentId }), /5 livelli/);
});

test('filters by person, author, priority, dates and text, notes and patient included', t => {
  const store = open(t);
  const { tasks } = store;
  const patientId = store.patients.create({ firstName: 'Tea', lastName: 'Compito' }).id;
  const a = tasks.create({ title: 'Preventivo', patientId, dueDate: '2026-03-03', priorityId: 'low' }, ada, options);
  const b = tasks.create({ title: 'Sconto 50%', assigneeId: ada.sub, dueDate: '2026-03-03', priorityId: 'high' }, bea, options);
  tasks.addNote(a.id, { text: 'Lasciato messaggio in segreteria' }, bea, options);
  const ids = filter => tasks.list({ me: ada.sub, today, ...filter }).map(task => task.id);
  assert.deepEqual(ids({}), [b.id, a.id], 'same date: priority first');
  assert.deepEqual([ids({ mine: true }), ids({ created: true }), ids({ assigneeId: ada.sub }), ids({ patientId }), ids({ priorityId: 'low' })], [[b.id], [a.id], [b.id], [a.id], [a.id]]);
  assert.deepEqual([ids({ q: 'segreteria' }), ids({ q: 'tea comp' }), ids({ q: '50%' }), ids({ q: '%' }), ids({ q: '_' })], [[a.id], [a.id], [b.id], [b.id], []]);
  assert.deepEqual([ids({ from: '2026-03-04' }), ids({ from: '2026-03-01', to: '2026-03-03' }).length], [[], 2]);
  assert.throws(() => ids({ from: 'ieri' }), { status: 400 });
});

test('copies, attaches files and deletes a task with everything it holds', t => {
  const { tasks } = open(t);
  const task = tasks.create({ title: 'Referto', dueDate: today }, ada, options);
  tasks.addNote(task.id, { text: 'Prima nota' }, bea, options);
  tasks.addFile(task.id, { name: 'Referto.png', contentBase64: png }, ada, today);
  assert.throws(() => tasks.addFile(task.id, { name: 'script.exe', contentBase64: png }, ada), { status: 400 });
  assert.throws(() => tasks.addFile(task.id, { name: 'finto.pdf', contentBase64: png }, ada), { status: 400 });
  const copy = tasks.copy(task.id, bea, today);
  const detail = tasks.detail(copy.id, { me: bea.sub, today });
  assert.deepEqual([copy.createdBy, detail.notes[0].author, detail.files[0].name], ['Bea', 'Bea', 'Referto.png']);
  assert.throws(() => tasks.remove(task.id, 99), { status: 409 });
  tasks.remove(task.id, tasks.get(task.id).version);
  assert.equal(tasks.get(task.id), undefined);
  assert.throws(() => tasks.detail(task.id), { status: 404 });
  assert.equal(tasks.removeFile(copy.id, detail.files[0].id, bea).fileCount, 0);
});

test('a task without assignee, list or author account is new for nobody', t => {
  const store = open(t);
  store.tasks.create({ title: 'Vecchia', dueDate: today }, 'Reception');
  assert.deepEqual(store.tasks.fresh(ada.sub, today), []);
  assert.equal(store.tasks.list({ me: ada.sub, today })[0].assigneeId, null);
});
