import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { apiRule } from '../auth/permissions.mjs';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';

const id = '00000000-0000-4000-8000-000000000001';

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
      method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  };
  return { store, request };
}

test('additional patient fields: definitions, typed values, locations, hidden fields and merge', async t => {
  const { store, request } = await setup(t);
  const table = '/api/tables/patient-fields';
  assert.equal((await request(table, { method: 'PUT', body: { name: ' ', type: 'text' } })).status, 400);
  assert.equal((await request(table, { method: 'PUT', body: { name: 'Colore', type: 'colour' } })).status, 400);
  assert.equal((await request(table, { method: 'PUT', body: { name: 'Scuola', type: 'list', choices: [] } })).status, 400);
  assert.equal((await request(table, { method: 'PUT', body: { name: 'Scuola', type: 'list', choices: ['A', 'a'] } })).status, 400);
  let fields = (await request(table, { method: 'PUT', body: { name: 'Scuola', type: 'list', choices: ['Primaria', 'Media'], position: 2,
    locations: ['patient', 'appointment'] } })).data.fields;
  fields = (await request(table, { method: 'PUT', body: { name: 'Nota amministrativa', type: 'text', position: 1 } })).data.fields;
  fields = (await request(table, { method: 'PUT', body: { name: 'Data consenso foto', type: 'date', position: 3 } })).data.fields;
  fields = (await request(table, { method: 'PUT', body: { name: 'Ansioso', type: 'bool', position: 4, locations: ['appointment'] } })).data.fields;
  fields = (await request(table, { method: 'PUT', body: { name: 'Acconto concordato', type: 'currency', position: 5 } })).data.fields;
  assert.deepEqual(fields.map(field => field.name), ['Nota amministrativa', 'Scuola', 'Data consenso foto', 'Ansioso', 'Acconto concordato']);
  assert.equal((await request(table, { method: 'PUT', body: { name: 'scuola', type: 'text' } })).status, 409);
  const byName = name => fields.find(field => field.name === name);

  const patient = store.patientRegistry.register({ firstName: 'Fabio', lastName: 'Campi', birthDate: '2014-03-03' });
  const path = '/api/patients/' + patient.id + '/fields';
  let read = (await request(path)).data.fields;
  assert.equal(read.length, 5);
  assert.ok(read.every(field => field.value === null));
  assert.equal((await request(path, { method: 'PUT', body: { values: { [byName('Scuola').id]: 'Liceo' } } })).status, 400);
  assert.equal((await request(path, { method: 'PUT', body: { values: { [byName('Data consenso foto').id]: '2026-02-30' } } })).status, 400);
  assert.equal((await request(path, { method: 'PUT', body: { values: { [byName('Acconto concordato').id]: 12.5 } } })).status, 400);
  const saved = await request(path, { method: 'PUT', body: { values: {
    [byName('Scuola').id]: 'Media', [byName('Nota amministrativa').id]: ' Fattura al padre ', [byName('Data consenso foto').id]: '2026-01-15',
    [byName('Ansioso').id]: true, [byName('Acconto concordato').id]: 15000,
  } } });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.changed.length, 5);
  read = saved.data.fields;
  assert.deepEqual(read.map(field => field.value), ['Fattura al padre', 'Media', '2026-01-15', true, 15000]);
  // Valori letti superati: la modifica si respinge.
  assert.equal((await request(path, { method: 'PUT', body: { values: { [byName('Scuola').id]: 'Primaria' },
    expected: { [byName('Scuola').id]: 'Primaria' } } })).status, 409);

  // Luoghi: la scheda mostra i campi «patient», il profilo li include, il foglio dell'appuntamento quelli «appointment».
  assert.deepEqual((await request(path + '?location=appointment')).data.fields.map(field => field.name), ['Scuola', 'Ansioso']);
  assert.equal((await request(path + '?location=altrove')).status, 400);
  const profile = (await request('/api/patients/' + patient.id + '?include=registration')).data;
  assert.deepEqual(profile.fields.map(field => field.name), ['Nota amministrativa', 'Scuola', 'Data consenso foto', 'Acconto concordato']);

  // Campo compilato: il tipo non cambia e non si elimina, si nasconde; resta visibile dove ha un valore.
  const school = (await request(table)).data.fields.find(field => field.name === 'Scuola');
  assert.equal(school.used, 1);
  assert.equal((await request(table, { method: 'PUT', body: { ...school, type: 'text' } })).status, 409);
  assert.equal((await request(table + '/' + school.id + '?version=' + school.version, { method: 'DELETE' })).status, 409);
  await request(table, { method: 'PUT', body: { ...school, hidden: true } });
  const other = store.patientRegistry.register({ firstName: 'Gaia', lastName: 'Vuota', birthDate: '1990-01-01' });
  assert.equal((await request('/api/patients/' + other.id + '/fields')).data.fields.some(field => field.name === 'Scuola'), false);
  assert.equal((await request(path)).data.fields.some(field => field.name === 'Scuola'), true);
  // Campo mai compilato: si elimina.
  const unused = (await request(table, { method: 'PUT', body: { name: 'Provvisorio', type: 'text' } })).data.fields.find(field => field.name === 'Provvisorio');
  assert.equal((await request(table + '/' + unused.id + '?version=' + unused.version, { method: 'DELETE' })).status, 200);

  // Svuotare un valore lo cancella.
  const cleared = await request(path, { method: 'PUT', body: { values: { [byName('Ansioso').id]: false } } });
  assert.equal(cleared.data.fields.find(field => field.name === 'Ansioso').value, null);

  // Unione: i valori della scheda unita completano quelli vuoti della destinazione.
  const twin = store.patientRegistry.register({ firstName: 'Fabio', lastName: 'Campi', birthDate: '2014-03-03', duplicateIds: [patient.id] });
  await request('/api/patients/' + twin.id + '/fields', { method: 'PUT', body: { values: {
    [byName('Ansioso').id]: true, [byName('Scuola').id]: 'Primaria' } } });
  const preview = await request('/api/patients/' + twin.id + '/merge?into=' + patient.id);
  assert.equal(preview.status, 200);
  const merged = await request('/api/patients/' + twin.id + '/merge', { method: 'POST',
    body: { targetId: patient.id, version: preview.data.source.version, targetVersion: preview.data.target.version } });
  assert.ok([200, 201].includes(merged.status), JSON.stringify(merged.data));
  const after = (await request(path)).data.fields;
  assert.equal(after.find(field => field.name === 'Scuola').value, 'Media');
  assert.equal(after.find(field => field.name === 'Ansioso').value, true);

  // Eliminazione: i valori seguono la scheda e non la bloccano.
  await request('/api/patients/' + other.id + '/fields', { method: 'PUT', body: { values: { [byName('Nota amministrativa').id]: 'x' } } });
  assert.deepEqual(store.patientTools.blockers(other.id), []);
});

