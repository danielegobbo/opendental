import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';

function input(store) {
  const { id } = store.availability.addProvider('Operatore sintetico');
  return {
    name: 'Vista sintetica', position: 2, active: true, operatoryIds: ['chair-b', 'chair-a'],
    providerIds: [id], minutesPerRow: 15, cardFields: ['patient', 'phone', 'duration'],
  };
}

test('salva viste ordinate e preferenze con controllo di versione', context => {
  const store = createAgendaStore(':memory:');
  context.after(() => store.close());
  const { agendaViews, agendaPreferences } = store.studio;
  const view = input(store);
  for (const change of [{ minutesPerRow: 7 }, { operatoryIds: ['chair-a', 'chair-a'] }, { providerIds: [] },
    { operatoryIds: ['x'] }, { providerIds: ['x'] }, { cardFields: ['other'] }, { active: 1 }]) {
    assert.throws(() => agendaViews.save({ ...view, ...change }), TypeError);
  }
  const id = agendaViews.save(view);
  const first = agendaViews.save({ ...view, name: 'Prima vista', position: 1 });
  assert.deepEqual(agendaViews.list().map(item => item.id), [first, id]);
  assert.deepEqual(agendaViews.list()[1], { ...view, id, version: 1 });
  agendaViews.save({ ...view, id, version: 1, active: false });
  assert.throws(() => agendaViews.save({ ...view, id, version: 1 }), { status: 409 });
  assert.deepEqual(agendaViews.list().map(item => item.id), [first]);
  assert.equal(agendaViews.list({ includeInactive: true })[1].version, 2);

  const defaults = agendaPreferences.get();
  assert.deepEqual(defaults, { defaultDuration: 30, scrollStart: null, warnOutsideHours: false, showBroken: true,
    completedColor: null, weekStartsOn: 'monday', version: 1 });
  for (const change of [{ defaultDuration: 32 }, { scrollStart: 1440 }, { showBroken: 'false' }, { completedColor: 'red' }, { weekStartsOn: 'friday' }]) {
    assert.throws(() => agendaPreferences.save({ ...defaults, ...change }), TypeError);
  }
  const changed = { ...defaults, defaultDuration: 45, scrollStart: 420, warnOutsideHours: true,
    showBroken: false, completedColor: '#006633', weekStartsOn: 'sunday' };
  assert.deepEqual(agendaPreferences.save(changed), { ...changed, version: 2 });
  assert.throws(() => agendaPreferences.save(defaults), { status: 409 });
});

test('protegge Gestione e pubblica solo le viste attive e personali dell’utente in Agenda', async context => {
  const store = createAgendaStore(':memory:');
  const view = input(store);
  const actors = {
    admin: { sub: 'amministratore-test', roles: ['amministratore'] },
    reception: { sub: 'reception-test', roles: ['reception'] },
  };
  const server = createAgendaServer(store, { localAuth: { session: request => actors[request.headers.cookie?.slice(5)] ?? null } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function call(path, role, body) {
    const response = await fetch(origin + path, {
      method: body === undefined ? 'GET' : 'PUT',
      headers: { Cookie: 'test=' + role, Origin: origin, 'Content-Type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: await response.json() };
  }
  const views = '/api/tables/agenda-views';
  const preferences = '/api/tables/agenda-preferences';
  const configuration = '/api/agenda/configuration';
  for (const [path, body] of [[views, view], [preferences, store.studio.agendaPreferences.get()]]) {
    assert.equal((await call(path, 'reception')).status, 403);
    assert.equal((await call(path, 'reception', body)).status, 403);
  }
  assert.equal((await call(configuration, 'unknown')).status, 401);
  assert.equal((await call(views, 'admin', { ...view, operatoryIds: [] })).status, 400);
  const created = await call(views, 'admin', view);
  assert.equal(created.status, 200);
  const [record] = created.data.studioViews;
  const filters = { providerId: null, operatoryId: null, status: '' };
  store.savedViews.add(actors.admin.sub, { ...filters, name: 'Solo amministratore', view: 'grid' });
  store.savedViews.add(actors.reception.sub, { ...filters, name: 'Solo reception', view: 'list' });
  const config = await call(configuration, 'reception');
  assert.equal(config.status, 200);
  assert.deepEqual(config.data.studioViews, [record]);
  assert.deepEqual(config.data.personalViews.map(item => item.name), ['Solo reception']);
  assert.equal((await call(views, 'admin', { ...record, active: false })).status, 200);
  assert.equal((await call(views, 'admin', record)).status, 409);
  assert.deepEqual((await call(configuration, 'reception')).data.studioViews, []);
  const base = (await call(preferences, 'admin')).data.preferences;
  assert.equal((await call(preferences, 'admin', { ...base, weekStartsOn: 'no' })).status, 400);
  assert.equal((await call(preferences, 'admin', { ...base, weekStartsOn: 'sunday' })).status, 200);
  assert.equal((await call(preferences, 'admin', base)).status, 409);
  assert.equal((await call(configuration, 'reception')).data.preferences.weekStartsOn, 'sunday');
});
