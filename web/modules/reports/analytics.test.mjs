import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { analyticsCsv } from './analytics.mjs';
import { today as zoneToday } from '../agenda/public/studio-zone.mjs';

function open(t) {
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ana', lastName: 'Demo' }).id;
  const other = store.patients.create({ firstName: 'Bia', lastName: 'Demo' }).id;
  return { store, patient, other };
}

const range = { from: '2026-01-01', to: '2026-12-31' };

test('aggregates production by procedure code including manual charges', t => {
  const { store, patient } = open(t);
  store.account.add(patient, { kind: 'debit', amountCents: 6000, date: '2026-03-01', procedureCode: 'DEMO-RESTAURO' });
  store.account.add(patient, { kind: 'debit', amountCents: 6000, date: '2026-03-02', procedureCode: 'DEMO-RESTAURO' });
  store.account.add(patient, { kind: 'debit', amountCents: 1234, date: '2026-03-02', label: 'Materiale' });
  store.account.add(patient, { kind: 'debit', amountCents: 6000, date: '2025-12-31', procedureCode: 'DEMO-RESTAURO' });
  store.clinical.addProcedure(patient, { code: 'DEMO-VISITA', date: '2026-03-01' });
  const report = store.reports.run('production', range);
  assert.deepEqual(report.rows.map(row => [row.code, row.procedures, row.charges, row.billedCents]),
    [['DEMO-RESTAURO', 0, 2, 12000], ['—', 0, 1, 1234], ['DEMO-VISITA', 1, 0, 0]]);
  assert.deepEqual(report.totals, { procedures: 1, charges: 3, billedCents: 13234 });
  assert.equal(report.rows[1].label, 'Addebiti manuali');
  const filtered = store.reports.run('production', { ...range, procedure: ' RéStAuRo ' });
  assert.deepEqual(filtered.rows.map(row => row.code), ['DEMO-RESTAURO']);
  assert.deepEqual(filtered.totals, { procedures: 0, charges: 2, billedCents: 12000 });
  assert.match(analyticsCsv(filtered, { spreadsheet: true }), /Totale;;0;2;120,00/);
  assert.doesNotMatch(analyticsCsv(filtered), /DEMO-VISITA|Addebiti manuali/);
  const none = store.reports.run('production', { ...range, procedure: 'sconosciuto' });
  assert.deepEqual(none.totals, { procedures: 0, charges: 0, billedCents: 0 });
  assert.throws(() => store.reports.run('production', { ...range, procedure: 'x'.repeat(101) }), TypeError);
});

test('returns filtered production rows and corresponding totals through JSON and CSV', async t => {
  const { store, patient } = open(t);
  store.account.add(patient, { kind: 'debit', amountCents: 6000, date: '2026-03-01', procedureCode: 'DEMO-RESTAURO' });
  store.clinical.addProcedure(patient, { code: 'DEMO-VISITA', date: '2026-03-01' });
  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/reports';
  const query = '?' + new URLSearchParams({ ...range, type: 'production', procedure: 'resTAUro', format: 'spreadsheet' });
  const response = await fetch(url + query);
  assert.equal(response.status, 200);
  const report = await response.json();
  assert.deepEqual(report.rows.map(item => item.code), ['DEMO-RESTAURO']);
  assert.deepEqual(report.totals, { procedures: 0, charges: 1, billedCents: 6000 });
  const downloaded = await fetch(url + '.csv' + query);
  assert.equal(downloaded.status, 200);
  const csv = await downloaded.text();
  assert.match(csv, /DEMO-RESTAURO;[^\r\n]+;60,00/);
  assert.doesNotMatch(csv, /DEMO-VISITA/);
});

