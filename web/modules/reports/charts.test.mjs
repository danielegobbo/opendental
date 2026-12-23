import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { portuguese } from '../agenda/public/messages-pt.mjs';
import { chartPeriodRange, chartPeriodLabels, chartMetricLabels, chartTypeLabels, chartGroupingLabels, niceScale } from '../agenda/public/report-charts.mjs';
import { dayRange } from '../agenda/public/studio-zone.mjs';
import { attachReportCharts, chartCsv, readChartRange } from './charts.mjs';

const actor = { actor: { sub: 'capo', roles: ['amministratore'] }, source: 'local' };

async function startServer(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'Europe/Rome' });
  const localAuth = {
    session: request => {
      const [sub, roles] = (request.headers['x-user'] ?? '').split('|');
      return sub ? { sub, name: 'Test ' + sub, roles: roles.split(',') } : null;
    },
  };
  const server = createAgendaServer(store, { localAuth });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const call = async (user, path, { method = 'GET', body } = {}) => {
    const response = await fetch(origin + path, {
      method,
      headers: {
        Origin: origin,
        'x-user': user,
        ...(body && { 'Content-Type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      text,
      headers: response.headers,
      data: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text,
    };
  };
  return { store, call };
}

test('validates chart date ranges up to 366 days for day/week and 5 years for month/year', () => {
  assert.equal(readChartRange({ from: '2024-01-01', to: '2024-12-31', groupBy: 'day' }).from, '2024-01-01');
  assert.equal(readChartRange({ from: '2024-01-01', to: '2024-12-31', groupBy: 'week' }).from, '2024-01-01');
  assert.throws(() => readChartRange({ from: '2024-01-01', to: '2025-01-01', groupBy: 'day' }), /366 giorni/);
  assert.throws(() => readChartRange({ from: '2024-01-01', to: '2025-01-01', groupBy: 'week' }), /366 giorni/);

  assert.equal(readChartRange({ from: '2021-01-01', to: '2025-12-31', groupBy: 'month' }).from, '2021-01-01');
  assert.equal(readChartRange({ from: '2020-02-29', to: '2025-02-28', groupBy: 'year' }).from, '2020-02-29');
  assert.throws(() => readChartRange({ from: '2021-01-01', to: '2026-01-01', groupBy: 'month' }), /5 anni/);
  assert.throws(() => readChartRange({ from: '2020-02-29', to: '2025-03-01', groupBy: 'year' }), /5 anni/);
  assert.throws(() => readChartRange({ from: '2026-04-01', to: '2026-03-01', groupBy: 'month' }), /precede/);
});

test('computes production, patient/insurance income, open AR, new patients and broken appointments matching income reports', t => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'Europe/Rome' });
  t.after(() => store.close());
  const { charts } = store.reports;

  const [rossi, verdi, bianchi] = ['Dott. Rossi', 'Dott. Verdi', 'Dott. Bianchi'].map(name => store.availability.addProvider(name).id);
  const p1 = store.patientRegistry.register({ firstName: 'Ada', lastName: 'Uno' }, { name: 'Demo' }).id;
  const p2 = store.patientRegistry.register({ firstName: 'Ugo', lastName: 'Due' }, { name: 'Demo' }).id;
  store.carriers.save({ code: 'FONDO', name: 'Fondo Demo', address: 'Via Fondo 1' });
  const coverage = store.insurance.add(p1, { insurer: 'Fondo Demo', policy: 'P-1', coverageBps: 8000, validFrom: '2026-01-01' });

  const add = (who, body) => store.account.add(who, { label: 'Voce', ...body });
  const pay = (who, payment, debit, amountCents) =>
    store.account.allocations.apply(who, { paymentId: payment.id, debitId: debit.id, amountCents, expectedCents: 0 });

  // Gennaio: addebito 20.000 (Rossi), incasso paziente 5.000 -> credito aperto a fine gennaio = 15.000.
  const janDebit = add(p1, { kind: 'debit', amountCents: 20_000, date: '2026-01-15', providerId: rossi });
  const janPay = add(p1, { kind: 'payment', amountCents: 5_000, date: '2026-01-20', method: 'cash' });
  pay(p1, janPay, janDebit, 5_000);

  // Febbraio: addebito 10.000 (Verdi) stornato -> non conta; rettifica -3.000 (Verdi) -> produzione netta febbraio = -3.000 (negativa!).
  const cancelled = add(p2, { kind: 'debit', amountCents: 10_000, date: '2026-02-05', providerId: verdi });
  store.account.reverse(p2, cancelled.id, { date: '2026-02-06', note: 'Errore' });
  add(p2, { kind: 'adjustment', amountCents: 3_000, date: '2026-02-10', providerId: verdi, note: 'Sconto' });
  // P2 versa un acconto di 8.000 in febbraio: credito del paziente p2 non riduce il credito aperto di p1 (15.000)!
  add(p2, { kind: 'payment', amountCents: 8_000, date: '2026-02-12', method: 'card' });

  // Marzo: addebito 10.000 (Bianchi) su p1, pratica assicurativa pagata 6.000 + rimborso paziente 2.000 su janDebit (incasso pazienti netto marzo = -2.000).
  const marDebit = add(p1, { kind: 'debit', amountCents: 10_000, date: '2026-03-04', providerId: bianchi });
  const claim = store.insurance.createClaim(p1, { coverageId: coverage.id, entryIds: [marDebit.id] });
  store.insurance.changeClaimStatus(p1, claim, { action: 'send', version: 1 });
  store.insurance.payments.create({
    carrierName: 'Fondo Demo', amountCents: 6_000, receivedOn: '2026-03-10', method: 'transfer', groupId: 'default',
    claims: [{ claimId: claim, version: 2, paidCents: 6_000 }],
  }, 'Demo');
  add(p1, { kind: 'refund', amountCents: 2_000, date: '2026-03-15', method: 'cash', note: 'Rimborso', relatedEntryId: janDebit.id });

  // Trasferimento nel nucleo tra p2 (credito 11.000 = 8.000 pag + 3.000 rettifica) e p1 in marzo: 4.000 -> riduce il credito aperto di p1, NON è produzione né incasso!
  const home = store.patientHouseholds.create(p1);
  store.patientHouseholds.change(p1, { action: 'add', version: home.version, memberId: p2 });
  store.account.transfer(p2, { toPatientId: p1, amountCents: 4_000, date: '2026-03-20', note: 'Giroconto' });

  // Controllo produzione netta e incassi: devono coincidere esattamente con income-annual!
  const range = { from: '2026-01-01', to: '2026-03-31' };
  const incomeReport = store.reports.run('income-annual', range);
  const prodChart = charts.run({ ...range, metric: 'production', groupBy: 'month' });
  assert.deepEqual(prodChart.buckets, ['2026-01', '2026-02', '2026-03']);
  assert.deepEqual(prodChart.series[0].values, [20_000, -3_000, 10_000]);
  assert.equal(prodChart.total, incomeReport.totals.netCents);

  const incChart = charts.run({ ...range, metric: 'income', groupBy: 'month' });
  assert.deepEqual(incChart.series.map(s => [s.key, s.values]), [
    ['patient', [5_000, 8_000, -2_000]],
    ['insurance', [0, 0, 6_000]],
  ]);
  assert.equal(incChart.series[0].total, incomeReport.totals.patientCents);
  assert.equal(incChart.series[1].total, incomeReport.totals.insuranceCents);

  // Crediti aperti a fine mese:
  // - Fine gen: p1 = 15.000 -> 15.000
  // - Fine feb: p1 = 15.000, p2 = max(0, -11.000) = 0 -> 15.000
  // - Fine mar: p1 = 15.000 + 10.000 - 6.000 + 2.000 (rimborso) - 4.000 (trasferimento) = 17.000; p2 = max(0, -7.000) = 0 -> 17.000
  const arChart = charts.run({ ...range, metric: 'ar', groupBy: 'month' });
  assert.deepEqual(arChart.series[0].values, [15_000, 15_000, 17_000]);
  assert.equal(arChart.total, 17_000);
  // Il 5 febbraio l'addebito poi stornato è ancora aperto: ogni giorno coincide con l'anzianità dei crediti.
  const daily = charts.run({ from: '2026-02-04', to: '2026-02-07', metric: 'ar', groupBy: 'day' });
  assert.deepEqual(daily.series[0].values, [15_000, 25_000, 15_000, 15_000]);
  assert.deepEqual(daily.series[0].values, daily.buckets.map(asOf => store.reports.run('aging', { asOf }).totals.totalCents));

  // Suddivisione per operatore con serie principali (top 2) + Altri su produzione:
  // Rossi = 20.000, Bianchi = 10.000, Verdi = -3.000 -> top 2: Rossi, Bianchi; Verdi in Altri.
  const topProd = charts.run({ ...range, metric: 'production', groupBy: 'month', breakdown: 'providers', topN: 2 });
  assert.deepEqual(topProd.series.map(s => [s.label, s.total]), [
    ['Dott. Rossi', 20_000],
    ['Dott. Bianchi', 10_000],
    ['Altri', -3_000],
  ]);

  // Raggruppamento per settimana e anno:
  const weekProd = charts.run({ from: '2026-01-12', to: '2026-02-15', metric: 'production', groupBy: 'week' });
  assert.equal(weekProd.buckets[0], '2026-01-12');
  assert.equal(weekProd.total, 17_000);
  const yearProd = charts.run({ from: '2026-01-01', to: '2026-12-31', metric: 'production', groupBy: 'year' });
  assert.deepEqual([yearProd.buckets, yearProd.series[0].values], [['2026'], [27_000]]);

  // Nuovi pazienti registrati nello studio: i tre creati sopra risultano nella data odierna dello studio.
  const p3 = store.patientRegistry.register({ firstName: 'Eva', lastName: 'Fuso' }, { name: 'Demo' }).id;
  assert.ok(p3);
  const today = store.patients.today();
  const np = charts.run({ from: today, to: today, metric: 'new-patients', groupBy: 'day' });
  assert.equal(np.total, 3);

  // Appuntamenti mancati e disdetti: 22:30 UTC del 31 marzo = 00:30 del 1 aprile a Roma!
  const operatoryId = store.studio.operatories.list()[0].id;
  for (const day of ['2026-04-01', '2026-04-05', '2026-04-06']) {
    const { start, end } = dayRange(day, 'Europe/Rome');
    for (const providerId of [rossi, verdi]) {
      store.availability.addWindow({ kind: 'shift', providerId, operatoryId: null, startMinute: start, endMinute: end, reason: '', blocking: 1 });
    }
  }
  const bookBroken = (utcIso, providerId, brokenKind) => {
    const startMinute = Date.parse(utcIso) / 60_000;
    const { appointment } = store.save({ patientId: p1, patientName: 'Ada Uno', operatoryId, startMinute, pattern: 'XX', status: 'scheduled', providerId });
    store.save({ id: appointment.id, version: appointment.version, status: 'broken', brokenKind, brokenOutcome: 'kept' });
  };
  bookBroken('2026-03-31T22:30:00Z', rossi, 'missed'); // 1 aprile a Roma!
  bookBroken('2026-04-05T09:00:00Z', verdi, 'cancelled'); // 5 aprile
  bookBroken('2026-04-06T10:00:00Z', rossi, 'missed'); // 6 aprile

  const brokenApril = charts.run({ from: '2026-04-01', to: '2026-04-30', metric: 'broken', groupBy: 'month' });
  assert.deepEqual(brokenApril.series.map(s => [s.key, s.values]), [
    ['missed', [2]],
    ['cancelled', [1]],
  ]);
  const brokenMarch = charts.run({ from: '2026-03-01', to: '2026-03-31', metric: 'broken', groupBy: 'month' });
  assert.deepEqual(brokenMarch.series.map(s => s.total), [0, 0]);

  const brokenByProv = charts.run({ from: '2026-04-01', to: '2026-04-30', metric: 'broken', groupBy: 'month', breakdown: 'providers', topN: 1 });
  assert.deepEqual(brokenByProv.series.map(s => [s.label, s.total]), [['Dott. Rossi', 2], ['Altri', 1]]);

  // Esportazione CSV del grafico (valori negativi, formula-quoting, BOM per fogli di calcolo).
  const csv = chartCsv(prodChart, { spreadsheet: true });
  assert.match(csv, /^\uFEFFPeriodo;Produzione netta \(EUR\)\r\n2026-01;200,00\r\n2026-02;-30,00\r\n2026-03;100,00\r\nTotale;270,00\r\n$/);
});

