import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { createEmailGateway } from '../communications/gateways.mjs';

function open(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  t.after(() => store.close());
  const patient = store.patientRegistry.register({ firstName: 'Tea', lastName: 'Strumenti', birthDate: '1980-01-01' });
  return { store, account: store.account, tools: store.account.tools, patient: patient.id };
}
const today = () => new Date().toISOString().slice(0, 10);
const debit = (account, patient, amountCents, date, label = 'Prestazione sintetica') =>
  account.add(patient, { kind: 'debit', amountCents, date, label });

test('quick charges post the codes of a definition at the listino price', t => {
  const { store, account, tools, patient } = open(t);
  const quick = tools.quickCharges();
  assert.deepEqual(quick.map(item => [item.id, item.codes]), [['visit', ['DEMO-VISITA']], ['hygiene', ['DEMO-IGIENE']]]);
  const definitions = store.studio.definitions;
  definitions.save('quick-charge', { name: 'Visita e igiene', position: 3, codes: ['DEMO-VISITA', 'DEMO-IGIENE'] });
  assert.throws(() => definitions.save('quick-charge', { name: 'Vuota', position: 4, codes: [] }), /codici/);
  assert.throws(() => definitions.save('quick-charge', { name: 'Ignota', position: 4, codes: ['NON-ESISTE'] }), /non è nel listino/);
  const combo = tools.quickCharges().find(item => item.name === 'Visita e igiene');
  const resolve = (code, context) => account.findActiveProcedure(code, context);
  const posted = tools.quickCharge(patient, { quickChargeId: combo.id, date: today() }, resolve);
  assert.deepEqual(posted.map(entry => [entry.procedureCode, entry.amountCents]), [['DEMO-VISITA', 4000], ['DEMO-IGIENE', 6000]]);
  assert.equal(account.get(patient).balanceCents, 10000);
  assert.throws(() => tools.quickCharge(patient, { quickChargeId: 'missing' }, resolve), { status: 404 });
});

test('repeating charges post each monthly due date once, until the stop date', t => {
  const { account, tools, patient } = open(t);
  const start = new Date(Date.now() - 70 * 86_400_000).toISOString().slice(0, 10);
  assert.throws(() => tools.createRepeating(patient, { procedureCode: 'NONE', startDate: start }), /prestazione/);
  tools.createRepeating(patient, { procedureCode: 'DEMO-IGIENE', startDate: start, amountCents: 2500, note: 'Mantenimento' });
  const [charge] = tools.listRepeating(patient);
  assert.ok(charge.pending >= 2 && charge.pending <= 3);
  assert.equal(charge.amountCents, 2500);
  const posted = tools.postRepeating(patient);
  assert.equal(posted.length, charge.pending);
  assert.equal(tools.postRepeating().length, 0);
  assert.equal(account.get(patient).balanceCents, 2500 * posted.length);
  assert.ok(account.get(patient).entries.every(entry => entry.label === 'Igiene (ricorrente)'));
  assert.equal(tools.stopRepeating(patient, charge.id, { version: 9 }), 'stale');
  assert.equal(tools.stopRepeating(patient, charge.id, { version: 1, stopDate: today() }), 'stopped');
  assert.equal(tools.listRepeating(patient)[0].nextDue, null);
});

test('a split payment covers several debits at once, and prepayments wait until applied', t => {
  const { account, tools, patient } = open(t);
  const a = debit(account, patient, 3000, today());
  const b = debit(account, patient, 5000, today());
  assert.throws(() => tools.splitPayment(patient, { amountCents: 4000, date: today(), label: 'Pagamento', method: 'cash',
    splits: [{ debitId: a.id, amountCents: 3000 }, { debitId: b.id, amountCents: 2000 }] }), /supera/);
  const paid = tools.splitPayment(patient, { amountCents: 6000, date: today(), label: 'Pagamento', method: 'cash',
    splits: [{ debitId: a.id, amountCents: 3000 }, { debitId: b.id, amountCents: 2000 }] });
  assert.deepEqual(account.allocations.list(patient).map(row => [row.debitId, row.amountCents]).sort(),
    [[a.id, 3000], [b.id, 2000]].sort());
  assert.ok(paid.receiptNumber);
  assert.throws(() => account.add(patient, { kind: 'debit', amountCents: 100, date: today(), label: 'x', prepayment: true }), /acconto/);
  const prepaid = account.add(patient, { kind: 'payment', amountCents: 10000, date: today(), label: 'Acconto', method: 'cash', prepayment: true });
  assert.equal(prepaid.prepayment, 1);
  assert.equal(tools.prepayments(patient).totalCents, 10000);
  // Applicato agli addebiti aperti: resta il residuo di b (3000).
  assert.equal(tools.applyPrepayments(patient), 3000);
  assert.equal(tools.prepayments(patient).totalCents, 7000);
});

