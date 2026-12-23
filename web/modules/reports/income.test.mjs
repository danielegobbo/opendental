import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { analyticsCsv } from './analytics.mjs';

// Dati sintetici: due operatori, addebiti con e senza operatore, rettifiche, rimborsi, compagnie e compensi.
const march = { from: '2026-03-01', to: '2026-03-31' };
const april = { from: '2026-04-01', to: '2026-04-30' };
function open(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'Europe/Rome' });
  t.after(() => store.close());
  const [rossi, verdi] = ['Dott. Rossi', 'Dott. Verdi'].map(name => store.availability.addProvider(name).id);
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Sintetica' }).id;
  const entry = (body, who = patient) => store.account.add(who, { label: 'Voce', ...body });
  const run = (type, params = {}) => store.reports.run(type, { ...march, ...params });
  const row = (report, provider) => report.rows.find(item => item.provider === provider);
  return { store, rossi, verdi, patient, entry, run, row };
}
const pay = (store, patient, payment, debit, amountCents) =>
  store.account.allocations.apply(patient, { paymentId: payment.id, debitId: debit.id, amountCents, expectedCents: 0 });
const compensate = (store, providers, effectiveFrom = '') => store.reports.compensation.save({ version: store.reports.compensation.get().version, effectiveFrom, providers });

test('the provider written on a movement wins; adjustments, refunds and unallocated income are kept apart', t => {
  const { store, rossi, verdi, patient, entry, run, row } = open(t);
  // Prestazione di Rossi in Cartella, poi riassegnata a Verdi sul movimento.
  store.account.createProcedure({ code: 'IGI', label: 'Igiene', priceCents: 10_000 });
  const done = store.clinical.addProcedure(patient, { code: 'IGI', label: 'Igiene', date: '2026-03-02', tooth: '16', surfaces: '', quantity: 1, status: 'done', providerId: rossi });
  assert.ok(done);
  const manual = entry({ kind: 'debit', amountCents: 20_000, date: '2026-03-03', providerId: verdi });
  entry({ kind: 'debit', amountCents: 5_000, date: '2026-03-04' });
  entry({ kind: 'adjustment', amountCents: 2_000, date: '2026-03-05', note: 'Sconto', relatedEntryId: manual.id });
  const payment = entry({ kind: 'payment', amountCents: 12_000, date: '2026-03-06', method: 'cash' });
  pay(store, patient, payment, manual, 9_000);
  entry({ kind: 'refund', amountCents: 1_000, date: '2026-03-07', method: 'cash', note: 'Rimborso', relatedEntryId: manual.id });
  const cancelled = entry({ kind: 'debit', amountCents: 99_000, date: '2026-03-08', providerId: rossi });
  store.account.reverse(patient, cancelled.id, { date: '2026-03-09', note: 'Errore' });

  // Addebito e storno nello stesso mese si annullano anche nel numero di addebiti.
  const report = run('providers');
  const charged = store.account.get(patient).entries.filter(item => item.procedureCode === 'IGI').length;
  const verdiRow = row(report, 'Dott. Verdi');
  assert.deepEqual([verdiRow.charges, verdiRow.billedCents, verdiRow.adjustmentCents, verdiRow.netCents, verdiRow.patientCents], [1, 20_000, -2_000, 18_000, 8_000]);
  assert.equal(row(report, 'Dott. Rossi').billedCents, charged * 10_000);
  assert.equal(row(report, 'Senza operatore').billedCents, 5_000);
  assert.equal(row(report, 'Incassi non imputati').collectedCents, 3_000);
  assert.equal(report.totals.collectedCents, 11_000);

  // Le viste partono dalle stesse voci: stessi totali, anche con un filtro.
  for (const providers of [[], [verdi], [rossi, 'unassigned'], ['unallocated']]) {
    const [first, ...others] = ['income-daily', 'income-monthly', 'income-annual', 'providers'].map(type => run(type, { providers }).totals);
    for (const other of others) for (const key of ['billedCents', 'adjustmentCents', 'patientCents', 'insuranceCents']) assert.equal(other[key], first[key], key + providers);
  }
  assert.deepEqual(run('providers', { providers: [verdi] }).rows.map(item => item.provider), ['Dott. Verdi']);
  assert.throws(() => run('providers', { providers: ['boh'] }), /Operatore non disponibile/);
  assert.equal(run('income-monthly').rows.length, 31);
  assert.deepEqual(run('income-annual', { from: '2026-02-15', to: '2026-04-02' }).rows.map(item => [item.period, item.adjustmentCents]), [['2026-02', 0], ['2026-03', -2_000], ['2026-04', 0]]);
});

