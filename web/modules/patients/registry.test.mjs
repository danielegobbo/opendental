import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';
import { attachPatientRegistry } from './registry.mjs';
import { attachPatientStore } from './store.mjs';

function openRegistry(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const patients = attachPatientStore(db);
  const attach = () => attachPatientRegistry(db, {
    patients, hasFutureVisits: () => false, isHouseholdContact: () => false, onChanged: () => {},
    write(operation) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = operation();
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  });
  return { db, patients, attach, registry: attach() };
}

test('preserves older registrations and defaults the preferred channel on older patient records', t => {
  const { db, patients, attach, registry } = openRegistry(t);
  const older = patients.create({ firstName: 'Ana', lastName: 'Demo' });
  const registered = registry.register({ firstName: 'Bia', lastName: 'Demo', preferredLanguage: 'pt-AO' });
  registry.update(registered.id, registered.version, { address: 'Rua de exemplo' });
  const previous = registry.history(registered.id);
  db.exec('ALTER TABLE patient_registration DROP COLUMN preferred_contact_channel');
  db.exec('ALTER TABLE patient_registration DROP COLUMN preferred_confirmation_channel');
  db.exec('ALTER TABLE patient_registration DROP COLUMN preferred_recall_channel');
  const migrated = attach();
  assert.equal(migrated.get(older.id).preferredContactChannel, '');
  const profile = migrated.get(registered.id);
  assert.equal(profile.preferredContactChannel, '');
  assert.equal(profile.preferredConfirmationChannel, '');
  assert.equal(profile.preferredRecallChannel, '');
  assert.equal(profile.preferredLanguage, 'pt-AO');
  assert.equal(profile.address, 'Rua de exemplo');
  assert.equal(profile.version, 2);
  assert.deepEqual(migrated.history(registered.id), previous);
  assert.equal(migrated.update(older.id, 1, { preferredContactChannel: 'in-person' }).preferredContactChannel, 'in-person');
});

test('stores independent preferences for confirmation and recall and restores inheritance by clearing an override', t => {
  const { registry } = openRegistry(t);
  const actor = { name: 'Operatore demo' };
  const patient = registry.register({ firstName: 'Ana', lastName: 'Demo', preferredContactChannel: 'phone',
    preferredConfirmationChannel: 'sms', preferredRecallChannel: 'email' }, actor);
  assert.equal(patient.preferredConfirmationChannel, 'sms');
  assert.equal(patient.preferredRecallChannel, 'email');
  assert.throws(() => registry.update(patient.id, 1, { preferredConfirmationChannel: 'invalid' }, actor), TypeError);
  assert.throws(() => registry.update(patient.id, 1, { preferredRecallChannel: 'invalid' }, actor), TypeError);
  const updated = registry.update(patient.id, 1, { preferredRecallChannel: '' }, actor);
  assert.equal(updated.preferredContactChannel, 'phone');
  assert.equal(updated.preferredConfirmationChannel, 'sms');
  assert.equal(updated.preferredRecallChannel, '');
  assert.deepEqual(registry.history(patient.id)[0].fields, ['preferredRecallChannel']);
  const cleared = registry.update(patient.id, 2, { preferredConfirmationChannel: '' }, actor);
  assert.equal(cleared.preferredConfirmationChannel, '');
  assert.deepEqual(registry.history(patient.id)[0].fields, ['preferredConfirmationChannel']);
});

test('validates, changes and clears the preferred channel with versioned registration history', t => {
  const { registry } = openRegistry(t);
  const actor = { name: 'Operatore demo' };
  const patient = registry.register({ firstName: 'Carla', lastName: 'Demo', preferredContactChannel: 'sms' }, actor);
  assert.equal(patient.preferredContactChannel, 'sms');
  const unchanged = registry.update(patient.id, 1, { preferredContactChannel: 'sms' }, actor);
  assert.equal(unchanged.version, 1);
  assert.equal(registry.history(patient.id).length, 1);
  assert.throws(() => registry.update(patient.id, 1, { preferredContactChannel: 'auto-send' }, actor), TypeError);
  const email = registry.update(patient.id, 1, { preferredContactChannel: 'email' }, actor);
  assert.equal(email.version, 2);
  assert.equal(email.preferredContactChannel, 'email');
  const latest = registry.history(patient.id)[0];
  assert.deepEqual(latest.fields, ['preferredContactChannel']);
  assert.equal(latest.actor, actor.name);
  assert.equal(latest.action, 'updated');
  assert.throws(() => registry.update(patient.id, 1, { preferredContactChannel: 'phone' }, actor), { status: 409 });
  assert.equal(registry.update(patient.id, 2, { city: 'Luanda' }, actor).preferredContactChannel, 'email');
  assert.equal(registry.update(patient.id, 3, { preferredContactChannel: '' }, actor).preferredContactChannel, '');
  assert.equal(registry.history(patient.id).length, 4);
});

test('exposes the preferred channel in recall queue detail without creating a communication', t => {
  const store = createAgendaStore();
  t.after(() => store.close());
  const { patientRegistry, recalls } = store;
  const patient = patientRegistry.register({ firstName: 'Ana', lastName: 'Demo', preferredContactChannel: 'phone' });
  const other = patientRegistry.register({ firstName: 'Bia', lastName: 'Demo' });
  for (const id of [patient.id, other.id]) recalls.addRecall(id, { title: 'Richiamo demo', dueDate: '2026-03-04' });
  const queue = () => recalls.queue('2026-03-04', { withDetails: true });
  assert.equal(queue().find(recall => recall.patientId === patient.id).preferredContactChannel, 'phone');
  assert.equal(queue().find(recall => recall.patientId === other.id).preferredContactChannel, undefined);
  patientRegistry.update(patient.id, 1, { preferredContactChannel: 'email' });
  assert.equal(queue().find(recall => recall.patientId === patient.id).preferredContactChannel, 'email');
  assert.deepEqual(recalls.get(patient.id).communications, []);
});
