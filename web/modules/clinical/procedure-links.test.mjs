import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { today as zonedToday } from '../agenda/public/studio-zone.mjs';
import { apiRule } from '../auth/permissions.mjs';

const actor = { sub: 'prova', name: 'Prova' };

function open(context) {
  const store = createAgendaStore();
  context.after(() => store.close());
  const id = store.patients.create({ firstName: 'Gina', lastName: 'Gruppo' }).id;
  const add = change => store.clinical.addProcedure(id, { code: 'DEMO-RESTAURO', date: '2026-05-04', note: '', ...change }).id;
  const entry = procedureId => store.clinical.get(id).procedures.find(item => item.id === procedureId);
  const link = (action, change) => store.clinical.changeLinks(id, { action, ...change }, actor);
  return { store, id, add, entry, link };
}
const conflict = error => error.status === 409;

test('a group note joins done procedures of the same day and provider, and can collect their notes', context => {
  const { store, id, add, entry } = open(context);
  const [a, b] = [add({ tooth: '16', note: 'Carie mesiale' }), add({ tooth: '17', note: 'Carie distale' })];
  const items = () => [a, b].map(item => ({ id: item, version: entry(item).version ?? 1 }));
  store.clinical.addNote(id, { text: 'Seduta unica', procedures: items() }, actor);
  const [note] = store.clinical.get(id).notes;
  assert.deepEqual([note.serviceDate, note.author, note.procedures.map(item => item.tooth)], ['2026-05-04', 'Prova', ['16', '17']]);
  assert.equal(entry(a).note, 'Carie mesiale');

  store.clinical.addNote(id, { text: 'Carie mesiale\nCarie distale', procedures: items(), collectNotes: true }, actor);
  assert.deepEqual([entry(a).note, entry(b).note, entry(a).revisions[0].changes.note], ['', '', ['Carie mesiale', '']]);
  // Una versione superata annulla tutto, anche la nota.
  const count = store.clinical.get(id).notes.length;
  assert.throws(() => store.clinical.addNote(id, { text: 'X', procedures: [{ id: a, version: 1 }], collectNotes: true }, actor), conflict);
  for (const other of [add({ date: '2026-05-05' }), add({ status: 'planned' }), add({ providerId: store.availability.addProvider('Dott. Prova').id })]) {
    assert.throws(() => store.clinical.addNote(id, { text: 'X', procedures: [{ id: a, version: 2 }, { id: other, version: 1 }] }, actor), TypeError);
  }
  for (const procedures of [[], 'x', [null], [{ id: a }, { id: a }]]) {
    assert.throws(() => store.clinical.addNote(id, { text: 'X', procedures }, actor), TypeError);
  }
  assert.throws(() => store.clinical.addNote(id, { text: 'X', collectNotes: true }, actor), TypeError);
  assert.equal(store.clinical.get(id).notes.length, count);
});

test('a multiple-visit group is in process until every planned procedure is done', context => {
  const { store, id, add, entry, link } = open(context);
  const [prep, seat, extra] = [add({ tooth: '16' }), add({ tooth: '16', status: 'planned', surfaces: 'O' }), add({ status: 'planned' })];
  link('group-visits', { ids: [prep, seat, extra] });
  assert.deepEqual([entry(prep).visitGroup.inProcess, entry(prep).visitGroup.others.map(item => item.id).sort()], [true, [seat, extra].sort()]);
  assert.throws(() => link('group-visits', { ids: [prep, add()] }), conflict);
  assert.throws(() => link('group-visits', { ids: [prep] }), TypeError);
  link('ungroup-visits', { ids: [extra] });
  assert.equal(entry(extra).visitGroup, undefined);
  assert.equal(store.clinical.completeProcedure(id, seat, { date: '2026-05-20' }, actor), 'completed');
  assert.equal(entry(prep).visitGroup.inProcess, false);
  // Annullata una delle due, il gruppo non c'è più e l'altra può entrare in un gruppo nuovo.
  assert.equal(store.clinical.voidProcedure(id, seat, { reason: 'Errore' }, actor), 'voided');
  assert.equal(entry(prep).visitGroup, undefined);
  link('group-visits', { ids: [prep, extra] });
  link('ungroup-visits', { ids: [prep, extra] });
  assert.equal(entry(extra).visitGroup, undefined);
  assert.throws(() => link('ungroup-visits', { ids: [extra] }), conflict);
});