test('a payment split between providers gives one line each and a voided service leaves no income', t => {
  const { store, rossi, verdi, patient, entry, run, row } = open(t);
  const [first, second] = [rossi, verdi].map(providerId => entry({ kind: 'debit', amountCents: 10_000, date: '2026-03-02', providerId }));
  const payment = entry({ kind: 'payment', amountCents: 20_000, date: '2026-03-03', method: 'cash' });
  pay(store, patient, payment, first, 10_000);
  pay(store, patient, payment, second, 10_000);
  const lines = run('income-daily').rows.filter(item => item.patientCents);
  assert.deepEqual(lines.map(item => [item.provider, item.patientCents, item.patient, item.patientId]).sort(),
    [['Dott. Rossi', 10_000, 'Sintetica Ada', patient], ['Dott. Verdi', 10_000, 'Sintetica Ada', patient]]);
  store.account.notPerformed(patient, first.id, { date: '2026-03-04', note: 'Non eseguita', method: 'cash' });
  const report = run('providers');
  assert.deepEqual([row(report, 'Dott. Rossi').billedCents, row(report, 'Dott. Rossi').collectedCents], [0, 0]);
  // Pagamento tornato non imputato e rimborso si annullano.
  assert.equal(row(report, 'Incassi non imputati').collectedCents, 0);
  assert.equal(report.totals.collectedCents, 10_000);
});

test('insurance income is separate from patient income and follows the provider of the claimed charge', t => {
  const { store, rossi, entry, run, row } = open(t);
  store.carriers.save({ code: 'FONDO', name: 'Fondo Demo', address: 'Via Fondo 1, Milano' });
  const { id } = store.patientRegistry.register({ firstName: 'Ida', lastName: 'Pratica', birthDate: '1980-01-01', address: 'Via Prova 1', postalCode: '20100', city: 'Milano' }, { name: 'Prova' });
  const coverage = store.insurance.add(id, { insurer: 'Fondo Demo', policy: 'POL-1', coverageBps: 8000, validFrom: '2026-01-01' });
  const debit = store.account.recordCompletedCharge(id, { code: 'DEMO-VISITA', label: 'Visita', date: '2026-03-02', quantity: 1, unitCents: 10_000 });
  store.account.update(id, debit.id, { version: 1, providerId: rossi });
  const claim = store.insurance.createClaim(id, { coverageId: coverage.id, entryIds: [debit.id] });
  store.insurance.changeClaimStatus(id, claim, { action: 'send', version: 1 });
  store.insurance.payments.create({ carrierName: 'Fondo Demo', amountCents: 6_000, receivedOn: '2026-03-10', method: 'transfer', groupId: 'default',
    claims: [{ claimId: claim, version: 2, paidCents: 6_000 }] }, 'Prova');
  const own = entry({ kind: 'payment', amountCents: 4_000, date: '2026-03-11', method: 'cash' }, id);
  pay(store, id, own, debit, 4_000);
  const { patientCents, insuranceCents, collectedCents } = row(run('providers'), 'Dott. Rossi');
  assert.deepEqual([patientCents, insuranceCents, collectedCents], [4_000, 6_000, 10_000]);
  // Pagamento della compagnia stornato e pratica riaperta: marzo resta com'era, anche se la pratica non è più collegata.
  const received = store.account.get(id).entries.find(item => item.kind === 'payment' && item.amountCents === 6_000);
  store.account.reverse(id, received.id, { date: '2026-04-02', note: 'Errore' });
  const [{ id: paymentId }] = store.insurance.payments.list(march);
  const registered = store.insurance.payments.get(paymentId);
  store.insurance.payments.detach(paymentId, { version: registered.version, reopen: true, claims: [{ claimId: claim, version: registered.claims[0].version }] }, 'Prova');
  assert.equal(row(run('providers'), 'Dott. Rossi').insuranceCents, 6_000);
  assert.equal(row(run('providers', april), 'Dott. Rossi').insuranceCents, -6_000);
  assert.deepEqual(store.reports.run('payment-list', { ...april, values: { source: ['insurance'] } }).rows.map(item => [item.insurer, item.amountCents]), [['Fondo Demo', -6_000]]);
});

