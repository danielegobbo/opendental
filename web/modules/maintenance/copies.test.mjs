import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { apiRule, defaultGroups, reservedPermissions } from '../auth/permissions.mjs';
import { applyRequestedRestore, createBackupService } from './copies.mjs';

const publicOrigin = 'https://studio.example.test';
const adding = (store, firstName) => store.patients.create({ firstName, lastName: 'Prova', birthDate: '1980-01-02', phone: '' });

async function setup(context, options = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'opendental-copies-'));
  const database = join(folder, 'agenda.sqlite');
  const store = createAgendaStore(database);
  const backups = createBackupService({ database, runs: store.backupRuns, ...options });
  const server = createAgendaServer(store, { backups, oidc: { session: () => ({ sub: 'admin', name: 'Admin Prova', roles: ['amministratore'] }) }, publicOrigin });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  let open = true;
  const stop = async () => {
    if (!open) return;
    open = false;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    store.close();
  };
  context.after(async () => {
    await stop();
    await rm(folder, { recursive: true, force: true });
  });
  const call = (path, method = 'GET') => new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port: server.address().port, path, method,
      headers: { Host: 'studio.example.test', Origin: publicOrigin, ...(method === 'POST' && { 'Content-Type': 'application/json' }) } }, async response => {
      const chunks = [];
      for await (const chunk of response) chunks.push(chunk);
      const raw = Buffer.concat(chunks);
      resolve({ status: response.statusCode, raw, data: response.headers['content-type']?.includes('json') ? JSON.parse(raw) : null });
    });
    request.on('error', reject);
    request.end(method === 'POST' ? '{}' : undefined);
  });
  const api = (path, method) => call('/api/maintenance/backups' + path, method);
  return { folder, database, store, backups, api, call, stop };
}

test('creates, checks, downloads and restores a copy at the next start', async context => {
  const { folder, database, store, api, stop } = await setup(context);
  adding(store, 'Ada');
  const empty = (await api('')).data;
  assert.deepEqual([empty.available, empty.copies, empty.overdue], [true, [], true]);
  assert.deepEqual((await readdir(folder)).includes('backups'), false);
  const created = await api('', 'POST');
  assert.equal(created.status, 201);
  const [copy] = created.data.copies;
  assert.deepEqual([created.data.overdue, copy.actor, created.data.failure], [false, 'Admin Prova', null]);
  adding(store, 'Bea');

  assert.deepEqual((await api(`/${copy.name}/check`, 'POST')).data.checked, { name: copy.name, patients: 1, appointments: 0 });
  const file = await api('/' + copy.name);
  assert.equal(file.raw.length, copy.sizeBytes);
  assert.equal(file.raw.subarray(0, 15).toString(), 'SQLite format 3');
  assert.ok(store.audit.page({}).events.some(event => event.operation === 'backup:download' && event.status === 200));
  assert.equal((await api('/' + copy.name, 'DELETE')).status, 409);

  // Un file estraneo nella cartella si vede ma non passa il controllo, quindi non si può ripristinare.
  await writeFile(join(folder, 'backups', 'altro.sqlite'), 'non è un database');
  assert.equal((await api('/altro.sqlite/restore', 'POST')).status, 409);
  assert.equal((await api('/restore', 'DELETE')).status, 404);
  assert.equal((await api('/manca.sqlite/check', 'POST')).status, 404);
  assert.equal((await api('/..%2Fagenda.sqlite')).status, 403);
  assert.equal((await api(`/${copy.name}/restore`, 'POST')).data.pending.name, copy.name);
  assert.equal((await api('/' + copy.name, 'DELETE')).status, 409);
  assert.equal((await api('/restore', 'DELETE')).data.pending, null);
  await api(`/${copy.name}/restore`, 'POST');
  assert.equal((await api('/altro.sqlite', 'DELETE')).data.copies.length, 1);
  await stop();

  const restored = await applyRequestedRestore(database);
  assert.deepEqual([restored.name, restored.patients, restored.actor, restored.error], [copy.name, 1, 'Admin Prova', undefined]);
  const after = createAgendaStore(database);
  assert.equal(after.patients.search('').patients?.length ?? after.patients.search('').length, 1);
  after.close();
  assert.ok((await readdir(folder)).some(name => name.startsWith('agenda.sqlite.before-restore-')));
  assert.equal(await applyRequestedRestore(database), null);
});

test('keeps the current archive when the requested copy is gone', async context => {
  const { folder, database, api, stop } = await setup(context);
  const { data } = await api('', 'POST');
  await api(`/${data.copies[0].name}/restore`, 'POST');
  await rm(join(folder, 'backups', data.copies[0].name));
  await stop();
  assert.ok((await applyRequestedRestore(database)).error);
  assert.equal(await applyRequestedRestore(database), null);
  createAgendaStore(database).close();
});

test('reports failures, old copies and concurrent operations', async context => {
  let finish;
  let mode = 'fail';
  const execute = () => mode === 'fail' ? Promise.reject(new Error('guasto')) : new Promise(resolve => { finish = resolve; });
  const { folder, backups, api, call } = await setup(context, { execute, warnDays: 3 });
  context.mock.method(console, 'error', () => {});
  assert.equal((await api('', 'POST')).status, 500);
  const failed = (await api('')).data;
  assert.match(failed.failure.error, /non è riuscita/);
  await mkdir(join(folder, 'backups'), { recursive: true });
  const old = join(folder, 'backups', 'vecchia.sqlite');
  await writeFile(old, 'x');
  await utimes(old, new Date(), new Date(Date.now() - 4 * 86_400_000));
  assert.equal((await api('')).data.overdue, true);
  assert.equal(await backups.overdue(), true);
  assert.equal((await call('/api/staff-alerts')).data.backupOverdue, true);
  mode = 'wait';
  const first = backups.check('vecchia.sqlite');
  while (!finish) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await api('', 'POST')).status, 409);
  finish({ stdout: '{"patients":0}' });
  assert.deepEqual(await first, { patients: 0 });
  assert.throws(() => createBackupService({ database: 'x', warnDays: 0 }), TypeError);
});

test('reserves the copies to people with the dedicated permissions', async context => {
  const rule = (path, method) => apiRule('/api/maintenance/backups' + path, method)?.permission;
  assert.deepEqual([rule('', 'GET'), rule('', 'POST'), rule('/a.sqlite/check', 'POST'), rule('/a.sqlite', 'GET'), rule('/a.sqlite', 'DELETE'), rule('/a.sqlite/restore', 'POST'), rule('/restore', 'DELETE')],
    ['backup:create', 'backup:create', 'backup:create', 'backup:download', 'backup:restore', 'backup:restore', 'backup:restore']);
  assert.deepEqual([...defaultGroups].filter(([, { permissions }]) => permissions.some(name => name.startsWith('backup:'))).map(([id]) => id), ['amministratore']);
  assert.ok(['create', 'download', 'restore'].every(name => reservedPermissions.includes('backup:' + name)));
  const store = createAgendaStore();
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/maintenance/backups`);
  assert.deepEqual(await response.json(), { available: false });
});
