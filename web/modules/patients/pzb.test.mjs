import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { apiRule } from '../auth/permissions.mjs';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';

const id = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';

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
  const profile = async patientId => (await request('/api/patients/' + patientId + '?include=registration')).data;
  return { store, request, profile };
}

test('add family members, positions, shared fields and default guardians', async t => {
  const { store, request, profile } = await setup(t);
  const father = store.patientRegistry.register({ firstName: 'Paolo', lastName: 'Ferri', birthDate: '1975-04-01', sex: 'male',
    address: 'Via Sintetica 1', city: 'Padova', postalCode: '35100', phoneHome: '+39 049 000000' });
  const path = '/api/patients/' + father.id + '/household';

  assert.equal((await request(path + '/members', { method: 'POST', body: { members: [] } })).status, 400);
  assert.equal((await request(path + '/members', { method: 'POST', body: { members: [{ firstName: 'X', position: 'cousin' }] } })).status, 400);
  const added = await request(path + '/members', { method: 'POST', body: { members: [
    { firstName: 'Marta', birthDate: '1977-09-12', sex: 'female', position: 'married' },
    { firstName: 'Luca', birthDate: '2012-01-20', sex: 'male', position: 'child' },
    { firstName: 'Sara', lastName: 'Ferri Bassi', birthDate: '2015-06-02', sex: 'female', position: 'child' },
  ] } });
  assert.equal(added.status, 201);
  let household = added.data.household;
  assert.equal(household.members.length, 4);
  const byName = name => household.members.find(member => member.firstName === name);
  assert.equal(byName('Luca').position, 'child');
  assert.equal(byName('Sara').lastName, 'Ferri Bassi');
  assert.equal(byName('Marta').status, 'active');
  // Campi ereditati dalla scheda aperta.
  const luca = store.patientRegistry.get(byName('Luca').id);
  assert.deepEqual([luca.lastName, luca.city, luca.phoneHome], ['Ferri', 'Padova', '+39 049 000000']);

  // Posizione modificata dall'elenco del nucleo; posizione non valida respinta.
  household = (await request(path, { method: 'PATCH', body: { action: 'position', memberId: father.id, position: 'married', version: household.version } })).data.household;
  assert.equal(household.members.find(member => member.id === father.id).position, 'married');
  assert.equal((await request(path, { method: 'PATCH', body: { action: 'position', memberId: father.id, position: 'boss', version: household.version } })).status, 400);

  // «Uguale per tutta la famiglia»: indirizzo copiato sulle altre schede; versione superata respinta.
  const moved = store.patientRegistry.update(father.id, store.patientRegistry.get(father.id).version, { address: 'Via Nuova 2', city: 'Vicenza' });
  assert.equal(moved.city, 'Vicenza');
  assert.equal((await request(path + '/share', { method: 'POST', body: { groups: ['address'], version: 999 } })).status, 409);
  assert.equal((await request(path + '/share', { method: 'POST', body: { groups: ['nothing'], version: household.version } })).status, 400);
  const shared = await request(path + '/share', { method: 'POST', body: { groups: ['address'], version: household.version } });
  assert.equal(shared.status, 200);
  assert.equal(shared.data.updated.length, 3);
  assert.equal(store.patientRegistry.get(byName('Sara').id).city, 'Vicenza');

  // Tutori predefiniti: padre e madre per ogni figlio, visibili nel profilo e nel foglio dell'appuntamento.
  household = shared.data.household;
  const guardians = await request(path + '/guardians', { method: 'POST', body: { version: household.version } });
  assert.equal(guardians.status, 200);
  assert.equal(guardians.data.added, 4);
  const child = await profile(byName('Luca').id);
  assert.deepEqual(child.guardians.map(row => [row.name, row.degree]).sort(), [['Marta Ferri', 'mother'], ['Paolo Ferri', 'father']]);
  // Ripetuto: nessun collegamento duplicato.
  household = (await profile(father.id)).household;
  assert.equal((await request(path + '/guardians', { method: 'POST', body: { version: household.version } })).data.added, 0);
  assert.equal((await profile(byName('Luca').id)).guardians.length, 2);
});

test('relationship degree on links, validated and editable', async t => {
  const { store, request } = await setup(t);
  const child = store.patientRegistry.register({ firstName: 'Nina', lastName: 'Grado', birthDate: '2016-03-03' });
  const grandma = store.patientRegistry.register({ firstName: 'Olga', lastName: 'Grado', birthDate: '1950-03-03' });
  const path = '/api/patients/' + child.id + '/relationships';
  assert.equal((await request(path, { method: 'POST', body: { kind: 'guardian', relatedId: grandma.id, degree: 'uncle-ish' } })).status, 400);
  const created = await request(path, { method: 'POST', body: { kind: 'guardian', relatedId: grandma.id, degree: 'grandmother' } });
  assert.equal(created.status, 201);
  const link = created.data.relationship ?? created.data;
  assert.equal(link.degree, 'grandmother');
  const external = await request(path, { method: 'POST', body: { kind: 'emergency', name: 'Ugo Vicino', phone: '+39 000 111', degree: 'other' } });
  assert.equal((external.data.relationship ?? external.data).degree, 'other');
  assert.deepEqual(store.patientRelationships.guardiansOf(child.id).map(row => row.degree), ['grandmother']);
});

