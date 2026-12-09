import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';
import { backupDatabase } from './backup.mjs';
import { restoreDatabase } from './restore.mjs';

test('restores a verified copy and keeps the replaced database aside', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'agenda-restore-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const live = join(directory, 'agenda.sqlite');
  const copy = join(directory, 'copia.sqlite');
  let store = createAgendaStore(live);
  store.patients.create({ firstName: 'Ada', lastName: 'Fittizia' });
  store.close();
  await backupDatabase(live, copy);
  store = createAgendaStore(live);
  store.patients.create({ firstName: 'Bea', lastName: 'Successiva' });
  store.close();

  const result = await restoreDatabase(copy, live, { now: new Date('2026-12-09T15:00:00Z') });
  assert.equal(result.patients, 1);
  assert.equal(result.previous, live + '.before-restore-20261209T150000');
  const restored = new DatabaseSync(live, { readOnly: true });
  const before = new DatabaseSync(result.previous, { readOnly: true });
  try {
    assert.equal(restored.prepare('SELECT COUNT(*) AS count FROM patients').get().count, 1);
    assert.equal(before.prepare('SELECT COUNT(*) AS count FROM patients').get().count, 2);
  } finally {
    restored.close();
    before.close();
  }
  assert.ok((await readdir(directory)).every(name => !name.includes('.restore-') && !name.startsWith('.opendental-backup-')));
});

test('refuses a damaged or foreign file and leaves the target untouched', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'agenda-restore-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const live = join(directory, 'agenda.sqlite');
  const store = createAgendaStore(live);
  store.close();
  const foreign = join(directory, 'altro.sqlite');
  const other = new DatabaseSync(foreign);
  other.exec('CREATE TABLE demo (name TEXT)');
  other.close();
  await assert.rejects(restoreDatabase(foreign, live), /manca la tabella/);
  const broken = join(directory, 'rotto.sqlite');
  await writeFile(broken, 'non è un database');
  await assert.rejects(restoreDatabase(broken, live));
  await assert.rejects(restoreDatabase(live, live), TypeError);
  assert.deepEqual((await readdir(directory)).sort(), ['agenda.sqlite', 'altro.sqlite', 'rotto.sqlite']);
});
