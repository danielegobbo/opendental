import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';

const ada = { sub: 'local:ada', name: 'Ada' };
const bea = { sub: 'local:bea', name: 'Bea' };
const people = [{ id: ada.sub, name: 'Ada' }, { id: bea.sub, name: 'Bea' }];

function open(t) {
  const store = createAgendaStore(':memory:');
  t.after(() => store.close());
  return store;
}

test('delivers messages to a person, a workstation or everybody until they are acknowledged', t => {
  const { intercom } = open(t);
  const direct = intercom.send({ to: { kind: 'user', id: bea.sub }, text: 'Puoi venire?' }, ada, people);
  const station = intercom.send({ to: { kind: 'station', id: 'reception' }, messageId: 'patient-ready', text: 'Rossi', extraId: 'urgent' }, ada, people);
  const all = intercom.send({ to: { kind: 'all' }, text: 'Riunione alle 13' }, ada, people);
  assert.deepEqual([station.toName, station.text, station.extra], ['Reception', 'Il paziente è pronto in poltrona · Rossi', 'Urgente']);
  const ids = list => list.map(message => message.id);
  assert.deepEqual(ids(intercom.waiting(bea.sub)), [direct.id, all.id]);
  assert.deepEqual(ids(intercom.waiting(bea.sub, ['reception'])), [direct.id, station.id, all.id]);
  assert.deepEqual(ids(intercom.waiting(ada.sub)), []);
  // La postazione può essere la stessa di chi scrive: account condiviso tra due computer.
  assert.deepEqual(ids(intercom.waiting(ada.sub, ['reception'])), [station.id]);

  assert.throws(() => intercom.ack(direct.id, ada), { status: 403 });
  assert.throws(() => intercom.ack(direct.id, { sub: 'local:carla', name: 'Carla' }), { status: 404 });
  assert.equal(intercom.ack(direct.id, bea).ackedBy, 'Bea');
  assert.equal(intercom.ack(station.id, bea).ackedBy, 'Bea');
  assert.equal(intercom.ack(station.id, ada).ackedBy, 'Bea', 'the first confirmation stays');
  assert.deepEqual(ids(intercom.waiting(bea.sub, ['reception'])), [all.id]);
});

test('lists by person, days and confirmation without showing the private messages of others', t => {
  const { intercom } = open(t);
  const direct = intercom.send({ to: { kind: 'user', id: bea.sub }, text: 'Privato' }, ada, people);
  intercom.send({ to: { kind: 'all' }, text: 'Per tutti' }, bea, people);
  const texts = filter => intercom.list(filter).map(message => message.text);
  assert.deepEqual(texts({ me: ada.sub }), ['Per tutti', 'Privato']);
  assert.deepEqual(texts({ me: 'local:carla' }), ['Per tutti']);
  assert.deepEqual(texts({ me: ada.sub, person: ada.sub }), ['Privato']);
  intercom.ack(direct.id, bea);
  assert.deepEqual(texts({ me: ada.sub }), ['Per tutti']);
  assert.deepEqual(texts({ me: ada.sub, acked: true }), ['Per tutti', 'Privato']);
  const later = Date.now() + 3 * 86_400_000;
  assert.deepEqual([texts({ me: ada.sub, acked: true, now: later }), texts({ me: ada.sub, acked: true, days: 7, now: later }).length], [[], 2]);
  assert.throws(() => intercom.list({ me: ada.sub, days: 0 }), { status: 400 });
});

test('refuses empty messages, unknown recipients and disabled presets', t => {
  const { intercom, studio } = open(t);
  const to = { kind: 'all' };
  for (const body of [{ to }, { to, text: 'x'.repeat(501) }, { text: 'x' }, { to: { kind: 'user', id: 'local:nessuno' }, text: 'x' },
    { to: { kind: 'station', id: 'cantina' }, text: 'x' }, { to, messageId: 'mai' }]) {
    assert.throws(() => intercom.send(body, ada, people), { name: 'IntercomError', status: 400 }, JSON.stringify(body));
  }
  intercom.send({ to: { kind: 'station', id: 'reception' }, text: 'x' }, ada, people);
  assert.equal(studio.definitions.inUse('staff-recipient', 'reception'), true);
  assert.equal(studio.definitions.inUse('staff-recipient', 'chair-1'), false);
});
