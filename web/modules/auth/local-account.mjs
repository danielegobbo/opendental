import { readFileSync } from 'node:fs';
import { createLocalAuth, hashLocalPassword } from './local.mjs';

const [username, name, ...roles] = process.argv.slice(2);
if (!username || !name || !roles.length || process.stdin.isTTY) {
  process.stderr.write('Uso: invia la password su stdin e indica nome utente, nome visualizzato e ruoli.\n');
  process.exitCode = 1;
} else {
  try {
    const password = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
    const account = { username, name, roles, passwordHash: await hashLocalPassword(password) };
    createLocalAuth([account]);
    process.stdout.write(JSON.stringify([account], null, 2) + '\n');
  } catch (error) {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}
