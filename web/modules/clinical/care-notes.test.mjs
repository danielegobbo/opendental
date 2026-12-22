import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { ageOn } from '../agenda/public/clinical-summary.mjs';
import { today as zonedToday } from '../agenda/public/studio-zone.mjs';
import { createLocalAuth, hashLocalPassword } from '../auth/local.mjs';
import { apiRule } from '../auth/permissions.mjs';

const actor = { name: 'Prova' };
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const note = change => ({ treatmentNote: '', premedication: false, premedicationNote: '', version: 0, ...change });

function open(context) {
  const store = createAgendaStore();
  context.after(() => store.close());
  return { store, id: store.patients.create({ firstName: 'Sara', lastName: 'Riepilogo', birthDate: '1980-06-15' }).id };
}

async function serve(context, store, options) {
  const server = createAgendaServer(store, options);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  return async (method, path, body, cookie) => {
    const response = await fetch(origin + path, { method, headers: { origin, 'content-type': 'application/json', ...(cookie && { cookie }) },
      body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => null), cookie: response.headers.get('set-cookie')?.split(';')[0] };
  };
}

test('treatment note and premedication keep a version and the previous values', context => {
  const { store, id } = open(context);
  const { careNotes } = store;
  assert.deepEqual(careNotes.get(id), note());
  const first = careNotes.save(id, note({ treatmentNote: ' Preferisce sedute brevi ', premedication: true, premedicationNote: 'Profilassi' }), actor);
  assert.deepEqual([first.treatmentNote, first.premedication, first.premedicationNote, first.author], ['Preferisce sedute brevi', true, 'Profilassi', 'Prova']);
  assert.throws(() => careNotes.save(id, note({ treatmentNote: 'Altro' }), actor), error => error.status === 409);
  // Un salvataggio senza modifiche non aggiunge una riga allo storico.
  assert.equal(careNotes.save(id, { ...first }, actor).version, first.version);
  const second = careNotes.save(id, note({ treatmentNote: 'Sedute normali', version: first.version }), actor);
  assert.deepEqual(second.history.map(item => [item.treatmentNote, item.premedication]), [['Preferisce sedute brevi', true]]);
  for (const body of [null, {}, note({ treatmentNote: 'x'.repeat(2001) }), note({ premedication: 1 }), note({ premedicationNote: 'Senza segno' })]) {
    assert.throws(() => careNotes.save(id, body, actor), TypeError);
  }
});

test('merging two records never loses a premedication', context => {
  const { store, id } = open(context);
  const target = store.patients.create({ firstName: 'Sara', lastName: 'Riepilogo', birthDate: '1980-06-15' }).id;
  store.careNotes.save(target, note({ treatmentNote: 'Nota B' }), actor);
  store.careNotes.save(id, note({ treatmentNote: 'Nota A', premedication: true, premedicationNote: 'Profilassi' }), actor);
  store.careNotes.save(target, note({ treatmentNote: 'Nota C', version: store.careNotes.get(target).version }), actor);
  const preview = store.patientMerge.preview(id, target);
  store.patientMerge.merge(id, preview.source.version, target, preview.target.version, actor);
  const merged = store.careNotes.get(target);
  assert.deepEqual([merged.treatmentNote, merged.premedication, merged.premedicationNote], ['Nota C\nNota A', true, 'Profilassi']);
  assert.equal(merged.history.length, 3);
  assert.deepEqual(store.careNotes.get(id), note());
});

test('ageOn counts completed years', () => {
  assert.deepEqual(['2026-06-14', '2026-06-15', '2026-12-22'].map(date => ageOn('1980-06-15', date)), [45, 46, 46]);
});

