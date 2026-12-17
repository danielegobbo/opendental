import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { monthDates, monthSummary } from './month.mjs';
import { freeLabel, monthWeeks } from './public/agenda-month.mjs';
import { zonedMinute } from './public/studio-zone.mjs';
import { createAgendaServer } from './server.mjs';
import { createAgendaStore } from './store.mjs';

// Fase 7 del piano dell'Agenda: vista mensile (A03). Dati sintetici.
const timeZone = 'Europe/Rome';
const weekdays = Array.from({ length: 7 }, (_, index) => index < 5 ? { start: 8 * 60, end: 18 * 60 } : null);

test('the month summary counts visits and free minutes per chair inside the opening hours', () => {
  const at = (date, hour, minute = 0) => zonedMinute(date, hour * 60 + minute, timeZone);
  const visit = (date, hour, minute, slots, extra = {}) => ({ operatoryId: 'chair-a', startMinute: at(date, hour, minute),
    pattern: 'X'.repeat(slots), status: 'scheduled', ...extra });
  const days = monthSummary({
    date: '2027-03-10', timeZone, openingHours: weekdays,
    operatories: [{ id: 'chair-a' }, { id: 'chair-b' }],
    appointments: [
      visit('2027-03-10', 9, 0, 6),
      visit('2027-03-10', 9, 15, 9),
      visit('2027-03-10', 14, 0, 6, { status: 'broken' }),
      visit('2027-03-10', 7, 0, 24, { operatoryId: 'chair-b', status: 'completed' }),
      visit('2027-03-14', 10, 0, 6),
      // Lunedì dopo il passaggio all'ora legale (28 marzo).
      visit('2027-03-29', 17, 30, 12),
    ],
    windows: [
      { kind: 'block', operatoryId: 'chair-a', startMinute: at('2027-03-10', 12), endMinute: at('2027-03-10', 13), blocking: 1 },
      { kind: 'block', operatoryId: 'chair-a', startMinute: at('2027-03-10', 15), endMinute: at('2027-03-10', 16), blocking: 0 },
      { kind: 'shift', providerId: 'doc', operatoryId: null, startMinute: at('2027-03-10', 8), endMinute: at('2027-03-10', 18), blocking: 1 },
    ],
  });
  assert.equal(days.length, 31);
  const day = date => days.find(item => item.date === date);
  // Visite sovrapposte contate una volta nei minuti occupati; disdetta e completata escluse; blocco non prenotabile sottratto, informativo no.
  assert.deepEqual(day('2027-03-10'), { date: '2027-03-10', closed: false, chairs: [
    { operatoryId: 'chair-a', appointments: 2, freeMinutes: 600 - 60 - 60 },
    { operatoryId: 'chair-b', appointments: 0, freeMinutes: 600 },
  ] });
  assert.deepEqual(day('2027-03-14'), { date: '2027-03-14', closed: true, chairs: [
    { operatoryId: 'chair-a', appointments: 1, freeMinutes: 0 }, { operatoryId: 'chair-b', appointments: 0, freeMinutes: 0 },
  ] });
  assert.equal(day('2027-03-29').chairs[0].freeMinutes, 600 - 30, 'only the part inside the opening hours is busy');
  assert.equal(day('2027-03-01').chairs[0].freeMinutes, 600);
  assert.deepEqual(monthDates('2028-02-15').at(-1), '2028-02-29');
});

test('the month grid starts on Monday and free time reads in hours and minutes', () => {
  const days = monthDates('2027-03-01').map(date => ({ date }));
  const weeks = monthWeeks(days);
  assert.equal(weeks.length, 5);
  assert.equal(weeks[0][0].date, '2027-03-01');
  assert.deepEqual(weeks[4].map(cell => cell?.date ?? null), ['2027-03-29', '2027-03-30', '2027-03-31', null, null, null, null]);
  assert.equal(monthWeeks(monthDates('2027-08-01').map(date => ({ date })))[0].filter(Boolean).length, 1, 'August 2027 starts on Sunday');
  assert.deepEqual([freeLabel(0), freeLabel(45), freeLabel(120), freeLabel(210)], ['0 min', '45 min', '2 h', '3 h 30 min']);
});

test('the month endpoint summarizes the whole month with the studio opening hours', async context => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const patient = store.patients.create({ firstName: 'Mia', lastName: 'Mese' }).id;
  const nine = Math.floor(Date.parse('2027-03-10T09:00:00Z') / 60_000);
  store.save({ patientId: patient, patientName: 'Mia Mese', status: 'scheduled', pattern: 'XXXXXX', operatoryId: 'chair-b', startMinute: nine });
  const response = await fetch(origin + '/api/agenda/month?date=2027-03-10');
  assert.equal(response.status, 200);
  const month = await response.json();
  assert.deepEqual([month.month, month.days.length, month.operatories.map(chair => chair.id)], ['2027-03', 31, ['chair-a', 'chair-b', 'chair-c']]);
  const hours = store.studio.settings.get().openingHours;
  const tenth = month.days.find(day => day.date === '2027-03-10');
  assert.equal(tenth.chairs.find(chair => chair.operatoryId === 'chair-b').appointments, 1);
  for (const day of month.days) assert.equal(day.closed, hours[(new Date(day.date + 'T00:00:00Z').getUTCDay() + 6) % 7] === null, day.date);
  assert.equal((await fetch(origin + '/api/agenda/month', { method: 'POST' })).status, 405);
  assert.equal((await fetch(origin + '/api/agenda/month?date=1999-01-01')).status, 400);
});