test('walkout and limited or unpaid statements', t => {
  const { account, tools, patient } = open(t);
  const old = debit(account, patient, 2000, '2024-01-10', 'Visita vecchia');
  const day = today();
  const fresh = debit(account, patient, 4000, day, 'Visita di oggi');
  const payment = account.add(patient, { kind: 'payment', amountCents: 1500, date: day, label: 'Pagamento', method: 'cash' });
  account.allocations.apply(patient, { paymentId: payment.id, debitId: fresh.id, amountCents: 1500, expectedCents: 0 });
  const walkout = tools.walkout(patient, day, account.get(patient));
  assert.deepEqual([walkout.entries.length, walkout.chargesCents, walkout.creditsCents, walkout.balanceCents], [2, 4000, 1500, 4500]);
  const limited = tools.limitedStatement(account.get(patient), { entryIds: [old.id, payment.id] });
  assert.deepEqual([limited.mode, limited.entries.map(entry => entry.id), limited.totalCents], ['limited', [old.id, payment.id], 500]);
  assert.throws(() => tools.limitedStatement(account.get(patient), { entryIds: ['00000000-0000-4000-8000-000000000000'] }), { status: 404 });
  const unpaid = tools.limitedStatement(account.get(patient), { from: '2024-01-01', to: day, unpaidOnly: true });
  assert.deepEqual(unpaid.entries.map(entry => [entry.id, entry.openCents]), [[old.id, 2000], [fresh.id, 2500]]);
  assert.equal(unpaid.totalCents, 4500);
});

test('serves the tools and e-mails the statement through the gateway', async t => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  const sent = [];
  const fetchImpl = async (url, options) => {
    sent.push(JSON.parse(options.body));
    return new Response(null, { status: 202 });
  };
  const gateways = { email: createEmailGateway({ endpoint: 'https://mail.example.test/send', key: 'k', fetchImpl,
    from: () => store.studio.profile.get().email }) };
  const server = createAgendaServer(store, { gateways });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const send = (method, path, body) => fetch(origin + path, {
    method, headers: { Origin: origin, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const patient = store.patientRegistry.register({ firstName: 'Ugo', lastName: 'Posta', birthDate: '1980-01-01', email: 'ugo@example.test' });
  const base = '/api/patients/' + patient.id + '/account';
  const quick = await (await send('GET', base + '/quick-charges')).json();
  const charged = await send('POST', base + '/quick-charges', { quickChargeId: quick.quickCharges[0].id, date: today() });
  assert.equal(charged.status, 201);
  assert.equal((await charged.json()).account.balanceCents, 4000);
  const walkout = await (await send('GET', base + '/walkout?date=' + today())).json();
  assert.equal(walkout.chargesCents, 4000);
  const unpaid = await (await send('GET', base + '/statement?unpaid=1&from=2024-01-01&to=' + today())).json();
  assert.equal(unpaid.totalCents, 4000);
  const body = { from: '2024-01-01', to: today(), note: 'Grazie' };
  assert.equal((await send('POST', base + '/statement-email', body)).status, 409);
  store.studio.profile.save({ name: 'Studio Prova', email: 'studio@example.test', phone: '', version: store.studio.profile.get().version });
  const mailed = await send('POST', base + '/statement-email', body);
  assert.equal(mailed.status, 201);
  const thread = store.messages.thread(patient.id).messages;
  assert.equal(thread.at(-1).subject, 'Estratto conto');
  assert.match(thread.at(-1).body, /Saldo finale: 40,00 €/);
  const day = today().split('-').reverse().join('/');
  assert.equal(thread.at(-1).body.split('\n')[0], 'Estratto conto dal 01/01/2024 al ' + day);

  // L'e-mail segue la lingua di contatto del paziente, storni compresi.
  const lusa = store.patientRegistry.register({ firstName: 'Rui', lastName: 'Posta', birthDate: '1981-01-01', email: 'rui@example.test', preferredLanguage: 'pt-PT' });
  store.account.add(lusa.id, { kind: 'debit', amountCents: 5000, date: today(), label: 'Materiale sintetico' });
  const paid = store.account.add(lusa.id, { kind: 'payment', method: 'cash', amountCents: 2000, date: today(), label: 'Acconto sintetico' });
  store.account.reverse(lusa.id, paid.id, { note: 'Prova' });
  const latest = () => store.messages.thread(lusa.id).messages.at(-1);
  assert.equal((await send('POST', '/api/patients/' + lusa.id + '/account/statement-email', body)).status, 201);
  assert.equal(latest().subject, 'Extrato de conta');
  assert.deepEqual(latest().body.split('\n'), ['Extrato de conta de 01/01/2024 a ' + day, 'Rui Posta', '', 'Saldo inicial: 0,00 €',
    day + ' · Materiale sintetico · 50,00 €', day + ' · Acconto sintetico · -20,00 €', day + ' · Estorno: Acconto sintetico · 20,00 €',
    '', 'Saldo final: 50,00 €', '', 'Grazie']);
  assert.equal((await send('POST', '/api/patients/' + lusa.id + '/account/statement-email', { ...body, unpaidOnly: true })).status, 201);
  assert.match(latest().body, /^Débitos não pagos de 01\/01\/2024 a [\s\S]*Total a pagar: 50,00 €/);
  assert.equal((await send('POST', '/api/account/repeating-charges/post')).status, 201);
});
