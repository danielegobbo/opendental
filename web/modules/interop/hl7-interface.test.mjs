import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import test from 'node:test';
import { createAgendaServer, createHl7Sender } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { hl7Ack, parseAck, parseHl7Header } from './hl7-interface.mjs';
import { createMllpListener, createMllpReader, mllpFrame, sendMllp } from './mllp.mjs';

const outbound = { host: '127.0.0.1', port: 1 };
const message = (trigger, control, pid, version = '2.5') =>
  `MSH|^~\\&|RIS|CENTRO|ODW|STUDIO|20260101100000||ADT^${trigger}|${control}|P|${version}\rEVN|${trigger}\r${pid}\r`;
const reply = (code, text) => payload => hl7Ack(parseHl7Header(payload), code, text);
const queue = store => store.hl7.list({ direction: 'out' }).messages.reverse();

async function listen(context, onMessage) {
  const listener = createMllpListener({ onMessage });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  context.after(() => listener.closeAll());
  return { host: '127.0.0.1', port: listener.address().port };
}

test('frames messages split across packets and rejects invalid or oversized data', () => {
  const read = createMllpReader();
  const messages = [];
  for (const byte of Buffer.concat([mllpFrame('MSH|è'), mllpFrame('due')])) messages.push(...read(Buffer.from([byte])));
  assert.deepEqual(messages, ['MSH|è', 'due']);
  assert.throws(() => createMllpReader()(Buffer.from('GET / HTTP/1.1')), /Cornice/);
  assert.throws(() => createMllpReader({ limit: 10 })(Buffer.concat([Buffer.from([0x0b]), Buffer.alloc(20, 65)])), /troppo lungo/);
  const latin = Buffer.concat([Buffer.from([0x0b]), Buffer.from('MSH|^~\\&|A|B|||1||ADT^A04|1|P|2.5||||||8859/1\rPID|è', 'latin1'), Buffer.from([0x1c, 0x0d])]);
  assert.match(createMllpReader()(latin)[0], /PID\|è$/);
});

test('queues patient and appointment events only while configured and delivers them over TCP in order', async context => {
  const store = createAgendaStore();
  context.after(() => store.close());
  const patient = store.patientRegistry.register({ firstName: 'Ada', lastName: 'Prova', birthDate: '1980-01-02', phone: '' });
  assert.equal(queue(store).length, 0, 'senza destinazione non si accoda nulla');
  store.hl7.configure({ outbound });
  const updated = store.patientRegistry.update(patient.id, 1, { city: 'Ravenna', sex: 'female' });
  store.patientRegistry.update(patient.id, updated.version, { city: 'Ravenna' });
  store.patientRegistry.register({ firstName: 'Bea', lastName: 'Prova', birthDate: '', phone: '' });
  const startMinute = Math.ceil(Date.now() / 300_000) * 5 + 1440;
  const book = chair => store.save({ patientId: patient.id, patientName: 'Ada Prova', operatoryId: chair, startMinute, pattern: 'XXXXXX', status: 'scheduled' });
  const { appointment } = book('chair-a');
  store.save({ id: appointment.id, version: 1, startMinute: startMinute + 60 });
  store.save({ id: appointment.id, version: 2, status: 'broken' });
  const second = book('chair-b').appointment;
  assert.ok(book('chair-b').conflicts);
  store.remove(second.id, second.version);
  const events = ['ADT^A08', 'ADT^A04', 'SIU^S12', 'SIU^S14', 'SIU^S15', 'SIU^S12', 'SIU^S17'];
  assert.deepEqual(queue(store).map(item => item.event), events);

  const received = [];
  const peer = await listen(context, payload => {
    received.push(payload);
    return reply('AA')(payload);
  });
  assert.deepEqual(await store.hl7.deliver(createHl7Sender(peer)), { sent: 7, failed: 0, retry: 0 });
  assert.deepEqual(received.map(payload => payload.split('|')[8].split('^').slice(0, 2).join('^')), events);
  assert.match(received[0], /PID\|1\|\|[^|]+PI\|\|Prova\^Ada\|\|19800102\|F/);
  assert.match(received[0], /UNICODE UTF-8\r/);
  assert.match(received[2], /\rPID\|.*Prova\^Ada/);
  assert.ok(queue(store).every(item => item.state === 'sent' && item.ackCode === 'AA' && item.attempts === 1));
});

