import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaStore } from './store.mjs';

// Poltrone con operatore e igienista predefiniti (G01), tipi con schema dell'assistente e prestazioni predefinite (G02).
function open(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  t.after(() => store.close());
  return store;
}

test('a chair keeps an active default provider and hygienist of the right role', t => {
  const store = open(t);
  const provider = store.availability.addProvider('Dott. Poltrona').id;
  const hygienist = store.availability.addProvider('Igienista Ida').id;
  const assistant = store.availability.addProvider('Assistente Ada').id;
  for (const [id, role] of [[hygienist, 'hygienist'], [assistant, 'assistant']]) {
    store.availability.saveProvider({ ...store.availability.providers().find(item => item.id === id), role });
  }
  const chair = () => store.studio.operatories.list().find(item => item.id === 'chair-a');
  const save = extra => store.studio.operatories.save({ id: 'chair-a', name: '', position: chair().position, version: chair().version, ...extra });

  save({ providerId: provider, hygienistId: hygienist });
  assert.deepEqual([chair().providerId, chair().hygienistId], [provider, hygienist]);
  save({});
  assert.deepEqual([chair().providerId, chair().hygienistId], [provider, hygienist], 'omitted fields keep the defaults');
  assert.throws(() => save({ providerId: assistant }), /dentista o igienista/);
  assert.throws(() => save({ hygienistId: provider }), /igienista attivo/);
  assert.throws(() => save({ providerId: 'sconosciuto' }), /predefinito della poltrona/);
  save({ providerId: null });
  assert.equal(chair().providerId, null);

  const created = store.studio.operatories.save({ name: 'Igiene', position: 9, hygienistId: hygienist });
  assert.equal(store.studio.operatories.list().find(item => item.id === created).hygienistId, hygienist);
});

test('an appointment type stores its assistant times and proposes its procedures at completion', t => {
  const store = open(t);
  assert.throws(() => store.studio.appointmentTypes.save({ name: 'Errato', minutes: 30, color: '#2f6f9f', assistantBefore: 15, assistantAfter: 15 }),
    /almeno 5 minuti/);
  assert.throws(() => store.studio.appointmentTypes.save({ name: 'Errato', minutes: 30, color: '#2f6f9f', assistantBefore: 7 }), /multipli di 5/);
  assert.throws(() => store.studio.appointmentTypes.save({ name: 'Errato', minutes: 30, color: '#2f6f9f', procedureCodes: ['a b'] }), /codici/);
  const typeId = store.studio.appointmentTypes.save({ name: 'Igiene', minutes: 45, color: '#2f6f9f', assistantBefore: 10, assistantAfter: 5,
    procedureCodes: ['DEMO-RESTAURO', 'NON-IN-LISTINO', 'DEMO-RESTAURO'] });
  const type = store.studio.appointmentTypes.get(typeId);
  assert.deepEqual([type.assistantBefore, type.assistantAfter, type.procedureCodes], [10, 5, ['DEMO-RESTAURO', 'NON-IN-LISTINO']]);
  // Senza campi nuovi (client precedente) il tipo li conserva.
  store.studio.appointmentTypes.save({ id: typeId, name: 'Igiene', minutes: 45, color: '#2f6f9f', version: type.version });
  assert.deepEqual(store.studio.appointmentTypes.get(typeId).procedureCodes, ['DEMO-RESTAURO', 'NON-IN-LISTINO']);

  const patient = store.patients.create({ firstName: 'Tina', lastName: 'Tipo' }).id;
  const startMinute = Date.parse('2026-03-02T09:00:00Z') / 60_000;
  const visit = store.save({ patientId: patient, patientName: 'Tina Tipo', status: 'scheduled', pattern: 'XXXXXXXXX',
    operatoryId: 'chair-a', startMinute, typeId }).appointment;
  assert.deepEqual(store.workflow.detail(visit.id).typeProcedures, ['DEMO-RESTAURO'], 'only codes of the price list are proposed');
  const plain = store.save({ patientId: patient, patientName: 'Tina Tipo', status: 'scheduled', pattern: 'XXXX',
    operatoryId: 'chair-b', startMinute: startMinute + 120 }).appointment;
  assert.deepEqual(store.workflow.detail(plain.id).typeProcedures, []);
});
