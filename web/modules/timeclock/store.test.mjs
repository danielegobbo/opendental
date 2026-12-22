import assert from 'node:assert/strict';
import test from 'node:test';
import { zonedMinute } from '../agenda/public/studio-zone.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { cardsCsv } from './routes.mjs';

const zone = 'Europe/Rome';
const ada = { id: 'local:ada', name: 'Ada' };
const at = (date, clock) => { const [h, m] = clock.split(':').map(Number); return zonedMinute(date, h * 60 + m, zone); };
const ms = (date, clock) => at(date, clock) * 60_000;
const later = ms('2026-04-30', '12:00');
const week = { from: '2026-03-02', to: '2026-03-08' };

function open(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: zone });
  t.after(() => store.close());
  const { timeclock } = store;
  const work = (date, from, to, kind = 'work') => timeclock.saveEvent(null, { kind, startMinute: at(date, from), endMinute: at(date, to), why: 'Prova' }, ada, 'Capo', later).event;
  return { store, timeclock, work };
}

test('punches in, pauses, goes to lunch and home with the server time', t => {
  const { timeclock } = open(t);
  assert.deepEqual(timeclock.status(ada.id), { state: 'home', since: null });
  assert.throws(() => timeclock.punch(ada, 'home', ms('2026-03-02', '08:00')), { status: 409 });
  assert.equal(timeclock.punch(ada, 'in', ms('2026-03-02', '08:00') + 59_000).state, 'in');
  assert.throws(() => timeclock.punch(ada, 'in', ms('2026-03-02', '08:01')), { status: 409 });
  assert.equal(timeclock.punch(ada, 'break', ms('2026-03-02', '10:00')).state, 'break');
  assert.throws(() => timeclock.punch(ada, 'home', ms('2026-03-02', '10:05')), /rientra/);
  timeclock.punch(ada, 'in', ms('2026-03-02', '10:15'));
  assert.equal(timeclock.punch(ada, 'lunch', ms('2026-03-02', '13:00')).state, 'lunch');
  timeclock.punch(ada, 'in', ms('2026-03-02', '14:00'));
  timeclock.punch(ada, 'home', ms('2026-03-02', '18:00'));
  assert.throws(() => timeclock.punch(ada, 'party'), { status: 400 });
  const { days: [day], totals } = timeclock.card(ada.id, week);
  assert.deepEqual([day.worked, day.breakMinutes, day.events.map(event => event.reason), totals.regular], [540, 15, ['lunch', 'home'], 540], 'breaks are paid');
});

test('daily and weekly overtime follow the studio rule, the personal one or the exemption', t => {
  const { timeclock, work } = open(t);
  for (const day of ['02', '03', '04', '05', '06']) work('2026-03-' + day, '08:00', '17:00');
  timeclock.saveSettings({ version: 1, firstWeekday: 1, dailyMinutes: 480, weeklyMinutes: 2280, paidBreakMinutes: null });
  let { totals, days } = timeclock.card(ada.id, week);
  // 45 ore: 5 oltre le 8 al giorno, altre 2 oltre le 38 settimanali.
  assert.deepEqual([totals.regular, totals.overtime, days[4].overtime], [2280, 420, 180]);
  // Un periodo che inizia a metà settimana conta anche i giorni precedenti.
  assert.equal(timeclock.card(ada.id, { from: '2026-03-06', to: '2026-03-06' }).totals.overtime, 180);
  const rule = timeclock.saveRule(ada.id, { version: 0, payrollId: 'P-7', custom: true, dailyMinutes: null, weeklyMinutes: 2400, exempt: false });
  assert.deepEqual([rule.version, timeclock.card(ada.id, week).totals.overtime], [1, 300]);
  assert.throws(() => timeclock.saveRule(ada.id, { version: 0, custom: false, exempt: false }), { status: 409 });
  timeclock.saveRule(ada.id, { version: 1, payrollId: '', custom: false, exempt: true });
  ({ totals } = timeclock.card(ada.id, week));
  assert.deepEqual([totals.regular, totals.overtime], [2700, 0]);
});