test('queues a change when the visit is completed', context => {
  const store = createAgendaStore();
  context.after(() => store.close());
  const patient = store.patientRegistry.register({ firstName: 'Ada', lastName: 'Prova', birthDate: '', phone: '' });
  const startMinute = Math.floor(Date.now() / 300_000) * 5 - 60;
  const { appointment } = store.save({ patientId: patient.id, patientName: 'Ada Prova', operatoryId: 'chair-a', startMinute, pattern: 'XX', status: 'scheduled' });
  store.hl7.configure({ outbound });
  const { code } = store.account.listProcedures()[0];
  store.workflow.complete(appointment.id, 1, [], [{ code, quantity: 1, tooth: '', surfaces: '' }]);
  const [entry] = queue(store);
  assert.equal(entry.event, 'SIU^S14');
  assert.match(store.hl7.get(entry.id).payload, /\|Complete\r/);
});

test('retries transport and application errors, stops on rejection and resends with a new control id', async context => {
  const store = createAgendaStore();
  context.after(() => store.close());
  store.hl7.configure({ outbound });
  store.patientRegistry.register({ firstName: 'Ada', lastName: 'Prova', birthDate: '', phone: '' });
  store.patientRegistry.register({ firstName: 'Bea', lastName: 'Prova', birthDate: '', phone: '' });
  let now = Date.now();
  const refused = () => Promise.reject(new Error('Connessione HL7 non riuscita: ECONNREFUSED.'));
  assert.deepEqual(await store.hl7.deliver(refused, now), { sent: 0, failed: 0, retry: 1 });
  assert.deepEqual(queue(store).map(item => [item.state, item.attempts]), [['pending', 1], ['pending', 0]], 'l’ordine resta bloccato');
  assert.deepEqual(await store.hl7.deliver(reply('AA'), now + 1000), { sent: 0, failed: 0, retry: 0 }, 'attende l’orario');
  assert.equal((await store.hl7.deliver(reply('AE', 'Riprova'), now, { force: true })).retry, 1);
  assert.equal(queue(store)[0].ackCode, 'AE');
  for (let attempt = 3; attempt < 5; attempt++) {
    now += 3_600_000;
    assert.equal((await store.hl7.deliver(() => hl7Ack({ controlId: 'ALTRO' }, 'AA'), now)).retry, 1);
  }
  now += 3_600_000;
  // Quinto tentativo non riuscito, poi il messaggio successivo riceve un rifiuto definitivo.
  assert.deepEqual(await store.hl7.deliver(reply('AR', 'No'), now), { sent: 0, failed: 2, retry: 0 });
  const [first, rejected] = queue(store);
  assert.deepEqual([first.state, first.attempts, rejected.state, rejected.attempts], ['failed', 5, 'failed', 1]);
  const copy = store.hl7.get(store.hl7.resend(first.id));
  assert.deepEqual([copy.state, copy.resendOf, copy.event], ['pending', first.id, 'ADT^A04']);
  assert.notEqual(copy.controlId, first.controlId);
  assert.equal(parseHl7Header(copy.payload).controlId, copy.controlId);
  assert.throws(() => store.hl7.resend(copy.id), { status: 409 });
  assert.equal((await store.hl7.deliver(reply('AA'), now)).sent, 1);
});

test('reports silent, failing and unreachable peers', async context => {
  const silent = await listen(context, () => new Promise(() => {}));
  await assert.rejects(sendMllp({ ...silent, message: 'MSH|', timeoutMs: 50 }), /entro il tempo/);
  const broken = await listen(context, () => { throw new Error('x'); });
  await assert.rejects(sendMllp({ ...broken, message: 'MSH|' }), /senza ACK/);
  const closed = createMllpListener({ onMessage: () => '' });
  closed.listen(0, '127.0.0.1');
  await once(closed, 'listening');
  const { port } = closed.address();
  closed.closeAll();
  await once(closed, 'close');
  await assert.rejects(sendMllp({ host: '127.0.0.1', port, message: 'MSH|' }), /ECONNREFUSED/);
});

