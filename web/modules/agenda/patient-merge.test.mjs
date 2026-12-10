import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { apiRule, permissionsFor } from '../auth/permissions.mjs';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Unione di schede duplicate: dati sintetici, server dimostrativo in memoria.
async function setup(context) {
  const store = createAgendaStore();
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, { method = 'GET', body } = {}) => {
    const response = await fetch(base + path, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body),
    });
    return { status: response.status, data: await response.json() };
  };
  const register = async (body, duplicateIds = []) => {
    const response = await request('/api/patients', { method: 'POST', body: {
      firstName: 'Ada', lastName: 'Fittizia', birthDate: '1980-01-01', ...body, duplicateIds } });
    assert.equal(response.status, 201, JSON.stringify(response.data));
    return response.data.patient;
  };
  return { store, request, register };
}

const actor = { sub: 'test', name: 'Operatore di prova' };
const startMinute = Date.parse('2030-03-04T09:00:00Z') / 60_000;

test('merges a duplicate record, moving linked data and completing empty contact fields', async context => {
  const { store, request, register } = await setup(context);
  const target = await register({ phone: '0000 111' });
  const source = await register({ email: 'ada@example.invalid', address: 'Via Fittizia 1' }, [target.id]);
  const relative = await register({ firstName: 'Bea', lastName: 'Esempio' });

  const visit = await request('/api/agenda', { method: 'POST', body: { operatoryId: 'chair-a', startMinute, pattern: 'XXXX', patientId: source.id } });
  assert.equal(visit.status, 201);
  store.clinical.addNote(source.id, { text: 'Nota sulla scheda duplicata' }, actor);
  store.clinical.updateProfile(source.id, { medicalHistory: 'Ipertensione', allergies: 'Penicillina', version: 0 }, actor);
  store.clinical.updateProfile(target.id, { medicalHistory: 'Nessuna', allergies: '', version: 0 }, actor);
  store.account.add(source.id, { kind: 'debit', amountCents: 5000, date: '2026-03-01', label: 'Visita' });
  const recall = await request('/api/patients/' + source.id + '/recalls', { method: 'POST', body: { title: 'Igiene', dueDate: '2030-06-01' } });
  assert.equal(recall.status, 201);
  const call = await request('/api/patients/' + source.id + '/communications', { method: 'POST',
    body: { channel: 'phone', outcome: 'reached', note: 'Contatto fittizio', recallId: recall.data.recalls[0].id } });
  assert.equal(call.status, 201);
  assert.equal((await request('/api/patients/' + source.id + '/relationships', { method: 'POST',
    body: { relatedId: relative.id, kind: 'family' } })).status, 201);
  assert.equal((await request('/api/patients/' + target.id + '/relationships', { method: 'POST',
    body: { relatedId: source.id, kind: 'emergency' } })).status, 201);
  const household = await request('/api/patients/' + source.id + '/household', { method: 'POST' });
  assert.equal((await request('/api/patients/' + source.id + '/household', { method: 'PATCH',
    body: { action: 'add', memberId: relative.id, version: household.data.household.version } })).status, 200);

  const preview = await request('/api/patients/' + source.id + '/merge?into=' + target.id);
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.data.blockers, []);
  assert.deepEqual(preview.data.filled, ['email', 'address']);
  assert.equal(preview.data.moved.appointments, 1);
  assert.equal(preview.data.moved.clinical_notes, 1);
  assert.equal(preview.data.moved.account_entries, 1);
  assert.equal(preview.data.moved.patient_communications, 1);

  const merged = await request('/api/patients/' + source.id + '/merge', { method: 'POST',
    body: { targetId: target.id, version: preview.data.source.version, targetVersion: preview.data.target.version } });
  assert.equal(merged.status, 200, JSON.stringify(merged.data));
  assert.equal(merged.data.patient.email, 'ada@example.invalid');
  assert.equal(merged.data.patient.phone, '0000 111');
  assert.ok(merged.data.merged.archivedAt && merged.data.merged.mergedAt);
  assert.equal(merged.data.merged.duplicateOf, target.id);

  const [appointment] = store.listByPatient(target.id);
  assert.equal(appointment.patientName, 'Ada Fittizia');
  assert.deepEqual(store.listByPatient(source.id), []);
  const chart = store.clinical.get(target.id);
  assert.equal(chart.notes.length, 1);
  assert.equal(chart.profile.medicalHistory, 'Nessuna\nIpertensione');
  assert.equal(chart.profile.allergies, 'Penicillina');
  assert.equal(store.account.get(target.id).entries.length, 1);
  const communications = await request('/api/patients/' + target.id + '/recalls');
  assert.equal(communications.data.communications[0].recallId, recall.data.recalls[0].id);
  const relationships = store.patientRelationships.list(target.id);
  assert.deepEqual(relationships.map(item => [item.patientId, item.kind]), [[relative.id, 'family']]);
  const home = store.patientHouseholds.get(target.id);
  assert.equal(home.contactId, target.id);
  assert.deepEqual(home.members.map(member => member.id).sort(), [target.id, relative.id].sort());

  const profile = await request('/api/patients/' + target.id + '?include=registration');
  assert.equal(profile.data.changes[0].action, 'merge-received');
  assert.deepEqual(profile.data.changes[0].fields, ['email', 'address']);
  const events = store.audit.latest();
  const audit = events.find(event => event.operation === 'patients:merge' && event.status === 200);
  assert.equal(audit.targetId, source.id);
  assert.deepEqual(audit.changes.mergedInto, [null, target.id]);
  assert.deepEqual(audit.changes.appointments, [1, 0]);

  const again = await request('/api/patients/' + source.id + '/merge?into=' + target.id);
  assert.equal(again.status, 409);
  const reactivate = await request('/api/patients/' + source.id + '/registration-status', { method: 'PATCH',
    body: { version: merged.data.merged.version, archived: false } });
  assert.equal(reactivate.status, 409);
});

