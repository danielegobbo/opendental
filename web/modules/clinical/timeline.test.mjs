import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { defaultLogSettings, filterLog, logTypes, periodRange } from '../agenda/public/clinical-log-filter.mjs';
import { today as zonedToday } from '../agenda/public/studio-zone.mjs';
import { allPermissions, apiRule } from '../auth/permissions.mjs';

test('filters by type, status, date, tooth and text together', () => {
  const entries = [
    { type: 'procedure', id: 'a', date: '2026-05-02', status: 'done', tooth: '16', title: 'Restauro', note: 'Carie profonda è chiusa' },
    { type: 'procedure', id: 'b', date: '2026-05-03', status: 'planned', tooth: '26', title: 'Corona' },
    { type: 'procedure', id: 'c', date: '2026-05-04', status: 'done', tooth: '16', title: 'Restauro', voided: true },
    { type: 'note', id: 'd', date: '2026-05-03', at: '2026-05-03T09:00:00Z', title: 'Diario', note: 'Controllo' },
    { type: 'contact', id: 'e', date: '2026-05-03', at: '2026-05-03T08:00:00Z', title: 'Telefono', automated: true },
    { type: 'contact', id: 'f', date: '2026-04-30', at: '2026-04-30T08:00:00Z', title: 'SMS', otherPatient: 'Bea' },
  ];
  const ids = (change, options) => filterLog(entries, { ...defaultLogSettings(), ...change }, options).map(entry => entry.id).join('');
  assert.equal(ids(), 'bda');
  assert.equal(ids({ voided: true, automated: true, household: true }), 'cbdeaf');
  assert.equal(ids({ types: ['procedure'], statuses: ['planned', 'existing'] }), 'b');
  // Stato e denti limitano le prestazioni, non le altre voci.
  assert.equal(ids({ selectedTeeth: true }, { teeth: new Set(['16']) }), 'da');
  assert.equal(ids({}, { from: '2026-05-03', to: '2026-05-03' }), 'bd');
  assert.equal(ids({}, { search: 'CARIE e chiusa' }), 'a');
  assert.equal(ids({}, { search: 'carie assente' }), '');
  assert.deepEqual(periodRange('yesterday', '2026-01-01'), { from: '2025-12-31', to: '2025-12-31' });
  assert.deepEqual(periodRange('last-year', '2026-01-01'), { from: '2025-01-01', to: '2025-12-31' });
});

test('saves shared chart views with order, unique name and version', context => {
  const store = createAgendaStore();
  context.after(() => store.close());
  const { chartViews } = store;
  const settings = { ...defaultLogSettings(), types: ['procedure'], period: 'today' };
  const first = chartViews.add({ name: 'Oggi', settings });
  const second = chartViews.add({ name: 'Tutto', settings: defaultLogSettings() });
  assert.deepEqual(chartViews.list().map(view => [view.name, view.version]), [['Oggi', 1], ['Tutto', 1]]);
  assert.deepEqual(chartViews.list()[0].settings, settings);
  assert.throws(() => chartViews.add({ name: 'oggi', settings }), error => error.status === 409);
  chartViews.change(second, { action: 'move-up' });
  assert.deepEqual(chartViews.list().map(view => view.id), [second, first]);
  chartViews.change(first, { name: 'Giornata', settings, version: 1 });
  assert.throws(() => chartViews.change(first, { name: 'Altro', settings, version: 1 }), error => error.status === 409);
  for (const body of [{ name: '', settings }, { name: 'X', settings: { ...settings, types: [] } }, { name: 'X', settings: { ...settings, types: ['x'] } },
    { name: 'X', settings: { ...settings, period: 'custom' } }, { name: 'X', settings: { ...settings, extra: 1 } }, { name: 'X' }]) {
    assert.throws(() => chartViews.add(body), TypeError);
  }
  chartViews.remove(first);
  assert.throws(() => chartViews.remove(first), error => error.status === 404);
});

function populate(store) {
  const patient = store.patients.create({ firstName: 'Rita', lastName: 'Registro' }).id;
  const today = zonedToday(store.studio.settings.get().timeZone);
  store.prescriptions.add(patient, { date: today, drug: 'Farmaco sintetico', sig: 'Una al giorno', quantity: '10', refills: 0, note: '' }, 'Prova');
  store.laboratory.add(patient, { lab: 'Laboratorio Uno', work: 'Corona', dueDate: '', note: '' }, 'Prova');
  store.tasks.create({ title: 'Richiamare', patientId: patient }, 'Prova');
  store.recalls.addCommunication(patient, { channel: 'phone', outcome: 'reached', note: 'Conferma' });
  return { patient, today };
}

test('timeline collects the entries of the other modules, only for the requested types', context => {
  const store = createAgendaStore();
  context.after(() => store.close());
  const { patient } = populate(store);
  const other = store.patients.create({ firstName: 'Bea', lastName: 'Registro' }).id;
  const household = store.patientHouseholds.create(patient);
  store.patientHouseholds.change(patient, { action: 'add', memberId: other, version: household.version });
  store.recalls.addCommunication(other, { channel: 'email', outcome: 'no-response', note: 'Altro membro' });
  const all = store.timeline(patient, logTypes);
  assert.deepEqual(all.map(entry => entry.type).sort(), ['contact', 'laboratory', 'prescription', 'task']);
  assert.deepEqual([all.find(entry => entry.type === 'laboratory').person, all.find(entry => entry.type === 'contact').note], ['Laboratorio Uno', 'Conferma']);
  const family = store.timeline(patient, ['contact'], { household: true });
  assert.deepEqual(family.map(entry => entry.otherPatient ?? '').sort(), ['', 'Bea Registro']);
  assert.deepEqual(store.timeline(patient, ['message']), []);
});

test('HTTP: visits in the timeline, view routes and permissions', async context => {
  const store = createAgendaStore();
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const send = async (method, path, body) => {
    const response = await fetch(origin + path, { method, headers: { origin, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const { patient, today } = populate(store);
  const startMinute = Math.floor(Date.parse(today + 'T09:00:00Z') / 60_000);
  assert.equal((await send('POST', '/api/agenda', { patientId: patient, operatoryId: 'chair-a', startMinute, pattern: 'XXXX' })).status, 201);
  const { status, body } = await send('GET', `/api/patients/${patient}/clinical/timeline`);
  assert.equal(status, 200);
  assert.deepEqual([...body.types].sort(), [...logTypes].sort());
  const visit = body.entries.find(entry => entry.type === 'appointment');
  assert.deepEqual([visit.at, visit.status], [today + 'T09:00:00.000Z', 'scheduled']);
  assert.equal((await send('GET', '/api/patients/00000000-0000-4000-8000-000000000000/clinical/timeline')).status, 404);
  const created = await send('POST', '/api/clinical/chart-views', { name: 'Tutto', settings: defaultLogSettings() });
  assert.deepEqual([created.status, created.body.views.length], [201, 1]);
  assert.equal((await send('PATCH', '/api/clinical/chart-views/' + created.body.id, { action: 'move-up' })).status, 200);
  assert.deepEqual((await send('DELETE', '/api/clinical/chart-views/' + created.body.id)).body.views, []);
  assert.equal(apiRule(`/api/patients/${patient}/clinical/timeline`, 'GET').permission, 'clinical:read');
  assert.equal(apiRule('/api/clinical/chart-views', 'POST').permission, 'clinical:write');
  assert.ok(allPermissions.includes('tasks:read'));
});
