import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { attachDrugStore, demoDrugs } from './drugs.mjs';

test('initializes the drug catalog once across concurrent connections', async context => {
  const directory = mkdtempSync(join(tmpdir(), 'prescription-drugs-'));
  const filename = join(directory, 'agenda.sqlite');
  const barrier = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const source = `
    import { DatabaseSync } from 'node:sqlite';
    import { parentPort, workerData } from 'node:worker_threads';
    import { attachDrugStore } from ${JSON.stringify(new URL('./drugs.mjs', import.meta.url).href)};
    const db = new DatabaseSync(workerData.filename);
    db.exec('PRAGMA busy_timeout = 5000');
    const gate = new Int32Array(workerData.barrier);
    if (Atomics.add(gate, 0, 1) === 0) {
      if (Atomics.wait(gate, 0, 1, 5000) === 'timed-out') throw Error('Second connection did not start');
    } else {
      Atomics.notify(gate, 0);
    }
    parentPort.postMessage(attachDrugStore(db).list().length);
    db.close();
  `;
  const workerUrl = new URL('data:text/javascript,' + encodeURIComponent(source));
  const workers = Array.from({ length: 2 }, () => new Worker(workerUrl, { workerData: { filename, barrier } }));
  context.after(async () => {
    await Promise.all(workers.map(worker => worker.terminate()));
    rmSync(directory, { recursive: true, force: true });
  });
  const counts = (await Promise.all(workers.map(worker => once(worker, 'message')))).flat();
  assert.deepEqual(counts, [demoDrugs.length, demoDrugs.length]);

  const db = new DatabaseSync(filename);
  try {
    assert.deepEqual(attachDrugStore(db).list().map(drug => drug.id).sort(), demoDrugs.map(drug => drug.id).sort());
  } finally {
    db.close();
  }
});
