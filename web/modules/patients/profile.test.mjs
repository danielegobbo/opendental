import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { apiRule } from '../auth/permissions.mjs';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { patientResource } from '../interop/fhir.mjs';
import { patientsCsv, parseCsv } from '../exchange/formats.mjs';

const actor = { sub: 'test', name: 'Operatore di prova' };
const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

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
  const request = async (path, { method = 'GET', body, raw = false } = {}) => {
    const response = await fetch(base + path, {
      method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const isJson = response.headers.get('content-type')?.startsWith('application/json');
    const data = isJson ? await response.json() : Buffer.from(await response.arrayBuffer());
    return { status: response.status, data, headers: response.headers };
  };
  return { store, request, base };
}

test('validates and saves the extended registration fields with version and history', t => {
  const store = createAgendaStore();
  t.after(() => store.close());
  const registry = store.patientRegistry;
  const primary = store.availability.addProvider('Dott. Primario');
  const secondary = store.availability.addProvider('Dott.ssa Secondaria');
  const billingType = store.studio.definitions.save('billing-type', { name: 'Convenzione', position: 3 });
  assert.ok(store.studio.definitions.categories().includes('billing-type'));

  const created = registry.register({
    firstName: 'Ada', lastName: 'Estesa', middleName: ' Maria ', preferredName: 'Ady', title: 'Dott.ssa', salutation: 'Gentile Ada',
    birthDate: '1980-01-02', firstVisit: '2020-03-04', address: 'Via Roma 1', address2: 'Scala B', city: 'Torino', province: 'rm',
    postalCode: '10100', country: 'Italia', addressNote: 'Suonare al citofono, chiamare prima.',
    phone: '+39 333 000 1111', phoneHome: '011 555 000', phoneWork: '02 999 000',
    email: 'ada@example.test', additionalEmail1: 'ada.alt@example.test', additionalEmail2: 'ada.ufficio@example.test',
    additionalEmail3: 'ada.terza@example.test', arriveEarlyMinutes: 15,
    billingTypeId: billingType, primaryProviderId: primary.id, secondaryProviderId: secondary.id,
    preferredPronoun: 'she-her', deceasedOn: '2025-04-05', deceasedTime: '14:30',
  }, actor);
  assert.equal(created.version, 1);
  assert.equal(created.middleName, 'Maria');
  assert.equal(created.province, 'RM');
  assert.equal(created.arriveEarlyMinutes, 15);
  assert.equal(created.deceasedTime, '14:30');
  assert.equal(created.hasPhoto, false);
  assert.equal(created.billingTypeId, billingType);
  assert.deepEqual(registry.history(created.id)[0].fields, []);

  const updated = registry.update(created.id, 1, {
    middleName: 'Gianna', phoneHome: '011 777 000', arriveEarlyMinutes: '30', preferredPronoun: 'they-them',
  }, actor);
  assert.equal(updated.version, 2);
  assert.equal(updated.middleName, 'Gianna');
  assert.equal(updated.phoneHome, '011 777 000');
  assert.equal(updated.arriveEarlyMinutes, 30);
  assert.equal(updated.preferredPronoun, 'they-them');
  assert.deepEqual(registry.history(created.id)[0].fields.sort(),
    ['arriveEarlyMinutes', 'middleName', 'phoneHome', 'preferredPronoun']);
  assert.throws(() => registry.update(created.id, 1, { title: 'Altro' }, actor), { status: 409 });

  for (const invalid of [
    { middleName: 'x'.repeat(61) }, { province: 'Roma' }, { phoneHome: '1'.repeat(41) },
    { additionalEmail1: 'non-valida' }, { additionalEmail2: 'a@b' }, { preferredPronoun: 'altro' },
    { deceasedTime: '25:00' }, { firstVisit: '2999-01-01' }, { firstVisit: '1979-12-31' },
    { arriveEarlyMinutes: -1 }, { arriveEarlyMinutes: 1441 }, { arriveEarlyMinutes: 'dieci' },
    { billingTypeId: 'inesistente' }, { primaryProviderId: 'inesistente' }, { secondaryProviderId: 'inesistente' },
  ]) {
    assert.throws(() => registry.update(created.id, 2, invalid, actor), TypeError, JSON.stringify(invalid));
  }
  const noDate = registry.register({ firstName: 'Nina', lastName: 'Senza data' }, actor);
  assert.throws(() => registry.update(noDate.id, 1, { deceasedTime: '10:00' }, actor), /data del decesso/);
});

test('searches home and work phones and additional e-mails, and keeps the principal phone for messages', t => {
  const store = createAgendaStore();
  t.after(() => store.close());
  const registry = store.patientRegistry;
  const patient = registry.register({ firstName: 'Ugo', lastName: 'Recapiti', birthDate: '1985-05-06',
    phone: '+39 333 111 2222', phoneHome: '011 444 555', phoneWork: '02 777 888',
    email: 'ugo@example.test', additionalEmail1: 'ugo.casa@example.test', address: 'Via Po 2', address2: 'Interno 4' });
  assert.equal(patient.phone, '+39 333 111 2222');
  assert.equal(registry.search('011 444').patients[0].id, patient.id);
  assert.equal(registry.search('02 777 888').patients[0].id, patient.id);
  assert.deepEqual(registry.search('', { filters: { phone: '011 444' } }).patients.map(item => item.id), [patient.id]);
  assert.equal(registry.search('ugo.casa@example.test').patients[0].id, patient.id);
  assert.deepEqual(registry.search('', { filters: { email: 'ugo.casa' } }).patients.map(item => item.id), [patient.id]);
  assert.equal(registry.search('Interno 4').patients[0].id, patient.id);
});

test('merges new registration fields and the patient photo into empty target fields', t => {
  const store = createAgendaStore();
  t.after(() => store.close());
  const registry = store.patientRegistry;
  const provider = store.availability.addProvider('Dott. Unione');
  const billingType = store.studio.definitions.save('billing-type', { name: 'Azienda', position: 3 });
  const target = registry.register({ firstName: 'Ada', lastName: 'Unione', birthDate: '1988-08-08' }, actor);
  const source = registry.register({ firstName: 'Ada', lastName: 'Unione', birthDate: '1988-08-08',
    duplicateIds: [target.id], middleName: 'Bea', phoneHome: '011 123', address2: 'Piano 2', province: 'TO',
    additionalEmail1: 'ada.alt@example.test', arriveEarlyMinutes: 10, billingTypeId: billingType,
    primaryProviderId: provider.id, preferredPronoun: 'he-him', firstVisit: '2021-02-03', addressNote: 'Citofono 3',
  }, actor);
  registry.savePhoto(source.id, 1, { mimeType: 'image/png', contentBase64: pngBase64 }, actor);
  const preview = store.patientMerge.preview(source.id, target.id);
  for (const field of ['middleName', 'phoneHome', 'address2', 'province', 'additionalEmail1', 'arriveEarlyMinutes',
    'billingTypeId', 'primaryProviderId', 'preferredPronoun', 'firstVisit', 'addressNote', 'photo']) {
    assert.ok(preview.filled.includes(field), field);
  }
  assert.equal(preview.moved.patient_photos, 1);
  const merged = store.patientMerge.merge(source.id, preview.source.version, target.id, preview.target.version, actor);
  assert.equal(merged.patient.middleName, 'Bea');
  assert.equal(merged.patient.phoneHome, '011 123');
  assert.equal(merged.patient.arriveEarlyMinutes, 10);
  assert.equal(merged.patient.hasPhoto, true);
  assert.equal(merged.patient.primaryProviderId, provider.id);
  assert.equal(registry.photo(target.id).mimeType, 'image/png');
  assert.equal(registry.photo(target.id).content.toString('base64'), pngBase64);
  assert.equal(registry.photo(source.id), null);
  assert.deepEqual(merged.filled.includes('photo'), true);
});

test('exposes the new fields in CSV and FHIR JSON exports', t => {
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patientRegistry.register({ firstName: 'Eva', lastName: 'Export', middleName: 'Clara',
    preferredName: 'Evita', title: 'Sig.ra', salutation: 'Gentile Eva', birthDate: '1982-03-04',
    phone: '+39 333 000 0001', phoneHome: '011 000 0002', phoneWork: '02 000 0003',
    email: 'eva@example.test', additionalEmail1: 'eva.alt@example.test', address: 'Via Export 1',
    address2: 'Scala A', city: 'Torino', province: 'to', postalCode: '10100', country: 'Italia',
    addressNote: 'Note di recapito', firstVisit: '2022-04-05', arriveEarlyMinutes: 20,
    billingTypeId: 'private', preferredPronoun: 'she-her', deceasedOn: '2026-01-02', deceasedTime: '09:15',
  });
  const [row] = parseCsv(patientsCsv(store.patientRegistry.exportActive().filter(item => item.firstName === 'Eva')));
  assert.equal(row.values.phoneHome, '011 000 0002');
  assert.equal(row.values.additionalEmail1, 'eva.alt@example.test');
  assert.equal(row.values.address2, 'Scala A');
  assert.equal(row.values.province, 'TO');
  assert.equal(row.values.deceasedTime, '09:15');
  assert.equal(row.values.arriveEarlyMinutes, '20');
  const resource = patientResource(store.patientRegistry.get(patient.id));
  assert.deepEqual(resource.address[0].line, ['Via Export 1', 'Scala A']);
  assert.equal(resource.address[0].state, 'TO');
  assert.ok(resource.telecom.some(item => item.use === 'home' && item.value === '011 000 0002'));
  assert.ok(resource.telecom.some(item => item.use === 'work' && item.value === '02 000 0003'));
  assert.ok(resource.telecom.some(item => item.system === 'email' && item.value === 'eva.alt@example.test'));
  assert.equal(resource.deceasedDateTime, '2026-01-02T09:15');
  assert.ok(resource.extension.some(item => item.url.endsWith('/middleName') && item.valueString === 'Clara'));
});

test('uploads, serves and removes the patient photo through the versioned API with permissions and audit', async context => {
  const { store, request } = await setup(context);
  assert.equal(apiRule('/api/patients/options', 'GET').permission, 'patients:read');
  assert.equal(apiRule('/api/patients/00000000-0000-4000-8000-000000000000/photo', 'PUT').permission, 'patients:write');
  assert.equal(apiRule('/api/patients/00000000-0000-4000-8000-000000000000/photo', 'GET').permission, 'patients:read');
  const provider = store.availability.addProvider('Dott. Foto');
  const created = await request('/api/patients?include=registration', { method: 'POST', body: {
    firstName: 'Foto', lastName: 'Paziente', birthDate: '1990-01-01', phoneHome: '011 222',
    primaryProviderId: provider.id, preferredPronoun: 'they-them',
  } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const patient = created.data.patient;
  assert.equal(patient.phoneHome, '011 222');
  assert.equal(patient.primaryProviderId, provider.id);
  const options = await request('/api/patients/options');
  assert.equal(options.status, 200);
  assert.ok(options.data.providers.some(item => item.id === provider.id));
  assert.ok(options.data.billingTypes.some(item => item.id === 'private'));

  const path = '/api/patients/' + patient.id + '/photo';
  const uploaded = await request(path, { method: 'PUT', body: { version: 1, mimeType: 'image/png', contentBase64: pngBase64 } });
  assert.equal(uploaded.status, 200, JSON.stringify(uploaded.data));
  assert.equal(uploaded.data.patient.version, 2);
  assert.equal(uploaded.data.patient.hasPhoto, true);
  assert.equal(store.patientRegistry.get(patient.id).hasPhoto, true);
  const history = (await request('/api/patients/' + patient.id + '?include=registration')).data.changes;
  assert.deepEqual(history[0].fields, ['photo']);
  const audit = store.audit.latest().find(item => item.operation === 'patients:write' && item.changes?.photo);
  assert.deepEqual(audit.changes.photo, [false, true]);

  const image = await request(path);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(image.data.toString('base64'), pngBase64);
  assert.equal((await request(path, { method: 'PUT', body: { version: 1, mimeType: 'image/png', contentBase64: pngBase64 } })).status, 409);
  assert.equal((await request(path, { method: 'PUT', body: { version: 2, mimeType: 'image/gif', contentBase64: pngBase64 } })).status, 400);
  assert.equal((await request(path, { method: 'PUT', body: { version: 2, mimeType: 'image/png', contentBase64: Buffer.from('non png').toString('base64') } })).status, 400);
  const big = Buffer.alloc(1024 * 1024 + 1, 0xff);
  assert.equal((await request(path, { method: 'PUT', body: { version: 2, mimeType: 'image/jpeg', contentBase64: big.toString('base64') } })).status, 400);

  const removed = await request(path, { method: 'DELETE', body: { version: 2 } });
  assert.equal(removed.status, 200);
  assert.equal(removed.data.patient.version, 3);
  assert.equal(removed.data.patient.hasPhoto, false);
  assert.equal((await request(path)).status, 404);
  const removedAudit = store.audit.latest().find(item => item.operation === 'patients:write' && item.changes?.photo
    && item.changes.photo[0] === true && item.changes.photo[1] === false);
  assert.ok(removedAudit);
});
