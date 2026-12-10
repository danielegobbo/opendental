import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { ExchangeError } from './store.mjs';

const operatoryIds = ['chair-a', 'chair-b', 'chair-c'];
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function open(t) {
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const other = store.patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  const options = { operatoryIds, findProcedure: code => store.account.findActiveProcedure(code), patientName: 'Ana Demo' };
  return { store, patient, other, options };
}

const file = (patient, extra = {}) => ({
  schema: 'opendental-web.patient-exchange', version: 1, exportedAt: '2026-06-01T08:00:00.000Z', subjectId: patient,
  appointments: [
    { id: id(1), beginsAt: '2026-06-02T09:00:00.000Z', durationMinutes: 30, operatoryId: 'chair-a', status: 'scheduled' },
    { id: id(2), beginsAt: '2026-05-02T09:00:00.000Z', durationMinutes: 60, operatoryId: 'chair-b', status: 'completed' },
  ],
  procedures: [{ id: id(3), code: 'DEMO-VISITA', tooth: '', date: '2026-05-02' }, { id: id(4), code: 'DEMO-RESTAURO', tooth: '36', date: '2026-05-02' }],
  ...extra,
});

test('previews, imports atomically and stays idempotent on a second import', t => {
  const { store, patient, options } = open(t);
  const preview = store.exchange.preview(patient, file(patient), options);
  assert.equal(preview.ok, true);
  assert.deepEqual(preview.summary, { createAppointments: 2, createProcedures: 2, existingAppointments: 0, existingProcedures: 0 });
  assert.deepEqual(preview.warnings, []);
  assert.equal(store.listByPatient(patient).length, 0, 'preview must not write');

  assert.deepEqual(store.exchange.apply(patient, file(patient), options).createAppointments, 2);
  const exported = store.exchange.get(patient);
  assert.deepEqual(exported.appointments.map(item => [item.id, item.status, item.durationMinutes]),
    [[id(2), 'completed', 60], [id(1), 'scheduled', 30]]);
  assert.deepEqual(exported.procedures.map(item => item.id), [id(3), id(4)]);
  assert.equal(store.clinical.get(patient).procedures.find(item => item.id === id(4)).label, 'Restauro');

  const again = store.exchange.preview(patient, file(patient), options);
  assert.deepEqual(again.summary, { createAppointments: 0, createProcedures: 0, existingAppointments: 2, existingProcedures: 2 });
  store.exchange.apply(patient, file(patient), options);
  assert.equal(store.exchange.get(patient).appointments.length, 2);
});

test('reports every invalid record and conflict, and writes nothing when any is present', t => {
  const { store, patient, other, options } = open(t);
  store.exchange.apply(other, file(other, { procedures: [] }), options);
  const bad = file(patient, {
    subjectId: other,
    appointments: [
      { id: id(1), beginsAt: '2026-06-02T09:00:00.000Z', durationMinutes: 30, operatoryId: 'chair-a', status: 'scheduled' },
      { id: id(5), beginsAt: '2026-06-02T09:15:00.000Z', durationMinutes: 30, operatoryId: 'chair-a', status: 'scheduled' },
      { id: id(6), beginsAt: '2026-06-02T09:03:00.000Z', durationMinutes: 7, operatoryId: 'chair-z', status: 'boh' },
      { id: id(7), beginsAt: '2026-06-03T09:00:00.000Z', durationMinutes: 30, operatoryId: 'chair-z', status: 'scheduled' },
      { id: id(7), beginsAt: '2026-06-03T10:00:00.000Z', durationMinutes: 30, operatoryId: 'chair-c', status: 'scheduled' },
    ],
    procedures: [{ id: id(8), code: 'NON-ESISTE', tooth: '', date: '2026-05-02' }, { id: id(9), code: 'DEMO-VISITA', tooth: '99', date: '2026-02-30' }],
  });
  const preview = store.exchange.preview(patient, bad, options);
  assert.equal(preview.ok, false);
  assert.equal(preview.warnings.length, 1);
  const text = preview.errors.join('\n');
  for (const expected of [/già con dati diversi o per un altro paziente/, /si sovrappone/, /inizio UTC non valido/, /durata non valida/,
    /stato non valido/, /poltrona chair-z inesistente/, /identificativo ripetuto/, /assente dal listino/, /dente FDI non valido/, /data non valida/]) {
    assert.match(text, expected);
  }
  assert.throws(() => store.exchange.apply(patient, bad, options), error => error instanceof ExchangeError && error.errors.length > 5);
  assert.equal(store.exchange.get(patient).appointments.length, 0);
  assert.throws(() => store.exchange.preview(patient, { schema: 'altro', version: 1 }, options), ExchangeError);
  assert.throws(() => store.exchange.preview(patient, { ...file(patient), version: 3 }, options), ExchangeError);
});