test('up to two lab fees attach to one procedure and can be detached', context => {
  const { id, store, add, entry, link } = open(context);
  const [crown, first, second, third] = [add({ tooth: '16' }), add(), add(), add()];
  link('attach-lab', { parentId: crown, ids: [first, second] });
  assert.deepEqual([entry(crown).labFees.map(item => item.id), entry(first).labFeeOf.tooth], [[first, second], '16']);
  assert.throws(() => link('attach-lab', { parentId: crown, ids: [third] }), conflict);
  assert.throws(() => link('attach-lab', { parentId: first, ids: [third] }), conflict);
  assert.throws(() => link('attach-lab', { parentId: third, ids: [crown] }), conflict);
  assert.throws(() => link('attach-lab', { parentId: crown, ids: [crown] }), TypeError);
  link('detach-lab', { ids: [second] });
  assert.throws(() => link('detach-lab', { ids: [second] }), conflict);
  store.clinical.voidProcedure(id, first, { reason: 'Errore' }, actor);
  assert.equal(entry(crown).labFees, undefined);
  for (const body of [{ action: 'constructor' }, { action: 'attach-lab', ids: [third] }, {}]) {
    assert.throws(() => store.clinical.changeLinks(id, body, actor), TypeError);
  }
  const other = store.patients.create({ firstName: 'Altro', lastName: 'Paziente' }).id;
  assert.throws(() => store.clinical.changeLinks(other, { action: 'group-visits', ids: [crown, third] }, actor), error => error.status === 404);
});

test('a claim waits for the multiple visits, then takes the last date; claimed procedures keep their lab links', context => {
  const { store, id, add, link } = open(context);
  const [prep, seat, fee] = [add({ tooth: '16' }), add({ tooth: '16', status: 'planned' }), add()];
  link('group-visits', { ids: [prep, seat] });
  link('attach-lab', { parentId: prep, ids: [fee] });
  store.workflow.charge(id, prep);
  store.workflow.charge(id, fee);
  const coverage = store.insurance.add(id, { insurer: 'Compagnia Demo', coverageBps: 5000, validFrom: '2020-01-01' });
  const debits = store.account.get(id).entries.filter(item => item.kind === 'debit');
  assert.equal(debits.length, 2);
  const claimId = store.insurance.createClaim(id, { coverageId: coverage.id, entryIds: debits.map(item => item.id) });
  const claim = () => store.insurance.listClaims(id).find(item => item.id === claimId);
  assert.equal(claim().waiting.length, 1);
  const send = () => store.insurance.changeClaimStatus(id, claimId, { action: 'send', version: claim().version });
  assert.throws(send, conflict);
  assert.throws(() => link('detach-lab', { ids: [fee] }), conflict);
  assert.throws(() => link('attach-lab', { parentId: prep, ids: [add()] }), conflict);
  store.clinical.completeProcedure(id, seat, { date: '2026-05-20' }, actor);
  assert.equal(claim().waiting, undefined);
  send();
  assert.deepEqual([claim().status, claim().serviceDate, claim().lines.map(line => line.date).sort()], ['sent', '2026-05-20', ['2026-05-04', '2026-05-20']]);
});

test('HTTP: links, group notes and permissions', async context => {
  const { store, id, add } = open(context);
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const send = async (path, body, method = 'POST') => {
    const response = await fetch(`${origin}/api/patients/${id}/clinical/${path}`, { method, headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const today = zonedToday(store.studio.settings.get().timeZone);
  const ids = [add({ date: today }), add({ date: today })];
  const grouped = await send('procedure-links', { action: 'group-visits', ids });
  assert.deepEqual([grouped.status, grouped.body.procedures.every(item => item.visitGroup)], [200, true]);
  assert.equal((await send('procedure-links', { action: 'group-visits', ids })).status, 409);
  assert.equal((await send('procedure-links', { action: 'altro' })).status, 400);
  assert.equal((await send('procedure-links', {}, 'PUT')).status, 405);
  const noted = await send('notes', { text: 'Di gruppo', procedures: ids.map(item => ({ id: item, version: 1 })) });
  assert.deepEqual([noted.status, noted.body.notes[0].procedures.length], [201, 2]);
  assert.equal(apiRule(`/api/patients/${id}/clinical/procedure-links`, 'POST').permission, 'clinical:write');
});