test('net production joins an adjustment to its charge only inside the period', t => {
  const { rossi, verdi, entry, run } = open(t);
  const charge = entry({ kind: 'debit', amountCents: 10_000, date: '2026-03-02', providerId: rossi });
  entry({ kind: 'adjustment', amountCents: 1_000, date: '2026-03-20', note: 'Sconto', relatedEntryId: charge.id });
  entry({ kind: 'adjustment', amountCents: 500, date: '2026-03-21', note: 'Altro operatore', relatedEntryId: charge.id, providerId: verdi });
  const lines = params => run('net-production', params).rows.map(item => [item.provider, item.billedCents, item.adjustmentCents, item.netCents]);
  assert.deepEqual(lines(), [['Dott. Rossi', 10_000, -1_000, 9_000], ['Dott. Verdi', 0, -500, -500]]);
  assert.deepEqual(lines({ from: '2026-03-10' }), [['Dott. Rossi', 0, -1_000, -1_000], ['Dott. Verdi', 0, -500, -500]]);
  assert.equal(run('net-production').totals.netCents, run('income-monthly').totals.netCents);
});

test('scheduled production and the shift goal follow the day production of the Agenda', t => {
  const { store, rossi, patient, entry, run, row } = open(t);
  const current = store.availability.providers().find(item => item.id === rossi);
  store.availability.saveProvider({ ...current, hourlyGoalCents: 10_000 });
  const minute = hour => Date.parse('2026-03-16T00:00:00Z') / 60_000 + hour * 60;
  store.availability.addWindow({ kind: 'shift', providerId: rossi, operatoryId: null, startMinute: minute(8), endMinute: minute(12), reason: '', blocking: 1 });
  const plan = store.treatment.create(patient, { title: 'Restauri', lines: [{ code: 'DEMO-RESTAURO', tooth: '16', priority: 'normal', quantity: 1 }] });
  store.treatment.accept(patient, { planId: plan.id, version: 1 });
  const visit = store.save({ patientId: patient, patientName: 'Demo', status: 'scheduled', pattern: 'XXXX', operatoryId: 'chair-a', startMinute: minute(9), providerId: rossi }).appointment;
  store.workflow.assign(visit.id, visit.version, plan.id);
  entry({ kind: 'debit', amountCents: 10_000, date: '2026-03-16', providerId: rossi });
  const report = run('providers');
  const { scheduledCents, expectedCents, goalCents, goalPercent } = row(report, 'Dott. Rossi');
  assert.ok(scheduledCents > 0);
  assert.deepEqual([expectedCents, goalCents, goalPercent], [10_000 + scheduledCents, 40_000, 25]);
  assert.ok(report.columns.some(column => column.key === 'goalCents'));
  const day = run('income-monthly').rows.find(item => item.period === '2026-03-16');
  assert.deepEqual([day.scheduledCents, day.goalCents], [scheduledCents, 40_000]);
  assert.ok(!run('providers', { from: '2026-04-01', to: '2026-04-30' }).columns.some(column => column.key === 'goalCents'));
});

test('compensation uses the chosen basis and its rows always add up to the rounded total', t => {
  const { store, rossi, verdi, patient, entry, run } = open(t);
  const other = store.patients.create({ firstName: 'Ugo', lastName: 'Prova' }).id;
  // Tre giorni da 1,01 € al 33,33%: arrotondando ogni riga il totale sarebbe 1,02 €, quello corretto è 1,01 €.
  for (const date of ['2026-03-02', '2026-03-03', '2026-03-04']) entry({ kind: 'debit', amountCents: 101, date, providerId: rossi }, date.endsWith('3') ? other : patient);
  const debit = entry({ kind: 'debit', amountCents: 10_000, date: '2026-03-05', providerId: verdi });
  const payment = entry({ kind: 'payment', amountCents: 4_000, date: '2026-03-06', method: 'cash' });
  pay(store, patient, payment, debit, 4_000);
  assert.deepEqual(run('payroll').rows.map(item => item.compensationCents), [null, null, null, null, null]);
  assert.deepEqual(run('payroll').compensation, []);
  compensate(store, [{ id: rossi, bps: 3333, basis: 'production' }, { id: verdi, bps: 5000, basis: 'income' }]);
  for (const type of ['payroll', 'payroll-detail']) {
    const report = run(type);
    const total = name => report.rows.filter(item => item.provider === name).reduce((sum, item) => sum + item.compensationCents, 0);
    assert.deepEqual([total('Dott. Rossi'), total('Dott. Verdi')], [Math.round(303 * 0.3333), 2_000], type);
    assert.equal(report.totals.compensationCents, 2_101);
    assert.deepEqual(report.compensation.map(({ baseCents }) => baseCents), [303, 4_000]);
  }
  assert.ok(run('payroll-detail').rows.every(item => item.patient && item.patientId));
  assert.ok(run('payroll').rows.every(item => !('patientId' in item)));
  assert.match(analyticsCsv(run('payroll'), { spreadsheet: true }), /33,33/);
});