function populate(store, id) {
  const today = zonedToday(store.studio.settings.get().timeZone);
  store.insurance.add(id, { insurer: 'Compagnia Demo', coverageBps: 5000, validFrom: '2020-01-01' });
  store.insurance.add(id, { insurer: 'Compagnia scaduta', coverageBps: 5000, validFrom: '2019-01-01', validTo: '2019-12-31' });
  store.referrals.referrers.save({ lastName: 'Invianti', firstName: 'Studio' });
  const [referrer] = store.referrals.referrers.list();
  store.referrals.add(id, { referrerId: referrer.id, direction: 'from', date: today });
  const [code] = store.account.listProcedures();
  store.treatment.create(id, { title: 'Piano sintetico', lines: [{ code: code.code, quantity: 1, priority: 'normal' }] });
  for (const folder of ['radiografie', 'consensi']) {
    store.documents.add(id, { name: folder + '.png', category: 'image', mimeType: 'image/png', contentBase64: png, folder });
  }
  return today;
}

test('HTTP: the chart summary joins the other modules, with audit and planned visits', async context => {
  const { store, id } = open(context);
  populate(store, id);
  const send = await serve(context, store);
  const base = `/api/patients/${id}`;
  assert.equal((await send('POST', '/api/agenda/planned-visits', { patientId: id, pattern: 'XXXX', note: 'Seconda seduta' })).status, 201);
  const field = await send('PUT', '/api/tables/patient-fields', { name: 'Sport', type: 'text', position: 1, locations: ['clinical'] });
  assert.equal(field.status, 200);
  await send('PUT', base + '/fields', { values: { [field.body.fields[0].id]: 'Nuoto' } });
  const { status, body } = await send('GET', base + '/clinical/summary');
  assert.equal(status, 200);
  assert.deepEqual([body.info.birthDate, body.info.referredBy.length, body.insurance.map(item => item.insurer)], ['1980-06-15', 1, ['Compagnia Demo']]);
  assert.match(body.info.referredBy[0], /Invianti/);
  assert.deepEqual(body.fields.map(item => [item.name, item.value]), [['Sport', 'Nuoto']]);
  assert.deepEqual(body.planned.map(item => [item.minutes, item.note]), [[20, 'Seconda seduta']]);
  assert.deepEqual(body.plans.map(item => [item.title, item.lines, item.completed]), [['Piano sintetico', 1, 0]]);
  assert.deepEqual(body.images.map(item => item.name), ['radiografie.png']);
  const saved = await send('PUT', base + '/clinical/summary', note({ treatmentNote: 'Nota', premedication: true }));
  assert.deepEqual([saved.status, saved.body.care.premedication], [200, true]);
  assert.equal((await send('PUT', base + '/clinical/summary', note({ treatmentNote: 'Vecchia' }))).status, 409);
  assert.equal((await send('PUT', base + '/clinical/summary', { version: saved.body.care.version })).status, 400);
  assert.equal((await send('DELETE', base + '/clinical/summary')).status, 405);
  assert.equal((await send('GET', '/api/patients/00000000-0000-4000-8000-000000000000/clinical/summary')).status, 404);
  assert.equal(apiRule(base + '/clinical/summary', 'GET').permission, 'clinical:read');
  assert.equal(apiRule(base + '/clinical/summary', 'PUT').permission, 'clinical:write');
});

test('HTTP: the summary leaves out the modules that the role cannot read', async context => {
  const { store, id } = open(context);
  populate(store, id);
  const password = randomBytes(18).toString('base64url');
  const localAuth = createLocalAuth([{ username: 'clinico-demo', name: 'Clinico demo', roles: ['clinico'], passwordHash: await hashLocalPassword(password) }], { requireMfa: false });
  const send = await serve(context, store, { localAuth });
  const { status, cookie } = await send('POST', '/auth/login', { username: 'clinico-demo', password });
  assert.equal(status, 204);
  const { permissions } = (await send('GET', '/api/session', undefined, cookie)).body;
  const { body } = await send('GET', `/api/patients/${id}/clinical/summary`, undefined, cookie);
  const parts = { info: 'patients:read', insurance: 'insurance:read', planned: 'agenda:read', plans: 'treatment:read', images: 'documents:read' };
  for (const [part, permission] of Object.entries(parts)) assert.equal(part in body, permissions.includes(permission), part);
  assert.ok(!('insurance' in body) && 'care' in body);
});