test('super family: add households, billing inclusion, head, remove and disband', async t => {
  const { store, request, profile } = await setup(t);
  const anna = store.patientRegistry.register({ firstName: 'Anna', lastName: 'Alfa', birthDate: '1960-01-01' });
  const bruno = store.patientRegistry.register({ firstName: 'Bruno', lastName: 'Beta', birthDate: '1985-01-01' });
  const carla = store.patientRegistry.register({ firstName: 'Carla', lastName: 'Gamma', birthDate: '1988-01-01' });
  const loner = store.patientRegistry.register({ firstName: 'Dino', lastName: 'Delta', birthDate: '1990-01-01' });
  for (const patient of [anna, bruno, carla]) store.patientHouseholds.create(patient.id);
  store.account.add(anna.id, { kind: 'debit', amountCents: 5000, date: '2026-06-01', label: 'Visita sintetica' });
  store.account.add(bruno.id, { kind: 'debit', amountCents: 3000, date: '2026-06-01', label: 'Igiene sintetica' });
  store.account.add(carla.id, { kind: 'debit', amountCents: 1000, date: '2026-06-01', label: 'Controllo sintetico' });
  const path = '/api/patients/' + anna.id + '/super-family';

  assert.equal((await request(path)).data.superFamily, null);
  assert.equal((await request('/api/patients/' + loner.id + '/super-family', { method: 'PATCH', body: { action: 'add', targetId: anna.id } })).status, 409);
  assert.equal((await request(path, { method: 'PATCH', body: { action: 'add', targetId: loner.id } })).status, 400);
  assert.equal((await request(path, { method: 'PATCH', body: { action: 'jump' } })).status, 400);
  let group = (await request(path, { method: 'PATCH', body: { action: 'add', targetId: bruno.id } })).data.superFamily;
  assert.equal(group.families.length, 2);
  assert.equal(group.families[0].head, true);
  assert.equal(group.families[0].contactId, anna.id);
  assert.equal(group.billingNetCents, '0');
  // Il nucleo di Bruno è già in una super famiglia: non può entrare in un'altra.
  assert.equal((await request('/api/patients/' + carla.id + '/super-family', { method: 'PATCH', body: { action: 'add', targetId: bruno.id } })).status, 409);
  group = (await request(path, { method: 'PATCH', body: { action: 'add', targetId: carla.id, version: group.version } })).data.superFamily;
  assert.equal(group.families.length, 3);
  assert.equal((await request(path, { method: 'PATCH', body: { action: 'add', targetId: carla.id, version: 1 } })).status, 409);

  // Inclusione nell'estratto conto: totale dei soli nuclei inclusi.
  group = (await request(path, { method: 'PATCH', body: { action: 'billing', targetId: anna.id, billing: true, version: group.version } })).data.superFamily;
  group = (await request(path, { method: 'PATCH', body: { action: 'billing', targetId: bruno.id, billing: true, version: group.version } })).data.superFamily;
  assert.equal(group.billingNetCents, '8000');
  assert.equal(group.families.find(family => family.contactId === carla.id).netCents, '1000');
  assert.equal((await request(path, { method: 'PATCH', body: { action: 'billing', targetId: carla.id, billing: 'sì', version: group.version } })).status, 400);
  // Visibile anche dalla scheda di un altro nucleo e nel profilo.
  assert.equal((await request('/api/patients/' + carla.id + '/super-family')).data.superFamily.id, group.id);
  assert.equal((await profile(bruno.id)).superFamily.billingNetCents, '8000');

  // Rimuovere il capofila: subentra un altro nucleo.
  group = (await request(path, { method: 'PATCH', body: { action: 'remove', targetId: anna.id, version: group.version } })).data.superFamily;
  assert.equal(group, null);
  const brunoPath = '/api/patients/' + bruno.id + '/super-family';
  group = (await request(brunoPath)).data.superFamily;
  assert.equal(group.families.length, 2);
  assert.notEqual(group.headHouseholdId, store.patientHouseholds.get(anna.id).id);
  group = (await request(brunoPath, { method: 'PATCH', body: { action: 'head', targetId: carla.id, version: group.version } })).data.superFamily;
  assert.equal(group.families[0].contactId, carla.id);
  // Con due nuclei, rimuoverne uno scioglie la super famiglia.
  assert.equal((await request(brunoPath, { method: 'PATCH', body: { action: 'remove', version: group.version } })).data.superFamily, null);
  assert.equal((await request('/api/patients/' + carla.id + '/super-family')).data.superFamily, null);

  // Sciogli: tutti i nuclei escono, i nuclei restano.
  group = (await request(path, { method: 'PATCH', body: { action: 'add', targetId: bruno.id } })).data.superFamily;
  const disbanded = await request(path, { method: 'PATCH', body: { action: 'disband', version: group.version } });
  assert.equal(disbanded.status, 200);
  assert.equal(disbanded.data.superFamily, null);
  assert.ok(store.patientHouseholds.get(bruno.id));
  assert.equal((await request(path, { method: 'PATCH', body: { action: 'disband', version: 1 } })).status, 404);

  // Un nucleo che si scioglie esce dalla super famiglia.
  group = (await request(path, { method: 'PATCH', body: { action: 'add', targetId: carla.id } })).data.superFamily;
  const carlaHousehold = store.patientHouseholds.get(carla.id);
  store.patientHouseholds.change(carla.id, { action: 'remove', memberId: carla.id, version: carlaHousehold.version });
  assert.equal((await request(path)).data.superFamily, null);
});

