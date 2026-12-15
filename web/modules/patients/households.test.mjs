import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';
import { today as zonedToday } from '../agenda/public/studio-zone.mjs';

const studioClockToday = store => zonedToday(store.studio.settings.get().timeZone);

const actor = { sub: 'local:prova', name: 'Operatore Prova' };
const addDays = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);

function setup(context) {
  const store = createAgendaStore();
  context.after(() => store.close());
  const today = studioClockToday(store);
  const person = (firstName, lastName = 'Nucleo') => store.patients.create({ firstName, lastName }).id;
  const households = store.patientHouseholds;
  const change = (patientId, body) => households.change(patientId, { version: households.get(patientId).version, ...body }, actor);
  return { store, today, person, households, change };
}

test('keeps an explicit guarantor with effective dates and history, separate from the contact', context => {
  const { store, today, person, households, change } = setup(context);
  const anna = person('Anna');
  const bruno = person('Bruno');
  const carla = person('Carla');
  households.create(anna, actor);
  change(anna, { action: 'add', memberId: bruno });
  change(anna, { action: 'add', memberId: carla });
  // Senza assegnazioni il garante è il referente.
  assert.deepEqual(households.get(anna).guarantor, { id: anna, firstName: 'Anna', lastName: 'Nucleo', explicit: false, validFrom: null });

  change(anna, { action: 'guarantor', memberId: bruno, validFrom: addDays(today, -10), note: 'Paga il padre' });
  const future = addDays(today, 20);
  const household = change(bruno, { action: 'guarantor', memberId: carla, validFrom: future });
  assert.equal(household.contactId, anna);
  assert.deepEqual([household.guarantor.id, household.guarantor.explicit], [bruno, true]);
  assert.deepEqual([household.scheduledGuarantor.id, household.scheduledGuarantor.validFrom], [carla, future]);
  assert.deepEqual(household.guarantors.map(row => [row.patientId, row.status]), [[carla, 'scheduled'], [bruno, 'current']]);
  assert.equal(households.guarantorAt(carla, addDays(today, 25)).id, carla);
  assert.equal(households.guarantorAt(carla, today).id, bruno);
  // Una decorrenza precedente sostituisce quella programmata, che resta nello storico.
  const replaced = change(anna, { action: 'guarantor', memberId: anna, validFrom: addDays(today, 5) });
  assert.deepEqual(replaced.guarantors.map(row => [row.patientId, row.status]), [[carla, 'superseded'], [anna, 'scheduled'], [bruno, 'current']]);
  assert.deepEqual(replaced.history.slice(0, 2).map(row => [row.action, row.detail]), [['guarantor', addDays(today, 5)], ['guarantor', future]]);
  assert.throws(() => change(anna, { action: 'guarantor', memberId: bruno, validFrom: addDays(today, 400) }), /al massimo tra un anno/);
  assert.throws(() => change(anna, { action: 'guarantor', memberId: bruno, validFrom: '2026-02-30' }), /decorrenza valida/);

  // Il garante non esce dal nucleo né si archivia finché non è sostituito.
  assert.throws(() => change(anna, { action: 'remove', memberId: bruno }), error => error.status === 409 && /altro garante/.test(error.message));
  const registration = store.patientRegistry.get(bruno);
  assert.throws(() => store.patientRegistry.changeStatus(bruno, registration.version, true, actor), /garante del nucleo/);
});

test('moves a patient to another household or a new one and addresses statements to the guarantor', context => {
  const { store, today, person, households, change } = setup(context);
  const anna = person('Anna');
  const bruno = person('Bruno');
  const dario = person('Dario', 'Altro');
  households.create(anna, actor);
  change(anna, { action: 'add', memberId: bruno });
  households.create(dario, actor);
  change(anna, { action: 'guarantor', memberId: bruno, validFrom: today });
  assert.throws(() => change(anna, { action: 'move', memberId: bruno, targetId: dario }), /altro garante/);
  assert.throws(() => change(anna, { action: 'move', memberId: anna, targetId: dario }), /altro referente/);
  assert.throws(() => change(anna, { action: 'move', memberId: bruno, targetId: anna }), /già a questo nucleo/);

  store.account.add(anna, { kind: 'debit', amountCents: 8000, date: today, label: 'Visita sintetica' });
  const account = store.householdAccount(anna);
  assert.deepEqual([account.guarantor.id, account.members.find(member => member.isGuarantor).id], [bruno, bruno]);
  assert.deepEqual([store.statementRecipient(anna, today).id, store.statementRecipient(anna, today).role], [bruno, 'guarantor']);
  assert.equal(store.statementRecipient(dario, today).role, 'self');
  const batch = store.account.statementBatches.create({ from: today, to: today, patientIds: [anna] }, actor);
  assert.equal(batch.statements[0].recipient.id, bruno);

  // Sostituito il garante, Bruno passa al nucleo di Dario; poi Anna in un nucleo nuovo non serve (è sola).
  change(anna, { action: 'guarantor', memberId: anna, validFrom: today });
  const left = change(anna, { action: 'move', memberId: bruno, targetId: dario });
  assert.deepEqual(left.members.map(member => member.id), [anna]);
  assert.deepEqual(households.get(dario).members.map(member => member.id).sort(), [bruno, dario].sort());
  assert.deepEqual(households.get(dario).history.slice(0, 1).map(row => [row.action, row.patientId]), [['moved-in', bruno]]);
  assert.throws(() => change(anna, { action: 'move', memberId: anna }), /unico membro/);
  const alone = change(dario, { action: 'move', memberId: bruno });
  assert.deepEqual([alone.members.length, households.get(bruno).contactId], [1, bruno]);
  assert.notEqual(households.get(bruno).id, households.get(dario).id);
});

test('addresses historical statements to the guarantor of the household at the closing date', context => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-06-01T10:00:00Z') });
  const { store, person, households, change } = setup(context);
  const anna = person('Anna');
  const bruno = person('Bruno');
  const dario = person('Dario', 'Altro');
  households.create(anna, actor);
  change(anna, { action: 'add', memberId: bruno });
  change(anna, { action: 'guarantor', memberId: anna });
  households.create(dario, actor);
  change(dario, { action: 'guarantor', memberId: dario });
  store.account.add(bruno, { kind: 'debit', amountCents: 8000, date: '2026-06-01', label: 'Visita sintetica' });

  context.mock.timers.setTime(Date.parse('2026-06-06T10:00:00Z'));
  change(anna, { action: 'move', memberId: bruno, targetId: dario });

  assert.equal(store.statementRecipient(bruno, '2026-05-31').id, bruno);
  assert.equal(store.statementRecipient(bruno, '2026-06-05').id, anna);
  assert.equal(store.statementRecipient(bruno, '2026-06-06').id, dario);
  const batch = store.account.statementBatches.create({
    from: '2026-06-01', to: '2026-06-05', patientIds: [bruno],
  }, actor);
  assert.equal(batch.statements[0].recipient.id, anna);
});
