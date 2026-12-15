import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Annullamento come nel desktop: mancato o disdetto, e destinazione dell'appuntamento (fase 1 del piano dell'Agenda).
async function setup(context) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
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
  const { data: { patient } } = await request('/api/patients', { method: 'POST', body: { firstName: 'Mara', lastName: 'Assente' } });
  const day = '2027-02-01';
  const nine = Math.floor(Date.parse(day + 'T09:00:00Z') / 60_000);
  const book = async (offset, operatoryId = 'chair-a') => (await request('/api/agenda', { method: 'POST',
    body: { patientId: patient.id, operatoryId, startMinute: nine + offset, pattern: 'XX' } })).data.appointment;
  const cancel = (appointment, extra) => request('/api/agenda/' + appointment.id, { method: 'PATCH',
    body: { status: 'broken', version: appointment.version, ...extra } });
  const agendaIds = async () => (await request('/api/agenda?date=' + day)).data.appointments.map(item => item.id);
  const unscheduledIds = async () => (await request('/api/agenda/unscheduled')).data.appointments.map(item => item.id);
  return { store, request, patient, book, cancel, agendaIds, unscheduledIds };
}

test('a missed visit sent to the unscheduled list leaves the grid and keeps its kind', async context => {
  const { request, book, cancel, agendaIds, unscheduledIds } = await setup(context);
  const visit = await book(0);
  const result = await cancel(visit, { brokenKind: 'missed', brokenOutcome: 'unscheduled' });
  assert.equal(result.status, 200);
  assert.deepEqual([result.data.appointment.brokenKind, result.data.appointment.brokenOutcome, result.data.appointment.unscheduled],
    ['missed', 'unscheduled', true]);
  assert.ok(!(await agendaIds()).includes(visit.id));
  assert.deepEqual(await unscheduledIds(), [visit.id]);
  const [listed] = (await request('/api/agenda/unscheduled')).data.appointments;
  assert.equal(listed.brokenKind, 'missed');

  const { events } = (await request('/api/agenda/' + visit.id + '/history')).data;
  const change = events.find(event => event.changes.brokenKind);
  assert.deepEqual([change.changes.status, change.changes.brokenKind, change.changes.brokenOutcome],
    [['scheduled', 'broken'], [null, 'missed'], [null, 'unscheduled']]);
});

test('a cancelled visit left on the agenda stays visible and cannot be rescheduled from the list', async context => {
  const { request, book, cancel, agendaIds, unscheduledIds } = await setup(context);
  const visit = await book(0);
  const { data: { appointment } } = await cancel(visit, { brokenKind: 'cancelled', brokenOutcome: 'kept' });
  assert.ok((await agendaIds()).includes(visit.id));
  assert.deepEqual(await unscheduledIds(), []);
  assert.equal(appointment.unscheduled, undefined);
  const again = await request('/api/agenda/' + visit.id + '/reschedule', { method: 'POST',
    body: { version: appointment.version, operatoryId: 'chair-b', startMinute: visit.startMinute + 1440 } });
  assert.equal(again.status, 409);
  const closed = await request('/api/agenda/' + visit.id + '/unscheduled-close', { method: 'POST', body: { version: appointment.version } });
  assert.equal(closed.status, 409);
  // La fascia liberata è di nuovo prenotabile anche se la disdetta resta in griglia.
  const { data: { patient: other } } = await request('/api/patients', { method: 'POST', body: { firstName: 'Nino', lastName: 'Sostituto' } });
  const replacement = await request('/api/agenda', { method: 'POST',
    body: { patientId: other.id, operatoryId: 'chair-a', startMinute: visit.startMinute, pattern: 'XX' } });
  assert.equal(replacement.status, 201);
});

test('a visit removed from the agenda keeps its record for the patient and the reports', async context => {
  const { store, book, cancel, agendaIds, unscheduledIds, patient } = await setup(context);
  const missed = await book(0);
  const cancelled = await book(30);
  const legacy = await book(60);
  await cancel(missed, { brokenKind: 'missed', brokenOutcome: 'removed' });
  await cancel(cancelled, { brokenKind: 'cancelled', brokenOutcome: 'unscheduled' });
  await cancel(legacy);
  assert.deepEqual(await agendaIds(), [legacy.id], 'a cancellation without details keeps the previous behaviour');
  assert.deepEqual((await unscheduledIds()).sort(), [cancelled.id, legacy.id].sort());
  assert.deepEqual(store.listByPatient(patient.id).map(item => [item.id, item.brokenKind ?? null]).sort(),
    [[missed.id, 'missed'], [cancelled.id, 'cancelled'], [legacy.id, null]].sort());

  const report = store.reports.run('operatories', { from: '2027-02-01', to: '2027-02-01' });
  assert.deepEqual([report.totals.broken, report.totals.missed], [3, 1]);
  assert.ok(report.columns.some(column => column.key === 'missed'));
});

test('rejects an unknown kind or outcome and keeps the visit scheduled', async context => {
  const { store, book, cancel } = await setup(context);
  const visit = await book(0);
  for (const extra of [{ brokenKind: 'late' }, { brokenOutcome: 'pinboard' }, { brokenKind: 1 }]) {
    const rejected = await cancel(visit, extra);
    assert.equal(rejected.status, 400);
  }
  assert.equal(store.get(visit.id).status, 'scheduled');
});

test('adds the kind and outcome columns to an archive created before them', context => {
  const folder = mkdtempSync(join(tmpdir(), 'odw-broken-'));
  const file = join(folder, 'agenda.sqlite');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE appointments (
    id TEXT PRIMARY KEY NOT NULL, patient_name TEXT NOT NULL, operatory_id TEXT NOT NULL, start_minute INTEGER NOT NULL,
    pattern TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('scheduled', 'broken')), version INTEGER NOT NULL CHECK (version > 0)
  ) STRICT;
  INSERT INTO appointments VALUES ('00000000-0000-4000-8000-000000000001', 'Vecchia disdetta', 'chair-a', 28000000, 'XX', 'broken', 2);`);
  old.close();
  const store = createAgendaStore(file);
  context.after(() => {
    store.close();
    rmSync(folder, { recursive: true, force: true });
  });
  const columns = new DatabaseSync(file, { readOnly: true });
  const names = columns.prepare('PRAGMA table_info(appointments)').all().map(column => column.name);
  columns.close();
  assert.ok(names.includes('broken_kind') && names.includes('broken_outcome'));
  const legacy = store.get('00000000-0000-4000-8000-000000000001');
  assert.deepEqual([legacy.status, legacy.brokenKind, legacy.brokenOutcome], ['broken', undefined, undefined]);
});
