import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createLocalAuth, hashLocalPassword } from '../auth/local.mjs';
import { agendaPrintModel, labelLines } from './public/agenda-print.mjs';
import { zonedMinute } from './public/studio-zone.mjs';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Fase 6 del piano dell'Agenda: stampa del giorno, foglio di percorso ed etichette (A18, C04). Dati sintetici.
const date = '2027-03-01';
const at = (hour, minute = 0) => zonedMinute(date, hour * 60 + minute);
const chairs = [{ id: 'chair-a', name: 'Poltrona 1' }, { id: 'chair-b', name: 'Poltrona 2' }, { id: 'chair-c', name: 'Poltrona 3' }];

test('the agenda print model keeps the grid lanes, clips to the chosen hours and skips cancelled visits', () => {
  const visit = (id, operatoryId, start, slots, extra = {}) => ({
    id, operatoryId, startMinute: start, pattern: 'X'.repeat(slots), status: 'scheduled', patientName: 'Paziente ' + id,
    providerId: 'doc', typeId: 'type', note: 'Nota ' + id, patientPhone: '+39 000 000' + id.length, ...extra,
  });
  const appointments = [
    visit('a', 'chair-a', at(9), 6),
    visit('b', 'chair-a', at(9, 15), 6),
    visit('early', 'chair-a', at(7, 30), 12),
    visit('broken', 'chair-a', at(11), 6, { status: 'broken', brokenKind: 'missed' }),
    visit('late', 'chair-a', at(18), 6),
    visit('other', 'chair-b', at(10), 6),
  ];
  const model = agendaPrintModel({
    appointments, operatories: chairs, providers: [{ id: 'doc', name: 'Dott. Stampa' }],
    appointmentTypes: [{ id: 'type', name: 'Controllo', color: '#336699' }],
    windows: [{ kind: 'block', operatoryId: 'chair-a', startMinute: at(12), endMinute: at(13), reason: 'Pausa', blocking: 1 }],
    date, operatoryIds: ['chair-a', 'chair-c'], from: 8 * 60, to: 13 * 60, note: true,
  });
  assert.deepEqual(model.columns.map(column => column.id), ['chair-a', 'chair-c']);
  const [first, empty] = model.columns;
  assert.deepEqual(empty.items, []);
  assert.deepEqual(first.items.map(item => item.id), ['early', 'a', 'b']);
  const early = first.items[0];
  assert.deepEqual([early.top, early.height, early.time], [0, 30, '07:30–08:30'], 'the visit that starts before the range is clipped');
  const [a, b] = first.items.slice(1);
  assert.deepEqual([a.top, a.lane, b.lane, a.lanes, b.lanes], [60, 0, 1, 2, 2], 'overlapping visits get two lanes like the grid');
  assert.deepEqual([a.patient, a.type, a.provider, a.color, a.note, a.phone], ['Paziente a', 'Controllo', 'Dott. Stampa', '#336699', 'Nota a', undefined]);
  assert.deepEqual(first.blocks, [{ top: 240, height: 60, label: 'Pausa' }]);
  assert.deepEqual(model.hours.map(hour => hour.label), ['08:00', '09:00', '10:00', '11:00', '12:00']);

  const withPhone = agendaPrintModel({ appointments, operatories: chairs, date, operatoryIds: ['chair-b'], from: 0, to: 1440, phone: true });
  assert.deepEqual(withPhone.columns[0].items.map(item => [item.phone, item.note]), [['+39 000 0005', undefined]]);
  assert.throws(() => agendaPrintModel({ appointments, operatories: chairs, date, operatoryIds: [], from: 0, to: 60 }), /almeno una poltrona/);
  assert.throws(() => agendaPrintModel({ appointments, operatories: chairs, date, operatoryIds: ['chair-a'], from: 600, to: 600 }), /fascia oraria/);
});

test('an address label needs the address and keeps postal code and city on one line', () => {
  assert.equal(labelLines({ firstName: 'Ada', lastName: 'Senza', address: '' }), null);
  assert.equal(labelLines(undefined), null);
  assert.deepEqual(labelLines({ firstName: 'Ada', lastName: 'Rossi', address: 'Via Finta 1', postalCode: '00000', city: 'Demo', country: '' }),
    ['Ada Rossi', 'Via Finta 1', '00000 Demo']);
});