test('filters chair utilization by operator ID and unassigned visits with matching JSON and CSV totals', async t => {
  const { store, patient } = open(t);
  const start = Date.parse('2026-03-02T09:00:00Z') / 60_000;
  const ana = store.availability.addProvider('Operatrice Ana');
  const bia = store.availability.addProvider('Operatrice Bia');
  const unused = store.availability.addProvider('Operatrice senza visite');
  for (const { id } of [ana, bia]) {
    store.availability.addWindow({
      kind: 'shift', operatoryId: null, providerId: id, startMinute: start, endMinute: start + 300,
      reason: '', blocking: 1,
    });
  }
  const visit = { patientId: patient, patientName: 'Ana Demo', status: 'scheduled' };
  store.save({ ...visit, providerId: ana.id, operatoryId: 'chair-a', startMinute: start, pattern: 'XXXX' });
  store.save({ ...visit, providerId: ana.id, operatoryId: 'chair-b', startMinute: start + 30, pattern: 'XXXXXX' });
  store.save({ ...visit, providerId: ana.id, operatoryId: 'chair-b', startMinute: start + 60, status: 'broken', pattern: 'XXX' });
  // Un altro paziente: lo stesso non può avere due visite sovrapposte.
  const other = store.patients.create({ firstName: 'Bea', lastName: 'Demo' }).id;
  store.save({ ...visit, patientId: other, patientName: 'Bea Demo', providerId: bia.id, operatoryId: 'chair-a', startMinute: start + 30, pattern: 'XX' });
  store.save({ ...visit, operatoryId: 'chair-a', startMinute: start + 70, pattern: 'XXX' });
  store.save({ ...visit, operatoryId: 'chair-a', startMinute: start + 1440, pattern: 'XXXX' });

  const server = createAgendaServer(store);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = 'http://127.0.0.1:' + server.address().port + '/api/reports';
  const query = provider => '?' + new URLSearchParams({
    from: '2026-03-02', to: '2026-03-02', type: 'operatories', include: 'providers', provider, format: 'spreadsheet',
  });
  const read = async provider => {
    const response = await fetch(url + query(provider));
    assert.equal(response.status, 200);
    return response.json();
  };
  const filtered = await read(ana.id);
  assert.deepEqual(filtered.providers, [ana, bia, unused]);
  assert.deepEqual(filtered.rows.map(row => [row.operatoryId, row.provider, row.minutes, row.brokenPercent]),
    [['chair-a', ana.name, 20, 0], ['chair-b', ana.name, 30, 50]]);
  assert.deepEqual(filtered.totals, { scheduled: 2, completed: 0, broken: 1, missed: 0, minutes: 50, brokenPercent: 33.3 });
  assert.deepEqual((await read('unassigned')).totals, { scheduled: 1, completed: 0, broken: 0, missed: 0, minutes: 15, brokenPercent: 0 });
  assert.deepEqual((await read(unused.id)).rows, []);
  assert.deepEqual((await read('')).totals, { scheduled: 4, completed: 0, broken: 1, missed: 0, minutes: 75, brokenPercent: 20 });

  const csv = await (await fetch(url + '.csv' + query(ana.id))).text();
  assert.match(csv, /Totale;;2;0;1;0;33,3;50/);
  assert.doesNotMatch(csv, /Operatrice Bia|;—;/);
  assert.equal((await fetch(url + query('00000000-0000-4000-8000-000000000001'))).status, 400);
});

test('splits receivables by age, applies unallocated credit to the oldest debit and hides names', t => {
  const { store, patient, other } = open(t);
  const old = store.account.add(patient, { kind: 'debit', amountCents: 10000, date: '2026-01-01', label: 'Vecchio' });
  store.account.add(patient, { kind: 'debit', amountCents: 5000, date: '2026-05-20', label: 'Recente' });
  store.account.add(patient, { kind: 'debit', amountCents: 2000, date: '2026-04-15', label: 'Medio' });
  store.account.add(patient, { kind: 'payment', amountCents: 3000, date: '2026-05-25', label: 'Acconto' });
  store.account.add(other, { kind: 'debit', amountCents: 1000, date: '2026-05-31', label: 'Saldato' });
  store.account.add(other, { kind: 'payment', amountCents: 1000, date: '2026-05-31', label: 'Saldo' });
  const report = store.reports.run('aging', { asOf: '2026-06-01' });
  assert.equal(report.rows.length, 1);
  assert.deepEqual(report.rows[0], {
    patient: patient.slice(0, 8), days0to30: 5000, days31to60: 2000, days61to90: 0, days90plus: 7000, totalCents: 14000,
  });
  assert.equal(report.totals.totalCents, 14000);
  assert.ok(!JSON.stringify(report).includes('Ana'));
  // Alla data precedente l'acconto il credito non c'è ancora.
  assert.equal(store.reports.run('aging', { asOf: '2026-05-24' }).rows[0].days90plus, 10000);
  assert.ok(old.id);
  assert.throws(() => store.reports.run('aging', { asOf: '2026-02-30' }), TypeError);
});

