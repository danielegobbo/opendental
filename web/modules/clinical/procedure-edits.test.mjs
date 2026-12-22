import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';
import { createAgendaServer } from '../agenda/server.mjs';
import { today as zonedToday } from '../agenda/public/studio-zone.mjs';

const actor = { sub: 'local:clinico', name: 'Clinico Prova' };
const shift = (day, days) => new Date(Date.parse(day + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);

function open(context) {
  const store = createAgendaStore();
  context.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Mara', lastName: 'Modifica' }).id;
  const today = zonedToday(store.studio.settings.get().timeZone);
  const row = id => store.clinical.get(patient).procedures.find(item => item.id === id);
  const change = (rows, body) => store.clinical.changeProcedures(patient, {
    items: rows.map(id => ({ id, version: row(id).version ?? 1 })), ...body }, actor);
  return { store, patient, today, row, change };
}

test('registers several teeth and several codes at once, all or nothing', context => {
  const { store, patient, today } = open(context);
  const entries = store.clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', teeth: ['16', '17', '26'], surfaces: 'MO', date: today,
    diagnosis: 'caries', prognosis: 'good', priority: 'high' });
  assert.deepEqual(entries.map(entry => [entry.tooth, entry.surfaces, entry.diagnosis, entry.priority]),
    ['16', '17', '26'].map(tooth => [tooth, 'MO', 'caries', 'high']));
  store.clinical.addProcedure(patient, { codes: ['DEMO-VISITA', 'DEMO-IGIENE'], tooth: '', date: today });
  assert.equal(store.clinical.get(patient).procedures.length, 5);
  for (const body of [
    { code: 'DEMO-RESTAURO', teeth: ['16', '99'] }, { code: 'DEMO-RESTAURO', teeth: ['16', '16'] }, { code: 'DEMO-RESTAURO', teeth: [] },
    { codes: ['DEMO-VISITA', 'ASSENTE'], tooth: '' }, { codes: [] }, { code: 'DEMO-RESTAURO', tooth: '16', diagnosis: 'inventata' },
    { code: 'DEMO-RESTAURO', tooth: '16', priority: 'urgente' },
  ]) assert.throws(() => store.clinical.addProcedure(patient, { date: today, ...body }), TypeError);
  assert.equal(store.clinical.get(patient).procedures.length, 5);
});

test('marks several teeth with one status', context => {
  const { store, patient } = open(context);
  store.clinical.setTooth(patient, { teeth: ['11', '12', '21'], status: 'missing' });
  assert.deepEqual(store.clinical.get(patient).teeth, ['11', '12', '21'].map(tooth => ({ tooth, status: 'missing' })));
  assert.throws(() => store.clinical.setTooth(patient, { teeth: ['13', 'x'], status: 'missing' }), TypeError);
  assert.equal(store.clinical.get(patient).teeth.length, 3);
});

test('edits one or more procedures with version check and history', context => {
  const { store, patient, today, row, change } = open(context);
  const first = store.clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '16', date: today }).id;
  const second = store.clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '26', date: today, status: 'existing' }).id;
  change([first], { action: 'edit', changes: { tooth: '17', surfaces: 'O', note: 'Corretto', date: shift(today, -1) } });
  assert.deepEqual([row(first).tooth, row(first).surfaces, row(first).note, row(first).date, row(first).version], ['17', 'O', 'Corretto', shift(today, -1), 2]);
  assert.deepEqual(row(first).revisions.map(item => [item.actor, item.changes.tooth]), [['Clinico Prova', ['16', '17']]]);
  assert.throws(() => store.clinical.changeProcedures(patient, { action: 'edit', items: [{ id: first, version: 1 }], changes: { note: 'x' } }), /è cambiata/);

  change([first, second], { action: 'edit', changes: { diagnosis: 'caries', priority: 'high' } });
  assert.deepEqual([first, second].map(id => [row(id).diagnosis, row(id).priority]), [['caries', 'high'], ['caries', 'high']]);
  // Superfici senza dente su una delle due: nessuna modifica.
  const visit = store.clinical.addProcedure(patient, { code: 'DEMO-VISITA', tooth: '', date: today }).id;
  assert.throws(() => change([first, visit], { action: 'edit', changes: { surfaces: 'MO' } }), TypeError);
  assert.equal(row(first).surfaces, 'O');
  // Nessuna differenza: nessuna nuova versione.
  change([first], { action: 'edit', changes: { note: 'Corretto' } });
  assert.equal(row(first).version, 3);
  for (const body of [{ action: 'edit', changes: {} }, { action: 'edit', changes: { code: 'X' } }, { action: 'status', status: 'done' }, { action: 'x' }]) {
    assert.throws(() => change([first], body), TypeError);
  }
  assert.throws(() => change([first], { action: 'edit', changes: { date: shift(today, 1) } }), TypeError);
  // Una diagnosi disattivata resta sulla prestazione che la usa già.
  const caries = store.studio.definitions.get('diagnosis', 'caries');
  store.studio.definitions.save('diagnosis', { id: caries.id, name: caries.name, position: caries.position, version: caries.version, active: false });
  change([first], { action: 'edit', changes: { diagnosis: 'caries', note: 'Ancora' } });
  assert.equal(row(first).note, 'Ancora');
  assert.throws(() => change([visit], { action: 'edit', changes: { diagnosis: 'caries' } }), TypeError);
});

