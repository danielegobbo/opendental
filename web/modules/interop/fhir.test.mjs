import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';

async function start(context) {
  const store = createAgendaStore();
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port + '/fhir/R4';
  const token = (...roles) => store.apiTokens.create({ name: roles.join(' '), roles, days: 1 }).token;
  async function call(path, bearer, { method = 'GET', body, headers } = {}) {
    const response = await fetch(path.startsWith('http') ? path : base + path, { method,
      headers: { ...(bearer && { Authorization: 'Bearer ' + bearer }), ...(body && { 'Content-Type': 'application/fhir+json' }), ...headers },
      ...(body && { body: typeof body === 'string' ? body : JSON.stringify(body) }) });
    return { status: response.status, headers: response.headers, data: await response.json() };
  }
  return { store, base, token, call };
}

test('publishes the capability statement and protects resources by token and role', async context => {
  const { store, token, call } = await start(context);
  const metadata = await call('/metadata');
  assert.equal(metadata.status, 200);
  assert.match(metadata.headers.get('content-type'), /application\/fhir\+json/);
  assert.equal(metadata.data.fhirVersion, '4.0.1');
  assert.deepEqual(metadata.data.rest[0].resource.map(item => item.type),
    ['Patient', 'Appointment', 'Procedure', 'Condition', 'AllergyIntolerance']);
  const missing = await call('/Patient');
  assert.equal(missing.status, 401);
  assert.match(missing.headers.get('www-authenticate'), /^Bearer/);
  assert.equal(missing.data.resourceType, 'OperationOutcome');
  assert.equal((await call('/Patient', 'odw_' + 'x'.repeat(43))).status, 401);
  const desk = token('reception');
  assert.equal((await call('/Patient', desk)).status, 200);
  for (const type of ['Procedure', 'Condition', 'AllergyIntolerance']) assert.equal((await call('/' + type, desk)).status, 403, type);
  assert.equal((await call('/Appointment', token('contabilita'))).status, 403);
  assert.equal((await call('/Patient', token('clinico'), { method: 'POST', body: { resourceType: 'Patient' } })).status, 403);
  assert.equal((await call('/Observation', desk)).status, 404);
  assert.equal((await call('/Patient', desk, { method: 'DELETE' })).status, 405);
  assert.equal((await call('/Patient', desk, { headers: { Accept: 'application/fhir+xml' } })).status, 406);
  assert.equal((await call('/Patient?telefono=1', desk)).data.issue[0].code, 'not-supported');
  const { id } = store.apiTokens.list().find(item => item.name === 'reception');
  store.apiTokens.revoke(id);
  assert.equal((await call('/Patient', desk)).status, 401);
  const denied = store.audit.latest().find(item => item.operation === 'fhir:condition:search');
  assert.deepEqual([denied.actor, denied.status], ['api:' + id, 403]);
});

test('reads, searches and pages patients', async context => {
  const { store, base, token, call } = await start(context);
  const desk = token('reception');
  const add = (firstName, lastName, birthDate, extra = {}) =>
    store.patientRegistry.register({ firstName, lastName, birthDate, phone: '', ...extra });
  const rosa = add('Rosa', 'Àlfa', '1980-05-10', { reference: 'S-1', sex: 'female', email: 'rosa@example.test', city: 'Roma' });
  add('Aldo', 'Beta', '1990-01-01', { sex: 'male' });
  add('Carla', 'Gamma', '1990-12-31');
  const read = await call('/Patient/' + rosa.id, desk);
  assert.equal(read.headers.get('etag'), 'W/"1"');
  assert.deepEqual(read.data.name, [{ use: 'official', family: 'Àlfa', given: ['Rosa'] }]);
  assert.deepEqual([read.data.gender, read.data.birthDate, read.data.active], ['female', '1980-05-10', true]);
  assert.equal(read.data.identifier[1].value, 'S-1');
  assert.equal((await call('/Patient/00000000-0000-4000-8000-000000000000', desk)).data.issue[0].code, 'not-found');
  assert.equal(store.audit.latest().find(item => item.operation === 'fhir:patient:read' && item.status === 200).targetId, rosa.id);

  const families = async query => {
    const { status, data } = await call('/Patient?' + query, desk);
    assert.equal(status, 200, query);
    return (data.entry ?? []).map(item => item.resource.name[0].family);
  };
  assert.deepEqual(await families('name=alf'), ['Àlfa']);
  assert.deepEqual(await families('family=lfa'), []);
  assert.deepEqual(await families('family:contains=lfa'), ['Àlfa']);
  assert.deepEqual(await families('given:exact=Aldo'), ['Beta']);
  assert.deepEqual(await families('birthdate=1980-05-10'), ['Àlfa']);
  assert.deepEqual(await families('birthdate=1990'), ['Beta', 'Gamma']);
  for (const [prefix, expected] of [['lt', ['Àlfa']], ['le', ['Àlfa', 'Beta']], ['gt', ['Gamma']], ['ge', ['Beta', 'Gamma']], ['ne', ['Àlfa', 'Gamma']]]) {
    assert.deepEqual(await families('birthdate=' + prefix + '1990-01-01'), expected, prefix);
  }
  assert.deepEqual(await families('birthdate=ge1990-01-01&birthdate=lt1990-06-01'), ['Beta']);
  assert.deepEqual(await families('birthdate=1980-05-10,1990-12-31&given=car'), ['Gamma'], 'OR dentro il parametro, AND tra parametri');
  assert.deepEqual(await families('identifier=s-1'), ['Àlfa']);
  assert.deepEqual(await families('identifier=' + encodeURIComponent('urn:opendental-web/patient-reference|S-1')), ['Àlfa']);
  assert.deepEqual(await families('identifier=' + encodeURIComponent('urn:altro|S-1')), []);
  assert.deepEqual(await families('gender=male,female&active=true'), ['Àlfa', 'Beta']);
  assert.equal((await call('/Patient?birthdate=1990-02-30', desk)).status, 400);
  assert.equal((await call('/Patient?_count=101', desk)).status, 400);

  const first = await call('/Patient?active=true&_count=2', desk);
  assert.equal(first.data.total, 3);
  assert.equal(first.data.entry.length, 2);
  assert.equal(first.data.entry[0].fullUrl, base + '/Patient/' + rosa.id);
  const second = await call(first.data.link.find(item => item.relation === 'next').url, desk);
  assert.deepEqual(second.data.entry.map(item => item.resource.name[0].family), ['Gamma']);
  assert.equal(second.data.link.some(item => item.relation === 'next'), false);
  assert.ok(second.data.link.some(item => item.relation === 'previous'));
  const count = await call('/Patient?_summary=count', desk);
  assert.deepEqual([count.data.total, count.data.entry], [3, undefined]);
});

