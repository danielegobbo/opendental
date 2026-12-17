import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { attachPatientStore } from './store.mjs';

const actor = { sub: 'test', name: 'Operatore di prova' };
const addDays = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);

test('numbers existing cards in creation order and assigns the next patient number on registration', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE patients (
    id TEXT PRIMARY KEY NOT NULL,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    birth_date TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT ''
  ) STRICT`);
  const insert = db.prepare('INSERT INTO patients (id, first_name, last_name, birth_date, phone) VALUES (?, ?, ?, ?, ?)');
  insert.run('old-1', 'Prima', 'Scheda', '', '');
  insert.run('old-2', 'Seconda', 'Scheda', '', '');
  const patients = attachPatientStore(db);
  const numbers = () => db.prepare('SELECT id, patient_number AS number FROM patients ORDER BY patient_number').all();
  assert.deepEqual(numbers().map(row => [row.id, row.number]), [['old-1', 1], ['old-2', 2]]);
  patients.create({ firstName: 'Terza', lastName: 'Scheda' });
  assert.deepEqual(numbers().map(row => row.number), [1, 2, 3]);
});

test('searches advanced fields in AND, patient number and birth date formats', t => {
  const store = createAgendaStore();
  t.after(() => store.close());
  const registry = store.patientRegistry;
  const adaRossi = registry.register({
    firstName: 'Ada', lastName: 'Rossi', birthDate: '1980-05-04', phone: '+39 011 1234',
    email: 'ada.rossi@example.test', address: 'Via Roma 10', city: 'Torino', postalCode: '10100', reference: 'S-100',
  });
  const adaBianchi = registry.register({
    firstName: 'Ada', lastName: 'Bianchi', birthDate: '1990-06-05', phone: '+39 02 9999',
    email: 'ada.bianchi@example.test', address: 'Via Roma 20', city: 'Milano', postalCode: '20100', reference: 'S-200',
  });
  const brunoRossi = registry.register({
    firstName: 'Bruno', lastName: 'Rossi', birthDate: '1985-07-06', phone: '+39 011 5678',
    email: 'bruno@example.test', address: 'Corso Italia 5', city: 'Torino', postalCode: '10121', reference: 'S-300',
  });
  const search = (query = '', filters = {}, options = {}) =>
    registry.search(query, { extended: true, filters, ...options }).patients.map(patient => patient.id);
  const all = [adaBianchi.id, adaRossi.id, brunoRossi.id].sort();

  assert.equal(adaRossi.patientNumber, 1);
  assert.equal(adaBianchi.patientNumber, 2);
  assert.equal(brunoRossi.patientNumber, 3);
  assert.equal(registry.get(adaRossi.id).patientNumber, 1);

  assert.deepEqual(search('', { lastName: 'rossi' }).sort(), [adaRossi.id, brunoRossi.id].sort());
  assert.deepEqual(search('', { firstName: 'ada' }).sort(), [adaRossi.id, adaBianchi.id].sort());
  assert.deepEqual(search('', { phone: '011 1234' }), [adaRossi.id]);
  assert.deepEqual(search('', { address: 'roma' }).sort(), [adaRossi.id, adaBianchi.id].sort());
  assert.deepEqual(search('', { city: 'torino' }).sort(), [adaRossi.id, brunoRossi.id].sort());
  assert.deepEqual(search('', { postalCode: '10100' }), [adaRossi.id]);
  assert.deepEqual(search('', { reference: 's-100' }), [adaRossi.id]);
  assert.deepEqual(search('', { birthDate: '04/05/1980' }), [adaRossi.id]);
  assert.deepEqual(search('', { birthDate: '1980-05-04' }), [adaRossi.id]);
  assert.deepEqual(search('', { email: 'bianchi' }), [adaBianchi.id]);
  assert.deepEqual(search('', { phone: 'nessun numero' }), []);

  assert.deepEqual(search('', { lastName: 'rossi', firstName: 'ada' }), [adaRossi.id]);
  assert.deepEqual(search('', { lastName: 'rossi', city: 'torino', phone: '5678' }), [brunoRossi.id]);
  assert.deepEqual(search('', { lastName: 'rossi', city: 'milano', firstName: 'ada' }), []);
  assert.deepEqual(search('Ada', { lastName: 'Rossi' }), [adaRossi.id]);
  assert.deepEqual(search('Bianchi', { lastName: 'Rossi' }), []);

  assert.equal(search(String(adaRossi.patientNumber))[0], adaRossi.id);
  assert.deepEqual(search('#' + adaRossi.patientNumber), [adaRossi.id]);
  assert.throws(() => registry.search('', { filters: { birthDate: '99/99/9999' } }), TypeError);
  assert.equal(registry.search('').patients.length, 3);
  assert.deepEqual(registry.search('', { extended: true }).patients.map(patient => patient.id).sort(), all);
});

test('Solo garanti returns the current guarantor of each household', t => {
  const store = createAgendaStore();
  t.after(() => store.close());
  const registry = store.patientRegistry;
  const households = store.patientHouseholds;
  const anna = registry.register({ firstName: 'Anna', lastName: 'Nucleo' });
  const bruno = registry.register({ firstName: 'Bruno', lastName: 'Nucleo' });
  const carla = registry.register({ firstName: 'Carla', lastName: 'Esterna' });
  const change = (patientId, body) => households.change(patientId, { version: households.get(patientId).version, ...body }, actor);
  households.create(anna.id, actor);
  change(anna.id, { action: 'add', memberId: bruno.id });
  const guarantors = () => registry.search('', { guarantor: true }).patients.map(patient => patient.id).sort();

  // Senza garante esplicito il referente del nucleo è il garante; chi non ha un nucleo non compare.
  assert.deepEqual(guarantors(), [anna.id]);
  assert.equal(registry.search('', { guarantor: true }).patients.some(patient => patient.id === carla.id), false);

  change(anna.id, { action: 'guarantor', memberId: bruno.id });
  assert.deepEqual(guarantors(), [bruno.id]);
  // Una decorrenza futura non cambia il garante di oggi.
  const today = registry.search('').patients.length ? households.get(anna.id).guarantors.find(row => row.status === 'current').validFrom : '';
  change(anna.id, { action: 'guarantor', memberId: anna.id, validFrom: addDays(today, 30) });
  assert.deepEqual(guarantors(), [bruno.id]);
});

test('inactive patients leave active search, appear in the Inattivi filter and keep state through edits', t => {
  const store = createAgendaStore();
  t.after(() => store.close());
  const registry = store.patientRegistry;
  const patient = registry.register({ firstName: 'Ines', lastName: 'Inattiva', birthDate: '1975-03-04' });
  const other = registry.register({ firstName: 'Attiva', lastName: 'Inattiva', birthDate: '1985-03-04' });
  const inactive = registry.setStatus(patient.id, patient.version, 'inactive', actor);

  assert.equal(inactive.inactive, true);
  assert.equal(inactive.archivedAt, null);
  assert.equal(inactive.version, patient.version + 1);
  assert.equal(registry.history(patient.id)[0].action, 'inactivated');
  assert.deepEqual(registry.search('').patients.map(item => item.id), [other.id]);
  assert.deepEqual(registry.search('', { status: 'inactive' }).patients.map(item => item.id), [patient.id]);
  assert.deepEqual(registry.search('', { status: 'all' }).patients.map(item => item.id).sort(), [patient.id, other.id].sort());
  assert.equal(registry.setStatus(patient.id, inactive.version, 'inactive', actor).version, inactive.version);

  assert.equal(registry.update(patient.id, inactive.version, { city: 'Torino' }, actor).inactive, true);
  const active = registry.setStatus(patient.id, inactive.version + 1, 'active', actor);
  assert.equal(active.inactive, false);
  assert.equal(active.version, inactive.version + 2);
  assert.equal(registry.search('', { status: 'inactive' }).patients.length, 0);

  const archived = registry.setStatus(patient.id, active.version, 'archived', actor);
  assert.ok(archived.archivedAt);
  assert.equal(archived.inactive, false);
  assert.throws(() => registry.setStatus(patient.id, archived.version, 'inactive', actor), /Riattiva il paziente/);
  assert.equal(registry.setStatus(other.id, other.version, 'archived', actor).inactive, false);
  assert.throws(() => registry.setStatus(other.id, other.version + 1, 'inactive', actor), /Riattiva il paziente/);

  const deceased = registry.register({ firstName: 'Mario', lastName: 'Deceduto', birthDate: '1940-01-01' });
  const marked = registry.update(deceased.id, deceased.version, { deceasedOn: '2025-01-02' }, actor);
  assert.throws(() => registry.setStatus(deceased.id, marked.version, 'inactive', actor), /deceduto/);
});

test('exposes advanced filters, inactive status and validation through the API', async t => {
  const store = createAgendaStore();
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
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
  const create = async body => {
    const response = await request('/api/patients?include=registration', { method: 'POST', body });
    assert.equal(response.status, 201, JSON.stringify(response.data));
    return response.data.patient;
  };
  const first = await create({
    firstName: 'Nora', lastName: 'Ricerca', birthDate: '1980-05-04', phone: '011 555', address: 'Via Po 1',
    city: 'Torino', postalCode: '10124', reference: 'R-1', email: 'nora@example.test',
  });
  const second = await create({
    firstName: 'Nino', lastName: 'Ricerca', birthDate: '1990-05-04', phone: '02 555', address: 'Via Po 2',
    city: 'Milano', postalCode: '20121', reference: 'R-2', email: 'nino@example.test',
  });
  assert.equal(first.patientNumber, 1);
  assert.equal(second.patientNumber, 2);

  const combined = await request('/api/patients?include=registration&lastName=Ricerca&city=Torino&email=nora');
  assert.equal(combined.status, 200);
  assert.deepEqual(combined.data.patients.map(patient => patient.id), [first.id]);
  const byNumber = await request('/api/patients?include=registration&q=' + first.patientNumber);
  assert.ok(byNumber.data.patients.some(patient => patient.id === first.id));

  const inactive = await request('/api/patients/' + first.id + '/registration-status', { method: 'PATCH',
    body: { version: first.version, inactive: true } });
  assert.equal(inactive.status, 200);
  assert.equal(inactive.data.patient.inactive, true);
  const activeList = await request('/api/patients?include=registration');
  assert.deepEqual(activeList.data.patients.map(patient => patient.id), [second.id]);
  const inactiveList = await request('/api/patients?include=registration&status=inactive');
  assert.deepEqual(inactiveList.data.patients.map(patient => patient.id), [first.id]);
  const restored = await request('/api/patients/' + first.id + '/registration-status', { method: 'PATCH',
    body: { version: inactive.data.patient.version, status: 'active' } });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.patient.inactive, false);

  assert.equal((await request('/api/patients?birthDate=99/99/9999')).status, 400);
  assert.equal((await request('/api/patients?guarantor=forse')).status, 400);
  assert.equal((await request('/api/patients/' + first.id + '/registration-status', { method: 'PATCH',
    body: { version: restored.data.patient.version, status: 'sconosciuto' } })).status, 400);
});
