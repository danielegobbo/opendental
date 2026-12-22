import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { addDays, today as studioToday } from '../agenda/public/studio-zone.mjs';

// Distinte di versamento con incassi di più giorni e pagamenti delle compagnie; dati sintetici.
const today = studioToday('UTC');
const ago = days => addDays(today, -days);
const range = { from: ago(30), to: today };
const actor = { name: 'Prova' };

const origin = 'https://studio.example.test';
// Server con utenti finti: il ruolo arriva nel cookie, come nei test di accesso.
async function serve(t, store, roles, options = {}) {
  const session = request => { const role = request.headers.cookie; return roles[role] ? { sub: role, name: 'Prova', roles: roles[role] } : null; };
  const server = createAgendaServer(store, { oidc: { session }, publicOrigin: origin, ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return (path, { role = 'billing', method = 'GET', body } = {}) => new Promise((resolve, reject) => {
    const call = httpRequest({ host: '127.0.0.1', port: server.address().port, path, method,
      headers: { Host: 'studio.example.test', Origin: origin, Cookie: role, ...(body && { 'Content-Type': 'application/json' }) } }, async response => {
      const chunks = [];
      for await (const chunk of response) chunks.push(chunk);
      const data = Buffer.concat(chunks);
      resolve({ status: response.statusCode, headers: response.headers, data: response.headers['content-type']?.startsWith('application/json') ? JSON.parse(data) : data });
    });
    call.on('error', reject);
    call.end(body && JSON.stringify(body));
  });
}

function start(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  t.after(() => store.close());
  const person = firstName => store.patientRegistry.register({ firstName, lastName: 'Cassa' }, actor).id;
  const pay = (id, amountCents, days, method = 'cash') => store.account.add(id, { kind: 'payment', amountCents, date: ago(days), label: 'Acconto', method });
  return { store, deposits: store.deposits, person, pay };
}
const pick = rows => rows.map(({ id, source }) => ({ id, source }));

test('keeps the slips of a locked accounting period unchanged', t => {
  const { store, deposits, person, pay } = start(t);
  const ada = person('Ada');
  const items = [pay(ada, 5_000, 6), pay(ada, 3_000, 6)].map(({ id }) => ({ id, source: 'entry' }));
  const slip = deposits.create({ date: ago(5), items: items.slice(0, 1) }, 'Prova');
  store.studio.settings.save({ ...store.studio.settings.get(), lockDate: ago(5) }, { today });
  assert.throws(() => deposits.create({ date: ago(5), items: items.slice(1) }, 'Prova'), { status: 409 });
  assert.throws(() => deposits.update(slip.id, { note: 'Altra', version: slip.version }), { status: 409 });
  assert.throws(() => deposits.remove(slip.id, slip.version), { status: 409 });
  const later = deposits.create({ date: ago(4), items: items.slice(1) }, 'Prova');
  assert.throws(() => deposits.update(later.id, { date: ago(5), version: later.version }), { status: 409 });
  assert.equal(deposits.update(later.id, { note: 'Banca', version: later.version }).note, 'Banca');
});

test('collects single payments of several days in one slip, each payment only once', t => {
  const { store, deposits, person, pay } = start(t);
  const ada = person('Ada');
  const [first, second, card] = [pay(ada, 5_000, 6), pay(ada, 3_000, 3), pay(ada, 9_000, 3, 'card')];
  const refund = store.account.add(ada, { kind: 'refund', amountCents: 500, date: ago(1), label: 'Resto', method: 'cash', note: 'Resto' });
  const voided = pay(ada, 700, 2);
  store.account.reverse(ada, voided.id, { note: 'Errore', date: today });
  const cash = deposits.candidates({ ...range, methods: ['cash'] }).items;
  assert.deepEqual(cash.map(item => [item.id, item.amountCents]), [[first.id, 5_000], [second.id, 3_000], [refund.id, -500]]);
  assert.equal(deposits.candidates({ ...range, from: ago(4), methods: ['cash'] }).items.length, 2);
  assert.equal(deposits.candidates({ ...range, query: 'ada ' + '' }).items.length, 4);

  assert.throws(() => deposits.create({ date: today, items: [] }, 'Prova'), { status: 400 });
  assert.throws(() => deposits.create({ date: today, items: [{ id: refund.id, source: 'entry' }] }, 'Prova'), { status: 400 });
  assert.throws(() => deposits.create({ date: addDays(today, 1), items: pick(cash) }, 'Prova'), { status: 400 });
  assert.deepEqual(deposits.options(), { nextNumber: 1, bankAccounts: [] }, 'nothing left behind');
  const slip = deposits.create({ date: today, bankAccount: 'Banca Demo · IT00', batch: 'L-1', note: 'Sportello', items: pick(cash) }, 'Prova');
  assert.deepEqual([slip.number, slip.totalCents, slip.itemCount, slip.batch], [1, 7_500, 3, 'L-1']);
  assert.throws(() => deposits.create({ date: today, items: [{ id: first.id, source: 'entry' }] }, 'Prova'), { status: 409 });
  assert.deepEqual(deposits.candidates(range).items.map(item => item.id), [card.id]);
  assert.equal(deposits.candidates({ ...range, depositId: slip.id }).items.length, 4);

  // Uno storno successivo si vede, ma non cambia quanto è stato versato.
  store.account.reverse(ada, second.id, { note: 'Assegno scoperto', date: today });
  const changed = deposits.update(slip.id, { version: 1, batch: 'L-2', items: pick([...cash, card].map(item => ({ source: 'entry', ...item }))) });
  assert.deepEqual([changed.totalCents, changed.batch, changed.note, changed.items.filter(item => item.reversed).length], [16_500, 'L-2', 'Sportello', 1]);
  assert.throws(() => deposits.update(slip.id, { version: 1, batch: '' }), { status: 409 });
  assert.equal(deposits.update(slip.id, { version: 2, items: [{ id: card.id, source: 'entry' }] }).totalCents, 9_000);
  assert.deepEqual(deposits.options().bankAccounts, ['Banca Demo · IT00']);
  deposits.remove(slip.id, 3);
  assert.deepEqual(deposits.candidates(range).items.map(item => item.id), [first.id, card.id, refund.id]);
});

test('deposits the whole carrier payment instead of its claims and shows the deposits of the daily close', t => {
  const { store, deposits, person, pay } = start(t);
  const ada = person('Ada');
  const { insurance } = store;
  const coverage = insurance.add(ada, { insurer: 'Fondo Demo', coverageBps: 8000, validFrom: ago(300) });
  const claims = [10_000, 5_000].map(amountCents => {
    const entry = store.account.recordCompletedCharge(ada, { code: 'DEMO-VISITA', label: 'Visita', date: ago(9), quantity: 1, unitCents: amountCents });
    const id = insurance.createClaim(ada, { coverageId: coverage.id, entryIds: [entry.id] });
    insurance.changeClaimStatus(ada, id, { action: 'send', version: 1 });
    return id;
  });
  insurance.changeClaimStatus(ada, claims[1], { action: 'pay', version: 2, paidCents: 4_000, date: ago(5) });
  const check = insurance.payments.create({ carrierName: 'Fondo Demo', amountCents: 12_000, receivedOn: ago(4), method: 'check', reference: 'A-1',
    claims: [{ claimId: claims[0], version: 2, paidCents: 8_000 }] }, 'Prova');
  const insured = deposits.candidates({ ...range, origin: 'insurance' }).items;
  assert.deepEqual(insured.map(item => [item.origin, item.amountCents]), [['claim', 4_000], ['carrier', 12_000]]);
  const slip = deposits.create({ date: today, items: pick(insured) }, 'Prova');
  assert.equal(slip.totalCents, 16_000);
  assert.deepEqual(insurance.payments.get(check.id).deposit, { id: slip.id, number: 1, date: today });
  assert.throws(() => insurance.payments.update(check.id, { version: 1, amountCents: 13_000 }), { status: 409 });
  assert.throws(() => insurance.payments.attach(check.id, { version: 1, date: today, claims: [{ claimId: claims[1], version: 3 }] }, 'Prova'), { status: 409 });

  pay(ada, 2_000, 1);
  const day = store.account.dailyClose.get(ago(1));
  store.account.dailyClose.create({ date: ago(1), version: day.version, deposits: [{ method: 'cash', amountCents: 2_000, reference: 'Vecchia distinta' }] }, actor);
  const listed = deposits.list(range);
  assert.deepEqual([listed.slips.length, listed.closures[0].deposits[0].reference], [1, 'Vecchia distinta']);
  assert.deepEqual(deposits.candidates(range).items.map(item => item.closed), [true]);
});

test('prints and emails the slip, with separate permissions for preparing and sending', async t => {
  const { store, person, pay } = start(t);
  const sent = [];
  let broken = false;
  const request = await serve(t, store, { billing: ['contabilita'], both: ['contabilita', 'reception'], desk: ['reception'] },
    { gateways: { email: { send: async message => { if (broken) throw new Error('giù'); sent.push(message); } } } });
  const call = (path, options) => request('/api/account/deposits' + path, options);
  const entry = pay(person('Ada'), 5_000, 2);
  assert.equal((await call('?from=' + ago(9) + '&to=' + today, { role: 'desk' })).status, 403);
  const { status, data } = await call('', { method: 'POST', body: { date: today, bankAccount: 'Banca Demo', items: [{ id: entry.id, source: 'entry' }] } });
  assert.equal(status, 201, JSON.stringify(data));
  const pdf = await call('/' + data.slip.id + '.pdf');
  assert.match(pdf.data.toString('latin1'), /^%PDF-1\.4[\s\S]*Distinta di versamento 1[\s\S]*Cassa Ada[\s\S]*50,00/);
  const email = '/' + data.slip.id + '/email';
  const body = { address: 'banca@example.test' };
  assert.equal((await call(email, { method: 'POST', body })).status, 403);
  assert.equal((await call(email, { method: 'POST', body, role: 'both' })).status, 409, 'the studio has no sender yet');
  store.studio.profile.save({ ...store.studio.profile.get(), name: 'Studio Prova', email: 'studio@example.test' });
  assert.equal((await call(email, { method: 'POST', body: { address: 'banca' }, role: 'both' })).status, 400);
  assert.equal((await call(email, { method: 'POST', body, role: 'both' })).data.slip.emails[0].address, 'banca@example.test');
  assert.match(sent[0].text, /Totale del versamento: 50,00 €/);
  broken = true;
  assert.equal((await call(email, { method: 'POST', body, role: 'both' })).status, 502);
  assert.equal((await call('/' + data.slip.id)).data.slip.emails.length, 1);
  assert.equal((await call('/' + data.slip.id + '?version=1', { method: 'DELETE' })).status, 200);
});