test('required fields with conditions, enforced by the registration form routes', async t => {
  const { store, request } = await setup(t);
  const table = '/api/tables/patient-required-fields';
  assert.equal((await request(table, { method: 'POST', body: { field: 'password' } })).status, 400);
  assert.equal((await request(table, { method: 'POST', body: { field: 'phone', condition: 'sometimes' } })).status, 400);
  assert.equal((await request(table, { method: 'POST', body: { field: 'phone', condition: 'sex' } })).status, 400);
  let rules = (await request(table, { method: 'POST', body: { field: 'phone' } })).data.rules;
  rules = (await request(table, { method: 'POST', body: { field: 'referralSource', condition: 'minor' } })).data.rules;
  rules = (await request(table, { method: 'POST', body: { field: 'email', condition: 'billingType', conditionValue: 'insurance' } })).data.rules;
  rules = (await request(table, { method: 'POST', body: { field: 'title', condition: 'sex', conditionValue: 'female' } })).data.rules;
  assert.equal(rules.length, 4);
  assert.equal((await request(table, { method: 'POST', body: { field: 'phone' } })).status, 409);
  assert.deepEqual((await request('/api/patients/options')).data.requiredFields.length, 4);

  let created = await request('/api/patients', { method: 'POST', body: { firstName: 'Ivo', lastName: 'Obbligo', birthDate: '2015-05-05' } });
  assert.equal(created.status, 400);
  assert.deepEqual(created.data.missing, ['phone', 'referralSource']);
  created = await request('/api/patients', { method: 'POST', body: { firstName: 'Ivo', lastName: 'Obbligo', birthDate: '2015-05-05',
    phone: '5550301', referralSource: 'Passaparola' } });
  assert.equal(created.status, 201);
  const adult = await request('/api/patients', { method: 'POST', body: { firstName: 'Lea', lastName: 'Obbligo', birthDate: '1980-05-05',
    phone: '5550302', sex: 'female', billingTypeId: 'insurance' } });
  assert.deepEqual(adult.data.missing, ['title', 'email']);

  // Modifica: si controllano i campi inviati dal modulo; le scritture parziali di altri strumenti non sono bloccate.
  const patient = store.patientRegistry.register({ firstName: 'Ugo', lastName: 'Vecchio', birthDate: '1970-01-01' });
  const path = '/api/patients/' + patient.id + '?include=registration';
  const full = (await request(path)).data.patient;
  const patched = await request('/api/patients/' + patient.id, { method: 'PATCH', body: { ...full, version: full.version } });
  assert.equal(patched.status, 400);
  assert.deepEqual(patched.data.missing, ['phone']);
  assert.equal((await request('/api/patients/' + patient.id, { method: 'PATCH', body: { city: 'Rovigo', version: full.version } })).status, 200);
  // Le altre registrazioni (familiari) non richiedono i campi.
  assert.ok(store.patientHouseholds.addMembers(patient.id, { members: [{ firstName: 'Ada' }] }));

  const rule = rules.find(item => item.field === 'phone');
  assert.equal((await request(table + '/' + rule.id, { method: 'DELETE' })).data.rules.length, 3);
  assert.equal((await request(table + '/' + rule.id, { method: 'DELETE' })).status, 404);
});

