import { existsSync, readFileSync } from 'node:fs';
import { createAgendaStore } from '../agenda/store.mjs';
import { readAccounts } from './local.mjs';

// Recupero di un account dal file: node web/modules/auth/recover-account.mjs <nome utente>
// Usa AGENDA_DB e OPENDENTAL_LOCAL_ACCOUNTS come il server, che può restare in funzione. È l'unico modo in cui il file
// torna a valere dopo la prima importazione: password e verifica del file sostituiscono quelle dell'archivio.
const [username, extra] = process.argv.slice(2);
const { AGENDA_DB: database, OPENDENTAL_LOCAL_ACCOUNTS: accountsPath } = process.env;
let store;
try {
  if (!username || extra !== undefined) throw new TypeError('Uso: node modules/auth/recover-account.mjs <nome utente>');
  if (!database || !accountsPath) throw new TypeError('Imposta AGENDA_DB e OPENDENTAL_LOCAL_ACCOUNTS.');
  if (!existsSync(database)) throw new TypeError('Il database ' + database + ' non esiste.');
  const accounts = readAccounts(JSON.parse(readFileSync(accountsPath, 'utf8').replace(/^\uFEFF/, '')));
  const account = accounts.find(item => item.username === username);
  if (!account) throw new TypeError('Il file degli account non contiene ' + username + '.');
  store = createAgendaStore(database);
  store.access.importAccounts(accounts);
  const { before, after } = store.access.recoverAccount(account);
  store.audit.add({ actor: 'recover-account', operation: 'users:recover', targetId: after.id, status: 200, changes: {
    active: [before?.active ?? null, after.active], groups: [before?.groups.join(', ') ?? null, after.groups.join(', ')],
    totp: [before?.totp ?? null, after.totp], password: [null, 'ripristinata dal file'],
  } });
  console.log('Account ' + username + ' ripristinato dal file. La password va cambiata al primo accesso.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  store?.close();
}