function portableFile(patient, changes = {}) {
  const legacy = file(patient);
  return {
    ...legacy,
    version: 2,
    appointments: legacy.appointments.map(item => ({
      ...item, pattern: 'X/'.repeat(item.durationMinutes / 10), providerId: null,
      completedAt: item.status === 'completed' ? '2026-05-02T10:13:52.478Z' : null,
    })),
    procedures: legacy.procedures.map(item => ({ ...item, quantity: 3, surfaces: item.tooth ? 'MO' : '' })),
    ...changes,
  };
}

test('preserves v2 procedure quantities, surfaces and appointment completion with an idempotent retry', t => {
  const { store, patient, options } = open(t);
  const source = portableFile(patient);
  const result = store.exchange.preview(patient, source, options);
  assert.equal(result.ok, true);
  assert.equal(result.requiresPatientMapping, false);
  assert.equal(typeof result.confirmationToken, 'string');
  assert.throws(() => store.exchange.apply(patient, source, options), error => error.status === 409);
  const payload = { ...source, confirmation: { token: result.confirmationToken } };
  assert.equal(store.exchange.apply(patient, payload, options).createAppointments, 2);
  assert.equal(store.exchange.apply(patient, payload, options).createAppointments, 0);

  const read = store.exchange.get(patient, { version: 2 });
  assert.deepEqual(read.appointments, [...source.appointments].reverse());
  assert.deepEqual(read.procedures, source.procedures);
  assert.equal(store.clinical.get(patient).procedures.find(item => item.id === id(4)).surfaces, 'MO');
  assert.equal('quantity' in store.exchange.get(patient).procedures[0], false);
});

test('binds confirmation to the selected patient, exact operational values and previewed plan', t => {
  const { store, patient, other, options } = open(t);
  const data = portableFile(other);
  const preview = store.exchange.preview(patient, data, options);
  assert.equal(preview.requiresPatientMapping, true);
  const token = preview.confirmationToken;
  assert.throws(() => store.exchange.apply(patient, { ...data, confirmation: { token } }, options),
    error => error.status === 409 && /associazione/.test(error.message));
  assert.throws(() => store.exchange.apply(other, { ...data, confirmation: { token, mapPatient: true } }, options),
    error => error.status === 409);
  assert.throws(() => store.exchange.apply(patient, {
    ...data, confirmation: { token, mapPatient: true },
    procedures: [{ ...data.procedures[0], quantity: 4 }, data.procedures[1]],
  }, options), error => error.status === 409);

  const partial = { ...data, procedures: [] };
  const partialPreview = store.exchange.preview(patient, partial, options);
  store.exchange.apply(patient, { ...partial, confirmation: { token: partialPreview.confirmationToken, mapPatient: true } }, options);
  assert.throws(() => store.exchange.apply(patient, { ...data, confirmation: { token, mapPatient: true } }, options),
    error => error.status === 409);
  assert.deepEqual(store.exchange.get(patient).procedures, []);
});

test('blocks a stale preview before writing any procedure when a chair becomes unavailable', t => {
  const { store, patient, options } = open(t);
  const source = portableFile(patient);
  const result = store.exchange.preview(patient, source, options);
  assert.equal(result.ok, true);
  const startMinute = Date.parse(source.appointments[0].beginsAt) / 60_000;
  store.availability.addWindow({
    kind: 'block', operatoryId: 'chair-a', providerId: null, startMinute, endMinute: startMinute + 20,
    reason: 'Chiusura demo', blocking: 1,
  });
  assert.throws(() => store.exchange.apply(patient, { ...source, confirmation: { token: result.confirmationToken } }, options),
    error => error instanceof ExchangeError && error.errors.some(message => /poltrona ha un blocco/.test(message)));
  assert.deepEqual(store.exchange.get(patient).procedures, []);
  assert.deepEqual(store.exchange.get(patient).appointments, []);
});

test('preserves assigned operators on v2 imports and checks the destination shift', t => {
  const { store, patient, options } = open(t);
  const providerId = store.availability.addProvider('Operatore demo').id;
  const source = portableFile(patient);
  source.appointments[0].providerId = providerId;
  assert.match(store.exchange.preview(patient, source, options).errors[0], /rientrare nel turno/);

  const startMinute = Date.parse(source.appointments[0].beginsAt) / 60_000;
  store.availability.addWindow({
    kind: 'shift', operatoryId: null, providerId, startMinute, endMinute: startMinute + 60,
    reason: '', blocking: 1,
  });
  const { ok, confirmationToken } = store.exchange.preview(patient, source, options);
  assert.equal(ok, true);
  store.exchange.apply(patient, { ...source, confirmation: { token: confirmationToken } }, options);
  assert.equal(store.exchange.get(patient, { version: 2 }).appointments[1].providerId, providerId);
});

