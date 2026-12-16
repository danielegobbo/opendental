import assert from 'node:assert/strict';
import test from 'node:test';
import { canMove, resizedPattern } from './public/agenda-grid-move.mjs';

// Ridimensionamento dalla griglia: cambiano gli slot centrali, i tempi dell'assistente ai bordi restano.
test('resizes the operator part of the pattern and keeps assistant edges', () => {
  assert.equal(resizedPattern('XXXX', 4), 'XXXX');
  assert.equal(resizedPattern('XXXX', 6), 'XXXXXX');
  assert.equal(resizedPattern('XXXX', 1), 'X');
  assert.equal(resizedPattern('/XXX/', 7), '/XXXXX/');
  assert.equal(resizedPattern('/XXX/', 3), '/X/');
  assert.equal(resizedPattern('X/X', 5), 'X/XXX');
  assert.equal(resizedPattern('X/XX', 2), 'X/');
  // Deve restare almeno uno slot dell'operatore e la durata resta fra 5 e 540 minuti.
  assert.equal(resizedPattern('/XXX/', 2), null);
  assert.equal(resizedPattern('X/XX', 1), 'X');
  assert.equal(resizedPattern('/X/X', 2), '/X');
  assert.equal(resizedPattern('XXXX', 0), null);
  assert.equal(resizedPattern('XXXX', 109), null);
  assert.equal(resizedPattern('XXXX', 108).length, 108);
});

test('moves only scheduled visits inside the shown day', () => {
  const day = { start: 1000, end: 2440 };
  const visit = { status: 'scheduled', startMinute: 1600, pattern: 'XXXX' };
  assert.equal(canMove(visit, day), true);
  assert.equal(canMove({ ...visit, status: 'broken' }, day), false);
  assert.equal(canMove({ ...visit, status: 'completed' }, day), false);
  assert.equal(canMove({ ...visit, startMinute: 990 }, day), false);
  assert.equal(canMove({ ...visit, startMinute: 2430 }, day), false);
  assert.equal(canMove({ ...visit, startMinute: 2420 }, day), true);
});