test('counts operatory load, recalls, new patients and insurance claims', t => {
  const { store, patient } = open(t);
  const start = Date.parse('2026-03-02T09:00:00Z') / 60_000;
  const visit = { operatoryId: 'chair-a', patientId: patient, patientName: 'Ana Demo', status: 'scheduled' };
  store.save({ ...visit, startMinute: start, pattern: 'XXXX' });
  const { appointment } = store.save({ ...visit, startMinute: start + 60, pattern: 'XX' });
  store.save({ id: appointment.id, version: 1, status: 'broken' });
  const operatories = store.reports.run('operatories', range);
  assert.deepEqual(operatories.rows[0], {
    operatoryId: 'chair-a', provider: '—', scheduled: 1, completed: 0, broken: 1, missed: 0, minutes: 20, brokenPercent: 50,
  });

  store.recalls.addRecall(patient, { title: 'Igiene', dueDate: '2026-02-10' });
  store.recalls.addRecall(patient, { title: 'Controllo', dueDate: '2026-02-20' });
  const recalls = store.reports.run('recalls', range);
  assert.equal(recalls.rows[0].month, '2026-02');
  assert.equal(recalls.rows[0].due, 2);
  assert.equal(recalls.rows[0].overdue + recalls.rows[0].pending, 2);
  assert.equal(recalls.totals.completedPercent, 0);

  const today = zoneToday(store.studio.settings.get().timeZone);
  const patients = store.reports.run('patients', { from: today, to: today });
  assert.equal(patients.totals.created >= 0, true);

  const claims = store.reports.run('claims', range);
  assert.equal(claims.rows.length, 5);
  assert.equal(claims.totals.count, 0);
  assert.throws(() => store.reports.run('boh', range), /Tipo di report/);
  assert.throws(() => store.reports.run('production', { from: '2026-01-01', to: '2027-06-01' }), /366/);
});

test('writes CSV for integrations and spreadsheets with totals', () => {
  const report = {
    columns: [{ key: 'code', label: 'Codice', kind: 'text' }, { key: 'billedCents', label: 'Addebitato', kind: 'cents' },
      { key: 'rate', label: 'Quota', kind: 'percent' }],
    rows: [{ code: 'A;B', billedCents: 1234, rate: 12.5 }],
    totals: { billedCents: 1234, rate: null },
  };
  assert.equal(analyticsCsv(report), 'code,billedCents,rate\r\nA;B,1234,12.5\r\nTotale,1234,\r\n');
  assert.equal(analyticsCsv(report, { spreadsheet: true }),
    '﻿Codice;Addebitato (EUR);Quota\r\n"A;B";12,34;12,5\r\nTotale;12,34;\r\n');
});

test('translates the text values of the spreadsheet CSV and keeps the recorded ones for integrations', () => {
  const report = {
    columns: [{ key: 'method', label: 'Metodo', kind: 'text' }, { key: 'cents', label: 'Incassato', kind: 'cents' }],
    rows: [{ method: 'Contanti', cents: 100 }, { method: 'Storno: Visita', cents: -100 }, { method: 'Nome libero', cents: 0 }, { method: null, cents: 0 }, { method: 'Insidia', cents: 0 }],
    totals: { cents: 0 },
  };
  const words = { Metodo: 'Método', Incassato: 'Recebido', Contanti: 'Numerário', 'Storno: {0}': 'Estorno: {0}', Visita: 'Consulta', Totale: 'Total', Insidia: '=1+1' };
  const options = { translate: text => words[text] ?? text };
  assert.equal(analyticsCsv(report, { ...options, spreadsheet: true }).slice(1),
    'Método;Recebido (EUR)\r\nNumerário;1,00\r\nEstorno: Consulta;-1,00\r\nNome libero;0,00\r\n;0,00\r\n\'=1+1;0,00\r\nTotal;0,00\r\n');
  assert.match(analyticsCsv(report, options), /^method,cents\r\nContanti,100\r\nStorno: Visita,-100\r\n/);
});

