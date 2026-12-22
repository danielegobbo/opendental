import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { addDays, today as studioToday } from '../agenda/public/studio-zone.mjs';

// Pagamenti delle compagnie, operazioni su più pratiche e prestazioni senza pratica, con dati sintetici.
const today = studioToday('UTC');
const ago = days => addDays(today, -days);
const actor = { name: 'Prova' };
const pdf = Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64');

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
  const { insurance } = store;
  store.carriers.save({ code: 'FONDO', name: 'Fondo Demo', address: 'Via Fondo 1, Milano' });
  const person = (firstName, { insurer = 'Fondo Demo', policy = 'POL-1', ...extra } = {}) => {
    const id = store.patientRegistry.register({ firstName, lastName: 'Pratica', birthDate: '1980-01-01', address: 'Via Prova 1', postalCode: '20100', city: 'Milano', ...extra }, actor).id;
    const coverage = insurance.add(id, { insurer, policy, coverageBps: 8000, validFrom: ago(300) });
    return { id, coverageId: coverage.id };
  };
  const charge = (who, amountCents, days = 20) => store.account.recordCompletedCharge(who.id, { code: 'DEMO-VISITA', label: 'Visita', date: ago(days), quantity: 1, unitCents: amountCents });
  const claim = (who, amountCents, { send = true } = {}) => {
    const id = insurance.createClaim(who.id, { coverageId: who.coverageId, entryIds: [charge(who, amountCents).id] });
    if (send) insurance.changeClaimStatus(who.id, id, { action: 'send', version: 1 });
    return id;
  };
  const read = (who, id) => insurance.listClaims(who.id, { details: true }).find(item => item.id === id);
  return { store, insurance, payments: insurance.payments, tools: insurance.tools, person, charge, claim, read };
}

test('one carrier payment pays several claims, balances to its total and records the income by method', t => {
  const { store, payments, person, claim, read } = start(t);
  const [ada, bea] = [person('Ada'), person('Bea', { insurer: 'Altra Cassa' })];
  const [first, second] = [claim(ada, 10_000), claim(bea, 5_000)];
  assert.deepEqual(payments.candidates({ carrier: 'fondo' }).claims.map(item => item.id), [first]);
  assert.deepEqual(payments.candidates({ name: 'pratica  bea' }).claims.map(item => item.id), [second]);
  assert.deepEqual(payments.candidates({ number: second.slice(0, 8).toUpperCase() }).claims.map(item => item.id), [second]);

  const body = { carrierName: 'Fondo Demo', amountCents: 12_000, receivedOn: ago(2), method: 'transfer', reference: 'BON-7', note: 'Liquidazione', groupId: 'default' };
  assert.throws(() => payments.create({ ...body, claims: [{ claimId: first, version: 2, paidCents: 8_000 }, { claimId: second, version: 2, paidCents: 5_000 }] }, 'Prova'), { status: 409 });
  assert.equal(read(ada, first).status, 'sent', 'all or nothing');
  assert.equal(payments.list({ from: ago(5), to: today }).length, 0);
  for (const wrong of [{ amountCents: 0 }, { receivedOn: addDays(today, 1) }, { method: 'nessuno' }, { groupId: 'nessuno' }, { issuedOn: today }]) {
    assert.throws(() => payments.create({ ...body, ...wrong }, 'Prova'), { status: 400 });
  }

  let payment = payments.create({ ...body, claims: [{ claimId: first, version: 2, paidCents: 8_000 }] }, 'Prova');
  assert.deepEqual([payment.claimCount, payment.attachedCents, payment.differenceCents], [1, 8_000, 4_000]);
  assert.equal(payments.list({ from: ago(5), to: today, state: 'open' }).length, 1);
  assert.equal(payments.list({ from: ago(5), to: today, carrier: 'altra' }).length, 0);
  const income = store.account.get(ada.id).entries.find(entry => entry.kind === 'payment');
  assert.deepEqual([income.amountCents, income.date, income.method, income.receiptNumber], [8_000, ago(2), 'transfer', undefined]);
  assert.throws(() => payments.update(payment.id, { version: payment.version, amountCents: 7_000 }), { status: 409 });
  assert.throws(() => payments.remove(payment.id, payment.version), { status: 409 });

  payment = payments.attach(payment.id, { version: payment.version, date: today, claims: [{ claimId: second, version: 2, paidCents: 4_000 }] }, 'Prova');
  assert.equal(payment.differenceCents, 0);
  assert.equal(payments.list({ from: ago(5), to: today, state: 'balanced' }).length, 1);
  assert.throws(() => payments.attach(payment.id, { version: 1, date: today, claims: [{ claimId: second, version: 3, paidCents: 1 }] }, 'Prova'), { status: 409 });

  // Scollegare e riaprire storna l'incasso; scollegare soltanto lascia la pratica pagata e di nuovo collegabile.
  payment = payments.detach(payment.id, { version: payment.version, reopen: true, claims: [{ claimId: first, version: read(ada, first).version }] }, 'Prova');
  assert.deepEqual([read(ada, first).status, read(ada, first).paidCents, store.account.get(ada.id).balanceCents], ['sent', undefined, 10_000]);
  assert.deepEqual(read(ada, first).history.map(item => item.action), ['send', 'pay', 'reopen']);
  payment = payments.detach(payment.id, { version: payment.version, claims: [{ claimId: second, version: read(bea, second).version }] }, 'Prova');
  assert.equal(read(bea, second).status, 'paid');
  assert.deepEqual(payments.candidates({ includePaid: true }).claims.map(item => item.id), [first, second]);
  payment = payments.attach(payment.id, { version: payment.version, date: today, claims: [{ claimId: second, version: read(bea, second).version }] }, 'Prova');
  assert.equal(payment.attachedCents, 4_000);
  assert.equal(store.account.get(bea.id).entries.filter(entry => entry.kind === 'payment').length, 1, 'no second income');

  payment = payments.addFile(payment.id, { name: 'liquidazione.pdf', contentBase64: pdf }, 'Prova');
  assert.equal(payments.file(payment.id, payment.files[0].id).name, 'liquidazione.pdf');
  assert.throws(() => payments.addFile(payment.id, { name: 'pagina.html', contentBase64: pdf }, 'Prova'), { status: 400 });
  assert.equal(payments.removeFile(payment.id, payment.files[0].id).payment.files.length, 0);
});

