import { chmod, link, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

export async function backupDatabase(source, destination) {
  if (!source || !destination || source === ':memory:' || destination === ':memory:') {
    throw new TypeError('Indica un database SQLite su disco e il percorso di una nuova copia.');
  }
  const input = resolve(source);
  const output = resolve(destination);
  if (input === output) throw new TypeError('Origine e destinazione devono essere file distinti.');

  const db = new DatabaseSync(input, { readOnly: true });
  let workingDirectory;
  try {
    workingDirectory = await mkdtemp(join(dirname(output), '.opendental-backup-'));
    const snapshot = join(workingDirectory, 'snapshot.sqlite');
    await backup(db, snapshot);
    const copy = new DatabaseSync(snapshot, { readOnly: true });
    try {
      const checks = copy.prepare('PRAGMA quick_check').all();
      if (checks.length !== 1 || checks[0].quick_check !== 'ok') {
        throw new Error('Il controllo SQLite della copia ha rilevato un errore.');
      }
    } finally {
      copy.close();
    }

    await chmod(snapshot, 0o600);
    // Keep the existing destination intact even if another process creates it.
    await link(snapshot, output);
    return output;
  } finally {
    db.close();
    if (workingDirectory) await rm(workingDirectory, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , source, destination, extra] = process.argv;
  try {
    if (extra !== undefined) throw new TypeError('Indica soltanto il file di origine e la nuova destinazione.');
    const output = await backupDatabase(source, destination);
    console.log('Copia SQLite verificata: ' + output);
  } catch (error) {
    console.error(error.code === 'EEXIST' ? 'La destinazione esiste già. Scegli un nuovo file.' : error.message);
    process.exitCode = 1;
  }
}