test('clones: create with another provider, sync demographics, break, and block merge while linked', async t => {
  const { store, request, profile } = await setup(t);
  const master = store.patientRegistry.register({ firstName: 'Elena', lastName: 'Clone', birthDate: '1982-05-05', sex: 'female',
    phone: '+39 333 0000000', city: 'Treviso' });
  const path = '/api/patients/' + master.id + '/clones';
  assert.deepEqual((await request(path)).data.clones, []);

  const created = await request(path, { method: 'POST', body: { primaryProviderId: '' } });
  assert.equal(created.status, 201);
  const clone = created.data.clone;
  assert.deepEqual([clone.firstName, clone.lastName, clone.birthDate], ['ELENA', 'CLONE', '1982-05-05']);
  assert.equal(store.patientRegistry.get(clone.id).city, 'Treviso');
  assert.equal(created.data.clones.length, 1);
  // Un clone non crea cloni; dal clone si vede la scheda principale.
  assert.equal((await request('/api/patients/' + clone.id + '/clones', { method: 'POST', body: {} })).status, 409);
  const fromClone = (await profile(clone.id)).clones;
  assert.equal(fromClone.isClone, true);
  assert.equal(fromClone.master.id, master.id);

  // L'unione tra schede collegate è bloccata finché il collegamento resta.
  const preview = await request('/api/patients/' + clone.id + '/merge?into=' + master.id);
  assert.deepEqual(preview.data.blockers, ['Una delle due schede è collegata a un clone: interrompi prima il collegamento.']);

  // Sincronizza: i dati anagrafici del principale passano al clone; l'operatore primario resta del clone.
  const updated = store.patientRegistry.update(master.id, store.patientRegistry.get(master.id).version, { city: 'Belluno', lastName: 'Clonata' });
  assert.equal(updated.city, 'Belluno');
  const synced = await request(path + '/sync', { method: 'POST' });
  assert.equal(synced.status, 200);
  assert.deepEqual(synced.data.updated, [clone.id]);
  const after = store.patientRegistry.get(clone.id);
  assert.deepEqual([after.lastName, after.city], ['CLONATA', 'Belluno']);
  assert.deepEqual((await request(path + '/sync', { method: 'POST' })).data.updated, []);

  // Interrompi dal principale; un secondo tentativo trova il collegamento assente.
  assert.equal((await request(path + '/' + other, { method: 'DELETE' })).status, 404);
  const broken = await request(path + '/' + clone.id, { method: 'DELETE' });
  assert.equal(broken.status, 200);
  assert.deepEqual(broken.data.clones, []);
  assert.equal((await request(path + '/' + clone.id, { method: 'DELETE' })).status, 404);
  assert.equal((await request(path + '/sync', { method: 'POST' })).status, 404);
  assert.ok(store.patientRegistry.get(clone.id));

  // Interrompi dal clone stesso.
  const second = (await request(path, { method: 'POST', body: {} })).data.clone;
  assert.equal((await request('/api/patients/' + second.id + '/clones', { method: 'DELETE' })).status, 200);
  assert.equal((await profile(master.id)).clones.clones.length, 0);
});

test('new household, super family and clone routes have permission rules', () => {
  const patient = '/api/patients/' + id;
  for (const tool of ['members', 'share', 'guardians']) assert.equal(apiRule(patient + '/household/' + tool, 'POST').permission, 'patients:write');
  assert.equal(apiRule(patient + '/super-family', 'GET').permission, 'patients:read');
  assert.equal(apiRule(patient + '/super-family', 'PATCH').permission, 'patients:write');
  assert.equal(apiRule(patient + '/clones', 'GET').permission, 'patients:read');
  assert.equal(apiRule(patient + '/clones', 'POST').permission, 'patients:write');
  assert.equal(apiRule(patient + '/clones/sync', 'POST').permission, 'patients:write');
  assert.equal(apiRule(patient + '/clones/' + other, 'DELETE').permission, 'patients:write');
});