test('checks the missing data, changes many claims at once, undoes the submission and keeps its history', t => {
  const { insurance, tools, person, claim, read } = start(t);
  const [ada, bea] = [person('Ada'), person('Bea', { insurer: 'Senza Scheda', policy: '', birthDate: '', address: '' })];
  const [ready, lacking] = [claim(ada, 10_000, { send: false }), claim(bea, 5_000, { send: false })];
  assert.deepEqual(read(ada, ready).missing, ['Operatore della prestazione']);
  assert.deepEqual(read(bea, lacking).missing, ['Data di nascita', 'Indirizzo del paziente', 'Numero di polizza', 'Compagnia in anagrafica', 'Operatore della prestazione']);
  const items = [{ id: ready, version: 1 }, { id: lacking, version: 1 }];
  const stopped = tools.changeMany({ action: 'send', items }, 'Prova');
  assert.deepEqual([stopped.changed, stopped.failed.map(item => item.missing.length)], [[], [1, 5]]);
  assert.deepEqual(tools.changeMany({ action: 'send', items, force: true }, 'Prova').changed, [ready, lacking]);
  assert.equal(insurance.worklist({ status: 'sent', carrier: 'senza', sentFrom: today, sentTo: today }).length, 1);
  assert.equal(insurance.worklist({ status: 'sent', sentTo: ago(1) }).length, 0);
  assert.equal(insurance.worklist({ status: 'sent', number: ready.slice(0, 8), name: 'ada' })[0].id, ready);

  insurance.changeClaimStatus(ada.id, ready, { action: 'schedule-followup', version: 2, dueDate: today, note: 'Sentire' });
  const undone = tools.changeMany({ action: 'undo-send', items: [{ id: ready, version: 3 }, { id: lacking, version: 1 }] }, 'Prova');
  assert.deepEqual([undone.changed, undone.failed.length], [[ready], 1]);
  const draft = read(ada, ready);
  assert.deepEqual([draft.status, draft.sentAt, draft.followups[0].closedAt !== null], ['draft', undefined, true]);
  assert.deepEqual(draft.history.map(({ action, actor: who }) => [action, who]), [['send', 'Prova'], ['undo-send', 'Prova']]);

  const [first, second] = tools.printable([ready, lacking]);
  assert.deepEqual([first.lines.length, first.carrierAddress, second.lastName], [1, 'Via Fondo 1, Milano', 'Pratica']);
  assert.deepEqual(tools.labels([ready, lacking, ready]), { labels: [{ name: 'Fondo Demo', address: 'Via Fondo 1, Milano', claims: 1 }], without: ['Senza Scheda'] });
  assert.throws(() => tools.printable([]), { status: 400 });
});

