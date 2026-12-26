import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readSecret } from './secret-file.mjs';

const secret = 'segreto-di-prova-€';
const utf16 = Buffer.from('\uFEFF' + secret + '\r\n', 'utf16le');
const formats = {
  'UTF-8': Buffer.from(secret + '\n'), 'senza a capo': Buffer.from(secret),
  'UTF-8 con BOM (Set-Content -Encoding utf8)': Buffer.from('\uFEFF' + secret + '\r\n'),
  'UTF-16 LE (Set-Content -Encoding unicode)': utf16, 'UTF-16 BE': Buffer.from(utf16).swap16(),
};

function folder(context) {
  const directory = mkdtempSync(join(tmpdir(), 'odw-secret-'));
  context.after(() => rmSync(directory, { recursive: true, force: true, maxRetries: 5 }));
  return directory;
}

test('reads the same secret from every format saved by Windows', async context => {
  const file = join(folder(context), 'oidc.txt');
  for (const [name, contents] of Object.entries(formats)) {
    writeFileSync(file, contents);
    assert.equal(await readSecret(file), secret, name);
  }
  writeFileSync(file, '');
  assert.equal(await readSecret(file), '');
  writeFileSync(file, ' spazi inclusi \n');
  assert.equal(await readSecret(file), ' spazi inclusi ');
});

test('the server starts with the provider down and says so in the log', { timeout: 30_000 }, async context => {
  const file = join(folder(context), 'oidc.txt');
  writeFileSync(file, formats['UTF-8 con BOM (Set-Content -Encoding utf8)']);
  const closed = createServer().listen(0, '127.0.0.1');
  await once(closed, 'listening');
  const { port } = closed.address();
  await new Promise(resolve => closed.close(resolve));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:OPENDENTAL|AGENDA)_/.test(name)));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../agenda/server.mjs', import.meta.url))], { env: { ...env,
    AGENDA_DB: ':memory:', AGENDA_PORT: '0', OPENDENTAL_AUTH: 'oidc', OPENDENTAL_PUBLIC_ORIGIN: 'https://agenda.example.test',
    OPENDENTAL_OIDC_ISSUER: 'https://127.0.0.1:' + port + '/realms/studio', OPENDENTAL_OIDC_CLIENT_ID: 'prova', OPENDENTAL_OIDC_ACR: '2',
    OPENDENTAL_OIDC_CLIENT_SECRET_FILE: file } });
  context.after(async () => { if (child.exitCode === null && child.kill()) await once(child, 'exit'); });
  let output = '';
  await new Promise((resolve, reject) => {
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; if (/disponibile su/.test(output)) resolve(); });
    child.once('exit', code => reject(new Error('uscita ' + code + ': ' + output)));
  });
  assert.match(output, /non risponde \(.*ECONNREFUSED\)\. Il servizio parte e riprova/);
  assert.doesNotMatch(output, /segreto-di-prova/);
});
