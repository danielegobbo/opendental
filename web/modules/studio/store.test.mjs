import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { attachStudio, StudioError } from './store.mjs';
import {
  addDays, clockMinute, dayRange, isTimeZone, localDate, localMinuteOfDay, offsetMinutes, timeOfDay, today, zonedMinute,
} from '../agenda/public/studio-zone.mjs';

function setup(context, options) {
  const db = new DatabaseSync(':memory:');
  context.after(() => db.close());
  return { db, studio: attachStudio(db, options) };
}

test('seeds the three historic chairs and manages order, names and activation', context => {
  const { studio } = setup(context);
  assert.deepEqual(studio.operatories.ids(), ['chair-a', 'chair-b', 'chair-c']);
  const id = studio.operatories.save({ name: 'Igiene', position: 2 });
  assert.match(id, /^chair-[0-9a-f]{8}$/);
  assert.deepEqual(studio.operatories.ids(), ['chair-a', 'chair-b', id, 'chair-c']);
  assert.throws(() => studio.operatories.save({ name: 'igiene', position: 4 }), { name: 'Error', status: 409 });
  assert.throws(() => studio.operatories.save({ name: 'X', position: 0 }), TypeError);
  assert.throws(() => studio.operatories.save({ name: 'a\u0007', position: 3 }), TypeError);
  const chair = studio.operatories.list().find(item => item.id === id);
  studio.operatories.save({ id, name: 'Igiene', position: 2, active: false, version: chair.version });
  assert.equal(studio.operatories.has(id), true);
  assert.equal(studio.operatories.ids().includes(id), false);
  assert.equal(studio.operatories.list({ includeInactive: true }).find(item => item.id === id).active, false);
  assert.throws(() => studio.operatories.save({ id, name: 'Igiene', position: 2, version: chair.version }), StudioError);
  assert.throws(() => studio.operatories.save({ id: 'chair-zz', name: '', position: 1, version: 1 }), { status: 404 });
});

test('keeps at least one active chair and refuses chairs with future bookings', context => {
  const { db, studio } = setup(context);
  db.exec(`CREATE TABLE appointments (operatory_id TEXT, status TEXT, completed_at TEXT, start_minute INTEGER, pattern TEXT)`);
  const future = Math.floor(Date.now() / 60_000) + 1440;
  db.prepare(`INSERT INTO appointments VALUES ('chair-b', 'scheduled', NULL, ?, 'XXXX')`).run(future);
  assert.throws(() => studio.operatories.save({ id: 'chair-b', name: '', position: 2, active: false, version: 1 }), { status: 409 });
  studio.operatories.save({ id: 'chair-c', name: '', position: 3, active: false, version: 1 });
  db.exec(`UPDATE appointments SET status = 'cancelled'`);
  studio.operatories.save({ id: 'chair-b', name: '', position: 2, active: false, version: 1 });
  assert.throws(() => studio.operatories.save({ id: 'chair-a', name: '', position: 1, active: false, version: 1 }), /almeno una poltrona/);
});

test('validates appointment types and keeps names unique among active types', context => {
  const { studio } = setup(context);
  const id = studio.appointmentTypes.save({ name: 'Igiene', minutes: 45, color: '#3A7BD5' });
  assert.deepEqual(studio.appointmentTypes.get(id), { id, name: 'Igiene', minutes: 45, color: '#3a7bd5', active: true, version: 1,
    assistantBefore: 0, assistantAfter: 0, procedureCodes: [] });
  assert.throws(() => studio.appointmentTypes.save({ name: 'IGIENE', minutes: 30, color: '#000000' }), { status: 409 });
  for (const minutes of [0, 7, 545, '30']) {
    assert.throws(() => studio.appointmentTypes.save({ name: 'Visita', minutes, color: '#000000' }), TypeError);
  }
  assert.throws(() => studio.appointmentTypes.save({ name: 'Visita', minutes: 30, color: 'red' }), TypeError);
  assert.throws(() => studio.appointmentTypes.save({ name: ' ', minutes: 30, color: '#000000' }), TypeError);
  studio.appointmentTypes.save({ id, name: 'Igiene', minutes: 45, color: '#3a7bd5', active: false, version: 1 });
  assert.deepEqual(studio.appointmentTypes.list(), []);
  assert.equal(studio.appointmentTypes.list({ includeInactive: true })[0].active, false);
  assert.ok(studio.appointmentTypes.save({ name: 'Igiene', minutes: 30, color: '#000000' }));
  assert.throws(() => studio.appointmentTypes.save({ id, name: 'Igiene', minutes: 45, color: '#3a7bd5', version: 1 }), { status: 409 });
});

