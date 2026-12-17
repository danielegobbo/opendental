import assert from 'node:assert/strict';
import test from 'node:test';
import { chairDaySummary, coveredMinutes, freeIntervals } from './public/agenda-free.mjs';
import { dayRange, localDate, localMinuteOfDay, zonedMinute } from './public/studio-zone.mjs';

// A16: regole condivise di occupazione della poltrona per vista Mese e posti liberi della griglia. Dati sintetici.
const timeZone = 'Europe/Rome';
const weekdays = Array.from({ length: 7 }, (_, index) => index < 5 ? { start: 8 * 60, end: 18 * 60 } : null);
const at = (date, hour, minute = 0) => zonedMinute(date, hour * 60 + minute, timeZone);
const visit = (date, hour, minute, slots, extra = {}) => ({
  operatoryId: 'chair-a', startMinute: at(date, hour, minute), pattern: 'X'.repeat(slots), status: 'scheduled', ...extra,
});

test('shared chair occupancy handles visit boundaries, open visits, blocks and opening hours', () => {
  const date = '2027-03-10';
  const summary = chairDaySummary({
    date, timeZone, openingHours: weekdays, minimumFreeMinutes: 30,
    operatoryId: 'chair-a',
    appointments: [
      // Finisce esattamente all'apertura e non occupa l'orario di apertura; la visita resta contata nel giorno.
      visit(date, 7, 0, 12),
      visit(date, 8, 30, 6),
      visit(date, 9, 0, 12),
      visit(date, 9, 15, 9),
      visit(date, 14, 0, 6, { status: 'broken' }),
      visit(date, 15, 0, 12, { status: 'completed' }),
      // Inizia esattamente alla chiusura: non sottrae minuti liberi.
      visit(date, 18, 0, 6),
      visit(date, 9, 0, 12, { operatoryId: 'chair-b', status: 'completed' }),
    ],
    windows: [
      { kind: 'block', operatoryId: 'chair-a', startMinute: at(date, 12), endMinute: at(date, 13), blocking: 1 },
      { kind: 'block', operatoryId: 'chair-a', startMinute: at(date, 16), endMinute: at(date, 17), blocking: 0 },
      { kind: 'block', operatoryId: 'chair-a', startMinute: at(date, 18), endMinute: at(date, 19), blocking: 1 },
      { kind: 'block', operatoryId: 'chair-b', startMinute: at(date, 10), endMinute: at(date, 11), blocking: 1 },
      { kind: 'shift', providerId: 'doc', operatoryId: null, startMinute: at(date, 8), endMinute: at(date, 18), blocking: 1 },
    ],
  });
  assert.equal(summary.open, true);
  assert.equal(summary.appointments, 6, 'broken visits do not count, completed visits still occupy the chair');
  assert.equal(summary.freeMinutes, 30 + 120 + 120 + 120);
  assert.deepEqual(summary.freeRanges, [
    [at(date, 8), at(date, 8, 30)],
    [at(date, 10), at(date, 12)],
    [at(date, 13), at(date, 15)],
    [at(date, 16), at(date, 18)],
  ]);

  // La soglia minima filtra le fasce ma freeMinutes resta il tempo libero complessivo.
  const longer = chairDaySummary({
    date, timeZone, openingHours: weekdays, minimumFreeMinutes: 60, operatoryId: 'chair-a',
    appointments: [visit(date, 8, 30, 6), visit(date, 9, 0, 12), visit(date, 9, 15, 9), visit(date, 15, 0, 12, { status: 'completed' })],
    windows: [{ kind: 'block', operatoryId: 'chair-a', startMinute: at(date, 12), endMinute: at(date, 13), blocking: 1 }],
  });
  assert.equal(longer.freeMinutes, 30 + 120 + 120 + 120);
  assert.deepEqual(longer.freeRanges, [[at(date, 10), at(date, 12)], [at(date, 13), at(date, 15)], [at(date, 16), at(date, 18)]]);

  const otherChair = chairDaySummary({
    date, timeZone, openingHours: weekdays, minimumFreeMinutes: 30, operatoryId: 'chair-b',
    appointments: [visit(date, 9, 0, 12, { operatoryId: 'chair-b', status: 'completed' })],
    windows: [{ kind: 'block', operatoryId: 'chair-a', startMinute: at(date, 10), endMinute: at(date, 11), blocking: 1 }],
  });
  assert.equal(otherChair.appointments, 1);
  assert.equal(otherChair.freeMinutes, 540);
  assert.deepEqual(otherChair.freeRanges, [[at(date, 8), at(date, 9)], [at(date, 10), at(date, 18)]]);

  // Giorno chiuso: le visite prenotate restano contate, ma non ci sono fasce libere.
  const closed = chairDaySummary({
    date: '2027-03-14', timeZone, openingHours: weekdays, operatoryId: 'chair-a',
    appointments: [visit('2027-03-14', 10, 0, 6)], windows: [],
  });
  assert.deepEqual(closed, { open: false, appointments: 1, freeMinutes: 0, freeRanges: [] });
});