async function listen(context, server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

function seed(context) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  context.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Percorso', phone: '+39 000 111 2222' }).id;
  const registry = store.patientRegistry.get(patient);
  store.patientRegistry.update(patient, registry.version, { address: 'Via Fittizia 1', postalCode: '00000', city: 'Demo' }, 'test');
  store.patientAlerts.add(patient, { text: 'Cardiopatico: chiedere il medico' }, 'test');
  store.clinical.updateProfile(patient, { medicalHistory: '', allergies: 'Lattice', version: 0 }, 'test');
  store.recalls.addRecall(patient, { dueDate: '2027-09-01', title: 'Igiene semestrale' });
  store.account.add(patient, { kind: 'debit', amountCents: 4500, date: '2026-12-01', label: 'Visita' });
  const plan = store.treatment.create(patient, { title: 'Restauri', lines: [{ code: 'DEMO-RESTAURO', tooth: '16', priority: 'normal', quantity: 1 }] });
  store.treatment.accept(patient, { planId: plan.id, version: 1 });
  const start = Math.floor(Date.parse(date + 'T09:00:00Z') / 60_000);
  const visit = store.save({ patientId: patient, patientName: 'Ada Percorso', status: 'scheduled', pattern: 'XXXXXX',
    operatoryId: 'chair-a', startMinute: start, note: 'Portare le lastre' }).appointment;
  store.workflow.assign(visit.id, visit.version, plan.id);
  const walkIn = store.save({ patientId: null, patientName: 'Senza scheda', status: 'scheduled', pattern: 'XX',
    operatoryId: 'chair-b', startMinute: start }).appointment;
  return { store, patient, visit, walkIn };
}

test('the route sheet gathers patient, alerts, planned procedures, balance and recall', async context => {
  const { store, visit, walkIn } = seed(context);
  const origin = await listen(context, createAgendaServer(store));
  const response = await fetch(origin + '/api/agenda/' + visit.id + '/route-sheet');
  assert.equal(response.status, 200);
  const sheet = await response.json();
  assert.equal(sheet.appointment.endMinute - sheet.appointment.startMinute, 30);
  assert.deepEqual([sheet.appointment.operatory, sheet.appointment.note], ['Poltrona 1', 'Portare le lastre']);
  assert.deepEqual([sheet.patient.lastName, sheet.patient.phone, sheet.patient.address, sheet.patient.city],
    ['Percorso', '+39 000 111 2222', 'Via Fittizia 1', 'Demo']);
  assert.deepEqual(sheet.alerts.map(alert => alert.text), ['Cardiopatico: chiedere il medico']);
  assert.equal(sheet.allergies, 'Lattice');
  assert.deepEqual([sheet.plan, sheet.procedures.map(line => [line.code, line.tooth])], ['Restauri', [['DEMO-RESTAURO', '16']]]);
  assert.equal(sheet.balanceCents, 4500);
  assert.equal(sheet.nextRecall, '2027-09-01');
  assert.deepEqual([sheet.household.lastName, sheet.household.role], ['Percorso', 'self']);

  // Le visite senza scheda paziente non hanno foglio di percorso; il percorso accetta solo GET.
  assert.equal((await fetch(origin + '/api/agenda/' + walkIn.id + '/route-sheet')).status, 409);
  assert.equal((await fetch(origin + '/api/agenda/' + visit.id + '/route-sheet', { method: 'POST' })).status, 405);
  // L'elenco del giorno aggiunge il telefono per la stampa solo se richiesto.
  const day = await (await fetch(origin + '/api/agenda?date=' + date + '&include=phones')).json();
  assert.equal(day.appointments.find(item => item.id === visit.id).patientPhone, '+39 000 111 2222');
  const plain = await (await fetch(origin + '/api/agenda?date=' + date)).json();
  assert.equal('patientPhone' in plain.appointments.find(item => item.id === visit.id), false);
});

test('the route sheet leaves out the sections the role cannot read', async context => {
  const { store, visit } = seed(context);
  const password = 'Synthetic print password';
  const account = { username: 'reception-demo', name: 'Reception demo', roles: ['reception'], passwordHash: await hashLocalPassword(password) };
  const origin = await listen(context, createAgendaServer(store, { localAuth: createLocalAuth([account], { sessionBackend: store.sessions }) }));
  const login = await fetch(origin + '/auth/login', { method: 'POST', redirect: 'manual',
    headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ username: account.username, password }) });
  assert.equal(login.status, 204);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const sheet = await (await fetch(origin + '/api/agenda/' + visit.id + '/route-sheet', { headers: { Cookie: cookie } })).json();
  // La reception vede anagrafica, avvisi, nucleo e richiamo; non vede allergie, prestazioni e saldo.
  assert.equal(sheet.patient.phone, '+39 000 111 2222');
  assert.equal(sheet.alerts.length, 1);
  assert.equal(sheet.nextRecall, '2027-09-01');
  for (const field of ['allergies', 'procedures', 'balanceCents']) assert.equal(field in sheet, false, field);
});