test('serves v1 by default and requires preview plus explicit mapping for v2 HTTP imports', async t => {
  const { store, patient, other } = open(t);
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const path = 'http://127.0.0.1:' + server.address().port + '/api/patients/' + patient + '/exchange';
  const post = (action, data) => fetch(path + '/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const source = portableFile(other);
  assert.equal((await post('import', source)).status, 409);
  const preview = await post('preview', source);
  assert.equal(preview.status, 200);
  const { confirmationToken: token, requiresPatientMapping } = await preview.json();
  assert.equal(requiresPatientMapping, true);
  assert.equal((await post('import', { ...source, confirmation: { token } })).status, 409);
  const confirmed = await post('import', { ...source, confirmation: { token, mapPatient: true } });
  assert.equal(confirmed.status, 201);
  assert.equal((await confirmed.json()).imported.createProcedures, 2);

  const v1 = await fetch(path + '.json');
  const v2 = await fetch(path + '.json?version=2');
  assert.equal((await v1.json()).version, 1);
  assert.equal((await v2.json()).procedures[1].surfaces, 'MO');
  assert.equal(v2.headers.get('Content-Disposition'), 'attachment; filename="opendental-web-v2.json"');
  assert.equal((await fetch(path + '.json?version=3')).status, 400);
});

test('binds destination chairs and operators to confirmation and rejects invalid mappings', t => {
  const { store, patient, options } = open(t);
  const providerId = store.availability.addProvider('Operatore demo').id;
  const sourceProvider = id(71);
  const source = portableFile(patient, { procedures: [] });
  source.appointments = [{ ...source.appointments[0], operatoryId: 'chair-source', providerId: sourceProvider }];
  const startMinute = Date.parse(source.appointments[0].beginsAt) / 60_000;
  store.availability.addWindow({
    kind: 'shift', operatoryId: null, providerId, startMinute, endMinute: startMinute + 60,
    reason: '', blocking: 1,
  });
  const permitted = { ...options, allowSchedulingMapping: true };
  const missing = store.exchange.preview(patient, source, permitted);
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.schedulingMapping.operatories, [{ sourceId: 'chair-source', targetId: '' }]);
  assert.deepEqual(missing.schedulingMapping.destinations.providers, [{ id: providerId, name: 'Operatore demo' }]);

  const mapped = (chair, provider = providerId) => ({
    ...source, importOptions: {
      operatories: [{ sourceId: 'chair-source', targetId: chair }],
      providers: [{ sourceId: sourceProvider, targetId: provider }],
    },
  });
  assert.throws(() => store.exchange.preview(patient, mapped('chair-b'), options), error => error.status === 403);
  assert.ok(store.exchange.preview(patient, mapped('chair-unknown', id(72)), permitted).errors.length >= 2);
  const result = store.exchange.preview(patient, mapped('chair-b'), permitted);
  assert.equal(result.ok, true);
  assert.equal(result.recordsToImport.appointments[0].operatoryId, 'chair-b');
  const confirmation = { token: result.confirmationToken };
  assert.throws(() => store.exchange.apply(patient, { ...mapped('chair-c'), confirmation }, permitted),
    error => error.status === 409);
  store.exchange.apply(patient, { ...mapped('chair-b'), confirmation }, permitted);
  const [booked] = store.exchange.get(patient, { version: 2 }).appointments;
  assert.equal(booked.operatoryId, 'chair-b');
  assert.equal(booked.providerId, providerId);
});

