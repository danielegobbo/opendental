import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';

// Dati sintetici: percentuali con decorrenza, conteggi approvati e conguagli.
const march = { from: '2026-03-01', to: '2026-03-31' };
const april = { from: '2026-04-01', to: '2026-04-30' };
const may = { from: '2026-05-01', to: '2026-05-31' };
function open(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'Europe/Rome' });
  t.after(() => store.close());
  const [rossi, verdi] = ['Dott. Rossi', 'Dott. Verdi'].map(name => store.availability.addProvider(name).id);
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Sintetica' }).id;
  const { compensation, payroll } = store.reports;
  const entry = (kind, amountCents, date, extra = {}) => store.account.add(patient, { kind, amountCents, date, label: 'Voce', ...extra });
  const rate = (effectiveFrom, bps, basis = 'production', id = rossi) => compensation.save({ version: compensation.get().version, effectiveFrom, providers: [{ id, bps, basis }] });
  const report = (range, type = 'payroll') => store.reports.run(type, { ...range, providers: [rossi] });
  const paid = (range, type) => report(range, type).totals.compensationCents;
  const proposal = range => payroll.get(range).proposals.find(item => item.providerId === rossi);
  const approve = range => payroll.approve({ providerId: rossi, ...range, version: proposal(range).version }, { name: 'Prova' });
  return { store, rossi, verdi, patient, compensation, payroll, entry, rate, report, paid, proposal, approve };
}

test('a percentage applies from its date, the rows add up and a wrong date can be removed', t => {
  const { rossi, compensation, entry, rate, report, paid } = open(t);
  entry('debit', 10_001, '2026-03-10', { providerId: rossi });
  entry('debit', 10_001, '2026-03-20', { providerId: rossi });
  rate('', 2_000);
  assert.equal(paid(march), 4_000);
  rate('2026-03-15', 3_000);
  for (const type of ['payroll', 'payroll-detail']) {
    const { rows, totals } = report(march, type);
    assert.deepEqual(rows.map(row => [row.percent, row.compensationCents]), [[20, 2_000], [30, 3_000]], type);
    assert.equal(totals.compensationCents, 5_000);
  }
  // Una data uguale a quella in vigore non aggiunge decorrenze; una percentuale vuota le interrompe.
  rate('2026-03-18', 3_000);
  const { history } = compensation.get().providers.find(({ id }) => id === rossi);
  assert.deepEqual(history.map(item => item.effectiveFrom), ['2026-03-15', '']);
  rate('2026-03-18', null);
  assert.deepEqual(report(march).rows.map(row => row.compensationCents), [2_000, null]);
  for (const effectiveFrom of ['2026-03-18', '2026-03-15']) compensation.save({ version: compensation.get().version, remove: [{ id: rossi, effectiveFrom }] });
  assert.equal(paid(march), 4_000);
  assert.throws(() => compensation.save({ version: compensation.get().version, remove: [{ id: rossi, effectiveFrom: '2026-03-15' }] }), /Decorrenza non trovata/);
  assert.throws(() => rate(undefined, 1_000), /da quando vale/);
  assert.throws(() => rate('2026-02-30', 1_000), /da quando vale/);
});

test('percentages of an earlier version keep applying to the past', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'agenda-compensi-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'agenda.sqlite');
  let store = createAgendaStore(file);
  const { id } = store.availability.addProvider('Dott. Rossi');
  store.close();
  const db = new DatabaseSync(file);
  db.exec(`DROP TABLE provider_compensation_rates;
    CREATE TABLE provider_compensation (provider_id TEXT PRIMARY KEY NOT NULL, bps INTEGER NOT NULL, basis TEXT NOT NULL) STRICT`);
  db.prepare("INSERT INTO provider_compensation VALUES (?, 4000, 'income')").run(id);
  db.close();
  for (let opening = 0; opening < 2; opening++) {
    store = createAgendaStore(file);
    const provider = store.reports.compensation.get().providers.find(item => item.id === id);
    assert.deepEqual([provider.bps, provider.basis, provider.history], [4_000, 'income', [{ effectiveFrom: '', bps: 4_000, basis: 'income' }]]);
    store.close();
  }
});