test('accepts ADT A04 and A08 over MLLP with ACK, NAK, idempotency and audit', async context => {
  const store = createAgendaStore();
  context.after(() => store.close());
  store.hl7.configure({ outbound, inbound: outbound });
  const peer = await listen(context, createAgendaServer(store).receiveHl7);
  const send = async text => parseAck(await sendMllp({ ...peer, message: text }));
  const pid = 'PID|1||77^^^CENTRO^MR||Esterni^Ivo||19750607|M|||Via Finta 1^^Parma^^43100||0555';
  assert.deepEqual(await send(message('A04', 'C1', pid)), { code: 'AA', controlId: 'C1', text: 'Paziente registrato.' });
  const [created] = store.patientRegistry.search('Esterni').patients;
  const full = store.patientRegistry.get(created.id);
  assert.deepEqual([full.sex, full.city, full.reference, full.birthDate], ['male', 'Parma', '77', '1975-06-07']);
  assert.equal((await send(message('A04', 'C1', pid))).code, 'AA', 'ripetizione confermata');
  assert.equal(store.patientRegistry.get(full.id).version, 1, 'e non rielaborata');
  assert.equal((await send(message('A08', 'C2', pid.replace('Parma', 'Modena').replace('|0555', '|')))).code, 'AA');
  const changed = store.patientRegistry.get(full.id);
  assert.deepEqual([changed.city, changed.phone], ['Modena', '0555'], 'un campo vuoto non cancella');
  assert.equal((await send(message('A08', 'C3', `PID|1||${full.id}^^^OPENDENTAL-WEB^PI||Esterni^Ivo Maria`))).code, 'AA');
  assert.equal(store.patientRegistry.get(full.id).firstName, 'Ivo Maria');

  assert.equal((await send(message('A08', 'C4', 'PID|1||77^^^CENTRO^MR||Diverso^Leo||20000101'))).code, 'AE', 'numero scheda di un’altra persona');
  assert.equal((await send(message('A08', 'C4B', 'PID|1||77^^^CENTRO^MR||Esterni^Leo||20000101'))).code, 'AE', 'stesso cognome ma altra persona');
  assert.equal((await send(message('A04', 'C4C', 'PID|1||77^^^ALTRO^MR||Esterni^Leo||19750607'))).code, 'AE', 'gemello con lo stesso numero scheda');
  assert.equal((await send(message('A04', 'L'.repeat(200), pid))).code, 'AR', 'identificativo oltre il limite');
  assert.deepEqual(await send(message('A08', 'C5', 'PID|1||99^^^CENTRO^MR||Ignoto^Leo')), { code: 'AE', controlId: 'C5', text: 'Paziente non trovato.' });
  assert.equal((await send(message('A04', 'C6', 'PID|1||||SoloCognome'))).code, 'AE');
  assert.equal((await send(message('A04', 'C7', 'PV1|1'))).code, 'AE');
  assert.equal((await send(message('A01', 'C8', pid))).code, 'AR');
  assert.equal((await send(message('A04', 'C9', pid, '3.0'))).code, 'AR');
  assert.equal((await send('testo libero')).code, 'AR');
  assert.deepEqual(store.hl7.counts().in, { accepted: 3, rejected: 10 });
  assert.equal(queue(store).length, 0, 'nessun ritorno al mittente');
  const audited = store.audit.latest().filter(item => item.operation === 'hl7:inbound');
  assert.ok(audited.some(item => item.actor === 'hl7:mllp' && item.targetId === full.id && item.status === 201));
  assert.ok(audited.some(item => item.status === 404));

  // Più messaggi sulla stessa connessione: risposte nello stesso ordine.
  const socket = createConnection(peer);
  context.after(() => socket.destroy());
  socket.write(Buffer.concat([mllpFrame(message('A01', 'D1', pid)), mllpFrame(message('A01', 'D2', pid))]));
  const read = createMllpReader();
  const replies = [];
  for await (const chunk of socket) {
    replies.push(...read(chunk));
    if (replies.length === 2) break;
  }
  assert.deepEqual(replies.map(item => parseAck(item).controlId), ['D1', 'D2']);
});

