import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';
import { schedule } from './payment-plans.mjs';

function open(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  t.after(() => store.close());
  const register = (firstName, lastName) => store.patientRegistry.register({ firstName, lastName, birthDate: '1980-01-01' });
  return { store, plans: store.account.paymentPlans, today: store.clock?.today?.() ?? new Date().toISOString().slice(0, 10), register };
}

function household(store, head, ...members) {
  let created = store.patientHouseholds.create(head.id);
  for (const member of members) created = store.patientHouseholds.change(head.id, { action: 'add', memberId: member.id, version: created.version });
  return created;
}

const pay = (store, patientId, amountCents, date) => store.account.add(patientId, { kind: 'payment', amountCents, date, label: 'Pagamento sintetico', method: 'cash' });

test('builds schedules with down payment, interest and frequency', () => {
  const plan = { totalCents: 120000, installments: 4, firstDue: '2026-01-15', startDate: '2026-01-01', downPaymentCents: 20000 };
  const weekly = schedule({ ...plan, frequency: 'weekly' }, 25000, '2026-01-15');
  assert.deepEqual(weekly.map(item => [item.number, item.dueDate, item.amountCents, item.status]), [
    [0, '2026-01-01', 20000, 'paid'], [1, '2026-01-15', 25000, 'partial'], [2, '2026-01-22', 25000, 'due'],
    [3, '2026-01-29', 25000, 'due'], [4, '2026-02-05', 25000, 'due']]);
  assert.equal(weekly[1].paidCents, 5000);
  assert.deepEqual(schedule({ ...plan, frequency: 'quarterly' }, 0, '2026-01-01').map(item => item.dueDate).slice(1),
    ['2026-01-15', '2026-04-15', '2026-07-15', '2026-10-15']);
  // Interesse annuo 12% mensile sul finanziato (100000): rata costante, capitale restituito per intero.
  const interest = schedule({ ...plan, aprBasisPoints: 1200 }, 0, '2026-01-01');
  const rows = interest.slice(1);
  assert.equal(rows[0].interestCents, 1000);
  assert.equal(rows.reduce((sum, item) => sum + item.amountCents - (item.interestCents ?? 0), 0), 100000);
  assert.ok(Math.abs(rows[0].amountCents - rows[1].amountCents) <= 1);
  assert.ok(rows.reduce((sum, item) => sum + item.interestCents, 0) > 2000);
});

test('records guarantor, down payment, interest and frequency on a patient plan', t => {
  const { store, plans, today, register } = open(t);
  const child = register('Carla', 'Rata');
  const parent = register('Paolo', 'Rata');
  const stranger = register('Sara', 'Altra');
  household(store, parent, child);
  assert.deepEqual(plans.options(child.id).guarantors.map(person => person.id).sort(), [child.id, parent.id].sort());
  assert.throws(() => plans.create(child.id, { totalCents: 60000, installments: 3, firstDue: today, guarantorId: stranger.id }), /garante/);
  assert.throws(() => plans.create(child.id, { totalCents: 60000, installments: 3, firstDue: today, downPaymentCents: 60000 }), /anticipo/i);
  assert.throws(() => plans.create(child.id, { totalCents: 60000, installments: 3, firstDue: today, frequency: 'daily' }), /frequenza/);
  assert.throws(() => plans.create(child.id, { totalCents: 60000, installments: 3, firstDue: today, aprBasisPoints: 6000 }), /interesse/);
  plans.create(child.id, { totalCents: 60000, installments: 3, firstDue: today, guarantorId: parent.id,
    downPaymentCents: 15000, aprBasisPoints: 600, frequency: 'biweekly', note: 'Protesi' });
  pay(store, child.id, 15000, today);
  const [plan] = plans.list(child.id);
  assert.deepEqual([plan.role, plan.guarantorName, plan.schedule.length, plan.schedule[0].status, plan.frequency],
    ['patient', 'Paolo Rata', 4, 'paid', 'biweekly']);
  assert.ok(plan.interestCents > 0);
  assert.equal(plan.dueCents, 60000 + plan.interestCents);
  assert.equal(plan.remainingCents, plan.dueCents - 15000);
  // Il garante vede il piano nel proprio conto.
  assert.deepEqual(plans.list(parent.id).map(item => [item.id, item.role]), [[plan.id, 'guarantor']]);
  assert.equal(plans.close(stranger.id, plan.id, 1), 'missing');
  assert.equal(plans.close(parent.id, plan.id, 1), 'closed');
});