test('an approved period keeps its amounts and later changes become a settlement in the next one', t => {
  const { store, rossi, patient, payroll, entry, rate, report, paid, proposal, approve } = open(t);
  const charge = entry('debit', 10_000, '2026-03-10', { providerId: rossi });
  entry('debit', 20_000, '2026-04-10', { providerId: rossi });
  rate('', 2_000);
  const { version } = proposal(march);
  const first = approve(march);
  assert.equal(first.compensationCents, 2_000);
  assert.throws(() => payroll.approve({ providerId: rossi, ...march, version }), error => error.status === 409 && /già approvati/.test(error.message));

  // Percentuale cambiata per il passato: marzo resta com'era, la differenza è in aprile.
  rate('', 3_000);
  assert.equal(paid(march), 2_000);
  assert.deepEqual(report(march).rows.map(row => [row.percent, row.status]), [[20, 'Approvato']]);
  for (const type of ['payroll', 'payroll-detail']) {
    assert.deepEqual(report(april, type).rows.map(row => [row.date, row.status, row.compensationCents]), [['2026-04-01', 'Conguaglio', 1_000], ['2026-04-10', 'Aperto', 6_000]], type);
  }
  assert.equal(paid({ from: march.from, to: april.to }), 9_000);
  // Importi cambiati dopo la lettura: si approva solo quello che si è visto.
  const seen = proposal(april);
  assert.deepEqual([seen.settlementCents, seen.compensationCents], [1_000, 7_000]);
  entry('debit', 1_000, '2026-04-11', { providerId: rossi });
  assert.throws(() => payroll.approve({ providerId: rossi, ...april, version: seen.version }), error => error.status === 409 && /è cambiato/.test(error.message));
  const second = approve(april);
  assert.deepEqual([second.compensationCents, second.settlementCents], [7_300, 1_000]);
  assert.deepEqual([paid(april), paid(may)], [7_300, 0]);

  // Uno storno con data di maggio appartiene a maggio e non cambia i mesi approvati.
  store.account.reverse(patient, charge.id, { date: '2026-05-04', note: 'Errore' });
  assert.deepEqual([paid(march), paid(april), paid(may)], [2_000, 7_300, -3_000]);

  // Il conguaglio di aprile dipende da marzo: si annulla prima aprile.
  assert.throws(() => payroll.cancel(first.id, { reason: 'Prova' }), /annulla prima quello/);
  assert.throws(() => payroll.cancel(second.id, { reason: ' ' }), TypeError);
  assert.equal(payroll.cancel(second.id, { reason: 'Errore' }, { name: 'Prova' }).cancelReason, 'Errore');
  assert.equal(paid(april), 7_300);
  payroll.cancel(first.id, { reason: 'Errore' });
  assert.deepEqual([paid(march), paid(april)], [3_000, 6_300]);
  assert.equal(payroll.get(march).approvals.length, 2);
});

test('an income allocated after the approval is settled later, also with a gap between periods', t => {
  const { store, rossi, patient, entry, rate, report, paid, proposal, approve } = open(t);
  const debit = entry('debit', 10_000, '2026-03-02', { providerId: rossi });
  const own = entry('payment', 4_000, '2026-03-03', { method: 'cash' });
  const deposit = entry('payment', 6_000, '2026-03-04', { method: 'cash' });
  store.account.allocations.apply(patient, { paymentId: own.id, debitId: debit.id, amountCents: 4_000, expectedCents: 0 });
  rate('', 5_000, 'income');
  approve(march);
  store.account.allocations.apply(patient, { paymentId: deposit.id, debitId: debit.id, amountCents: 6_000, expectedCents: 0 });
  assert.deepEqual([paid(march), paid(april)], [2_000, 3_000]);
  const later = entry('debit', 1_000, '2026-05-20', { providerId: rossi });
  const last = entry('payment', 1_000, '2026-05-20', { method: 'cash' });
  store.account.allocations.apply(patient, { paymentId: last.id, debitId: later.id, amountCents: 1_000, expectedCents: 0 });
  // Aprile non è approvato: il conguaglio del 1° aprile resta aperto e passa a giugno.
  assert.match(proposal({ from: '2026-05-15', to: may.to }).block, /un mese alla volta/);
  assert.equal(approve(may).compensationCents, 500);
  const june = { from: '2026-06-01', to: '2026-06-30' };
  assert.deepEqual(report(june).rows.map(row => [row.date, row.status, row.collectedCents, row.compensationCents]), [['2026-06-01', 'Conguaglio', 6_000, 3_000]]);
  assert.equal(paid({ from: march.from, to: june.to }), 5_500);
});

