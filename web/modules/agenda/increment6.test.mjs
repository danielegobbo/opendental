import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Incremento 6: categorie dell'audit, farmaci, pratiche in sospeso, report personalizzati, garante e stati delle prestazioni.
const allRoles = ['reception', 'clinico', 'contabilita', 'amministratore'];

async function setup(context) {
  const store = createAgendaStore();
  const localAuth = { session: request => {
    const value = request.headers.cookie?.slice('demo-role='.length);
    if (!value) return null;
    const [roles, sub = 'local:prova'] = value.split('|');
    return { sub, name: 'Operatore Prova', roles: roles.split('+') };
  } };
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, { method = 'GET', body, roles = allRoles, sub = 'local:prova', language = 'it-IT' } = {}) => {
    const response = await fetch(base + path, {
      method, headers: { Origin: base, 'Accept-Language': language, Cookie: 'demo-role=' + roles.join('+') + '|' + sub,
        ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    const isJson = response.headers.get('content-type')?.startsWith('application/json');
    return { status: response.status, headers: response.headers, data: isJson ? await response.json() : await response.text() };
  };
  const ok = async (path, options) => {
    const result = await request(path, options);
    assert.ok(result.status < 300, path + ' → ' + result.status + ' ' + JSON.stringify(result.data));
    return result.data;
  };
  const patient = async (firstName = 'Ada', lastName = 'Fittizia') =>
    (await ok('/api/patients', { method: 'POST', body: { firstName, lastName } })).patient.id;
  return { store, request, ok, patient };
}

test('shows, filters and exports the security category of audit events', async context => {
  const { request, ok, patient } = await setup(context);
  const id = await patient();
  await ok('/api/patients/' + id + '/account');
  const page = await ok('/api/audit?category=account-view');
  assert.deepEqual(page.events.map(event => [event.operation, event.category]), [['account:read', 'account-view']]);
  assert.equal((await request('/api/audit?category=inesistente')).status, 400);
  assert.equal((await request('/api/audit/summary', { roles: ['contabilita'] })).status, 403);
  const { categories } = await ok('/api/audit/summary');
  assert.equal(categories.find(item => item.id === 'patients-edit').total, 1);
  assert.ok(categories.some(item => item.total === 0 && item.description));
  const csv = await ok('/api/audit.csv?category=patients-edit', { language: 'pt-PT' });
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[0], 'sequence,occurredAt,actor,operation,targetId,status,changes,category,categoryLabel');
  assert.equal(lines.length, 2);
  assert.match(lines[1], /,patients-edit,Alteração de pacientes$/);
});

test('configures drugs in Tables and proposes them in patient prescriptions', async context => {
  const { request, ok, patient } = await setup(context);
  const path = '/api/tables/prescription-drugs';
  assert.equal((await request(path, { roles: ['clinico'] })).status, 403);
  const { drugs } = await ok(path, { method: 'POST', body: { name: 'Fittizolo', activeIngredient: 'sinteticolo', strength: '20 mg', form: 'bustine', sig: '1 al giorno', quantity: '6' } });
  const drug = drugs.find(item => item.name === 'Fittizolo');
  const { events } = await ok('/api/audit?operation=tables:write');
  assert.equal(events[0].targetId, drug.id);
  assert.deepEqual(events[0].changes.name, [null, 'Fittizolo']);
  const id = await patient();
  const prescriptions = await ok('/api/patients/' + id + '/clinical/prescriptions', { roles: ['clinico'] });
  assert.ok(prescriptions.drugs.some(item => item.name === 'Fittizolo 20 mg bustine' && item.quantity === '6'));
  assert.equal((await request(path + '/' + drug.id, { method: 'PATCH', body: { active: false, version: 7 } })).status, 409);
  assert.equal((await request(path + '/assente', { method: 'PATCH', body: { active: false, version: 1 } })).status, 404);

  // Un file esportato in portoghese si reimporta senza modifiche.
  const csv = await ok(path + '.csv', { language: 'pt-AO' });
  assert.match(csv, /Substância activa/);
  const preview = await ok(path + '/import/preview', { method: 'POST', body: { csv } });
  assert.deepEqual(preview.totals, { create: 0, update: 0, unchanged: 8, invalid: 0 });
  const invalid = await request(path, { method: 'POST', language: 'pt-PT', body: { name: '', activeIngredient: 'x' } });
  assert.deepEqual([invalid.status, invalid.data.error], [400, 'Nome: obrigatório, no máximo 100 caracteres.']);
});
