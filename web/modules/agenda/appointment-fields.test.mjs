import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../auth/local.mjs';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

const day = '2027-03-01';
const nine = Math.floor(Date.parse(day + 'T09:00:00Z') / 60_000);

function patient(store, firstName = 'Ada') {
  return store.patients.create({ firstName, lastName: 'Campi' }).id;
}

test('studio appointment fields validate type, unique name, choices, order and version', () => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  const fields = store.studio.appointmentFields;
  const textId = fields.save({ name: 'Referente', type: 'text', position: 2 });
  const listId = fields.save({ name: 'Priorità', type: 'list', choices: ['Alta', 'Bassa', ' Alta '], position: 1 });
  const booleanId = fields.save({ name: 'Digiuno', type: 'boolean', position: 3 });
  assert.deepEqual(fields.get(textId), { id: textId, name: 'Referente', type: 'text', choices: [], position: 2, active: true, version: 1 });
  assert.deepEqual(fields.get(listId).choices, ['Alta', 'Bassa']);
  assert.deepEqual(fields.list().map(field => field.name), ['Priorità', 'Referente', 'Digiuno']);
  assert.throws(() => fields.save({ name: 'priorità', type: 'text', position: 4 }), { status: 409 });
  assert.throws(() => fields.save({ name: '', type: 'text', position: 4 }), TypeError);
  assert.throws(() => fields.save({ name: 'Altro', type: 'select', position: 4 }), TypeError);
  assert.throws(() => fields.save({ name: 'Altro', type: 'list', choices: [], position: 4 }), /almeno una scelta/);
  assert.throws(() => fields.save({ name: 'Altro', type: 'list', choices: ['x'.repeat(101)], position: 4 }), /scelte/);
  assert.throws(() => fields.save({ name: 'Altro', type: 'text', position: 0 }), TypeError);
  fields.save({ id: booleanId, name: 'Digiuno', type: 'boolean', position: 3, active: false, version: 1 });
  assert.equal(fields.get(booleanId).active, false);
  assert.equal(fields.list().some(field => field.id === booleanId), false);
  assert.equal(fields.list({ includeInactive: true }).find(field => field.id === booleanId).version, 2);
  assert.throws(() => fields.save({ id: booleanId, name: 'Digiuno', type: 'boolean', position: 3, version: 1 }), { status: 409 });
  assert.throws(() => fields.save({ id: 'inesistente', name: 'X', type: 'text', position: 1, version: 1 }), { status: 404 });
  store.close();
});

