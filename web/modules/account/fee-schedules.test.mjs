import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { attachFeeSchedules } from './fee-schedules.mjs';

test('aggiorna la nota iniziale del listino al nome Gestione e conserva quella scritta dallo studio', context => {
  const db = new DatabaseSync(':memory:');
  context.after(() => db.close());
  const open = () => attachFeeSchedules(db, { write: action => action(), catalog: null });
  const note = () => db.prepare("SELECT note FROM fee_schedules WHERE id = 'studio'").get().note;
  const save = text => db.prepare("UPDATE fee_schedules SET note = ? WHERE id = 'studio'").run(text);

  open();
  assert.equal(note(), 'Prezzi delle Prestazioni in Gestione.');
  save('Prezzi delle Prestazioni in Tabelle.');
  open();
  assert.equal(note(), 'Prezzi delle Prestazioni in Gestione.');
  save('Nota sintetica dello studio');
  open();
  assert.equal(note(), 'Nota sintetica dello studio');
});
