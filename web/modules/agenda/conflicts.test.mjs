import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';
import { addDays, dayRange, today, zonedMinute } from './public/studio-zone.mjs';

const zone = 'Europe/Rome';
const book = (store, startMinute, fields = {}) => store.save({
  patientName: 'Visita Prova', status: 'scheduled', pattern: 'XXXX', operatoryId: 'chair-a', startMinute, ...fields,
}, { allowOverlap: true }).appointment;

test('elenca tutti i motivi delle visite aperte e usa gli slot dell’operatore e dell’igienista', context => {
  const folder = mkdtempSync(join(tmpdir(), 'odw-conflicts-'));
  const path = join(folder, 'agenda.sqlite');
  const store = createAgendaStore(path, { defaultTimeZone: zone });
  const raw = new DatabaseSync(path);
  context.after(() => {
    raw.close();
    store.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const date = '2027-03-29';
  const seven = zonedMinute(date, 420, zone);
  const nine = zonedMinute(date, 540, zone);
  const operator = store.availability.addProvider('Dentista Prova');
  const hygienist = store.availability.addProvider('Igienista Prova');
  raw.prepare("UPDATE agenda_providers SET role = 'hygienist' WHERE id = ?").run(hygienist.id);
  const window = (kind, fields) => store.availability.addWindow({
    kind, operatoryId: null, providerId: null, reason: '', blocking: 1, ...fields,
  });
  for (const [startMinute, endMinute] of [[seven + 5, seven + 10], [seven + 10, seven + 60]]) {
    window('shift', { providerId: operator.id, startMinute, endMinute });
  }
  const blocked = store.studio.definitions.save('block-type', { name: 'Riservato', position: 3 });
  window('block', { operatoryId: 'chair-a', startMinute: seven, endMinute: seven + 30, blockType: blocked, blocking: 0 });
  window('block', { providerId: hygienist.id, startMinute: seven, endMinute: seven + 5 });
  const first = book(store, seven, { providerId: operator.id, hygienistId: hygienist.id, pattern: '/XXX' });
  const second = book(store, seven + 10);
  const missing = book(store, nine, { operatoryId: 'chair-b' });
  const inactive = book(store, nine, { operatoryId: 'chair-c' });
  const completed = book(store, nine, { operatoryId: 'chair-b' });
  const providerBlock = store.studio.definitions.save('block-type', { name: 'Fascia igienista', position: 4 });
  window('block', { providerId: hygienist.id, startMinute: nine + 60, endMinute: nine + 90, blockType: providerBlock, blocking: 0 });
  book(store, seven, { status: 'broken' });
  const disjoint = book(store, nine + 60, { hygienistId: hygienist.id });
  assert.ok(!store.conflicts.list(dayRange(date, zone)).some(item => item.id === disjoint.id));
  window('shift', { providerId: hygienist.id, startMinute: nine + 120, endMinute: nine + 180 });
  store.studio.definitions.save('block-type', { ...store.studio.definitions.get('block-type', providerBlock), noSchedule: true });
  const otherType = store.studio.appointmentTypes.save({ name: 'Igiene', minutes: 30, color: '#2f6f9f' });
  store.studio.definitions.save('block-type', { ...store.studio.definitions.get('block-type', blocked), allowedTypes: [otherType] });
  raw.exec("DELETE FROM studio_operatories WHERE id = 'chair-b'; UPDATE studio_operatories SET active = 0 WHERE id = 'chair-c'");
  raw.prepare('UPDATE appointments SET completed_at = ? WHERE id = ?').run('2027-03-29T08:30:00Z', completed.id);
  const items = store.conflicts.list(dayRange(date, zone));
  assert.deepEqual(new Map(items.map(item => [item.id, item.reasons])), new Map([
    [first.id, ['overlap', 'outside-shift', 'blocked', 'closed']],
    [second.id, ['overlap', 'blocked', 'closed']],
    [missing.id, ['inactive-chair']],
    [inactive.id, ['inactive-chair']],
    [disjoint.id, ['outside-shift', 'blocked']],
  ]));
  assert.deepEqual(items.find(item => item.id === first.id), {
    id: first.id, patientName: 'Visita Prova', operatoryId: 'chair-a', providerId: operator.id, startMinute: seven,
    duration: 20, reasons: ['overlap', 'outside-shift', 'blocked', 'closed'],
  });
});

test('rileva le sovrapposizioni ai confini del periodo e ignora le visite contigue', context => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  context.after(() => store.close());
  const range = dayRange('2027-03-30', 'UTC');
  book(store, range.start - 10);
  const early = book(store, range.start + 5);
  const late = book(store, range.end - 10);
  book(store, range.end);
  book(store, range.start + 25);
  const overlapping = store.conflicts.list(range).filter(item => item.reasons.includes('overlap'));
  assert.deepEqual(overlapping.map(item => item.id), [early.id, late.id]);
});

test('l’API convalida i giorni inclusivi, richiede la lettura Agenda e conta i conflitti dopo i salvataggi', async context => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: zone });
  const publicOrigin = 'https://studio.example.test';
  const server = createAgendaServer(store, {
    publicOrigin, oidc: { session: request => {
      const role = request.headers.cookie;
      return role ? { sub: role, name: 'Utente Prova', roles: [role] } : null;
    } },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const send = (path, role = 'clinico', method = 'GET', body) => new Promise((resolve, reject) => {
    const request = httpRequest({ hostname: '127.0.0.1', port: server.address().port, path, method,
      headers: { Host: new URL(publicOrigin).host, Origin: publicOrigin, Cookie: role, 'Content-Type': 'application/json' },
    }, async response => {
      const chunks = [];
      for await (const chunk of response) chunks.push(chunk);
      resolve({ status: response.statusCode, data: JSON.parse(Buffer.concat(chunks)) });
    });
    request.on('error', reject);
    request.end(body && JSON.stringify(body));
  });
  const endpoint = '/api/agenda/conflicts';
  const date = today(zone);
  const tomorrow = addDays(date, 1);
  const visit = book(store, zonedMinute(tomorrow, 540, zone));
  const settings = store.studio.settings.get();
  const saved = await send('/api/tables/studio', 'amministratore', 'PUT', {
    ...settings, openingHours: Array(7).fill(null),
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.conflicts, 1);
  const listed = await send(endpoint);
  assert.equal(listed.status, 200);
  assert.deepEqual([listed.data.from, listed.data.to, listed.data.timeZone], [date, addDays(date, 30), zone]);
  assert.deepEqual(listed.data.appointments.map(item => [item.id, item.reasons]), [[visit.id, ['closed']]]);
  assert.equal((await send(endpoint, 'contabilita')).status, 403);
  assert.equal((await send(endpoint, 'amministratore')).status, 403);
  assert.equal((await send(endpoint + '?from=2027-01-01&to=2027-04-02')).status, 200);
  assert.equal((await send(endpoint + '?from=2027-01-01&to=2027-04-03')).status, 400);
  assert.equal((await send(endpoint + '?from=2027-02-29&to=2027-03-01')).status, 400);
  assert.equal((await send(endpoint + '?from=2027-03-02&to=2027-03-01')).status, 400);
  const startMinute = zonedMinute(tomorrow, 600, zone);
  const added = await send('/api/tables/agenda/windows', 'amministratore', 'POST',
    { kind: 'block', operatoryId: 'chair-a', startMinute, endMinute: startMinute + 30 });
  assert.equal(added.status, 201);
  assert.equal(added.data.conflicts, 1);
  const chair = store.studio.operatories.list().find(item => item.id === 'chair-b');
  const updated = await send('/api/tables/operatories', 'amministratore', 'PUT', { ...chair, active: false });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.conflicts, 1);
});
