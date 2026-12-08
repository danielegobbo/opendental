import { readFileSync } from 'node:fs';
import { createLocalAuth, hashLocalPassword } from './local.mjs';
import { generateTotpSecret, totpUri } from './totp.mjs';

// Con --totp l'account riceve un segreto per la verifica in due passaggi; l'URI otpauth va su stderr
// per essere registrato nell'app di autenticazione e non finisce nel file degli account.
const args = process.argv.slice(2);
const withTotp = args.includes('--totp');
const [username, name, ...roles] = args.filter(arg => arg !== '--totp');
if (!username || !name || !roles.length || process.stdin.isTTY) {
  process.stderr.write('Uso: invia la password su stdin e indica nome utente, nome visualizzato e ruoli; aggiungi --totp per la verifica in due passaggi.\n');
  process.exitCode = 1;
} else {
  try {
    const password = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
    const account = { username, name, roles, passwordHash: await hashLocalPassword(password) };
    if (withTotp) account.totpSecret = generateTotpSecret();
    createLocalAuth([account]);
    process.stdout.write(JSON.stringify([account], null, 2) + '\n');
    if (withTotp) process.stderr.write('Registra questo URI nell’app di autenticazione: ' + totpUri({ secret: account.totpSecret, account: username }) + '\n');
  } catch (error) {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}