test('creates a patient with the import validation and rejects duplicates', async context => {
  const { store, token, call } = await start(context);
  const desk = token('reception');
  const body = { resourceType: 'Patient', name: [{ family: 'Nuova', given: ['Eva'] }], birthDate: '1985-05-05', gender: 'other' };
  const created = await call('/Patient', desk, { method: 'POST', body });
  assert.equal(created.status, 201);
  assert.match(created.headers.get('location'), new RegExp('/fhir/R4/Patient/' + created.data.id + '$'));
  assert.equal((await fetch(created.headers.get('location'), { headers: { Authorization: 'Bearer ' + desk } })).status, 200);
  assert.equal(store.patientRegistry.get(created.data.id).sex, 'other');
  const duplicate = await call('/Patient', desk, { method: 'POST', body });
  assert.deepEqual([duplicate.status, duplicate.data.issue[0].code], [409, 'duplicate']);
  assert.equal((await call('/Patient', desk, { method: 'POST', body: { ...body, birthDate: 'ieri' } })).status, 400);
  assert.equal((await call('/Patient', desk, { method: 'POST', body: { resourceType: 'Bundle' } })).status, 400);
  assert.equal((await call('/Patient', desk, { method: 'POST', body: '{' })).status, 400);
  assert.equal((await call('/Patient', desk, { method: 'POST', body, headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal(store.patientRegistry.exportActive().length, 1);
});

test('searches appointments by studio day and clinical resources by patient', async context => {
  const { store, token, call } = await start(context);
  const clinic = token('clinico');
  const patient = store.patientRegistry.register({ firstName: 'Ugo', lastName: 'Prova', birthDate: '1970-01-01', phone: '' });
  // 23:30 UTC del 9 luglio: a Roma è già il 10 luglio.
  const startMinute = Date.parse('2026-07-09T23:30:00Z') / 60_000;
  const { appointment } = store.save({ patientId: patient.id, patientName: 'Ugo Prova', operatoryId: 'chair-a', startMinute, pattern: 'XXXXXX', status: 'scheduled' });
  const total = async query => (await call('/' + query, clinic)).data.total;
  assert.equal(await total('Appointment?date=2026-07-10&patient=Patient/' + patient.id), 1);
  assert.equal(await total('Appointment?date=2026-07-09'), 0);
  assert.equal(await total('Appointment?date=ge2026-07-10&date=lt2026-07-11&status=booked'), 1);
  assert.equal(await total('Appointment?status=fulfilled,cancelled'), 0);
  assert.equal((await call('/Appointment?patient=x', clinic)).status, 400);
  const { data } = await call('/Appointment/' + appointment.id, clinic);
  assert.deepEqual([data.status, data.start, data.minutesDuration], ['booked', '2026-07-09T23:30:00.000Z', 30]);
  assert.equal(data.participant[0].actor.reference, 'Patient/' + patient.id);

  store.clinical.updateProfile(patient.id, { medicalHistory: '', allergies: 'Penicillina', version: store.clinical.get(patient.id).profile.version });
  const allergy = await call('/AllergyIntolerance?patient=' + patient.id, clinic);
  assert.equal(allergy.data.entry[0].resource.code.text, 'Penicillina');
  assert.equal((await call('/AllergyIntolerance/' + patient.id, clinic)).status, 200);
  store.problems.add(patient.id, { description: 'Bruxismo', tooth: '', onset: '2020-01-01', note: '' }, 'Demo');
  const condition = await call('/Condition?clinical-status=active&patient=' + patient.id, clinic);
  assert.equal(condition.data.entry[0].resource.code.text, 'Bruxismo');
  const { code } = store.account.listProcedures()[0];
  store.clinical.addProcedure(patient.id, { code, tooth: '16', date: '2026-07-10', note: '' });
  const procedure = await call('/Procedure?date=2026-07&patient=' + patient.id, clinic);
  assert.equal(procedure.data.entry[0].resource.code.coding[0].code, code);
  assert.equal(procedure.data.entry[0].resource.bodySite[0].coding[0].code, '16');
  assert.equal(await total('Procedure?date=gt2026-07-10'), 0);
  assert.equal(await total('Procedure?status=entered-in-error'), 0);
});