test('rejects merges between unrelated, stale or identical records', async context => {
  const { request, register } = await setup(context);
  const target = await register({});
  const source = await register({}, [target.id]);
  const stranger = await register({ firstName: 'Ciro', lastName: 'Esempio' });
  assert.equal((await request('/api/patients/' + source.id + '/merge?into=' + source.id)).status, 400);
  assert.equal((await request('/api/patients/' + source.id + '/merge?into=' + stranger.id)).status, 409);
  assert.equal((await request('/api/patients/' + source.id + '/merge?into=not-an-id')).status, 400);
  const { data: plan } = await request('/api/patients/' + source.id + '/merge?into=' + target.id);
  const stale = await request('/api/patients/' + source.id + '/merge', { method: 'POST',
    body: { targetId: target.id, version: plan.source.version, targetVersion: plan.target.version + 1 } });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, 'stale-patient');
});

test('blocks a merge when the duplicate leads a different household and keeps data on failure', async context => {
  const { store, request, register } = await setup(context);
  const target = await register({});
  const source = await register({}, [target.id]);
  const relative = await register({ firstName: 'Bea', lastName: 'Esempio' });
  const other = await register({ firstName: 'Ciro', lastName: 'Esempio' });
  const own = await request('/api/patients/' + source.id + '/household', { method: 'POST' });
  await request('/api/patients/' + source.id + '/household', { method: 'PATCH',
    body: { action: 'add', memberId: relative.id, version: own.data.household.version } });
  const theirs = await request('/api/patients/' + other.id + '/household', { method: 'POST' });
  await request('/api/patients/' + other.id + '/household', { method: 'PATCH',
    body: { action: 'add', memberId: target.id, version: theirs.data.household.version } });
  store.clinical.addNote(source.id, { text: 'Nota' }, actor);

  const preview = await request('/api/patients/' + source.id + '/merge?into=' + target.id);
  assert.equal(preview.data.blockers.length, 1);
  const refused = await request('/api/patients/' + source.id + '/merge', { method: 'POST',
    body: { targetId: target.id, version: preview.data.source.version, targetVersion: preview.data.target.version } });
  assert.equal(refused.status, 409);
  assert.equal(store.clinical.get(source.id).notes.length, 1);
  assert.equal(store.patientRegistry.get(source.id).archivedAt, null);
});

test('reserves the merge to a dedicated permission', () => {
  const path = '/api/patients/00000000-0000-4000-8000-000000000000/merge';
  assert.equal(apiRule(path, 'GET').permission, 'patients:merge');
  assert.equal(apiRule(path, 'POST').permission, 'patients:merge');
  assert.ok(!permissionsFor(['reception', 'clinico', 'contabilita']).includes('patients:merge'));
  assert.ok(permissionsFor(['amministratore']).includes('patients:merge'));
});
