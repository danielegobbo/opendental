import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';
import { backupDatabase } from './backup.mjs';
import { restoreDatabase, validateCopy } from './restore.mjs';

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

const folderFor = async context => {
  const directory = await mkdtemp(join(tmpdir(), 'agenda-restore-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
};

test('refuses a copy the program cannot open before replacing the archive', async context => {
  const directory = await folderFor(context);
  const live = join(directory, 'agenda.sqlite');
  const store = createAgendaStore(live);
  store.patients.create({ firstName: 'Ada', lastName: 'Fittizia' });
  store.close();
  const before = await readFile(live);
  const partial = join(directory, 'parziale.sqlite');
  const other = new DatabaseSync(partial);
  other.exec('CREATE TABLE patients (id TEXT); CREATE TABLE appointments (id TEXT)');
  other.close();
  const untouched = await readFile(partial);
  await assert.rejects(validateCopy(partial), /non si apre con questa versione/);
  await assert.rejects(restoreDatabase(partial, live), /non si apre con questa versione/);
  assert.deepEqual(await readFile(live), before);
  assert.deepEqual(await readFile(partial), untouched);
  assert.deepEqual((await readdir(directory)).sort(), ['agenda.sqlite', 'parziale.sqlite']);
  createAgendaStore(live).close();
});

test('restores a copy written by an earlier version, still upgradable at the next start', async context => {
  const directory = await folderFor(context);
  const live = join(directory, 'agenda.sqlite');
  const copy = join(directory, 'copia.sqlite');
  const store = createAgendaStore(copy);
  store.patients.create({ firstName: 'Ada', lastName: 'Fittizia' });
  store.close();
  // Una versione precedente non aveva ancora queste tabelle.
  const old = new DatabaseSync(copy);
  old.exec('DROP TABLE provider_compensation_state; DROP TABLE account_allocations');
  old.close();
  assert.equal((await restoreDatabase(copy, live)).previous, null);
  const upgraded = createAgendaStore(live);
  assert.equal(upgraded.patients.search('Fittizia').length, 1);
  upgraded.close();
});

test('puts everything back when the replacement fails', async context => {
  const directory = await folderFor(context);
  const live = join(directory, 'agenda.sqlite');
  const copy = join(directory, 'copia.sqlite');
  createAgendaStore(copy).close();
  const store = createAgendaStore(live);
  store.patients.create({ firstName: 'Ada', lastName: 'Fittizia' });
  store.close();
  const before = await readFile(live);
  await writeFile(live + '-shm', 'accessorio');
  const replace = async () => { throw new Error('Disco pieno.'); };
  await assert.rejects(restoreDatabase(copy, live, { replace }), /Disco pieno/);
  assert.deepEqual(await readFile(live), before);
  const names = await readdir(directory);
  assert.deepEqual(names.filter(name => !name.endsWith('-shm')).sort(), ['agenda.sqlite', 'copia.sqlite']);
  const again = createAgendaStore(live);
  assert.equal(again.patients.search('Fittizia').length, 1);
  again.close();
});
