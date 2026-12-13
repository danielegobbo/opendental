import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Difetti segnalati nella revisione degli incrementi 1 e 2.
test('a merge keeps the fee schedule of the merged record when the main record has none', () => {
  const store = createAgendaStore();
  try {
    const schedule = { id: store.account.feeSchedules.save({ name: 'Convenzione sintetica' }) };
    const register = (firstName, extra = {}) => store.patientRegistry.register({ firstName, lastName: 'Unione', birthDate: '1980-01-01', phone: '', ...extra });
    const main = register('Ada');
    const duplicate = register('Ada', { feeScheduleId: schedule.id, duplicateIds: [main.id] });
    store.patientMerge.merge(duplicate.id, store.patientRegistry.get(duplicate.id).version, main.id, store.patientRegistry.get(main.id).version, { name: 'Test' });
    assert.equal(store.patientRegistry.get(main.id).feeScheduleId, schedule.id);
  } finally {
    store.close();
  }
});

test('restoring a revision with a renamed category keeps the current category', () => {
  const store = createAgendaStore();
  try {
    const { account, studio: { definitions } } = store;
    const code = 'DEMO-VISITA';
    const entry = () => account.listProcedures({ includeCategory: true, includeInactive: true, includeVersion: true }).find(item => item.code === code);
    account.updateProcedure(code, { label: 'Visita', priceCents: 4000, category: 'Diagnostica', version: entry().version });
    const [revision] = account.procedureHistory(code).revisions;
    definitions.save('procedure-category', { ...definitions.get('procedure-category', 'diagnostic'), name: 'Prime visite' });
    account.updateProcedure(code, { label: 'Visita breve', priceCents: 4500, version: entry().version });
    account.restoreProcedureRevision(code, { version: entry().version, sourceVersion: revision.version });
    assert.deepEqual([entry().label, entry().category], ['Visita', 'Prime visite']);
  } finally {
    store.close();
  }
});

test('the audit event of a new definition refers to the created entry', async context => {
  const store = createAgendaStore();
  const localAuth = { session: () => ({ sub: 'local:prova', name: 'Admin', roles: ['amministratore'] }) };
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = 'http://127.0.0.1:' + server.address().port;
  const response = await fetch(base + '/api/tables/definitions/document-folder', {
    method: 'PUT', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Ortodonzia', position: 90 }),
  });
  assert.equal(response.status, 200);
  const created = store.studio.definitions.list('document-folder').find(item => item.name === 'Ortodonzia');
  assert.equal(store.audit.latest().find(item => item.operation === 'tables:write').targetId, created.id);
});