test('unpaid break minutes and adjustments change the totals, leave stays apart', t => {
  const { timeclock, work, store } = open(t);
  work('2026-03-02', '08:00', '16:00');
  work('2026-03-02', '10:00', '10:45', 'break');
  timeclock.saveSettings({ version: 1, firstWeekday: 1, dailyMinutes: 480, weeklyMinutes: null, paidBreakMinutes: 30 });
  const adjust = (kind, minutes, more) => timeclock.saveAdjustment(null, { date: '2026-03-02', kind, minutes, ...more }, ada, 'Capo').adjustment;
  assert.equal(timeclock.card(ada.id, week).totals.regular, 465);
  adjust('regular', 15);
  const moved = adjust('overtime', 60);
  adjust('leave', 240, { leaveType: 'permit' });
  const { totals } = timeclock.card(ada.id, week);
  assert.deepEqual([totals.regular, totals.overtime, totals.leave, totals.leaveTypes], [420, 60, 240, { permit: 240 }]);
  timeclock.saveAdjustment(moved.id, { version: 1, minutes: 30 }, null, 'Capo');
  timeclock.removeAdjustment(moved.id, { version: 2 }, 'Capo');
  assert.equal(timeclock.card(ada.id, week).totals.overtime, 0);
  for (const [kind, minutes, more] of [['regular', 0], ['leave', -60, { leaveType: 'permit' }], ['leave', 60, {}], ['bonus', 5]]) {
    assert.throws(() => adjust(kind, minutes, more), { status: 400 });
  }
  assert.equal(store.studio.definitions.inUse('leave-type', 'permit'), true);
});

test('a correction keeps the recorded time, needs a reason and stays in the history', t => {
  const { timeclock } = open(t);
  timeclock.punch(ada, 'in', ms('2026-03-02', '08:20'));
  timeclock.punch(ada, 'home', ms('2026-03-02', '17:00'));
  const [event] = timeclock.card(ada.id, week).days[0].events;
  const correct = body => timeclock.saveEvent(event.id, { version: event.version, ...body }, null, 'Capo', later);
  assert.throws(() => correct({ startMinute: at('2026-03-02', '08:00') }), /Motivo/);
  const { event: saved } = correct({ startMinute: at('2026-03-02', '08:00'), why: 'Dimenticata' });
  assert.deepEqual([saved.enteredStart, saved.startMinute], [new Date(ms('2026-03-02', '08:20')).toISOString(), at('2026-03-02', '08:00')]);
  assert.throws(() => correct({ why: 'x' }), { status: 409 });
  timeclock.note(ada.id, event.id, { version: saved.version, note: 'Uscita alle 17:30' }, 'Ada');
  assert.throws(() => timeclock.note('local:bea', event.id, { version: 3, note: 'x' }, 'Bea'), { status: 404 });
  assert.deepEqual(timeclock.history(ada.id, week).map(row => [row.action, row.author, row.reason]), [['noted', 'Ada', ''], ['corrected', 'Capo', 'Dimenticata']]);
  timeclock.removeEvent(event.id, { version: saved.version + 1, why: 'Doppia' }, 'Capo');
  assert.deepEqual([timeclock.card(ada.id, week).totals.regular, timeclock.history(ada.id, week)[0].action], [0, 'removed']);
});

