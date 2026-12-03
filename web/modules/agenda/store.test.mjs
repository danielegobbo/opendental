import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { createAgendaStore } from './store.mjs';

const candidate = {
  patientName: 'Demo',
  operatoryId: 'chair-A',
  startMinute: 60,
  pattern: 'XX',
  status: 'scheduled',
};

test('preserves a broken appointment across restart and rejects stale writes', t => {
  const directory = mkdtempSync(join(tmpdir(), 'agenda-store-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, 'agenda.sqlite');
  const store = createAgendaStore(filename);
  let broken;
  try {
    const { appointment } = store.save(candidate);
    assert.equal(appointment.version, 1);
    assert.deepEqual(store.list(70, 71), []);
    assert.deepEqual(store.list(69, 70), [appointment]);
    ({ appointment: broken } = store.save({ id: appointment.id, version: 1, status: 'broken' }));
    assert.equal(broken.version, 2);
    assert.equal(broken.patientName, appointment.patientName);
    assert.deepEqual(store.save({ id: appointment.id, version: 2, startMinute: 70 }), { broken: true });
    assert.deepEqual(store.save(appointment), { stale: true });
    assert.deepEqual(store.remove(appointment.id, 1), { stale: true });
    assert.throws(() => store.save({ ...candidate, status: 'invalid' }));
  } finally {
    store.close();
  }

  const reopened = createAgendaStore(filename);
  try {
    assert.deepEqual(reopened.list(60, 70), [broken]);
    assert.ok(reopened.save(candidate).appointment);
    assert.deepEqual(reopened.remove(broken.id, 2), { removed: true });
    assert.deepEqual(reopened.remove(broken.id, 2), { missing: true });
  } finally {
    reopened.close();
  }
});

test('only one writer can reserve the same slot across independent connections', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'agenda-store-'));
  const filename = join(directory, 'agenda.sqlite');
  const moduleUrl = new URL('./store.mjs', import.meta.url).href;
  const barrier = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const source = `
    import { parentPort, workerData } from 'node:worker_threads';
    import { createAgendaStore } from ${JSON.stringify(moduleUrl)};
    const store = createAgendaStore(workerData.filename);
    let result;
    try {
      const gate = new Int32Array(workerData.barrier);
      if (Atomics.add(gate, 0, 1) === 0) {
        if (Atomics.wait(gate, 0, 1, 5000) === 'timed-out') throw Error('Second writer did not start');
      } else {
        Atomics.notify(gate, 0);
      }
      result = store.save(workerData.candidate);
    } finally {
      store.close();
    }
    parentPort.postMessage(result);
  `;
  const workerUrl = new URL(`data:text/javascript,${encodeURIComponent(source)}`);
  const workers = ['Demo 1', 'Demo 2'].map(patientName => new Worker(workerUrl, {
    workerData: { filename, barrier, candidate: { ...candidate, patientName } },
  }));
  t.after(async () => {
    await Promise.all(workers.map(worker => worker.terminate()));
    rmSync(directory, { recursive: true, force: true });
  });
  const results = (await Promise.all(workers.map(worker => once(worker, 'message')))).flat();
  const [reservation] = results.filter(result => result.appointment);
  assert.ok(reservation);
  assert.deepEqual(results.filter(result => result.conflicts), [
    { conflicts: [{ kind: 'appointment', id: reservation.appointment.id }] },
  ]);
});

test('opens the previous demo schema without inventing patient links', async t => {
  const { DatabaseSync } = await import('node:sqlite');
  const directory = mkdtempSync(join(tmpdir(), 'agenda-previous-'));
  const filename = join(directory, 'agenda.sqlite');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const old = new DatabaseSync(filename);
  old.exec(`
    CREATE TABLE appointments (
      id TEXT PRIMARY KEY NOT NULL,
      patient_name TEXT NOT NULL,
      operatory_id TEXT NOT NULL,
      start_minute INTEGER NOT NULL,
      pattern TEXT NOT NULL,
      status TEXT NOT NULL,
      version INTEGER NOT NULL
    ) STRICT;
    INSERT INTO appointments VALUES ('legacy', 'Nome Demo', 'chair-A', 60, 'XX', 'scheduled', 1);
  `);
  old.close();

  const store = createAgendaStore(filename);
  let patientId;
  try {
    assert.equal(store.list(60, 70)[0].patientName, 'Nome Demo');
    assert.equal(store.list(60, 70)[0].patientId, null);
    const patient = store.patients.create({ firstName: 'Nome', lastName: 'Demo' });
    patientId = patient.id;
    assert.deepEqual(store.listByPatient(patient.id), []);
    store.clinical.addNote(patient.id, { text: 'Nota fittizia conservata al riavvio' });
    const recall = store.recalls.addRecall(patient.id, { title: 'Richiamo fittizio', dueDate: '2027-01-11' });
    store.recalls.addCommunication(patient.id, { channel: 'phone', outcome: 'reached', recallId: recall.id });
    store.insurance.add(patient.id, { insurer: 'Assicuratore fittizio', coverageBps: 2500, validFrom: '2027-01-11' });
    const moved = store.save({ id: 'legacy', startMinute: 70, version: 1 });
    assert.equal(moved.appointment.patientId, null);
    assert.equal(moved.appointment.patientName, 'Nome Demo');
  } finally {
    store.close();
  }
  const reopened = createAgendaStore(filename);
  try {
    assert.equal(reopened.clinical.get(patientId).notes[0].text, 'Nota fittizia conservata al riavvio');
    const { recalls, communications } = reopened.recalls.get(patientId);
    assert.equal(recalls[0].title, 'Richiamo fittizio');
    assert.equal(communications[0].recallId, recalls[0].id);
    const [coverage] = reopened.insurance.list(patientId);
    assert.deepEqual(reopened.insurance.estimate(patientId, { coverageId: coverage.id, date: '2027-01-11', totalCents: 102 }), {
      totalCents: 102, insuranceCents: 26, patientCents: 76,
    });
    assert.equal(reopened.list(70, 80)[0].patientId, null);
  } finally {
    reopened.close();
  }
});
