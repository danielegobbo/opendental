import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { restoreDatabase } from './restore.mjs';

// Copie di sicurezza dalla pagina: creazione, controllo, scaricamento e ripristino al riavvio. Copia e controllo girano in
// un processo separato, così un archivio grande non ferma le richieste degli altri utenti.
export class BackupError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'BackupError';
    this.status = status;
  }
}
const fail = (status, message) => { throw new BackupError(status, message); };
const run = promisify(execFile);
const script = name => fileURLToPath(new URL('./' + name, import.meta.url));
const copyName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,100}\.sqlite$/;
const requestFile = database => database + '.restore-request.json';
const missing = error => error.code === 'ENOENT';
const sizeOf = file => stat(file).then(info => info.size, error => missing(error) ? 0 : Promise.reject(error));
export const defaultDirectory = database => join(dirname(resolve(database)), 'backups');

async function readRequest(database) {
  try {
    const value = JSON.parse(await readFile(requestFile(database), 'utf8'));
    return typeof value?.name === 'string' && copyName.test(value.name) ? value : null;
  } catch (error) {
    if (missing(error) || error instanceof SyntaxError) return null;
    throw error;
  }
}

/** Esiti delle copie nel database: chi l'ha avviata, quando e con quale risultato. */
export function attachBackupRuns(db, write) {
  write(() => db.exec(`CREATE TABLE IF NOT EXISTS backup_runs (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    actor TEXT NOT NULL,
    created_at TEXT NOT NULL,
    size_bytes INTEGER,
    error TEXT NOT NULL DEFAULT ''
  ) STRICT`));
  const insert = db.prepare('INSERT INTO backup_runs (name, actor, created_at, size_bytes, error) VALUES (?, ?, ?, ?, ?)');
  const latest = db.prepare('SELECT name, actor, created_at AS createdAt, size_bytes AS sizeBytes, error FROM backup_runs ORDER BY id DESC LIMIT 200');
  return {
    add: ({ name, actor, createdAt, sizeBytes = null, error = '' }) => { insert.run(name, actor, createdAt, sizeBytes, error); },
    list: () => latest.all().map(row => ({ ...row })),
  };
}