test('store saves, validates, updates and tracks custom fields, keeps disabled values and cascades deletion', context => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  context.after(() => store.close());
  const fields = store.studio.appointmentFields;
  const textId = fields.save({ name: 'Referente', type: 'text', position: 1 });
  const listId = fields.save({ name: 'Priorità', type: 'list', choices: ['Alta', 'Bassa'], position: 2 });
  const boolId = fields.save({ name: 'Digiuno', type: 'boolean', position: 3 });
  const patientId = patient(store);
  const booking = { patientId, patientName: 'Ada Campi', status: 'scheduled', pattern: 'XX', operatoryId: 'chair-a', startMinute: nine };
  const { appointment } = store.save({
    ...booking, customFields: { [textId]: '  Dott. Bianchi ', [listId]: 'Alta', [boolId]: false },
  });
  assert.deepEqual(appointment.customFields, { [textId]: 'Dott. Bianchi', [listId]: 'Alta', [boolId]: false });
  assert.deepEqual(store.get(appointment.id).customFields, appointment.customFields);
  assert.deepEqual(store.list(nine, nine + 60)[0].customFields, appointment.customFields);

  assert.throws(() => store.save({ ...booking, startMinute: nine + 60, customFields: { [textId]: 'x'.repeat(256) } }), /255/);
  assert.throws(() => store.save({ ...booking, startMinute: nine + 60, customFields: { [listId]: 'Media' } }), /scelte/);
  assert.throws(() => store.save({ ...booking, startMinute: nine + 60, customFields: { [boolId]: 'true' } }), /sì o no/);
  assert.throws(() => store.save({ ...booking, startMinute: nine + 60, customFields: { sconosciuto: 'x' } }), /non trovato/);
  assert.throws(() => store.save({ ...booking, startMinute: nine + 60, customFields: [] }), /non validi/);

  // Creazione e modifica dei valori finiscono nello storico dell'appuntamento.
  const created = store.appointmentHistory.list(appointment.id);
  assert.deepEqual(created[0].changes.customFields, {
    [textId]: [null, 'Dott. Bianchi'], [listId]: [null, 'Alta'], [boolId]: [null, false],
  });
  const updated = store.save({ id: appointment.id, version: 1, customFields: { [textId]: '', [listId]: 'Bassa', [boolId]: true } }).appointment;
  assert.deepEqual(updated.customFields, { [listId]: 'Bassa', [boolId]: true });
  assert.deepEqual(store.appointmentHistory.list(appointment.id)[0].changes.customFields, {
    [textId]: ['Dott. Bianchi', null], [listId]: ['Alta', 'Bassa'], [boolId]: [false, true],
  });

  // Un campo disattivato conserva il valore, non si modifica più e il valore resta visibile.
  const listField = fields.get(listId);
  fields.save({ ...listField, active: false, version: listField.version });
  assert.throws(() => store.save({ id: appointment.id, version: 2, customFields: { [listId]: 'Alta' } }), /disattivato/);
  assert.equal(store.get(appointment.id).customFields[listId], 'Bassa');
  const unchanged = store.save({ id: appointment.id, version: 2, customFields: { [boolId]: false } }).appointment;
  assert.deepEqual(unchanged.customFields, { [listId]: 'Bassa', [boolId]: false });

  // Eliminando l'appuntamento i valori spariscono con lui.
  const filename = join(tmpdir(), 'opendental-fields-' + randomUUID() + '.sqlite');
  const fileStore = createAgendaStore(filename, { defaultTimeZone: 'UTC' });
  context.after(() => {
    fileStore.close();
    for (const suffix of ['', '-wal', '-shm']) rmSync(filename + suffix, { force: true });
  });
  const fileField = fileStore.studio.appointmentFields.save({ name: 'Nota extra', type: 'text', position: 1 });
  const filePatient = patient(fileStore, 'Bruno');
  const saved = fileStore.save({ ...booking, patientId: filePatient, patientName: 'Bruno Campi', customFields: { [fileField]: 'Valore' } }).appointment;
  fileStore.remove(saved.id, 1);
  const inspect = new DatabaseSync(filename);
  assert.equal(inspect.prepare('SELECT COUNT(*) AS total FROM appointment_custom_fields WHERE appointment_id = ?').get(saved.id).total, 0);
  inspect.close();
});

