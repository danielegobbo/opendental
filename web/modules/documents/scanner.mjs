import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { maxFileBytes, scannedType } from './store.mjs';

// Cartella di acquisizione dello scanner: i file regolari e stabili entrano nella coda da abbinare, poi passano nella
// sottocartella «importati» (o si eliminano, se richiesto). Nulla viene spostato prima dell'importazione riuscita.
const archiveName = 'importati';
const temporary = /^[.~]|\.(?:tmp|part|partial|crdownload|lock)$|~$/i;
const maxPerScan = 50;
const readFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const signatureOf = info => [info.dev, info.ino, info.size, info.mtimeMs].join(':');
const isPlainDirectory = async path => {
  const info = await lstat(path).catch(() => null);
  return Boolean(info?.isDirectory());
};

// onFile({ name, originKey, content }) importa il file: restituisce un valore vero se è al sicuro nell'archivio, null se
// l'importazione è sospesa e va ritentata. TypeError: file non ammesso, resta nella cartella con il motivo.
export function createScannerFolder({ directory, after = 'move', onFile, settleMs = 3000, now = Date.now }) {
  if (!['move', 'delete'].includes(after)) throw new TypeError('OPENDENTAL_SCANNER_AFTER deve valere move o delete.');
  const observed = new Map();
  const rejected = new Map();
  const settled = new Map();
  const status = { waiting: 0, problem: '', lastScanAt: null };
  let running;

  // Legge il file aperto senza seguire link e verifica che sia ancora quello osservato nella cartella.
  async function readStable(path, signature) {
    const handle = await open(path, readFlags);
    try {
      const before = await handle.stat();
      if (!before.isFile() || signatureOf(before) !== signature) return null;
      const content = Buffer.alloc(before.size);
      let offset = 0;
      while (offset < content.length) {
        const { bytesRead } = await handle.read(content, offset, content.length - offset, offset);
        if (!bytesRead) return null;
        offset += bytesRead;
      }
      return signatureOf(await handle.stat()) === signature ? content : null;
    } finally {
      await handle.close();
    }
  }

  async function settle(name, signature, content) {
    const path = join(directory, name);
    const current = await lstat(path).catch(() => null);
    // Sostituito nel frattempo: è un file nuovo e segue il proprio percorso.
    if (!current?.isFile() || signatureOf(current) !== signature) return;
    if (after === 'delete') {
      await unlink(path);
      return;
    }
    const archive = join(directory, archiveName);
    await mkdir(archive).catch(error => { if (error.code !== 'EEXIST') throw error; });
    if (!await isPlainDirectory(archive)) throw Object.assign(new Error('archive'), { code: 'ENOTDIR' });
    const stamp = new Date(now()).toISOString().replace(/[-:]/g, '').slice(0, 15);
    const digest = createHash('sha256').update(content).digest('hex').slice(0, 8);
    await rename(path, join(archive, [stamp, digest, name.slice(-180)].join('-')));
  }

  // Restituisce true se il file è stato importato e tolto dalla cartella.
  async function visit({ name }) {
    const path = join(directory, name);
    const info = await lstat(path).catch(() => null);
    if (!info) return;
    const signature = signatureOf(info);
    if (rejected.get(name)?.signature === signature || settled.get(name) === signature) return;
    rejected.delete(name);
    const reject = reason => {
      observed.delete(name);
      rejected.set(name, { signature, reason });
    };
    if (info.isSymbolicLink() || info.nlink > 1) return reject('I collegamenti non vengono seguiti: copia il file nella cartella.');
    if (!info.isFile()) return reject('Non è un file regolare.');
    if (!scannedType(name)) return reject('Formato non ammesso: usa PDF, PNG, JPEG, WebP, TIFF o DICOM.');
    if (info.size > maxFileBytes) return reject('L’allegato supera la dimensione massima di 20 MiB.');
    const seen = observed.get(name);
    if (!info.size || seen?.signature !== signature) {
      observed.set(name, { signature, since: now() });
      return;
    }
    if (now() - seen.since < settleMs) return;
    const content = await readStable(path, signature);
    if (!content) {
      observed.delete(name);
      return;
    }
    try {
      if (!await onFile({ name, originKey: name + '|' + info.size + '|' + info.mtimeMs, content })) return;
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      return reject(error.message);
    }
    observed.delete(name);
    try {
      await settle(name, signature, content);
      return true;
    } catch {
      settled.set(name, signature);
      status.problem = 'File importati, ma non è stato possibile spostarli: controlla i permessi della cartella.';
    }
  }

  async function run() {
    status.problem = '';
    if (!await isPlainDirectory(directory)) {
      status.problem = 'La cartella dello scanner non è disponibile.';
      return;
    }
    const entries = (await readdir(directory, { withFileTypes: true }))
      .filter(entry => !entry.isDirectory() && !temporary.test(entry.name)).sort((a, b) => a.name.localeCompare(b.name));
    const names = new Set(entries.map(entry => entry.name));
    for (const map of [observed, rejected, settled]) for (const name of map.keys()) if (!names.has(name)) map.delete(name);
    // I file già valutati non consumano il limite del passaggio.
    let left = maxPerScan;
    let imported = 0;
    for (const entry of entries) {
      if (!rejected.has(entry.name) && !settled.has(entry.name) && left-- <= 0) continue;
      try {
        if (await visit(entry)) imported++;
      } catch (error) {
        // Coda piena o file in uso: il file resta nella cartella e si ritenta.
        status.problem = error.status === 507 ? error.message : 'Alcuni file non sono leggibili: verranno ritentati.';
        if (error.status === 507) break;
      }
    }
    status.waiting = entries.length - rejected.size - settled.size - imported;
    status.lastScanAt = new Date(now()).toISOString();
  }

  return {
    // Un solo passaggio alla volta: una richiesta durante un passaggio ne attende l'esito.
    scan() {
      running ??= run().catch(() => { status.problem = 'La cartella dello scanner non è disponibile.'; }).finally(() => { running = undefined; });
      return running;
    },
    pending: () => running,
    status: () => ({ ...status, rejected: [...rejected].map(([name, { reason }]) => ({ name, reason })).slice(0, 50) }),
  };
}
