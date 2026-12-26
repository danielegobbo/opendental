import { readFile } from 'node:fs/promises';

/**
 * Testo di un file di configurazione. Windows PowerShell 5.1 e Blocco note possono salvarlo in UTF-8 con BOM o in UTF-16:
 * senza questa lettura il BOM diventa parte del segreto e il provider rifiuta ogni accesso.
 */
export function decodeSecret(contents) {
  const encoding = contents[0] === 0xff && contents[1] === 0xfe ? 'utf-16le' : contents[0] === 0xfe && contents[1] === 0xff ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding).decode(contents);
}

/** Segreto su una riga, senza l'a capo finale. */
export async function readSecret(path) {
  return decodeSecret(await readFile(path)).replace(/\r?\n$/, '');
}