test('a household plan counts the payments of every member and is shown to all of them', t => {
  const { store, plans, today, register } = open(t);
  const head = register('Giulia', 'Casa');
  const son = register('Marco', 'Casa');
  const alone = register('Elio', 'Solo');
  household(store, head, son);
  assert.throws(() => plans.create(alone.id, { scope: 'household', totalCents: 30000, installments: 3, firstDue: today }), /nucleo/);
  plans.create(head.id, { scope: 'household', totalCents: 30000, installments: 3, firstDue: today });
  assert.throws(() => plans.create(son.id, { scope: 'household', totalCents: 30000, installments: 3, firstDue: today }), /già un piano/);
  // Un piano del singolo membro resta possibile accanto a quello del nucleo.
  plans.create(son.id, { totalCents: 5000, installments: 2, firstDue: today });
  pay(store, head.id, 6000, today);
  pay(store, son.id, 7000, today);
  const shared = plans.list(son.id).find(item => item.scope === 'household');
  assert.deepEqual([shared.role, shared.paidCents, shared.schedule[0].status, shared.schedule[1].status], ['household', 13000, 'paid', 'partial']);
  assert.equal(plans.list(head.id).find(item => item.scope === 'household').role, 'patient');
});

test('a plan linked to treatment procedures earns installments as the procedures are performed', t => {
  const { store, plans, today, register } = open(t);
  const patient = register('Lia', 'Cura');
  const created = store.treatment.create(patient.id, { title: 'Piano sintetico', lines: [
    { code: 'DEMO-IGIENE', tooth: '', quantity: 1, priority: 'normal' },
    { code: 'DEMO-RESTAURO', tooth: '36', quantity: 1, priority: 'normal' }] });
  store.treatment.accept(patient.id, { planId: created.id, version: created.version });
  const [option] = plans.options(patient.id).treatmentPlans;
  assert.deepEqual([option.id, option.doneCents], [created.id, 0]);
  assert.throws(() => plans.create(patient.id, { scope: 'procedures', installments: 2, firstDue: today }), /piano di cura/);
  plans.create(patient.id, { scope: 'procedures', treatmentPlanId: created.id, installments: 2, firstDue: today, totalCents: 1 });
  let [plan] = plans.list(patient.id, '2099-01-01');
  assert.equal(plan.totalCents, option.totalCents);
  assert.deepEqual(plan.schedule.map(item => item.status), ['waiting', 'waiting']);
  // Eseguita la prima voce in Cartella: matura la rata il cui capitale cumulato è coperto.
  const [first] = store.treatment.list(patient.id)[0].lines;
  const procedure = store.clinical.addProcedure(patient.id, { code: first.code, tooth: '', date: today, note: '', status: 'planned',
    planId: created.id, planPosition: 0 });
  assert.equal(store.clinical.completeProcedure(patient.id, procedure.id, { date: today }), 'completed');
  [plan] = plans.list(patient.id, '2099-01-01');
  const firstValue = plan.lines.find(line => line.done).totalCents;
  assert.equal(plan.earnedCents, firstValue);
  const expected = plan.schedule.map((item, index) =>
    plan.schedule.slice(0, index + 1).reduce((sum, row) => sum + row.amountCents, 0) <= firstValue ? 'overdue' : 'waiting');
  assert.deepEqual(plan.schedule.map(item => item.status), expected);
  assert.deepEqual(expected, ['overdue', 'waiting']);
});
