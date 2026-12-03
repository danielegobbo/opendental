import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { backupDatabase } from './backup.mjs';

test('backs up committed SQLite changes while preserving source and destination on retry', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'agenda-backup-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'agenda.sqlite');
  const target = join(directory, 'copy.sqlite');
  const db = new DatabaseSync(source);
  try {
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE demo (name TEXT); INSERT INTO demo VALUES ('Dato fittizio');");
    assert.equal(await backupDatabase(source, target), target);
    const snapshot = new DatabaseSync(target, { readOnly: true });
    try {
      assert.equal(snapshot.prepare('SELECT name FROM demo').get().name, 'Dato fittizio');
    } finally {
      snapshot.close();
    }
    const original = await readFile(target);
    db.exec("INSERT INTO demo VALUES ('Riga successiva');");
    await assert.rejects(backupDatabase(source, target), { code: 'EEXIST' });
    assert.deepEqual(await readFile(target), original);
    assert.equal(db.prepare('SELECT COUNT(*) AS rows FROM demo').get().rows, 2);
    assert.ok((await readdir(directory)).every(name => !name.startsWith('.opendental-backup-')));
  } finally {
    db.close();
  }
});

test('rejects a missing source and a source reused as destination', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'agenda-backup-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'missing.sqlite');
  const target = join(directory, 'copy.sqlite');
  await assert.rejects(backupDatabase(source, target));
  await assert.rejects(backupDatabase(source, source), /distinti/);
  await assert.rejects(backupDatabase(':memory:', target), /su disco/);
  assert.deepEqual(await readdir(directory), []);
});