test('the compensation settings check their values and version', t => {
  const { store, rossi } = open(t);
  const { compensation } = store.reports;
  for (const item of [{ bps: 0 }, { bps: 10_001 }, { bps: 1.5 }, { basis: 'boh' }, { id: 'boh' }]) {
    assert.throws(() => compensate(store, [{ id: rossi, bps: 100, basis: 'production', ...item }]), TypeError);
  }
  compensate(store, [{ id: rossi, bps: 4_000, basis: 'income' }]);
  assert.throws(() => compensation.save({ version: 1, providers: [] }), error => error.status === 409);
  compensate(store, [{ id: rossi, bps: null, basis: 'income' }]);
  assert.equal(compensation.get().providers.find(({ id }) => id === rossi).bps, null);
});

test('a person without the dedicated permission sees only their own lines and cannot read the percentages', async context => {
  const { store, rossi, verdi, entry } = open(context);
  for (const providerId of [rossi, verdi]) entry({ kind: 'debit', amountCents: 10_000, date: '2026-03-02', providerId });
  compensate(store, [rossi, verdi].map(id => ({ id, bps: 4_000, basis: 'production' })));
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
  const call = async (path, body) => {
    const response = await fetch(origin + path, { headers: { Origin: origin, ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { method: 'PUT', body: JSON.stringify(body) }) });
    return { status: response.status, text: await response.text() };
  };
  user = { sub, name: 'Rossi', roles: [group.id] };
  for (const type of ['income-daily', 'income-monthly', 'income-annual', 'providers', 'net-production', 'payroll', 'payroll-detail']) {
    const { status, text } = await call(`/api/reports?type=${type}&from=2026-03-01&to=2026-03-31&include=providers&provider=${verdi}`);
    assert.equal(status, 200, type + text);
    assert.doesNotMatch(text, /Verdi/, type);
    assert.equal(JSON.parse(text).totals.billedCents, 10_000, type);
  }
  assert.equal((await call('/api/tables/compensation')).status, 403);
  assert.doesNotMatch((await call('/api/reports/options')).text, /4000/);
  user = { sub: 'capo', name: 'Capo', roles: ['amministratore'] };
  const { version, providers } = JSON.parse((await call('/api/tables/compensation')).text);
  const body = { version, effectiveFrom: '', providers: providers.map(({ id }) => ({ id, bps: 2_500, basis: 'income' })) };
  assert.equal((await call('/api/tables/compensation', body)).status, 200);
  assert.equal((await call('/api/tables/compensation', body)).status, 409);
  // Con la scelta di più operatori i totali sono la somma dei due.
  user = { sub: 'conti', name: 'Conti', roles: ['contabilita'] };
  const both = JSON.parse((await call(`/api/reports?type=providers&from=2026-03-01&to=2026-03-31&provider=${rossi}&provider=${verdi}`)).text);
  assert.deepEqual([both.rows.length, both.totals.billedCents], [2, 20_000]);
});

const sums = ({ totals }) => [totals.billedCents, totals.adjustmentCents, totals.patientCents, totals.insuranceCents];

