import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { holdSubmissions } from '../submissions/queue.mjs';
import { backupDatabase } from './backup.mjs';

// Ripristino di una copia SQLite a servizio fermo: controlla la copia e prova ad aprirla con il programma, conserva il
// database attuale accanto con un suffisso e sostituisce il file in un solo passaggio. I file -wal, -shm e -journal del
// database attuale vengono messi da parte; se la sostituzione non riesce tornano al loro posto. Nel database ripristinato gli
// invii elettronici restano sospesi finché un operatore non li confronta con l'intermediario.
const trialProgram = fileURLToPath(new URL('open-trial.mjs', import.meta.url));
const sideFiles = ['-wal', '-shm', '-journal'];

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

/**
 * Controllo completo: oltre a `verifyCopy` apre con il programma una copia di prova, creata in `folder`, così gli
 * aggiornamenti dello schema vengono eseguiti davvero. La copia indicata non viene modificata e la prova viene eliminata.
 */
export async function validateCopy(file, folder = dirname(resolve(file))) {
  const counts = verifyCopy(file);
  const working = await mkdtemp(join(resolve(folder), '.opendental-prova-'));
  try {
    const trial = join(working, 'prova.sqlite');
    await backupDatabase(file, trial);
    // In un processo separato: un'apertura interrotta a metà non lascia il file aperto in questo.
    const { stdout } = await promisify(execFile)(process.execPath, [trialProgram, trial], { windowsHide: true });
    const { error } = JSON.parse(stdout);
    if (error) throw new Error('La copia non si apre con questa versione di OpenDental Web: ' + error);
    const opened = verifyCopy(trial);
    if (opened.patients < counts.patients || opened.appointments < counts.appointments) {
      throw new Error('La copia perde pazienti o appuntamenti quando si apre con questa versione di OpenDental Web.');
    }
    return counts;
  } finally {
    await rm(working, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

// Aprire il database attuale completa o annulla una scrittura interrotta, così la copia conservata è coerente da sola.
// Un database danneggiato si può comunque sostituire.
function settle(file) {
  try {
    const db = new DatabaseSync(file);
    try {
      db.prepare('SELECT COUNT(*) AS count FROM sqlite_master').get();
    } finally {
      db.close();
    }
  } catch { /* si conserva il file com'è */ }
}

function suspendSubmissions(file, now) {
  const db = new DatabaseSync(file);
  try {
    holdSubmissions(db, now.toISOString());
    // Un solo file da sostituire: le scritture non devono restare nel -wal.
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } finally {
    db.close();
  }
}

const exists = file => stat(file).then(() => true, error => {
  if (error.code === 'ENOENT') return false;
  throw error;
});

export async function restoreDatabase(source, target, { now = new Date(), replace = rename } = {}) {
  if (!source || !target || source === ':memory:' || target === ':memory:') {
    throw new TypeError('Indica la copia da ripristinare e il database SQLite di destinazione.');
  }
  const input = resolve(source);
  const output = resolve(target);
  if (input === output) throw new TypeError('La copia e il database di destinazione devono essere file distinti.');
  const counts = await validateCopy(input, dirname(output));
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
  const staging = output + '.restore-' + stamp;
  const previous = (await exists(output)) ? output + '.before-restore-' + stamp : null;
  // La copia passa per un file temporaneo nella stessa cartella, così la sostituzione è atomica.
  await backupDatabase(input, staging);
  const moved = [];
  try {
    suspendSubmissions(staging, now);
    if (previous) {
      settle(output);
      await copyFile(output, previous);
    }
    for (const suffix of sideFiles) {
      if (!await exists(output + suffix)) continue;
      const aside = output + '.before-restore-' + stamp + suffix;
      await rename(output + suffix, aside);
      moved.push([aside, output + suffix]);
    }
    await replace(staging, output);
  } catch (error) {
    for (const [aside, original] of moved) await rename(aside, original);
    await rm(staging, { force: true });
    if (previous) await rm(previous, { force: true });
    throw error;
  }
  return { target: output, previous, ...counts };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , source, target, extra] = process.argv;
  try {
    // «--check copia»: solo il controllo, con l'esito in JSON per la pagina Copie di sicurezza.
    if (source === '--check' && target && extra === undefined) {
      console.log(JSON.stringify(await validateCopy(resolve(target))));
      process.exit();
    }
    if (extra !== undefined) throw new TypeError('Indica soltanto la copia da ripristinare e il database di destinazione.');
    const result = await restoreDatabase(source, target);
    console.log(`Ripristino completato: ${result.target} (${result.patients} pazienti, ${result.appointments} appuntamenti).`);
    console.log('Invii elettronici sospesi: confronta gli esiti con gli intermediari, poi riprendili da Assicurazioni e Contabilità.');
    if (result.previous) console.log('Database precedente conservato in ' + result.previous);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
