import { copyFile, rename, rm, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { backupDatabase } from './backup.mjs';

// Ripristino di una copia SQLite a servizio fermo: verifica la copia, conserva il database attuale accanto con un
// suffisso e sostituisce il file in un solo passaggio. I file -wal e -shm del database attuale vengono messi da parte.
export function verifyCopy(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const checks = db.prepare('PRAGMA integrity_check').all();
    if (checks.length !== 1 || checks[0].integrity_check !== 'ok') throw new Error('La copia non supera il controllo di integrità SQLite.');
    if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('La copia contiene riferimenti non validi tra le tabelle.');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(row => row.name));
    for (const table of ['appointments', 'patients']) {
      if (!tables.has(table)) throw new Error('Il file non è una copia di OpenDental Web: manca la tabella ' + table + '.');
    }
    return {
      patients: db.prepare('SELECT COUNT(*) AS count FROM patients').get().count,
      appointments: db.prepare('SELECT COUNT(*) AS count FROM appointments').get().count,
    };
  } finally {
    db.close();
  }
}

const exists = file => stat(file).then(() => true, error => {
  if (error.code === 'ENOENT') return false;
  throw error;
});

export async function restoreDatabase(source, target, { now = new Date() } = {}) {
  if (!source || !target || source === ':memory:' || target === ':memory:') {
    throw new TypeError('Indica la copia da ripristinare e il database SQLite di destinazione.');
  }
  const input = resolve(source);
  const output = resolve(target);
  if (input === output) throw new TypeError('La copia e il database di destinazione devono essere file distinti.');
  const counts = verifyCopy(input);
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
  const staging = output + '.restore-' + stamp;
  const previous = (await exists(output)) ? output + '.before-restore-' + stamp : null;
  // La copia passa per un file temporaneo nella stessa cartella, così la sostituzione è atomica.
  await backupDatabase(input, staging);
  try {
    if (previous) {
      await copyFile(output, previous);
      for (const suffix of ['-wal', '-shm']) {
        if (await exists(output + suffix)) await rename(output + suffix, previous + suffix);
      }
    }
    await rename(staging, output);
  } catch (error) {
    await rm(staging, { force: true });
    throw error;
  }
  return { target: output, previous, ...counts };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , source, target, extra] = process.argv;
  try {
    // «--check copia»: solo il controllo, con l'esito in JSON per la pagina Copie di sicurezza.
    if (source === '--check' && target && extra === undefined) {
      console.log(JSON.stringify(verifyCopy(resolve(target))));
      process.exit();
    }
    if (extra !== undefined) throw new TypeError('Indica soltanto la copia da ripristinare e il database di destinazione.');
    const result = await restoreDatabase(source, target);
    console.log(`Ripristino completato: ${result.target} (${result.patients} pazienti, ${result.appointments} appuntamenti).`);
    if (result.previous) console.log('Database precedente conservato in ' + result.previous);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