async function setup(context) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  const password = randomBytes(18).toString('base64url');
  const accounts = [
    { username: 'campi-admin', name: 'Campi Admin', roles: ['amministratore', 'reception'], passwordHash: await hashLocalPassword(password) },
    { username: 'campi-reception', name: 'Campi Reception', roles: ['reception'], passwordHash: await hashLocalPassword(password) },
  ];
  const server = createAgendaServer(store, { localAuth: createLocalAuth(accounts, { sessionBackend: store.sessions }) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const login = async username => {
    const response = await fetch(base + '/auth/login', { method: 'POST', redirect: 'manual',
      headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
    assert.equal(response.status, 204);
    return response.headers.get('set-cookie').split(';')[0];
  };
  const adminCookie = await login('campi-admin');
  const receptionCookie = await login('campi-reception');
  const send = (path, { method = 'GET', body, cookie = adminCookie } = {}) =>
    fetch(base + path, {
      method, headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), Origin: base, Cookie: cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(async response => ({ status: response.status, data: await response.json() }));
  return { store, send, receptionCookie };
}

test('API manages appointment fields, validates values, preserves history and carries values to copy and reschedule', async context => {
  const { store, send, receptionCookie } = await setup(context);
  const { patient: registered } = (await send('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Api' } })).data;
  const denied = await send('/api/tables/appointment-fields', { method: 'PUT', cookie: receptionCookie,
    body: { name: 'Negato', type: 'text', position: 1 } });
  assert.equal(denied.status, 403);

  const text = (await send('/api/tables/appointment-fields', { method: 'PUT', body: { name: 'Referente', type: 'text', position: 1 } })).data;
  const list = (await send('/api/tables/appointment-fields', { method: 'PUT',
    body: { name: 'Priorità', type: 'list', choices: ['Alta', 'Bassa'], position: 2 } })).data;
  const flag = (await send('/api/tables/appointment-fields', { method: 'PUT', body: { name: 'Digiuno', type: 'boolean', position: 3 } })).data;
  assert.equal(list.appointmentFields.length, 2);
  assert.deepEqual(flag.appointmentFields.map(field => field.name), ['Referente', 'Priorità', 'Digiuno']);
  const [textField, listField, flagField] = flag.appointmentFields;

  const agenda = await send('/api/agenda?date=' + day);
  assert.deepEqual(agenda.data.appointmentFields.map(field => field.id), [textField.id, listField.id, flagField.id]);
  const created = await send('/api/agenda', { method: 'POST', body: {
    patientId: registered.id, operatoryId: 'chair-a', startMinute: nine, pattern: 'XX',
    customFields: { [textField.id]: 'Dott. Bianchi', [listField.id]: 'Alta', [flagField.id]: false },
  } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const appointment = created.data.appointment;
  assert.deepEqual(appointment.customFields, { [textField.id]: 'Dott. Bianchi', [listField.id]: 'Alta', [flagField.id]: false });

  const invalid = await send('/api/agenda', { method: 'POST', body: {
    patientId: registered.id, operatoryId: 'chair-a', startMinute: nine + 60, pattern: 'XX',
    customFields: { [listField.id]: 'Sconosciuta' },
  } });
  assert.equal(invalid.status, 400);
  assert.match(invalid.data.error, /scelte/);
  assert.equal((await send('/api/agenda', { method: 'POST', body: {
    patientId: registered.id, operatoryId: 'chair-a', startMinute: nine + 60, pattern: 'XX', customFields: 'no',
  } })).status, 400);

  const moved = await send('/api/agenda/' + appointment.id, { method: 'PATCH', body: {
    version: 1, operatoryId: 'chair-a', startMinute: nine, customFields: { [textField.id]: 'Dott.ssa Verdi', [flagField.id]: true },
  } });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.deepEqual(moved.data.appointment.customFields,
    { [textField.id]: 'Dott.ssa Verdi', [listField.id]: 'Alta', [flagField.id]: true });
  const history = await send('/api/agenda/' + appointment.id + '/history');
  assert.deepEqual(history.data.events[0].changes.customFields, {
    [textField.id]: ['Dott. Bianchi', 'Dott.ssa Verdi'], [flagField.id]: [false, true],
  });
  assert.equal(history.data.names.customFields[textField.id], 'Referente');

  // Campo disattivato: il valore resta e un nuovo salvataggio non lo può cambiare.
  const currentList = list.appointmentFields.find(field => field.id === listField.id);
  const disabled = await send('/api/tables/appointment-fields', { method: 'PUT', body: { ...currentList, active: false, version: currentList.version } });
  assert.equal(disabled.status, 200);
  const rejected = await send('/api/agenda/' + appointment.id, { method: 'PATCH', body: {
    version: 2, operatoryId: 'chair-a', startMinute: nine, customFields: { [listField.id]: 'Bassa' },
  } });
  assert.equal(rejected.status, 400);
  assert.match(rejected.data.error, /disattivato/);
  const afterDisabled = await send('/api/agenda?date=' + day);
  assert.equal(afterDisabled.data.appointments.find(item => item.id === appointment.id).customFields[listField.id], 'Alta');

  // Copia nel pinboard: la nuova visita eredita i valori.
  const copied = await send('/api/agenda', { method: 'POST', body: { copyOf: appointment.id, operatoryId: 'chair-b', startMinute: nine + 60 } });
  assert.equal(copied.status, 201, JSON.stringify(copied.data));
  assert.deepEqual(copied.data.appointment.customFields,
    { [textField.id]: 'Dott.ssa Verdi', [listField.id]: 'Alta', [flagField.id]: true });

  // Riprogrammazione: la visita disdetta porta con sé i valori.
  const current = (await send('/api/agenda?date=' + day)).data.appointments.find(item => item.id === appointment.id);
  const broken = await send('/api/agenda/' + appointment.id, { method: 'PATCH', body: { version: current.version, status: 'broken' } });
  assert.equal(broken.status, 200);
  const rescheduled = await send('/api/agenda/' + appointment.id + '/reschedule', { method: 'POST', body: {
    version: broken.data.appointment.version, operatoryId: 'chair-c', startMinute: nine + 120, pattern: 'XX',
  } });
  assert.equal(rescheduled.status, 201, JSON.stringify(rescheduled.data));
  assert.deepEqual(rescheduled.data.appointment.customFields,
    { [textField.id]: 'Dott.ssa Verdi', [listField.id]: 'Alta', [flagField.id]: true });
  assert.ok(store.get(rescheduled.data.appointment.id).customFields[listField.id] === 'Alta');

  const removed = await send('/api/agenda/' + copied.data.appointment.id, { method: 'DELETE', body: { version: 1 } });
  assert.equal(removed.status, 200);
});