test('recognizes a repeated message with a long control ID', context => {
  const store = createAgendaStore();
  context.after(() => store.close());
  const text = message('A04', 'L'.repeat(120), 'PID|1||78^^^CENTRO^MR||Lungo^Ivo||19750607|M');
  assert.equal(store.hl7.receive(text).status, 201);
  assert.equal(store.hl7.receive(text).duplicate, true);
});

test('suspends inbound changes while the audit log is unavailable', context => {
  const store = createAgendaStore();
  context.after(() => store.close());
  context.mock.method(console, 'error', () => {});
  const { receiveHl7 } = createAgendaServer(store);
  const send = (id, name) => parseAck(receiveHl7(message('A04', id, `PID|1||||Audit^${name}||19750607|M`))).code;
  const add = store.audit.add;
  store.audit.add = () => { throw new Error('disco pieno'); };
  assert.equal(send('E1', 'Uno'), 'AA', 'il primo errore si scopre dopo la scrittura');
  assert.equal(send('E2', 'Due'), 'AE');
  store.audit.add = add;
  assert.equal(send('E2', 'Due'), 'AE', 'la scrittura riuscita riapre le modifiche');
  assert.equal(send('E2', 'Due'), 'AA');
  assert.equal(store.patientRegistry.search('Audit').patients.length, 2);
});

test('delivers again with force after a run already in progress', async context => {
  const store = createAgendaStore();
  context.after(() => store.close());
  store.hl7.configure({ outbound });
  store.patientRegistry.register({ firstName: 'Ada', lastName: 'Prova', birthDate: '', phone: '' });
  let attempts = 0;
  const server = createAgendaServer(store, { hl7Sender: async text => {
    attempts += 1;
    if (attempts === 1) throw new Error('ECONNRESET');
    return reply('AA')(text);
  } });
  const [timer, forced] = await Promise.all([server.deliverHl7(), server.deliverHl7({ force: true })]);
  assert.deepEqual([timer.retry, forced.sent], [1, 1]);
});

test('shows the message log, delivers on request and limits access to the exchange role', async context => {
  const store = createAgendaStore();
  const peer = await listen(context, reply('AA'));
  store.hl7.configure({ outbound: peer });
  const server = createAgendaServer(store, { hl7Sender: createHl7Sender(peer) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const token = role => store.apiTokens.create({ name: role, roles: [role], days: 1 }).token;
  const [exchange, desk] = [token('esportazione'), token('reception')];
  const call = async (path, bearer = exchange, method = 'GET') => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/exchange/hl7' + path,
      { method, headers: { Authorization: 'Bearer ' + bearer } });
    return { status: response.status, data: await response.json() };
  };
  store.patientRegistry.register({ firstName: 'Ada', lastName: 'Prova', birthDate: '', phone: '' });
  assert.equal((await call('', desk)).status, 403);
  assert.equal((await call('?state=x')).status, 400);
  const log = await call('?direction=out&state=pending');
  assert.equal(log.data.configuration.outbound, peer.host + ':' + peer.port);
  assert.equal('payload' in log.data.messages[0], false);
  assert.equal((await call('/deliver', desk, 'POST')).status, 403);
  assert.deepEqual((await call('/deliver', exchange, 'POST')).data.delivery, { sent: 1, failed: 0, retry: 0 });
  const { id } = log.data.messages[0];
  const detail = await call('/' + id);
  assert.equal(detail.data.message.state, 'sent');
  assert.match(detail.data.message.payload, /Prova\^Ada/);
  assert.equal((await call('/' + id + '/resend', exchange, 'POST')).status, 201);
  assert.equal((await call('')).data.counts.out.pending, 1);
});