export function createBackupService({ database, directory = defaultDirectory(database), warnDays = 7, runs, now = () => new Date(), execute = run }) {
  if (!Number.isSafeInteger(warnDays) || warnDays < 1 || warnDays > 365) throw new TypeError('OPENDENTAL_BACKUP_WARN_DAYS deve essere un numero intero da 1 a 365.');
  const source = resolve(database);
  const folder = resolve(directory);
  let running = false;
  let known = [];

  async function files() {
    let names;
    try {
      names = await readdir(folder);
    } catch (error) {
      if (missing(error)) return known = [];
      throw error;
    }
    const found = await Promise.all(names.filter(name => copyName.test(name)).map(async name => {
      const info = await stat(join(folder, name)).catch(error => missing(error) ? null : Promise.reject(error));
      return info?.isFile() ? { name, sizeBytes: info.size, createdAt: info.mtime.toISOString() } : null;
    }));
    return known = found.filter(Boolean).sort((one, two) => two.createdAt.localeCompare(one.createdAt));
  }
  const isOverdue = last => !last || now() - new Date(last) > warnDays * 86_400_000;
  async function find(name) {
    if (!copyName.test(name)) fail(400, 'Nome della copia non valido.');
    return (await files()).find(file => file.name === name) ?? fail(404, 'Copia non trovata.');
  }
  async function exclusive(operation) {
    if (running) fail(409, 'Un’altra operazione sulle copie è in corso. Attendi che finisca.');
    running = true;
    try {
      return await operation();
    } finally {
      running = false;
    }
  }
  const check = async name => {
    try {
      const { stdout } = await execute(process.execPath, [script('restore.mjs'), '--check', join(folder, name)], { windowsHide: true });
      return JSON.parse(stdout);
    } catch (error) {
      console.error('Controllo della copia:', String(error.stderr || error.message).trim().slice(0, 500));
      return fail(409, 'La copia non supera il controllo: non è un archivio integro di OpenDental Web.');
    }
  };

  async function list() {
    const history = runs.list();
    const authors = new Map(history.filter(entry => !entry.error).map(entry => [entry.name, entry.actor]));
    const copies = (await files()).map(file => ({ ...file, actor: authors.get(file.name) ?? '' }));
    const failure = history[0]?.error ? history[0] : null;
    return { available: true, copies, warnDays, running, overdue: isOverdue(copies[0]?.createdAt), databaseBytes: await sizeOf(source),
      pending: await readRequest(source), failure: failure && { createdAt: failure.createdAt, actor: failure.actor, error: failure.error } };
  }

  return {
    list,
    /** Stato per l'avviso periodico: legge la cartella al massimo una volta al minuto. */
    overdue: (() => {
      let checked = 0;
      return async () => {
        if (Date.now() - checked > 60_000) {
          checked = Date.now();
          await files();
        }
        return isOverdue(known[0]?.createdAt);
      };
    })(),
    create: actor => exclusive(async () => {
      const createdAt = now().toISOString();
      const name = 'agenda-' + createdAt.slice(0, 19).replace(/[-:]/g, '').replace('T', '-') + '.sqlite';
      try {
        await mkdir(folder, { recursive: true, mode: 0o700 });
        const needed = (await sizeOf(source) + await sizeOf(source + '-wal')) * 1.1;
        const disk = await statfs(folder);
        if (disk.bavail * disk.bsize < needed) fail(507, 'Spazio su disco insufficiente per una nuova copia.');
        await execute(process.execPath, [script('backup.mjs'), source, join(folder, name)], { windowsHide: true });
      } catch (error) {
        const known_ = error instanceof BackupError;
        if (!known_) console.error('Copia di sicurezza:', String(error.stderr || error.message).trim().slice(0, 500));
        const message = known_ ? error.message : 'La copia non è riuscita. Controlla spazio e permessi della cartella delle copie.';
        runs.add({ name, actor, createdAt, error: message });
        fail(known_ ? error.status : 500, message);
      }
      const file = await find(name);
      runs.add({ name, actor, createdAt, sizeBytes: file.sizeBytes });
      return file;
    }),
    check: name => exclusive(async () => {
      await find(name);
      return check(name);
    }),
    async send(name, response, onStart) {
      const file = await find(name);
      onStart?.();
      response.writeHead(200, { 'Content-Type': 'application/vnd.sqlite3', 'Content-Length': file.sizeBytes, 'Content-Disposition': `attachment; filename="${file.name}"` });
      // Un collegamento interrotto dal browser non è un errore del server.
      await pipeline(createReadStream(join(folder, name)), response).catch(error => {
        if (error.code !== 'ERR_STREAM_PREMATURE_CLOSE') console.error('Scaricamento della copia:', error.code ?? error.name);
        response.destroy();
      });
    },
    remove: name => exclusive(async () => {
      const file = await find(name);
      if (known.length === 1) fail(409, 'Questa è l’unica copia: creane un’altra prima di eliminarla.');
      if ((await readRequest(source))?.name === name) fail(409, 'La copia è in attesa di ripristino: annulla prima il ripristino.');
      await rm(join(folder, name));
      return file;
    }),
    /** Il file aperto dal server non si può sostituire: la richiesta vale al prossimo avvio. */
    requestRestore: (name, actor) => exclusive(async () => {
      await find(name);
      const counts = await check(name);
      const temporary = requestFile(source) + '.tmp';
      await writeFile(temporary, JSON.stringify({ name, actor, requestedAt: now().toISOString() }), { mode: 0o600 });
      await rename(temporary, requestFile(source));
      return counts;
    }),
    cancelRestore: () => exclusive(async () => {
      const request = await readRequest(source) ?? fail(404, 'Nessun ripristino in attesa.');
      await rm(requestFile(source), { force: true });
      return request;
    }),
  };
}

/**
 * All'avvio, prima di aprire il database: esegue il ripristino richiesto dalla pagina. Il database attuale resta accanto con
 * il suffisso `.before-restore-…`. Se la copia non è più valida il server parte con i dati attuali.
 */
export async function applyRequestedRestore(database, { directory = defaultDirectory(database) } = {}) {
  const request = await readRequest(resolve(database));
  if (!request) return null;
  let result;
  try {
    const { previous, patients, appointments } = await restoreDatabase(join(resolve(directory), request.name), database);
    result = { ...request, previous, patients, appointments };
  } catch (error) {
    result = { ...request, error: error.message };
  }
  await rm(requestFile(resolve(database)), { force: true });
  return result;
}