test('counts new patients in the studio time zone across UTC midnight', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE studio_settings (id INTEGER PRIMARY KEY, time_zone TEXT NOT NULL) STRICT;
    INSERT INTO studio_settings (id, time_zone) VALUES (1, 'Europe/Rome');
    CREATE TABLE patient_registration_events (
      sequence INTEGER PRIMARY KEY,
      patient_id TEXT NOT NULL,
      action TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    ) STRICT;
    INSERT INTO patient_registration_events (patient_id, action, occurred_at) VALUES
      ('pat-1', 'created', '2026-03-31T22:30:00.000Z'),
      ('pat-2', 'created-after-duplicate-check', '2026-03-31T21:30:00.000Z'),
      ('pat-1', 'updated', '2026-04-01T10:00:00.000Z');
  `);
  const charts = attachReportCharts(db, { facts: () => [] });
  assert.equal(charts.run({ from: '2026-03-31', to: '2026-03-31', metric: 'new-patients', groupBy: 'day' }).total, 1);
  assert.equal(charts.run({ from: '2026-04-01', to: '2026-04-01', metric: 'new-patients', groupBy: 'day' }).total, 1);
});

test('enforces reports:all-providers, provider isolation, data:export, dashboard CRUD with 409 versioning and audit', async t => {
  const { store, call } = await startServer(t);
  const [rossi, verdi] = ['Dott. Rossi', 'Dott. Verdi'].map(name => store.availability.addProvider(name).id);
  const patient = store.patientRegistry.register({ firstName: 'Ada', lastName: 'Prova' }, { name: 'Demo' }).id;
  store.account.add(patient, { kind: 'debit', amountCents: 12_000, date: '2026-03-02', label: 'Igiene', providerId: rossi });
  store.account.add(patient, { kind: 'debit', amountCents: 25_000, date: '2026-03-03', label: 'Corona', providerId: verdi });
  const operatoryId = store.studio.operatories.list()[0].id;
  for (const day of ['2026-03-05', '2026-03-06']) {
    const baseMin = Date.parse(day + 'T00:00:00Z') / 60_000;
    for (const providerId of [rossi, verdi]) {
      store.availability.addWindow({ kind: 'shift', providerId, operatoryId: null, startMinute: baseMin, endMinute: baseMin + 1440, reason: '', blocking: 1 });
    }
  }
  const ap1 = store.save({ patientId: patient, patientName: 'Ada Prova', operatoryId, startMinute: Date.parse('2026-03-05T09:00:00Z') / 60_000, pattern: 'XX', status: 'scheduled', providerId: rossi }).appointment;
  store.save({ id: ap1.id, version: ap1.version, status: 'broken', brokenKind: 'missed', brokenOutcome: 'kept' });
  const ap2 = store.save({ patientId: patient, patientName: 'Ada Prova', operatoryId, startMinute: Date.parse('2026-03-06T09:00:00Z') / 60_000, pattern: 'XX', status: 'scheduled', providerId: verdi }).appointment;
  store.save({ id: ap2.id, version: ap2.version, status: 'broken', brokenKind: 'cancelled', brokenOutcome: 'kept' });

  const ownGroup = store.access.groups.create({ name: 'Solo propri grafici', permissions: ['reports:read'] }, actor).after;
  store.access.users.create({ username: 'rossi', name: 'Rossi', groups: [ownGroup.id], providerId: rossi }, 'synthetic-hash', actor);
  const rossiSub = store.access.users.list('local').find(u => u.username === 'rossi').sub;
  const ownUser = rossiSub + '|' + ownGroup.id;
  const unlinkedUser = 'senza|' + ownGroup.id;
  const builderUser = 'conti|contabilita';
  const adminUser = 'capo|amministratore';

  // File statici serviti dal server.
  assert.equal((await call(ownUser, '/report-charts.mjs')).status, 200);
  assert.equal((await call(ownUser, '/report-charts.css')).status, 200);

  // Senza reports:all-providers: solo i dati del proprio operatore, niente serie di tutto lo studio.
  const ownProd = await call(ownUser, '/api/reports/charts?metric=production&from=2026-03-01&to=2026-03-31&groupBy=month');
  assert.deepEqual([ownProd.status, ownProd.data.total, ownProd.data.series[0].label], [200, 12_000, 'Dott. Rossi']);
  assert.doesNotMatch(ownProd.text, /Verdi/);

  const ownBroken = await call(ownUser, '/api/reports/charts?metric=broken&from=2026-03-01&to=2026-03-31&groupBy=month');
  assert.deepEqual([ownBroken.status, ownBroken.data.total], [200, 1]);

  for (const studioMetric of ['ar', 'new-patients']) {
    const res = await call(ownUser, `/api/reports/charts?metric=${studioMetric}&from=2026-03-01&to=2026-03-31&groupBy=month`);
    assert.equal(res.status, 403, studioMetric);
  }
  assert.equal((await call(unlinkedUser, '/api/reports/charts?metric=production&from=2026-03-01&to=2026-03-31&groupBy=month')).status, 403);

  // Un gruppo che non può aprire il report con gli stessi dati non apre nemmeno il grafico.
  const current = (await call(adminUser, '/api/tables/reports')).data;
  const deny = (id, groups) => call(adminUser, '/api/tables/reports', { method: 'PUT', body: {
    version: current.version, defaults: current.defaults,
    reports: current.reports.map(({ label, ...report }) => ({ ...report, denied: report.id === id ? groups : report.denied })),
  } });
  assert.equal((await deny('income-annual', [ownGroup.id])).status, 200);
  assert.equal((await call(ownUser, '/api/reports/charts?metric=production&from=2026-03-01&to=2026-03-31&groupBy=month')).status, 403);
  current.version += 1;
  assert.equal((await deny('income-annual', [])).status, 200);

  // CSV richiede data:export.
  assert.equal((await call(ownUser, '/api/reports/charts.csv?metric=production&from=2026-03-01&to=2026-03-31&groupBy=month')).status, 403);
  const csvRes = await call(builderUser, '/api/reports/charts.csv?metric=production&from=2026-03-01&to=2026-03-31&groupBy=month&format=spreadsheet');
  assert.equal(csvRes.status, 200);
  assert.match(csvRes.text, /2026-03;370,00/);

  // Schede di grafici: lettura con reports:read, creazione/modifica/eliminazione con reports:build.
  const chartSpec = { title: 'Produzione mensile', metric: 'production', chartType: 'bar', groupBy: 'month', period: 'last-12-months', breakdown: 'providers', topN: 5 };
  assert.equal((await call(ownUser, '/api/reports/dashboards')).status, 200);
  assert.equal((await call(ownUser, '/api/reports/dashboards')).data.canBuild, false);
  assert.equal((await call(ownUser, '/api/reports/dashboards', { method: 'POST', body: { name: 'Vietata', charts: [chartSpec] } })).status, 403);

  // Massimo 6 grafici per scheda.
  const tooMany = await call(builderUser, '/api/reports/dashboards', {
    method: 'POST',
    body: { name: 'Troppi', charts: Array.from({ length: 7 }, () => chartSpec) },
  });
  assert.equal(tooMany.status, 400);

  const created = await call(builderUser, '/api/reports/dashboards', {
    method: 'POST',
    body: { name: 'Direzione', position: 1, charts: [chartSpec] },
  });
  assert.deepEqual([created.status, created.data.version, created.data.position], [201, 1, 1]);
  const dashId = created.data.id;

  // Nome duplicato (anche con maiuscole diverse) respinto 409.
  assert.equal((await call(builderUser, '/api/reports/dashboards', {
    method: 'POST',
    body: { name: 'direzione', charts: [chartSpec] },
  })).status, 409);

  // Modifica con versione corretta -> v2; versione superata -> 409.
  const updated = await call(builderUser, '/api/reports/dashboards/' + dashId, {
    method: 'PUT',
    body: { name: 'Direzione clinica', position: 2, charts: [chartSpec, { ...chartSpec, metric: 'income', chartType: 'stacked-bar', title: 'Incassi' }], version: 1 },
  });
  assert.deepEqual([updated.status, updated.data.version, updated.data.charts.length], [200, 2, 2]);

  const stale = await call(builderUser, '/api/reports/dashboards/' + dashId, {
    method: 'PUT',
    body: { name: 'Vecchia', position: 2, charts: [chartSpec], version: 1 },
  });
  assert.equal(stale.status, 409);

  // Chi ha solo reports:read vede la scheda salvata ma non può modificarla né eliminarla.
  const readList = await call(ownUser, '/api/reports/dashboards');
  assert.equal(readList.data.dashboards.length, 1);
  assert.equal((await call(ownUser, '/api/reports/dashboards/' + dashId, {
    method: 'PUT',
    body: { name: 'X', position: 0, charts: [chartSpec], version: 2 },
  })).status, 403);
  assert.equal((await call(ownUser, '/api/reports/dashboards/' + dashId, {
    method: 'DELETE',
    body: { version: 2 },
  })).status, 403);

  // Eliminazione con versione superata -> 409; corretta -> 200.
  assert.equal((await call(builderUser, '/api/reports/dashboards/' + dashId, { method: 'DELETE', body: { version: 1 } })).status, 409);
  assert.equal((await call(builderUser, '/api/reports/dashboards/' + dashId, { method: 'DELETE', body: { version: 2 } })).status, 200);

  // Audit con valori prima e dopo.
  const auditEvents = (await call(adminUser, '/api/audit?operation=reports:build')).data.events;
  const putEvent = auditEvents.find(e => e.targetId === dashId && e.changes?.name?.[0] === 'Direzione');
  assert.ok(putEvent);
  assert.deepEqual(putEvent.changes.name, ['Direzione', 'Direzione clinica']);
  assert.deepEqual(putEvent.changes.position, [1, 2]);
  assert.ok(putEvent.changes.charts[0] && putEvent.changes.charts[1]);
});

test('computes readable scales with negative values, quick period ranges and complete translations without duplicate keys', async () => {
  const mixed = niceScale(-3200, 8400, 5);
  assert.ok(mixed.min <= -3200 && mixed.max >= 8400);
  assert.ok(mixed.ticks.includes(0));

  const negOnly = niceScale(-1500, 0, 5);
  assert.ok(negOnly.min <= -1500 && negOnly.max === 0 && negOnly.ticks.includes(0));

  const zero = niceScale(0, 0, 5);
  assert.ok(zero.min === 0 && zero.max > 0);

  assert.deepEqual(chartPeriodRange('last-30-days', '2026-03-31'), { from: '2026-03-02', to: '2026-03-31' });
  assert.deepEqual(chartPeriodRange('last-12-months', '2026-03-15'), { from: '2025-04-01', to: '2026-03-15' });
  assert.deepEqual(chartPeriodRange('last-5-years', '2026-03-15'), { from: '2022-01-01', to: '2026-03-15' });

  // Verifica traduzioni e assenza di chiavi duplicate in messages-pt.mjs.
  const required = [
    ...Object.values(chartMetricLabels),
    ...Object.values(chartTypeLabels),
    ...Object.values(chartGroupingLabels),
    ...Object.values(chartPeriodLabels),
    'Grafici', 'Scheda di grafici', 'Grafico singolo', 'Nuova scheda', 'Modifica scheda', 'Elimina scheda',
    'Nome della scheda', 'Salva scheda', 'Aggiungi alla scheda', 'Mostra grafico', 'Scarica SVG', 'Scarica CSV',
    'Crediti aperti', 'Incassi dei pazienti', 'Incassi delle compagnie', 'Mancati', 'Disdetti', 'Altri',
    'Senza operatore', 'Incassi non imputati', 'Alla fine del periodo', 'Legenda del grafico',
    'Passa sul grafico o usa i tasti freccia per leggere i valori.', 'Seleziona almeno una serie dalla legenda.',
  ];
  for (const label of required) {
    assert.ok(Object.hasOwn(portuguese, label), 'manca la traduzione: ' + label);
  }
  const source = await readFile(new URL('../agenda/public/messages-pt.mjs', import.meta.url), 'utf8');
  const seen = new Set();
  for (const match of source.matchAll(/^\s*"((?:[^"\\]|\\.)+)":/gm)) {
    const key = JSON.parse('"' + match[1] + '"');
    assert.ok(!seen.has(key), 'chiave duplicata in messages-pt.mjs: ' + key);
    seen.add(key);
  }
});