test('only whole past months with a percentage can be approved', t => {
  const { store, rossi, entry, rate, proposal, payroll } = open(t);
  const today = store.reports.compensation.get().today;
  entry('debit', 10_000, '2026-03-02', { providerId: rossi });
  assert.match(proposal(march).block, /Nessun compenso/);
  rate('', 2_000);
  assert.equal(proposal(march).block, null);
  for (const range of [{ from: march.from, to: '2026-03-30' }, { from: '2026-03-02', to: march.to }, { from: '2026-02-01', to: march.to }]) {
    const { block, version } = proposal(range);
    assert.match(block, /un mese alla volta/);
    assert.throws(() => payroll.approve({ providerId: rossi, ...range, version }), { status: 409 });
  }
  entry('debit', 10_000, today, { providerId: rossi });
  assert.match(proposal({ from: today, to: today }).block, /periodi conclusi/);
  assert.throws(() => payroll.approve({ providerId: 'boh', ...march }), TypeError);
});

test('approving needs the tables permission and every provider; others read only their own approvals', async context => {
  const { store, rossi, verdi, entry, rate, proposal } = open(context);
  for (const providerId of [rossi, verdi]) entry('debit', 10_000, '2026-03-02', { providerId });
  rate('', 2_000);
  rate('', 2_000, 'production', verdi);
  const actor = { actor: { sub: 'capo', roles: ['amministratore'] }, source: 'local' };
  const group = store.access.groups.create({ name: 'Solo propri', permissions: ['patients:read', 'agenda:read', 'reports:read'] }, actor).after;
  store.access.users.create({ username: 'rossi', name: 'Rossi', groups: [group.id], providerId: rossi }, 'synthetic-hash', actor);
  const { sub } = store.access.users.list('local').find(item => item.username === 'rossi');
  let user;
  const server = createAgendaServer(store, { localAuth: { session: () => user } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const call = async (method, path = '', body) => {
    const response = await fetch(origin + '/api/reports/compensation' + path, { method, headers: { Origin: origin, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  };
  const query = '?from=2026-03-01&to=2026-03-31';
  const body = { providerId: rossi, ...march, version: proposal(march).version };
  for (const roles of [[group.id], ['contabilita']]) {
    user = { sub: roles[0] === group.id ? sub : 'conti', name: 'Prova', roles };
    assert.equal((await call('POST', '', body)).status, 403);
  }
  user = { sub: 'capo', name: 'Capo', roles: ['amministratore', 'contabilita'] };
  assert.equal((await call('POST', '', {})).status, 400);
  const created = await call('POST', '', body);
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const { proposals } = (await call('GET', query)).data;
  const other = proposals.find(item => item.providerId === verdi);
  assert.equal((await call('POST', '', { providerId: verdi, ...march, version: other.version })).status, 201);
  user = { sub, name: 'Rossi', roles: [group.id] };
  const own = await call('GET', query);
  assert.deepEqual(own.data.approvals.map(item => item.provider), ['Dott. Rossi']);
  assert.equal((await call('DELETE', '/' + created.data.id, { reason: 'Prova' })).status, 403);
  user = { sub: 'capo', name: 'Capo', roles: ['amministratore', 'contabilita'] };
  assert.equal((await call('DELETE', '/' + created.data.id, { reason: 'Prova' })).status, 200);
  assert.equal((await call('DELETE', '/' + created.data.id, { reason: 'Prova' })).status, 409);
  assert.ok(store.audit.page({}).events.some(event => event.targetId === created.data.id || event.target === created.data.id));
});

test('days, months and longer periods add up to the same monthly rounding', t => {
  const { store, rossi, patient, entry, rate, paid, approve } = open(t);
  const first = entry('debit', 10_001, '2026-03-10', { providerId: rossi });
  entry('debit', 10_001, '2026-03-11', { providerId: rossi });
  entry('debit', 10_001, '2026-04-10', { providerId: rossi });
  rate('', 5_000);
  const days = ['2026-03-10', '2026-03-11'].map(day => ({ from: day, to: day }));
  for (const type of ['payroll', 'payroll-detail']) {
    assert.deepEqual(days.map(range => paid(range, type)), [5_001, 5_000]);
    assert.deepEqual([paid(march, type), paid(april, type), paid({ from: march.from, to: april.to }, type)], [10_001, 5_001, 15_002]);
  }
  // Cambio di percentuale a metà mese: ogni percentuale ha il proprio progressivo.
  rate('2026-03-11', 3_000);
  assert.deepEqual([...days, march].map(range => paid(range)), [5_001, 3_000, 8_001]);
  approve(march);
  // Uno storno in un altro mese annulla esattamente il compenso del suo addebito.
  rate('2026-04-01', 5_000);
  store.account.reverse(patient, first.id, { date: '2026-05-04', note: 'Errore' });
  assert.deepEqual([paid(march), paid(april), paid(may)], [8_001, 5_001, -5_001]);
});

test('periods approved by an earlier version keep their amounts and settle the rounding', async context => {
  const directory = await mkdtemp(join(tmpdir(), 'agenda-compensi-'));
  const file = join(directory, 'agenda.sqlite');
  let store = createAgendaStore(file, { defaultTimeZone: 'Europe/Rome' });
  const rossi = store.availability.addProvider('Dott. Rossi').id;
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Sintetica' }).id;
  const days = ['2026-03-10', '2026-03-11'];
  for (const date of [...days, '2026-03-20']) store.account.add(patient, { kind: 'debit', amountCents: 10_001, date, label: 'Voce', providerId: rossi });
  store.reports.compensation.save({ version: 1, effectiveFrom: '', providers: [{ id: rossi, bps: 5_000, basis: 'production' }] });
  store.close();
  // Due giorni approvati separatamente, ciascuno arrotondato per conto proprio.
  const db = new DatabaseSync(file);
  for (const date of days) {
    db.prepare(`INSERT INTO compensation_approvals (id, provider_id, from_day, to_day, lines, settlement, compensation_cents, approved_at, approved_by)
      VALUES (?, ?, ?, ?, ?, '{}', 5001, '2026-03-12T10:00:00.000Z', 'Prova')`).run('conteggio-' + date, rossi, date, date, JSON.stringify([{ date, patientId: patient,
      billedCents: 10_001, adjustmentCents: 0, patientCents: 0, insuranceCents: 0, basis: 'production', bps: 5_000, baseCents: 10_001, compensationCents: 5_001 }]));
  }
  db.close();
  store = createAgendaStore(file, { defaultTimeZone: 'Europe/Rome' });
  context.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const { payroll } = store.reports;
  const report = store.reports.run('payroll', { ...march, providers: [rossi] });
  assert.deepEqual(report.rows.map(row => [row.date, row.status, row.compensationCents]), [['2026-03-10', 'Approvato', 5_001], ['2026-03-11', 'Approvato', 5_001],
    ['2026-03-12', 'Conguaglio', -1], ['2026-03-20', 'Aperto', 5_001]]);
  assert.equal(report.totals.compensationCents, 15_002);
  const rest = { from: '2026-03-12', to: march.to };
  const [{ version, block }] = payroll.get(rest).proposals;
  assert.equal(block, null);
  const approved = payroll.approve({ providerId: rossi, ...rest, version });
  assert.deepEqual([approved.compensationCents, approved.settlementCents], [5_000, -1]);
  assert.equal(store.reports.run('payroll', { ...march, providers: [rossi] }).totals.compensationCents, 15_002);
});