test('a charged procedure keeps tooth and date but accepts note and diagnosis', context => {
  const { store, patient, today, row, change } = open(context);
  const id = store.clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '16', date: today }).id;
  store.workflow.charge(patient, id);
  assert.throws(() => change([id], { action: 'edit', changes: { tooth: '17' } }), error => error.status === 409);
  assert.throws(() => change([id], { action: 'status', status: 'existing' }), error => error.status === 409);
  change([id], { action: 'edit', changes: { note: 'Controllo', diagnosis: 'fracture', tooth: '16' } });
  assert.deepEqual([row(id).note, row(id).diagnosis, row(id).charged], ['Controllo', 'fracture', true]);
});

test('sets existing or done elsewhere, removes the pending charge and frees the plan line', context => {
  const { store, patient, today, row, change } = open(context);
  const done = store.clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '16', date: today }).id;
  assert.equal(store.workflow.pendingCharges(patient).length, 1);
  change([done], { action: 'status', status: 'existing-other' });
  assert.deepEqual([row(done).status, row(done).pendingCharge, row(done).statusHistory.length], ['existing-other', undefined, 1]);
  assert.equal(store.workflow.pendingCharges(patient).length, 0);

  const plan = store.treatment.create(patient, { title: 'Cure', lines: [
    { code: 'DEMO-RESTAURO', tooth: '26', priority: 'high', quantity: 1, diagnosis: 'caries', prognosis: 'fair' }] });
  const planned = store.clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '26', date: today, status: 'planned' }).id;
  // La prestazione collegata riprende i dettagli della voce; dente e superfici si cambiano nel piano.
  assert.deepEqual([row(planned).planId, row(planned).diagnosis, row(planned).prognosis, row(planned).priority], [plan.id, 'caries', 'fair', 'high']);
  assert.throws(() => change([planned], { action: 'edit', changes: { tooth: '27' } }), /piano di cura/);
  change([planned], { action: 'status', status: 'existing' });
  assert.deepEqual([row(planned).status, row(planned).planId], ['existing', undefined]);
  assert.equal(store.clinical.get(patient).planLines.length, 1);

  // Corretto il dente, una prestazione libera da eseguire si collega alla voce equivalente.
  const free = store.clinical.addProcedure(patient, { code: 'DEMO-RESTAURO', tooth: '25', date: today, status: 'planned' }).id;
  change([free], { action: 'edit', changes: { tooth: '26' } });
  assert.equal(row(free).planId, plan.id);
  assert.equal(row(free).voidable, true);
  assert.equal(store.clinical.voidProcedure(patient, free, { reason: 'Prova' }, actor), 'voided');
  assert.throws(() => store.clinical.changeProcedures(patient, { action: 'status', status: 'existing', items: [{ id: free, version: 2 }] }), /annullata/);
});

test('a corrected date recalculates the recall that depends on it', context => {
  const { store, patient, today, change } = open(context);
  store.recalls.rules.save({ code: 'DEMO-IGIENE', title: 'Igiene periodica', intervalMonths: 6 });
  const recall = () => store.recalls.get(patient).recalls;
  const id = store.clinical.addProcedure(patient, { code: 'DEMO-IGIENE', tooth: '', date: shift(today, -40) }).id;
  const [before] = recall();
  change([id], { action: 'edit', changes: { date: shift(today, -5) } });
  const [later] = recall();
  assert.ok(later.dueDate > before.dueDate);
  change([id], { action: 'edit', changes: { date: shift(today, -40) } });
  assert.deepEqual(recall().map(item => [item.id, item.dueDate]), [[before.id, before.dueDate]]);
});

test('HTTP: batch change needs clinical writing and reports conflicts', async context => {
  const store = createAgendaStore();
  const server = createAgendaServer(store);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  context.after(async () => { await new Promise(resolve => server.close(resolve)); store.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const send = async (method, path, body) => {
    const response = await fetch(origin + path, { method, headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  const patient = store.patients.create({ firstName: 'Rete', lastName: 'Prova' }).id;
  const today = zonedToday(store.studio.settings.get().timeZone);
  const path = `/api/patients/${patient}/clinical/procedures`;
  const added = await send('POST', path, { code: 'DEMO-RESTAURO', teeth: ['16', '17'], date: today });
  assert.equal(added.status, 201);
  const items = added.body.procedures.map(item => ({ id: item.id, version: item.version ?? 1 }));
  assert.equal(items.length, 2);
  const changed = await send('PATCH', path, { action: 'status', status: 'existing', items });
  assert.deepEqual([changed.status, changed.body.procedures.map(item => item.status)], [200, ['existing', 'existing']]);
  assert.equal((await send('PATCH', path, { action: 'edit', changes: { note: 'x' }, items })).status, 409);
  assert.equal((await send('PATCH', path, { action: 'edit', changes: {}, items })).status, 400);
});