test('lists the charges of covered patients without a claim', t => {
  const { store, insurance, person, charge, claim } = start(t);
  const ada = person('Ada');
  claim(ada, 10_000);
  const open = charge(ada, 3_000, 5);
  const voided = charge(ada, 900, 5);
  store.account.reverse(ada.id, voided.id, { note: 'Errore', date: today });
  const alone = store.patientRegistry.register({ firstName: 'Ugo', lastName: 'Privato' }, actor).id;
  store.account.add(alone, { kind: 'debit', amountCents: 700, date: ago(5), label: 'Visita' });
  const run = () => store.reports.run('unclaimed-procedures', { from: ago(30), to: today });
  assert.deepEqual([run().rows.map(row => [row.id, row.insurer]), run().totals.amountCents], [[[open.id, 'Fondo Demo']], 3_000]);
  insurance.createClaim(ada.id, { coverageId: ada.coverageId, entryIds: [open.id] });
  assert.equal(run().rows.length, 0);
});

test('serves carrier payments and claim batches with their own permissions', async t => {
  const { store, person, claim } = start(t);
  const call = await serve(t, store, { billing: ['contabilita'], desk: ['reception'] });
  const id = claim(person('Ada'), 10_000);
  const base = '/api/insurance/payments';
  assert.equal((await call(base + '?from=' + ago(9) + '&to=' + today, { role: 'desk' })).status, 403);
  assert.equal((await call(base + '?from=ieri&to=' + today)).status, 400);
  const created = await call(base, { method: 'POST', body: { carrierName: 'Fondo Demo', amountCents: 8_000, receivedOn: today, claims: [{ claimId: id, version: 2, paidCents: 8_000 }] } });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const path = base + '/' + created.data.payment.id;
  assert.equal((await call(path + '/files', { method: 'POST', body: { name: 'eob.pdf', contentBase64: pdf } })).status, 201);
  const { data } = await call(path);
  const file = await call(path + '/files/' + data.payment.files[0].id);
  assert.match(file.headers['content-disposition'], /^attachment/);
  assert.equal((await call('/api/insurance/claims/print', { method: 'POST', body: { ids: [id] } })).data.claims[0].firstName, 'Ada');
  assert.equal((await call('/api/insurance/claims/labels', { method: 'POST', body: { ids: [id] }, role: 'desk' })).status, 403);
  assert.equal((await call('/api/insurance/claims/status', { method: 'POST', body: { action: 'pay', items: [{ id, version: 3 }] } })).status, 400);
  const outcome = await call('/api/insurance/claims/status', { method: 'POST', body: { action: 'undo-send', items: [{ id, version: 3 }] } });
  assert.equal(outcome.data.failed.length, 1);
  assert.equal((await call('/api/reports?type=unclaimed-procedures&from=' + ago(9) + '&to=' + today)).status, 200);
});

test('keeps the carrier payments of a locked accounting period unchanged', t => {
  const { store, insurance } = start(t);
  const values = { carrierName: 'Fondo Demo', amountCents: 10_000, receivedOn: ago(5) };
  const payment = insurance.payments.create(values, 'Prova');
  store.studio.settings.save({ ...store.studio.settings.get(), lockDate: ago(5) }, { today });
  assert.throws(() => insurance.payments.create(values, 'Prova'), { status: 409 });
  assert.throws(() => insurance.payments.update(payment.id, { note: 'Altra', version: payment.version }), { status: 409 });
  assert.throws(() => insurance.payments.remove(payment.id, payment.version), { status: 409 });
  assert.equal(insurance.payments.create({ ...values, receivedOn: ago(4) }, 'Prova').receivedOn, ago(4));
});