test('a reversal counts on its own date with the attributes of the original, like the daily close', t => {
  const { store, rossi, verdi, patient, entry, run, row } = open(t);
  const charge = entry({ kind: 'debit', amountCents: 10_000, date: '2026-03-30', providerId: rossi });
  const other = entry({ kind: 'debit', amountCents: 6_000, date: '2026-03-30', providerId: verdi });
  const discount = entry({ kind: 'adjustment', amountCents: 500, date: '2026-03-30', note: 'Sconto', providerId: rossi });
  const payment = entry({ kind: 'payment', amountCents: 9_000, date: '2026-03-31', method: 'cash' });
  pay(store, patient, payment, charge, 5_000);
  pay(store, patient, payment, other, 3_000);
  const refund = entry({ kind: 'refund', amountCents: 700, date: '2026-03-31', method: 'card', note: 'Reso' });
  const before = run('providers');
  for (const [item, date] of [[payment, '2026-04-02'], [discount, '2026-04-03'], [refund, '2026-04-04'], [charge, '2026-04-05']]) store.account.reverse(patient, item.id, { date, note: 'Errore' });

  // Marzo non cambia; aprile ha gli stessi importi con segno opposto, per gli stessi operatori.
  const [closed, next] = [run('providers'), run('providers', april)];
  assert.deepEqual(closed.rows.filter(item => item.provider !== 'Incassi non imputati'), before.rows.filter(item => item.provider !== 'Incassi non imputati'));
  assert.deepEqual([sums(closed), sums(next)], [[16_000, -500, 8_300, 0], [-10_000, 500, -8_300, 0]]);
  assert.deepEqual(['Dott. Rossi', 'Dott. Verdi', 'Incassi non imputati'].map(name => row(next, name).patientCents), [-5_000, -3_000, -300]);
  assert.deepEqual([row(closed, 'Dott. Rossi').charges, row(next, 'Dott. Rossi').charges], [1, -1]);
  assert.deepEqual(sums(run('providers', { from: march.from, to: april.to })), [6_000, 0, 0, 0]);
  for (const type of ['income-daily', 'income-monthly', 'income-annual']) assert.deepEqual(sums(run(type, april)), sums(next), type);
  assert.deepEqual(run('net-production', april).rows.map(item => [item.date, item.provider, item.netCents]), [['2026-04-03', 'Dott. Rossi', 500], ['2026-04-05', 'Dott. Rossi', -10_000]]);
  assert.deepEqual(sums(run('income-daily', { ...april, providers: [verdi] })), [0, 0, -3_000, 0]);

  // Stessi totali giornalieri della chiusura di cassa, per metodo.
  const methods = new Map(run('payments').rows.map(item => [item.method, item.netCents]));
  assert.deepEqual([methods.get('Contanti'), methods.get('Carta')], [9_000, -700]);
  for (const date of ['2026-03-31', '2026-04-02', '2026-04-04']) {
    const close = store.account.dailyClose.get(date).totals.reduce((sum, item) => sum + Number(item.netCents), 0);
    const day = { from: date, to: date };
    assert.equal(run('payments', day).totals.netCents, close, date);
    assert.equal(run('income-daily', day).totals.collectedCents, close, date);
    assert.equal(Number(store.reports.get(day).totals.receivedCents), close, date);
  }
  const list = store.reports.run('payment-list', { ...april, values: { method: ['cash'] } });
  assert.deepEqual(list.rows.map(item => [item.label, item.amountCents]).sort((a, b) => a[1] - b[1]), [['Storno: Voce', -5_000], ['Storno: Voce', -3_000], ['Storno: Voce', -1_000]]);
  assert.match(analyticsCsv(run('income-daily', april), { spreadsheet: true }), /Totale;;;;-100,00;5,00;-83,00;0,00/);
});

test('the CSV holds every line while the screen stops at 5,000', async t => {
  // Archivio su file e movimenti inseriti in una sola transazione da un'altra connessione: uno per uno richiederebbero mezzo minuto.
  const directory = await mkdtemp(join(tmpdir(), 'agenda-csv-'));
  const file = join(directory, 'agenda.sqlite');
  const store = createAgendaStore(file);
  const db = new DatabaseSync(file);
  t.after(async () => {
    db.close();
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Sintetica' }).id;
  store.account.add(patient, { kind: 'debit', amountCents: 100, date: '2026-03-02', label: 'Voce' });
  const run = (type, params) => store.reports.run(type, { ...march, ...params });
  const fields = db.prepare('PRAGMA table_info(account_entries)').all().map(({ name }) => name).filter(name => name !== 'id').join(', ');
  const copy = db.prepare(`INSERT INTO account_entries (id, ${fields}) SELECT ?, ${fields} FROM account_entries LIMIT 1`);
  const add = count => {
    db.exec('BEGIN');
    for (let index = 0; index < count; index++) copy.run(randomUUID());
    db.exec('COMMIT');
  };
  for (const [count, total, truncated] of [[4_998, 4_999, false], [1, 5_000, false], [1, 5_001, true]]) {
    add(count);
    for (const type of ['income-daily', 'net-production']) {
      const screen = run(type);
      assert.deepEqual([screen.rows.length, screen.truncated, screen.totals.billedCents], [Math.min(total, 5_000), truncated, total * 100], type);
      for (const spreadsheet of [false, true]) {
        const lines = analyticsCsv(run(type, { full: true }), { spreadsheet }).trim().split('\r\n');
        assert.equal(lines.length, total + 2);
        assert.ok(lines.at(-1).includes(spreadsheet ? (total + ',00') : String(total * 100)), lines.at(-1));
      }
    }
  }
});