test('imports selected recall dates once and leaves an entire bundle untouched on a collision', t => {
  const { store, patient, options } = open(t);
  const allowed = { ...options, canImportRecalls: true };
  const source = portableFile(patient, {
    recalls: [{ id: id(90), dueDate: '2026-11-02' }],
    importOptions: { includeRecalls: true },
  });
  const proposal = store.exchange.preview(patient, source, allowed);
  assert.equal(proposal.summary.createRecalls, 1);
  store.recalls.rules.save({ code: 'DEMO-VISITA', title: 'Richiamo periodico', intervalMonths: 6 });
  assert.throws(() => store.exchange.apply(patient, { ...source, confirmation: { token: proposal.confirmationToken } }, allowed),
    error => error.status === 409 && /Anteprima scaduta o modificata/.test(error.message));
  const refreshed = store.exchange.preview(patient, source, allowed);
  assert.ok(refreshed.warnings.includes('Le prestazioni importate possono creare o posticipare richiami automatici.'));
  const confirmed = { ...source, confirmation: { token: refreshed.confirmationToken } };
  assert.throws(() => store.exchange.apply(patient, confirmed, allowed),
    error => error.status === 409 && /stessa scadenza/.test(error.message));
  assert.deepEqual(store.exchange.get(patient, { include: ['recalls'] }).recalls, []);
  assert.deepEqual(store.listByPatient(patient), []);
  assert.deepEqual(store.clinical.get(patient).procedures, []);

  const recallOnly = { ...source, appointments: [], procedures: [] };
  const next = store.exchange.preview(patient, recallOnly, allowed);
  const confirmedRecall = { ...recallOnly, confirmation: { token: next.confirmationToken } };
  assert.equal(store.exchange.apply(patient, confirmedRecall, allowed).createRecalls, 1);
  assert.equal(store.exchange.apply(patient, confirmedRecall, allowed).existingRecalls, 1);
  const list = store.recalls.get(patient);
  assert.equal(list.recalls[0].title, 'Richiamo importato');
  assert.equal(list.recalls[0].status, 'pending');
  assert.equal(list.recalls[0].intervalMonths, undefined);
  assert.deepEqual(list.communications, []);
  const collision = { ...recallOnly, recalls: [{ ...source.recalls[0], id: id(91) }] };
  assert.equal(store.exchange.preview(patient, collision, allowed).ok, false);
});

test('limits recall import and destination lists to the corresponding existing roles', async t => {
  const { store, patient } = open(t);
  const origin = 'https://exchange.example.test';
  const oidc = {
    session(request) {
      const reception = request.headers.cookie === 'test-recalls=1';
      return { sub: 'synthetic-user', name: 'Demo', roles: reception ? ['esportazione', 'reception'] : ['esportazione'] };
    },
  };
  const server = createAgendaServer(store, { oidc, publicOrigin: origin });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const post = (action, data, reception = false) => new Promise((resolve, reject) => {
    const body = JSON.stringify(data);
    const request = httpRequest({
      host: '127.0.0.1', port: server.address().port, method: 'POST',
      path: '/api/patients/' + patient + '/exchange/' + action,
      headers: { Host: new URL(origin).host, Origin: origin, Cookie: 'test-recalls=' + Number(reception),
        'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, async response => {
      try {
        const chunks = [];
        for await (const chunk of response) chunks.push(chunk);
        resolve({ status: response.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      } catch (error) {
        reject(error);
      }
    });
    request.on('error', reject);
    request.end(body);
  });
  const recalls = [{ id: id(95), dueDate: '2027-01-15' }];
  const data = portableFile(patient, { procedures: [], recalls });
  const readonlyPreview = await post('preview', data);
  assert.equal(readonlyPreview.status, 200);
  assert.equal(readonlyPreview.data.canImportRecalls, false);
  assert.equal('schedulingMapping' in readonlyPreview.data, false);
  const authorized = await post('preview', data, true);
  assert.equal(authorized.data.canImportRecalls, true);
  assert.ok(authorized.data.schedulingMapping);

  const recallOnly = { ...data, appointments: [], importOptions: { includeRecalls: true } };
  assert.equal((await post('preview', recallOnly)).status, 403);
  const preview = await post('preview', recallOnly, true);
  assert.equal(preview.status, 200);
  const payload = { ...recallOnly, confirmation: { token: preview.data.confirmationToken } };
  assert.equal((await post('import', payload)).status, 403);
  assert.equal((await post('import', payload, true)).status, 201);
  assert.deepEqual(store.exchange.get(patient, { include: ['recalls'] }).recalls, recalls);
});

test('exports plans and pending recalls on request and lists the agenda by range', t => {
  const { store, patient, options } = open(t);
  store.treatment.create(patient, { title: 'Piano', lines: [{ code: 'DEMO-IGIENE', priority: 'normal', quantity: 1, unitCents: 6000 }] });
  store.recalls.addRecall(patient, { title: 'Igiene semestrale', dueDate: '2026-12-01' });
  const basic = store.exchange.get(patient);
  assert.equal('treatmentPlans' in basic, false);
  const full = store.exchange.get(patient, { include: ['plans', 'recalls'] });
  assert.deepEqual(full.treatmentPlans[0].lines, [{ code: 'DEMO-IGIENE', tooth: '', quantity: 1 }]);
  assert.equal(full.recalls[0].dueDate, '2026-12-01');
  assert.equal('title' in full.recalls[0], false);
  store.exchange.apply(patient, file(patient), options);
  const start = Date.parse('2026-06-02T00:00:00Z') / 60_000;
  assert.deepEqual(store.exchange.agenda(start, start + 1440).map(row => [row.id, row.patientId]), [[id(1), patient]]);
});