test('stores the studio time zone and a lock date before today with optimistic versions', context => {
  const { studio } = setup(context, { defaultTimeZone: 'America/New_York' });
  const openingHours = Array.from({ length: 7 }, () => ({ start: 480, end: 1080 }));
  assert.deepEqual(studio.settings.get(), { timeZone: 'America/New_York', openingHours, currency: 'EUR', version: 1 });
  assert.throws(() => studio.settings.save({ timeZone: 'Mars/Base', version: 1 }), TypeError);
  assert.throws(() => studio.settings.save({ timeZone: 'Europe/Rome', lockDate: '2026-12-09', version: 1 }, { today: '2026-12-09' }), TypeError);
  assert.throws(() => studio.settings.save({ timeZone: 'Europe/Rome', lockDate: '2026-02-30', version: 1 }, { today: '2026-12-09' }), TypeError);
  assert.deepEqual(studio.settings.save({ timeZone: 'Europe/Rome', lockDate: '2026-11-30', version: 1 }, { today: '2026-12-09' }),
    { timeZone: 'Europe/Rome', lockDate: '2026-11-30', openingHours, currency: 'EUR', version: 2 });
  assert.equal(studio.settings.lockDate(), '2026-11-30');
  assert.throws(() => studio.settings.save({ timeZone: 'Europe/Rome', version: 1 }), { status: 409 });
  assert.deepEqual(studio.settings.save({ timeZone: 'Europe/Rome', lockDate: null, version: 2 }), { timeZone: 'Europe/Rome', openingHours, currency: 'EUR', version: 3 });
  const { studio: fallback } = setup(context, { defaultTimeZone: 'Not/AZone' });
  assert.equal(fallback.settings.get().timeZone, 'Europe/Rome');
});

test('maps local days and wall times of the studio zone, including daylight saving changes', () => {
  const zone = 'Europe/Rome';
  assert.equal(isTimeZone(zone), true);
  assert.equal(isTimeZone('Europe/Nowhere'), false);
  const winter = zonedMinute('2026-01-15', 9 * 60, zone);
  assert.equal(winter, Date.parse('2026-01-15T08:00:00Z') / 60_000);
  assert.equal(offsetMinutes(winter, zone), 60);
  assert.equal(localDate(winter, zone), '2026-01-15');
  assert.equal(localMinuteOfDay(winter, zone), 540);
  // Il 29 marzo 2026 le 02:30 non esistono e diventano le 03:30; il giorno dura 23 ore.
  const spring = zonedMinute('2026-03-29', 150, zone);
  assert.equal(timeOfDay(localMinuteOfDay(spring, zone)), '03:30');
  const short = dayRange('2026-03-29', zone);
  assert.equal(short.end - short.start, 1380);
  // Il 25 ottobre 2026 le 02:30 compaiono due volte: si usa la seconda; il giorno dura 25 ore.
  const autumn = zonedMinute('2026-10-25', 150, zone);
  assert.equal(autumn, Date.parse('2026-10-25T01:30:00Z') / 60_000);
  const long = dayRange('2026-10-25', zone);
  assert.equal(long.end - long.start, 1500);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(today(zone, Date.parse('2026-12-09T23:30:00Z')), '2026-12-10');
  assert.equal(today('UTC', Date.parse('2026-12-09T23:30:00Z')), '2026-12-09');
  assert.equal(clockMinute('08:45'), 525);
});
