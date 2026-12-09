import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Secondo giro di parità: dati sintetici, server dimostrativo in memoria.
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
  const request = async (path, { method = 'GET', body, token } = {}) => {
    const headers = { ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: 'Bearer ' + token }) };
    const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
    const isJson = response.headers.get('content-type')?.startsWith('application/json');
    return { status: response.status, data: isJson ? await response.json() : Buffer.from(await response.arrayBuffer()) };
  };
  const patient = async (body = {}) =>
    (await request('/api/patients', { method: 'POST', body: { firstName: 'Ada', lastName: 'Fittizia', ...body } })).data.patient;
  return { store, request, patient };
}

const startMinute = Date.parse('2026-03-02T09:00:00Z') / 60_000;

test('records before and after values in the audit for patients, appointments and the medical history', async context => {
  const { store, request, patient } = await setup(context);
  const ada = await patient({ phone: '0000 111' });
  assert.equal((await request('/api/patients/' + ada.id, { method: 'PATCH', body: { version: 1, phone: '0000 222' } })).status, 200);
  const created = await request('/api/agenda', { method: 'POST', body: { operatoryId: 'chair-a', startMinute, pattern: 'XXXX', patientId: ada.id } });
  const moved = await request('/api/agenda/' + created.data.appointment.id, { method: 'PATCH', body: {
    operatoryId: 'chair-b', startMinute, version: created.data.appointment.version } });
  assert.equal(moved.status, 200);
  const clinical = '/api/patients/' + ada.id + '/clinical';
  assert.equal((await request(clinical, { method: 'PATCH', body: { medicalHistory: 'Nessuna', allergies: '', version: 0 } })).status, 200);
  assert.equal((await request(clinical, { method: 'PATCH', body: { medicalHistory: 'Ipertensione', allergies: 'Lattice', version: 1 } })).status, 200);

  const { events } = store.audit.page({});
  const changes = events.filter(event => event.changes).map(event => event.changes);
  assert.deepEqual(changes.find(item => item.phone), { phone: ['0000 111', '0000 222'] });
  assert.deepEqual(changes.find(item => item.operatoryId).operatoryId, ['chair-a', 'chair-b']);
  assert.deepEqual(changes.find(item => item.allergies), { medicalHistory: ['Nessuna', 'Ipertensione'], allergies: ['', 'Lattice'] });
  assert.equal(store.audit.verify().ok, true, 'il dettaglio entra nella catena di hash');

  const chart = (await request(clinical)).data;
  assert.deepEqual(chart.profileHistory.map(item => [item.version, item.medicalHistory]), [[2, 'Ipertensione'], [1, 'Nessuna']]);
});