test('free intervals merge overlaps and apply the 30-minute threshold at the edges', () => {
  assert.equal(coveredMinutes([[0, 10], [5, 20], [30, 40]], 0, 100), 30);
  assert.deepEqual(freeIntervals([[29, 100]], 0, 129, 30), []);
  assert.deepEqual(freeIntervals([[30, 100]], 0, 130, 30), [[0, 30], [100, 130]]);
  assert.deepEqual(freeIntervals([[50, 80]], 0, 100, 30), [[0, 50]]);
  assert.deepEqual(freeIntervals([], 10, 40, 30), [[10, 40]]);
  assert.deepEqual(freeIntervals([], 10, 39, 30), []);
  assert.deepEqual(freeIntervals([[0, 200]], 0, 100, 0), []);
  assert.deepEqual(freeIntervals([], 100, 100, 0), []);
});

test('shared occupancy and free ranges follow the studio time zone across DST changes', () => {
  const fullDay = Array.from({ length: 7 }, () => ({ start: 0, end: 1440 }));
  const spring = dayRange('2027-03-28', timeZone);
  const springSummary = chairDaySummary({
    date: '2027-03-28', timeZone, openingHours: fullDay, operatoryId: 'chair-a', appointments: [], windows: [],
  });
  assert.equal(spring.end - spring.start, 23 * 60);
  assert.equal(springSummary.freeMinutes, 23 * 60);
  assert.deepEqual(springSummary.freeRanges, [[spring.start, spring.end]]);

  const autumn = dayRange('2027-10-31', timeZone);
  const autumnSummary = chairDaySummary({
    date: '2027-10-31', timeZone, openingHours: fullDay, minimumFreeMinutes: 30,
    operatoryId: 'chair-a', appointments: [], windows: [],
  });
  assert.equal(autumn.end - autumn.start, 25 * 60);
  assert.equal(autumnSummary.freeMinutes, 25 * 60);
  assert.deepEqual(autumnSummary.freeRanges, [[autumn.start, autumn.end]]);

  // Dopo il cambio d'ora l'apertura 08:00–18:00 resta di 600 minuti e cade all'ora UTC corretta.
  const monday = '2027-03-29';
  const open = chairDaySummary({
    date: monday, timeZone, openingHours: weekdays, operatoryId: 'chair-a', appointments: [], windows: [],
  });
  assert.deepEqual(open.freeRanges, [[at(monday, 8), at(monday, 18)]]);
  assert.equal(open.freeMinutes, 600);
  assert.equal(localMinuteOfDay(open.freeRanges[0][0], timeZone), 480);
  assert.equal(localDate(open.freeRanges[0][0], timeZone), monday);
  assert.equal(at(monday, 8) - dayRange(monday, timeZone).start, 8 * 60);
});
