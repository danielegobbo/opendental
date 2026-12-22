import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// PNG minimo valido usato come firma del consenso.
const signature = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(200, 1)]).toString('base64');

async function setup(context) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  const sent = [];
  const gateways = { email: { send: async message => { sent.push(message); } } };
  const server = createAgendaServer(store, { gateways });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const call = async (path, { method = 'GET', body } = {}) => {
    const response = await fetch(origin + path, { method, headers: { Origin: origin, 'Content-Type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  };
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Preventivo' });
  const plan = store.treatment.create(patient.id, { title: 'Restauro 16', lines: [
    { code: 'DEMO-RESTAURO', tooth: '16', surfaces: 'MO', priority: 'high', quantity: 1, unitCents: 8000 },
  ] });
  return { store, sent, call, patient, plan, path: '/api/patients/' + patient.id + '/treatment' };
}

test('the plan header, saved snapshots and the active plan come through the treatment API', async context => {
  const { store, call, patient, plan, path } = await setup(context);
  const provider = store.availability.addProvider('Dott.ssa Presenta');
  let response = await call(path, { method: 'PATCH', body: { action: 'header', planId: plan.id, version: 1,
    note: 'Da presentare con la radiografia.', presenterId: provider.id, presentedOn: '2026-12-22' } });
  assert.equal(response.status, 200);
  assert.deepEqual([response.data.plans[0].note, response.data.plans[0].presenterId, response.data.plans[0].version],
    ['Da presentare con la radiografia.', provider.id, 2]);
  response = await call(path, { method: 'PATCH', body: { action: 'snapshot', planId: plan.id, version: 2 } });
  assert.equal(response.data.plans[0].snapshotCount, 1);
  response = await call(path + '?snapshots=' + plan.id);
  assert.deepEqual(response.data.snapshots.map(item => [item.revision, item.title, item.note]),
    [[2, 'Restauro 16', 'Da presentare con la radiografia.']]);
  assert.equal((await call(path, { method: 'PATCH', body: { action: 'snapshot', planId: plan.id, version: 1 } })).status, 409);

  // Prestazione da eseguire registrata in Cartella senza piano: compare nel piano attivo.
  store.clinical.recordProcedure(patient.id, { code: 'DEMO-IGIENE', label: 'Igiene', date: '2026-12-22' }, { source: 'chart', status: 'planned' });
  response = await call(path + '?include=catalog');
  assert.deepEqual(response.data.chartPlanned.map(item => item.code), ['DEMO-IGIENE']);
  assert.deepEqual(response.data.labCases, []);
});

test('the quote goes out by e-mail, and consent and lab case are generated from the plan', async context => {
  const { store, sent, call, patient, plan, path } = await setup(context);
  let response = await call(path, { method: 'PATCH', body: { action: 'email', planId: plan.id, version: 1 } });
  assert.equal(response.status, 400);
  assert.match(response.data.error, /e-mail/);
  store.patientRegistry.update(patient.id, store.patientRegistry.get(patient.id).version, { email: 'ada@example.test' }, 'test');
  store.studio.profile.save({ name: 'Studio Prova', email: 'studio@example.test', phone: '', version: store.studio.profile.get().version });
  assert.equal((await call(path, { method: 'PATCH', body: { action: 'email', planId: plan.id, version: 2 } })).status, 409);
  response = await call(path, { method: 'PATCH', body: { action: 'email', planId: plan.id, version: 1 } });
  assert.equal(response.status, 200);
  assert.equal(response.data.queued, true);
  const [message] = store.messages.thread(patient.id).messages;
  assert.equal(message.subject, 'Preventivo · Restauro 16 · Studio Prova');
  assert.match(message.body, /Restauro · Dente 16 MO · 1 × 80,00\s€/);
  assert.equal(sent.length, 0);

  // Consenso: anteprima e firma con le voci del piano; senza l'impronta dell'anteprima la firma è respinta.
  const consents = '/api/patients/' + patient.id + '/documents/consents';
  const preview = await call(consents, { method: 'POST', body: { action: 'preview', template: 'trattamento', signer: 'Ada Preventivo', planId: plan.id } });
  assert.equal(preview.status, 200);
  assert.match(preview.data.text, /Piano di cura «Restauro 16», revisione 1:\n- Restauro · Dente 16 MO/);
  const consent = { template: 'trattamento', signer: 'Ada Preventivo', planId: plan.id, signatureBase64: signature };
  assert.equal((await call(consents, { method: 'POST', body: consent })).status, 400);
  response = await call(consents, { method: 'POST', body: { ...consent, textSha256: preview.data.textSha256 } });
  assert.equal(response.status, 201);
  assert.equal(response.data.consents[0].planId, plan.id);
  assert.equal((await call(consents, { method: 'POST', body: { ...consent, planId: '00000000-0000-4000-8000-000000000000' } })).status, 404);

  // Caso di laboratorio dal piano, visibile nel piano.
  const laboratory = '/api/patients/' + patient.id + '/clinical/laboratory';
  response = await call(laboratory, { method: 'POST', body: { lab: 'Lab Demo', work: 'Intarsio 16', planId: plan.id } });
  assert.equal(response.status, 201);
  assert.equal(response.data.cases[0].planId, plan.id);
  assert.equal((await call(laboratory, { method: 'POST', body: { lab: 'Lab Demo', work: 'Altro', planId: patient.id } })).status, 400);
  response = await call(path + '?include=catalog');
  assert.deepEqual(response.data.labCases.map(item => [item.planId, item.work, item.status]), [[plan.id, 'Intarsio 16', 'draft']]);
});

test('a preauthorization is requested for plan lines and its answer is recorded through the API', async context => {
  const { store, call, patient, plan, path } = await setup(context);
  const preauths = '/api/patients/' + patient.id + '/insurance/preauths';
  let response = await call(preauths, { method: 'POST', body: { planId: plan.id, positions: [0], date: '2026-12-22' } });
  assert.equal(response.status, 409);
  store.insurance.add(patient.id, { insurer: 'Mutua Prova', coverageBps: 7000, validFrom: '2026-01-01' });
  assert.equal((await call(preauths, { method: 'POST', body: { planId: patient.id, positions: [0], date: '2026-12-22' } })).status, 404);
  response = await call(preauths, { method: 'POST', body: { planId: plan.id, positions: [0], date: '2026-12-22' } });
  assert.equal(response.status, 201);
  const [created] = response.data.preauths;
  assert.deepEqual([created.insurer, created.status, created.feeCents, created.estimateCents], ['Mutua Prova', 'draft', 8000, 5600]);
  response = await call(preauths + '/' + created.id, { method: 'PATCH', body: { version: 1, action: 'send', date: '2026-12-22' } });
  assert.equal(response.data.preauths[0].status, 'sent');
  assert.equal((await call(preauths + '/' + created.id, { method: 'PATCH', body: { version: 1, action: 'cancel' } })).status, 409);
  response = await call(preauths + '/' + created.id, { method: 'PATCH', body: { version: 2, action: 'receive', date: '2026-12-28',
    authorized: [{ position: 0, cents: 5000 }] } });
  assert.equal(response.data.preauths[0].authorizedCents, 5000);
  response = await call(path + '?include=catalog');
  assert.deepEqual(response.data.preauths.map(item => [item.planId, item.status]), [[plan.id, 'received']]);
});
