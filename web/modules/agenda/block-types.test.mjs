import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Fase 5 del piano dell'Agenda: tipi di blocco configurabili (D02, D05), taglia/copia e incolla (D03), svuota (D04).
async function setup(context, path = ':memory:') {
  const store = createAgendaStore(path, { defaultTimeZone: 'UTC' });
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, { method = 'GET', body } = {}) => {
    const response = await fetch(base + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const day = '2027-03-01';
  const nine = Math.floor(Date.parse(day + 'T09:00:00Z') / 60_000);
  const { patient } = (await request('/api/patients', { method: 'POST', body: { firstName: 'Bice', lastName: 'Blocchi' } })).data;
  const block = body => request('/api/tables/agenda/windows', { method: 'POST',
    body: { kind: 'block', operatoryId: 'chair-a', startMinute: nine, endMinute: nine + 60, ...body } });
  const book = body => request('/api/agenda', { method: 'POST',
    body: { patientId: patient.id, operatoryId: 'chair-a', startMinute: nine, pattern: 'XX', ...body } });
  const windows = async date => (await request('/api/tables/agenda?date=' + date)).data.windows;
  return { store, request, day, nine, patient, block, book, windows };
}

test('block types: reserved Bloccante and Informativo, colour, no-schedule option and allowed appointment types', async context => {
  const { store, nine, block, book } = await setup(context);
  const types = store.studio.definitions.list('block-type');
  assert.deepEqual(types.map(type => [type.id, type.name, type.noSchedule, type.allowedTypes]),
    [['blocking', 'Bloccante', true, []], ['informative', 'Informativo', false, []]]);
  // Le voci riservate non cambiano l'opzione «non prenotabile» e non si eliminano.
  const blocking = types[0];
  store.studio.definitions.save('block-type', { ...blocking, noSchedule: false });
  assert.equal(store.studio.definitions.get('block-type', 'blocking').noSchedule, true);
  assert.throws(() => store.studio.definitions.remove('block-type', 'blocking', 2), /riservata|usata dal programma/);

  const hygieneId = store.studio.appointmentTypes.save({ name: 'Igiene', minutes: 30, color: '#2f6f9f' });
  const surgeryId = store.studio.appointmentTypes.save({ name: 'Chirurgia', minutes: 60, color: '#a44938' });
  const onlyHygiene = store.studio.definitions.save('block-type', { name: 'Solo igiene', position: 3, color: '#267758',
    noSchedule: false, allowedTypes: [hygieneId] });
  assert.throws(() => store.studio.definitions.save('block-type', { name: 'Errato', position: 4, allowedTypes: ['inesistente'] }),
    /non esiste/);

  const created = await block({ blockType: onlyHygiene, reason: 'Mattina igiene' });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.deepEqual([created.data.window.blockType, created.data.window.blocking], [onlyHygiene, 0]);
  assert.equal((await book({ typeId: hygieneId })).status, 201);
  const wrong = await book({ typeId: surgeryId, startMinute: nine + 20 });
  assert.equal(wrong.status, 409);
  assert.equal(wrong.data.error, 'Il blocco in questa fascia ammette solo altri tipi di appuntamento.');
  assert.equal((await book({ startMinute: nine + 20 })).status, 409);

  // Un tipo in uso non si elimina; diventato non prenotabile, i suoi blocchi impediscono le nuove prenotazioni.
  const row = store.studio.definitions.get('block-type', onlyHygiene);
  assert.throws(() => store.studio.definitions.remove('block-type', onlyHygiene, row.version), /già usata/);
  store.studio.definitions.save('block-type', { ...row, noSchedule: true });
  assert.deepEqual(store.studio.definitions.get('block-type', onlyHygiene).allowedTypes, []);
  assert.equal(store.availability.list(nine, nine + 60).windows[0].blocking, 1);
  const refused = await book({ typeId: hygieneId, startMinute: nine + 30 });
  assert.equal(refused.data.error, 'La poltrona ha un blocco in questa fascia.');

  // Senza tipo vale il vecchio flag; un tipo disattivato o sconosciuto non si usa per nuovi blocchi.
  const legacy = await block({ operatoryId: 'chair-b', blocking: false });
  assert.equal(legacy.data.window.blockType, 'informative');
  assert.equal((await block({ operatoryId: 'chair-c', blockType: 'sconosciuto' })).status, 400);
});

test('existing blocks are migrated to Bloccante and Informativo', async context => {
  const folder = mkdtempSync(join(tmpdir(), 'odw-blocks-'));
  const path = join(folder, 'agenda.sqlite');
  const nine = Math.floor(Date.parse('2027-03-01T09:00:00Z') / 60_000);
  const first = createAgendaStore(path, { defaultTimeZone: 'UTC' });
  for (const blocking of [1, 0]) {
    first.availability.addWindow({ kind: 'block', providerId: null, operatoryId: 'chair-a', startMinute: nine + blocking * 120,
      endMinute: nine + blocking * 120 + 30, reason: '', blocking });
  }
  first.close();
  // Simula un database precedente alla fase 5: tipo non ancora assegnato.
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(path);
  raw.exec("UPDATE agenda_windows SET block_type = ''");
  raw.close();
  const second = createAgendaStore(path, { defaultTimeZone: 'UTC' });
  assert.deepEqual(second.availability.list(nine, nine + 240).windows.map(window => [window.blocking, window.blockType]),
    [[0, 'informative'], [1, 'blocking']]);
  second.close();
  rmSync(folder, { recursive: true, force: true });
});

test('paste copies or moves a block, in series, all or nothing', async context => {
  const { request, nine, block, book, windows } = await setup(context);
  const source = (await block({ blockType: 'blocking', reason: 'Riunione' })).data.window;
  const tomorrow = nine + 1440;
  // Un appuntamento sulla Poltrona 2 il terzo giorno blocca l'intera serie.
  await book({ operatoryId: 'chair-b', startMinute: tomorrow + 2 * 1440 + 10 });
  const paste = body => request('/api/tables/agenda/paste', { method: 'POST',
    body: { sourceId: source.id, version: source.version, operatoryId: 'chair-b', startMinute: tomorrow, ...body } });
  const refused = await paste({ count: 3, unit: 'day' });
  assert.equal(refused.status, 409);
  assert.equal(refused.data.conflictDate, '2027-03-04');
  for (const date of ['2027-03-02', '2027-03-03', '2027-03-04']) assert.equal((await windows(date)).length, 0);

  const copied = await paste({ count: 2, unit: 'week' });
  assert.equal(copied.status, 201, JSON.stringify(copied.data));
  assert.equal(copied.data.created, 2);
  for (const date of ['2027-03-02', '2027-03-09']) {
    assert.deepEqual((await windows(date)).map(window => [window.operatoryId, window.reason, window.blockType, window.endMinute - window.startMinute]),
      [['chair-b', 'Riunione', 'blocking', 60]]);
  }
  // Una seconda copia sulla stessa risorsa e fascia è rifiutata.
  assert.equal((await paste({})).status, 409);

  // Taglia: l'originale sparisce e il blocco compare sulla Poltrona 3.
  const moved = await paste({ cut: true, operatoryId: 'chair-c', startMinute: nine + 120 });
  assert.equal(moved.status, 201);
  assert.deepEqual((await windows('2027-03-01')).map(window => [window.operatoryId, window.startMinute]), [['chair-c', nine + 120]]);
  // La versione letta prima del taglio non vale più.
  assert.equal((await paste({})).status, 404);
  assert.equal((await paste({ sourceId: moved.data.windows[0].id, version: 1, count: 53 })).status, 400);
});

test('clear removes the blocks of the day or of one chair', async context => {
  const { request, nine, block, windows } = await setup(context);
  await block({});
  await block({ operatoryId: 'chair-b', blockType: 'informative' });
  await block({ operatoryId: 'chair-c', startMinute: nine + 120, endMinute: nine + 180 });
  await request('/api/tables/agenda/windows', { method: 'POST', body: { kind: 'block', operatoryId: 'chair-a', startMinute: nine + 1440, endMinute: nine + 1500 } });
  const clearChair = await request('/api/tables/agenda/clear', { method: 'POST', body: { date: '2027-03-01', operatoryId: 'chair-b' } });
  assert.deepEqual([clearChair.status, clearChair.data.removed], [200, 1]);
  assert.deepEqual((await windows('2027-03-01')).map(window => window.operatoryId).sort(), ['chair-a', 'chair-c']);
  const clearDay = await request('/api/tables/agenda/clear', { method: 'POST', body: { date: '2027-03-01' } });
  assert.equal(clearDay.data.removed, 2);
  assert.equal((await windows('2027-03-01')).length, 0);
  assert.equal((await windows('2027-03-02')).length, 1);
  assert.equal((await request('/api/tables/agenda/clear', { method: 'POST', body: { date: '2027-03-01', operatoryId: 'chair-z' } })).status, 400);
});