test('rejects future, overlapping, too long and reversed times; closing the entry closes its break', t => {
  const { timeclock, work } = open(t);
  work('2026-03-02', '08:00', '12:00');
  for (const [from, to, status] of [['11:00', '13:00', 409], ['12:00', '11:00', 400]]) assert.throws(() => work('2026-03-02', from, to), { status });
  assert.throws(() => timeclock.saveEvent(null, { kind: 'work', startMinute: at('2026-03-03', '08:00'), endMinute: at('2026-03-04', '09:00'), why: 'x' }, ada, 'C', later), /24 ore/);
  assert.throws(() => timeclock.saveEvent(null, { kind: 'work', startMinute: at('2026-03-03', '08:00'), endMinute: null, why: 'x' }, ada, 'C', ms('2026-03-02', '20:00')), /futuro/);
  timeclock.punch(ada, 'in', ms('2026-03-05', '08:00'));
  timeclock.punch(ada, 'break', ms('2026-03-05', '11:00'));
  const [entry] = timeclock.card(ada.id, week).days[3].events;
  assert.equal(timeclock.card(ada.id, week).totals.open, 1);
  timeclock.saveEvent(entry.id, { version: 1, endMinute: at('2026-03-05', '12:00'), why: 'Uscita dimenticata' }, null, 'Capo', later);
  assert.equal(timeclock.status(ada.id).state, 'home');
  assert.equal(timeclock.card(ada.id, week).days[3].breakMinutes, 60);
  timeclock.punch(ada, 'in', ms('2026-03-06', '08:00'));
  assert.equal(timeclock.punch(ada, 'break', ms('2026-03-06', '09:00')).state, 'break');
});

test('hours are real across the clock change and a night shift belongs to its first day', t => {
  const { timeclock, work } = open(t);
  timeclock.saveEvent(null, { kind: 'work', startMinute: at('2026-03-28', '22:00'), endMinute: at('2026-03-29', '06:00'), why: 'Notte' }, ada, 'C', later);
  work('2026-03-29', '10:00', '11:00');
  const { days } = timeclock.card(ada.id, { from: '2026-03-28', to: '2026-03-29' });
  assert.deepEqual(days.map(day => day.worked), [420, 60]);
});

test('generates pay periods without overlaps and falls back to the month', t => {
  const { timeclock: { periods } } = open(t);
  assert.deepEqual([periods.at('2026-02-10').from, periods.at('2026-02-10').to], ['2026-02-01', '2026-02-28']);
  periods.generate({ from: '2026-01-01', interval: 'half-month', count: 4, payAfterDays: 5 });
  assert.deepEqual(periods.list().map(period => [period.from, period.to, period.payDate]).reverse(), [['2026-01-01', '2026-01-15', '2026-01-20'], ['2026-01-16', '2026-01-31', '2026-02-05'],
    ['2026-02-01', '2026-02-15', '2026-02-20'], ['2026-02-16', '2026-02-28', '2026-03-05']]);
  assert.throws(() => periods.generate({ from: '2026-02-20', interval: 'week', count: 1 }), { status: 409 });
  periods.generate({ from: '2026-03-01', interval: 'fortnight', count: 2 });
  assert.equal(periods.at('2026-03-20').from, '2026-03-15');
  const [last] = periods.list();
  periods.save(last.id, { from: last.from, to: '2026-03-31', version: 1 });
  assert.throws(() => periods.remove(last.id, 1), { status: 409 });
  periods.remove(last.id, 2);
  assert.throws(() => periods.generate({ from: '2026-05-31', interval: 'month', count: 1 }), { status: 400 });
});

test('the CSV has decimal hours and neutral text', () => {
  const csv = cardsCsv([{ name: '=Ada; B', rule: { payrollId: '-7' }, totals: { regular: 465, overtime: 30, leaveTypes: { sick: 240 }, open: 1 } }],
    { from: '2026-03-01', to: '2026-03-31', leaveTypes: [{ id: 'sick', name: 'Malattia' }], translate: label => label });
  assert.match(csv, /^\ufeffCodice paga;Nome;Dal;Al;Ore ordinarie;Straordinario;Malattia;Uscite mancanti\r\n'-7;"'=Ada; B";2026-03-01;2026-03-31;7,75;0,50;4,00;1\r\n$/);
});