test('patient lists in Definitions: referral sources, household positions and relationship degrees', async t => {
  const { store, request } = await setup(t);
  const definitions = store.studio.definitions;
  assert.ok(definitions.list('referral-source').some(item => item.name === 'Passaparola'));
  assert.deepEqual(definitions.list('household-position').map(item => item.id), ['single', 'married', 'child', 'widowed', 'divorced']);
  assert.equal(definitions.list('relationship-degree').length, 15);

  // Posizione aggiunta dallo studio: valida nel nucleo; una posizione disattivata non si assegna più.
  const partnerId = definitions.save('household-position', { name: 'Convivente', position: 6 });
  const head = store.patientRegistry.register({ firstName: 'Rita', lastName: 'Liste', birthDate: '1980-01-01' });
  let household = store.patientHouseholds.addMembers(head.id, { members: [{ firstName: 'Sandro', position: partnerId }] });
  const sandro = household.members.find(member => member.firstName === 'Sandro');
  assert.equal(sandro.position, partnerId);
  const widowed = definitions.get('household-position', 'widowed');
  definitions.save('household-position', { ...widowed, active: false });
  const patchPath = '/api/patients/' + head.id + '/household';
  assert.equal((await request(patchPath, { method: 'PATCH', body: { action: 'position', memberId: head.id, position: 'widowed',
    version: household.version } })).status, 400);
  // «Figlio» serve ai tutori predefiniti: non si disattiva.
  const child = definitions.get('household-position', 'child');
  assert.throws(() => definitions.save('household-position', { ...child, active: false }), /non si può disattivare/);
  // Una voce in uso non si elimina.
  const partner = definitions.get('household-position', partnerId);
  assert.throws(() => definitions.remove('household-position', partnerId, partner.version), /già usata/);

  // Grado aggiunto dallo studio nei collegamenti.
  const uncle = definitions.save('relationship-degree', { name: 'Zio o zia', position: 16 });
  const link = await request('/api/patients/' + head.id + '/relationships', { method: 'POST', body: { kind: 'emergency', name: 'Tito Zio', phone: '+39 000 222', degree: uncle } });
  assert.equal(link.status, 201);
  assert.equal((await request('/api/patients/' + head.id + '/relationships', { method: 'POST',
    body: { kind: 'emergency', name: 'X Y', phone: '+39 000 333', degree: 'def-nope' } })).status, 400);
  assert.throws(() => definitions.save('relationship-degree', { ...definitions.get('relationship-degree', 'father'), active: false }), /non si può disattivare/);

  // Fonte di invio: voce in Definizioni, rinominata in cascata sulle schede.
  const source = store.patientRegistry.register({ firstName: 'Teo', lastName: 'Fonte', birthDate: '1990-01-01', referralSource: 'Sito web' });
  const website = definitions.list('referral-source').find(item => item.name === 'Sito web');
  assert.equal(definitions.inUse('referral-source', website.id), true);
  definitions.save('referral-source', { ...website, name: 'Sito dello studio' });
  assert.equal(store.patientRegistry.get(source.id).referralSource, 'Sito dello studio');
});

test('patient field routes have permission rules', () => {
  assert.equal(apiRule('/api/patients/' + id + '/fields', 'GET').permission, 'patients:read');
  assert.equal(apiRule('/api/patients/' + id + '/fields', 'PUT').permission, 'patients:write');
  for (const path of ['/api/tables/patient-fields', '/api/tables/patient-required-fields']) {
    assert.equal(apiRule(path, 'GET').permission, 'tables:read');
    assert.equal(apiRule(path + '/' + id, 'DELETE').permission, 'tables:write');
  }
  assert.equal(apiRule('/api/tables/patient-fields', 'PUT').permission, 'tables:write');
  assert.equal(apiRule('/api/tables/patient-required-fields', 'POST').permission, 'tables:write');
});