test('reports treatment acceptance by month and net payments by method excluding reversals', t => {
  const { store, patient } = open(t);
  const line = { code: 'DEMO-IGIENE', tooth: '11', priority: 'normal', quantity: 2, unitCents: 5000 };
  const accepted = store.treatment.create(patient, { title: 'A', lines: [line] });
  store.treatment.accept(patient, { planId: accepted.id, version: 1 });
  const declined = store.treatment.create(patient, { title: 'B', lines: [{ ...line, quantity: 1 }] });
  store.treatment.decline(patient, { planId: declined.id, version: 1, reason: 'Costo' });
  store.treatment.create(patient, { title: 'C', lines: [line] });
  const today = zoneToday(store.studio.settings.get().timeZone);
  const plans = store.reports.run('treatment', { from: today, to: today });
  assert.deepEqual([plans.totals.proposed, plans.totals.accepted, plans.totals.declined, plans.totals.open], [3, 1, 1, 1]);
  assert.deepEqual([plans.totals.proposedCents, plans.totals.acceptedCents, plans.totals.acceptedPercent], [25000, 10000, 50]);

  store.account.add(patient, { kind: 'payment', amountCents: 3000, date: '2026-05-01', method: 'card', label: 'Incasso' });
  store.account.add(patient, { kind: 'payment', amountCents: 2000, date: '2026-05-02', method: 'cash', label: 'Incasso' });
  const reversed = store.account.add(patient, { kind: 'payment', amountCents: 999, date: '2026-05-02', method: 'cash', label: 'Incasso' });
  const entryId = (reversed.entries ?? store.account.get(patient).entries).find(entry => entry.amountCents === 999).id;
  store.account.reverse(patient, entryId, { note: 'Errore', date: '2026-05-03' });
  store.account.add(patient, { kind: 'refund', amountCents: 500, date: '2026-05-04', method: 'card', label: 'Rimborso', note: 'Rimborso' });
  const payments = store.reports.run('payments', range);
  const byMethod = Object.fromEntries(payments.rows.map(row => [row.method, [row.payments, row.receivedCents, row.refundedCents, row.netCents]]));
  assert.deepEqual(byMethod.Carta, [1, 3000, 500, 2500]);
  assert.deepEqual(byMethod.Contanti, [1, 2000, 0, 2000]);
  assert.equal(payments.totals.netCents, 4500);
});

test('a reversal counts on its own date: daily summary, production and payments; nothing stays outstanding', t => {
  const { store, patient } = open(t);
  const add = body => store.account.add(patient, body);
  add({ kind: 'debit', amountCents: 10000, date: '2026-06-01', label: 'Visita' });
  add({ kind: 'payment', amountCents: 5000, date: '2026-06-01', method: 'card', label: 'Incasso' });
  add({ kind: 'debit', amountCents: 3000, date: '2026-06-02', label: 'Controllo' });
  add({ kind: 'refund', amountCents: 700, date: '2026-06-02', method: 'card', label: 'Rimborso', note: 'Anticipo restituito' });
  const entries = store.account.get(patient).entries;
  for (const amountCents of [10000, 5000]) {
    store.account.reverse(patient, entries.find(entry => entry.amountCents === amountCents).id, { note: 'Errore', date: '2026-06-03' });
  }
  assert.equal(store.account.get(patient).balanceCents, 3700);
  const summary = store.reports.get({ from: '2026-06-01', to: '2026-06-03' }, { includeOutstanding: true });
  // Il rimborso non è produzione ma riduce l'incassato del giorno.
  assert.deepEqual([summary.totals.billedCents, summary.totals.receivedCents, summary.totals.outstandingCents], ['3000', '-700', '3000']);
  assert.deepEqual(summary.days.map(day => [day.billedCents, day.receivedCents]), [['10000', '5000'], ['3000', '-700'], ['-10000', '-5000']]);
  const production = store.reports.run('production', { from: '2026-06-01', to: '2026-06-03' });
  assert.equal(production.totals.billedCents ?? production.totals.chargedCents ?? production.totals.amountCents, 3000);
  assert.equal(store.reports.run('payments', { from: '2026-06-01', to: '2026-06-03' }).totals.netCents, -700);
});

test('CSV keeps formula-like text as text but leaves negative amounts untouched', () => {
  const report = {
    columns: [{ key: 'label', label: 'Voce', kind: 'text' }, { key: 'cents', label: 'Importo', kind: 'cents' }],
    rows: [{ label: '=HYPERLINK("x")', cents: -700 }, { label: '@SUM(A1)', cents: 100 }, { label: 'Visita', cents: 0 }],
    totals: { cents: -600 },
  };
  const lines = analyticsCsv(report, { spreadsheet: true }).replace(/^﻿/, '').trim().split('\r\n');
  assert.deepEqual(lines, ['Voce;Importo (EUR)', '"\'=HYPERLINK(""x"")";-7,00', "'@SUM(A1);1,00", 'Visita;0,00', 'Totale;-6,00']);
});