test('records procedure status and operator, and reports production and collections by operator', async context => {
  const { store, request, patient } = await setup(context);
  const ada = await patient();
  const provider = store.availability.addProvider('Dott.ssa Fittizia');
  const path = '/api/patients/' + ada.id + '/clinical/procedures';
  const catalog = (await request('/api/patients/' + ada.id + '/clinical?include=catalog')).data;
  assert.deepEqual(catalog.providers.map(item => item.id), [provider.id]);
  const code = catalog.catalog[0].code;
  const done = await request(path, { method: 'POST', body: { code, date: '2026-03-02', providerId: provider.id } });
  assert.equal(done.status, 201);
  const existing = await request(path, { method: 'POST', body: { code, date: '2020-01-01', tooth: '16', status: 'existing-other' } });
  assert.equal(existing.status, 201);
  assert.equal((await request(path, { method: 'POST', body: { code, date: '2026-03-02', status: 'planned' } })).status, 400);
  assert.equal((await request(path, { method: 'POST', body: { code, date: '2026-03-02', providerId: crypto.randomUUID() } })).status, 400);
  const procedures = existing.data.procedures;
  const outside = procedures.find(item => item.status === 'existing-other');
  assert.equal(outside.pendingCharge, undefined, 'una prestazione eseguita altrove non si addebita');
  const mine = procedures.find(item => item.providerId === provider.id);
  assert.deepEqual([mine.providerName, mine.pendingCharge], ['Dott.ssa Fittizia', true]);

  const account = '/api/patients/' + ada.id + '/account';
  const charged = await request(account + '/charge-completed', { method: 'POST', body: { id: mine.id } });
  assert.equal(charged.status, 200, JSON.stringify(charged.data));
  const debit = charged.data.entries.find(entry => entry.kind === 'debit');
  const payment = await request(account, { method: 'POST', body: { kind: 'payment', amountCents: 1_000, date: '2026-03-03', label: 'Incasso', method: 'cash' } });
  const paymentId = payment.data.entries.find(entry => entry.kind === 'payment').id;
  const { allocations } = (await request(account + '?include=allocations')).data;
  const expectedCents = allocations.find(item => item.paymentId === paymentId && item.debitId === debit.id)?.amountCents ?? 0;
  const allocated = await request(account + '/allocations', { method: 'PUT', body: { paymentId, debitId: debit.id, amountCents: 600, expectedCents } });
  assert.equal(allocated.status, 200, JSON.stringify(allocated.data));

  const report = store.reports.run('providers', { from: '2026-03-01', to: '2026-03-31' });
  const row = report.rows.find(item => item.provider === 'Dott.ssa Fittizia');
  assert.deepEqual([row.charges, row.billedCents, row.collectedCents], [1, debit.amountCents, 600]);
  assert.equal(report.rows.find(item => item.provider === 'Incassi non imputati').collectedCents, 400);
  assert.equal(report.totals.collectedCents, 1_000);
});

test('keeps full operator details with version control', async context => {
  const { store } = await setup(context);
  const { id } = store.availability.addProvider('Igienista Fittizia');
  const [current] = store.availability.providers();
  const saved = store.availability.saveProvider({ ...current, abbreviation: 'IGF', specialty: 'Igiene dentale', color: '#AA3300',
    registration: 'RM-0000', taxCode: 'fttgns80a41h501x' });
  assert.deepEqual([saved.id, saved.color, saved.taxCode, saved.version], [id, '#aa3300', 'FTTGNS80A41H501X', 2]);
  assert.throws(() => store.availability.saveProvider({ ...current }), { status: 409 });
  assert.throws(() => store.availability.saveProvider({ ...saved, color: 'rosso' }), { status: 400 });
  const inactive = store.availability.saveProvider({ ...saved, active: false });
  assert.equal(inactive.active, false);
});

test('marks deceased patients, keeps communication consents and applies message templates to the recall campaign', async context => {
  const { store, request, patient } = await setup(context);
  const ada = await patient({ phone: '0000 111', birthDate: '1950-01-01' });
  const bea = await patient({ firstName: 'Bea', phone: '0000 222' });
  const cid = await patient({ firstName: 'Cid', phone: '0000 333' });
  assert.equal((await request('/api/patients/' + ada.id, { method: 'PATCH', body: { version: 1, deceasedOn: '1940-01-01' } })).status, 400);
  assert.equal((await request('/api/patients/' + ada.id, { method: 'PATCH', body: { version: 1, deceasedOn: '2026-01-10' } })).status, 200);
  assert.equal((await request('/api/patients/' + bea.id, { method: 'PATCH', body: { version: 1, consentSms: 'no', consentMarketing: 'yes' } })).status, 200);
  assert.equal((await request('/api/patients/' + cid.id, { method: 'PATCH', body: { version: 1, consentSms: 'maybe' } })).status, 400);
  assert.deepEqual((await request('/api/patients?status=deceased&q=Fittizia')).data.patients.map(item => item.id), [ada.id]);
  assert.equal((await request('/api/patients?q=Fittizia')).data.patients.some(item => item.id === ada.id), false);
  assert.equal((await request('/api/patients/' + bea.id + '?include=registration')).data.patient.consentMarketing, 'yes');

  for (const item of [ada, bea, cid]) {
    assert.equal((await request('/api/patients/' + item.id + '/recalls', { method: 'POST', body: { title: 'Igiene', dueDate: '2026-02-01' } })).status, 201);
  }
  const template = store.messageTemplates.save({ name: 'Breve', body: 'Ciao {nome}, richiamo {richiamo} in scadenza.' });
  const plan = (await request('/api/recalls/campaign?through=2026-12-31&channel=sms&templateId=' + template.id)).data;
  assert.deepEqual(plan.send.map(item => [item.patientId, item.message]), [[cid.id, 'Ciao Cid, richiamo Igiene in scadenza.']]);
  assert.deepEqual(plan.skipped.map(item => [item.patientId, item.reason]).sort(), [[ada.id, 'deceased'], [bea.id, 'no-consent']].sort());
  assert.deepEqual(plan.templates.map(item => item.id), [template.id]);
  store.messageTemplates.save({ ...template, active: false });
  assert.equal((await request('/api/recalls/campaign?through=2026-12-31&templateId=' + template.id)).status, 400);
});

