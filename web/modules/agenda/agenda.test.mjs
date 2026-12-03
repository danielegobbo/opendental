import assert from 'node:assert/strict';
import test from 'node:test';
import { appointmentPermission } from './permissions.mjs';
import { placementConflicts } from './placement.mjs';

const start = Date.UTC(2027, 0, 10, 9) / 60_000;
const booking = { id: 'existing', operatoryId: 'chair-A', startMinute: start, pattern: 'XX//' };
const candidate = { operatoryId: 'chair-A', startMinute: start + 10, pattern: 'X/' };
const blockout = { id: 'blocked', operatoryId: 'chair-A', startMinute: start + 5, endMinute: start + 25, type: 'maintenance', noSchedule: true };

function conflicts(appointment, options = {}) {
  return placementConflicts(appointment, { reservations: [booking], blockouts: [], ...options });
}

test('rejects an overlapping interval in the same operatory', () => {
  assert.deepEqual(conflicts(candidate), [{ kind: 'appointment', id: 'existing' }]);
  assert.deepEqual(conflicts({ ...candidate, startMinute: start - 5 }), [{ kind: 'appointment', id: 'existing' }]);
});

test('allows adjoining appointments on either edge', () => {
  assert.deepEqual(conflicts({ ...candidate, startMinute: start + 20 }), []);
  assert.deepEqual(conflicts({ ...candidate, startMinute: start - 10 }), []);
});

test('ignores the same appointment and reservations in another operatory', () => {
  assert.deepEqual(conflicts({ ...candidate, id: booking.id }), []);
  assert.deepEqual(conflicts({ ...candidate, operatoryId: 'chair-B' }), []);
});

test('allows overlapping appointments by setting while still enforcing NoSchedule', () => {
  assert.deepEqual(conflicts(candidate, { allowOverlap: true }), []);
  assert.deepEqual(conflicts(candidate, { allowOverlap: true, blockouts: [blockout] }), [{ kind: 'blockout', id: 'blocked' }]);
});

test('honors a configured appointment-type allowlist and empty allowlists', () => {
  const softBlockout = { ...blockout, noSchedule: false };
  const options = { reservations: [], blockouts: [softBlockout] };
  assert.deepEqual(conflicts({ ...candidate, allowedBlockoutTypes: ['training'] }, options), [{ kind: 'blockout', id: 'blocked' }]);
  assert.deepEqual(conflicts({ ...candidate, allowedBlockoutTypes: ['maintenance'] }, options), []);
  assert.deepEqual(conflicts(candidate, options), []);
  assert.deepEqual(conflicts({ ...candidate, allowedBlockoutTypes: ['maintenance'] }, { ...options, blockouts: [blockout] }), [{ kind: 'blockout', id: 'blocked' }]);
});

test('validates scheduling patterns and timestamps', () => {
  for (const pattern of ['', 'X?', 'X\n']) assert.throws(() => conflicts({ ...candidate, pattern }), TypeError);
  assert.throws(() => conflicts({ ...candidate, startMinute: 0.5 }), TypeError);
});

test('maps permissions by action and completion state', () => {
  assert.equal(appointmentPermission('create'), 'AppointmentCreate');
  for (const [action, ordinary, completed] of [
    ['edit', 'AppointmentEdit', 'AppointmentCompleteEdit'],
    ['move', 'AppointmentMove', 'AppointmentCompleteEdit'],
    ['break', 'AppointmentEdit', 'AppointmentCompleteEdit'],
    ['delete', 'AppointmentDelete', 'AppointmentCompleteDelete'],
  ]) {
    assert.equal(appointmentPermission(action), ordinary);
    assert.equal(appointmentPermission(action, { completed: true }), completed);
  }
  assert.throws(() => appointmentPermission('constructor'), RangeError);
});