test('places patient images in radiographic mounts', async context => {
  const { request, patient } = await setup(context);
  const ada = await patient();
  const documents = '/api/patients/' + ada.id + '/documents';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const upload = await request(documents, { method: 'POST', body: { name: 'bitewing.png', category: 'image', mimeType: 'image/png', contentBase64: png.toString('base64') } });
  assert.equal(upload.status, 201, JSON.stringify(upload.data));
  const imageId = upload.data.documents[0].id;
  const created = await request(documents + '/mounts', { method: 'POST', body: { title: 'Controllo annuale', layout: 'bitewing-4' } });
  assert.equal(created.status, 201);
  const [mount] = created.data.mounts;
  assert.deepEqual([mount.slots.length, mount.layoutName], [4, 'Bitewing (4)']);
  assert.ok(created.data.layouts.some(layout => layout.id === 'fmx-18'));
  const saved = await request(documents + '/mounts/' + mount.id, { method: 'PATCH', body: { version: 1, slots: [imageId, null, null, null] } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.data.mounts[0].slots, [imageId, null, null, null]);
  assert.equal((await request(documents + '/mounts/' + mount.id, { method: 'PATCH', body: { version: 1, slots: [null, null, null, null] } })).status, 409);
  assert.equal((await request(documents + '/mounts/' + mount.id, { method: 'PATCH', body: { version: 2, slots: [crypto.randomUUID(), null, null, null] } })).status, 400);
  assert.equal((await request(documents + '/mounts', { method: 'POST', body: { title: 'X', layout: 'unknown' } })).status, 400);
});

test('lets external systems call the API with a bearer token limited to its roles', async context => {
  const { store, request, patient } = await setup(context);
  await patient();
  const { token, id } = store.apiTokens.create({ name: 'Sistema esterno fittizio', roles: ['esportazione'], days: 30 }, { name: 'Admin' });
  assert.match(token, /^odw_/);
  assert.equal(JSON.stringify(store.apiTokens.list()).includes(token), false, 'il valore del token non resta in archivio');
  const listed = await request('/api/patients?q=Fittizia', { token });
  assert.equal(listed.status, 200);
  assert.equal(listed.data.patients.length, 1);
  assert.equal((await request('/api/agenda?date=2026-03-02', { token })).status, 403, 'il ruolo esportazione non legge l’agenda');
  assert.equal((await request('/api/patients?q=Fittizia', { token: 'odw_' + 'x'.repeat(43) })).status, 401);
  const audit = store.audit.page({ actor: 'api:' + id });
  assert.deepEqual(audit.events.map(event => event.status).sort(), [200, 403]);
  assert.ok(store.apiTokens.list()[0].lastUsedAt);
  store.apiTokens.revoke(id);
  assert.equal((await request('/api/patients?q=Fittizia', { token })).status, 401);
  assert.throws(() => store.apiTokens.create({ name: 'Admin', roles: ['amministratore'] }), TypeError);
});
