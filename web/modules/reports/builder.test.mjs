import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgendaStore } from '../agenda/store.mjs';
import { permissionsFor } from '../auth/permissions.mjs';
import { analyticsCsv } from './analytics.mjs';
import { readDefinition } from './builder.mjs';

const everything = permissionsFor(['reception', 'clinico', 'contabilita', 'amministratore']);

test('filters, sorts, groups and totals account entries with allowed columns only', () => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'Europe/Rome' });
  const { builder } = store.reports;
  const ana = store.patients.create({ firstName: 'Ana', lastName: 'Colonna' }).id;
  const bruno = store.patients.create({ firstName: 'Bruno', lastName: 'Élite' }).id;
  store.account.add(ana, { kind: 'debit', amountCents: 10000, date: '2026-03-02', label: 'Igiene sintetica' });
  store.account.add(ana, { kind: 'payment', amountCents: 4000, date: '2026-03-10', label: 'Acconto' });
  store.account.add(bruno, { kind: 'debit', amountCents: 25000, date: '2026-04-01', label: '=Formula sintetica' });
  const run = definition => builder.run(readDefinition({ dataset: 'entries', ...definition }, everything));

  const all = run({ columns: ['date', 'patient', 'kind', 'signedCents'], sort: [{ column: 'signedCents', direction: 'desc' }] });
  assert.deepEqual(all.rows.map(row => [row.patient, row.kind, row.signedCents]),
    [['Élite Bruno', 'Addebito', 25000], ['Colonna Ana', 'Addebito', 10000], ['Colonna Ana', 'Pagamento', -4000]]);
  assert.deepEqual(all.totals, { count: 3, signedCents: 31000 });

  // Ricerca senza accenti e maiuscole, filtro per elenco e intervallo di date.
  const elite = run({ columns: ['patient', 'amountCents'], filters: [{ column: 'patient', op: 'contains', value: 'elite' }] });
  assert.deepEqual(elite.rows, [{ patient: 'Élite Bruno', amountCents: 25000 }]);
  const debits = run({ columns: ['label'], filters: [{ column: 'kind', op: 'in', value: ['debit'] },
    { column: 'date', op: 'between', value: ['2026-03-01', '2026-03-31'] }] });
  assert.deepEqual(debits.rows, [{ label: 'Igiene sintetica' }]);
  const large = run({ columns: ['label'], filters: [{ column: 'amountCents', op: 'atLeast', value: 10000 }], sort: [{ column: 'label' }] });
  assert.deepEqual(large.rows.map(row => row.label), ['=Formula sintetica', 'Igiene sintetica']);

  const monthly = run({ columns: ['amountCents'], groupBy: { column: 'date', granularity: 'month' }, sort: [{ column: 'date' }] });
  assert.deepEqual(monthly.rows, [{ date: '2026-03', count: 2, amountCents: 14000 }, { date: '2026-04', count: 1, amountCents: 25000 }]);
  assert.deepEqual(monthly.columns.map(column => column.key), ['date', 'count', 'amountCents']);

  // Limite di righe: i totali restano calcolati su tutte le righe filtrate.
  const limited = run({ columns: ['label', 'amountCents'], sort: [{ column: 'amountCents' }], limit: 1 });
  assert.deepEqual([limited.rows.length, limited.truncated, limited.totals.amountCents], [1, true, 39000]);

  // Un file parziale distingue il totale delle righe esportate da quello di tutte le righe.
  assert.deepEqual(analyticsCsv(limited, { spreadsheet: true }).split('\r\n').slice(2, 5), ['Totale delle righe esportate;40,00', 'Totale complessivo;390,00', 'Righe esportate;1;su;3']);
  assert.deepEqual(analyticsCsv(run({ columns: ['amountCents'], sort: [{ column: 'amountCents' }], limit: 1 })).split('\r\n').slice(1, -1),
    ['4000', 'Totale delle righe esportate', '4000', 'Totale complessivo', '39000', 'Righe esportate,1,su,3']);

  const csv = analyticsCsv(run({ columns: ['label', 'amountCents'], sort: [{ column: 'label' }] }), { spreadsheet: true });
  assert.match(csv, /^﻿Descrizione;Importo \(EUR\)\r\n'=Formula sintetica;250,00\r\nAcconto;40,00\r\n/);
  assert.match(csv, /Totale;390,00\r\n$/);

  for (const [definition, message] of [
    [{ columns: ['amount_cents'] }, /Colonna del report non valida/],
    [{ columns: ['label'], filters: [{ column: 'label', op: 'greater', value: 1 }] }, /Operatore del filtro/],
    [{ columns: ['label'], filters: [{ column: 'kind', op: 'in', value: ["debit' OR 1=1"] }] }, /valore valido/],
    [{ columns: ['label'], sort: [{ column: 'patient' }] }, /Ordina solo/],
    [{ columns: ['label'], groupBy: { column: 'amountCents' } }, /Raggruppa/],
    [{ columns: ['label'], limit: 5001 }, /limite da 1 a 5000/],
  ]) assert.throws(() => run(definition), message);
  store.close();
});

test('restricts datasets by module permissions and converts appointment days with the studio clock', () => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'Europe/Rome' });
  const { builder } = store.reports;
  const accountant = permissionsFor(['contabilita']);
  assert.deepEqual(builder.datasets(accountant).map(dataset => dataset.id), ['patients', 'entries', 'claims', 'referrals', 'coverages', 'carrierPayments']);
  assert.throws(() => readDefinition({ dataset: 'procedures', columns: ['code'] }, accountant), error => error.status === 403);
  assert.throws(() => readDefinition({ dataset: 'appointments', columns: ['date'] }, accountant), error => error.status === 403);

  const operatoryId = store.studio.operatories.list()[0].id;
  // 23:30 del 31 marzo a Roma è già il 1° aprile in UTC... e viceversa: 00:30 locali del 1° aprile sono il 31 marzo UTC.
  const startMinute = Date.parse('2026-03-31T22:30:00Z') / 60_000;
  store.save({ patientName: 'Paziente Sintetico', operatoryId, startMinute, pattern: 'XXX', status: 'scheduled' });
  const result = builder.run(readDefinition({ dataset: 'appointments', columns: ['date', 'patient', 'minutes', 'status'],
    filters: [{ column: 'date', op: 'equals', value: '2026-04-01' }] }, everything));
  assert.deepEqual(result.rows, [{ date: '2026-04-01', patient: 'Paziente Sintetico', minutes: 15, status: 'In programma' }]);
  const before = builder.run(readDefinition({ dataset: 'appointments', columns: ['date'],
    filters: [{ column: 'date', op: 'to', value: '2026-03-31' }] }, everything));
  assert.equal(before.rows.length, 0);
  store.close();
});

test('saves, renames, duplicates and deletes report definitions with owner and version checks', () => {
  const store = createAgendaStore();
  const { builder } = store.reports;
  const accountant = permissionsFor(['contabilita']);
  const owner = { sub: 'local:conti', name: 'Conti Sintetici' };
  const other = { sub: 'local:altro', name: 'Altro Operatore' };
  const definition = { dataset: 'entries', columns: ['date', 'amountCents'] };
  const saved = builder.create({ name: 'Incassi mensili', definition }, owner, accountant);
  assert.deepEqual([saved.name, saved.ownerName, saved.version, saved.definition.limit], ['Incassi mensili', 'Conti Sintetici', 1, 500]);
  assert.throws(() => builder.create({ name: 'incassi MENSILI', definition }, owner, accountant), /Esiste già/);

  const { after } = builder.update(saved.id, { name: 'Incassi per mese', definition: { ...definition, limit: 50 }, version: 1 }, owner, accountant);
  assert.deepEqual([after.name, after.version, after.definition.limit], ['Incassi per mese', 2, 50]);
  assert.throws(() => builder.update(saved.id, { name: 'X', definition, version: 1 }, owner, accountant), error => error.status === 409);
  assert.throws(() => builder.update(saved.id, { name: 'X', definition, version: 2 }, other, accountant), error => error.status === 403);

  const copy = builder.duplicate(saved.id, other, accountant);
  const second = builder.duplicate(saved.id, other, accountant);
  assert.deepEqual([copy.name, second.name, copy.owner], ['Incassi per mese (copia)', 'Incassi per mese (copia 2)', 'local:altro']);
  assert.deepEqual(builder.list(accountant, other).map(report => [report.name, report.editable]).sort(),
    [['Incassi per mese (copia 2)', true], ['Incassi per mese (copia)', true], ['Incassi per mese', false]]);

  // Un report clinico salvato non è visibile a chi non legge la Cartella.
  const clinical = builder.create({ name: 'Prestazioni', definition: { dataset: 'procedures', columns: ['code'] } }, other, everything);
  assert.equal(builder.list(accountant, other).some(report => report.id === clinical.id), false);
  assert.throws(() => builder.get(clinical.id, accountant), error => error.status === 404);

  builder.remove(copy.id, { version: 1 }, other, accountant);
  assert.equal(builder.list(accountant, other).length, 2);
  store.close();
});

test('names reversals apart from refunds and adjustments in the accounting entries', t => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'Europe/Rome' });
  t.after(() => store.close());
  const patient = store.patients.create({ firstName: 'Ada', lastName: 'Storni' }).id;
  const add = entry => store.account.add(patient, { date: '2026-03-02', ...entry });
  const debit = add({ kind: 'debit', amountCents: 10_000, label: 'Visita' });
  const payment = add({ kind: 'payment', amountCents: 4_000, label: 'Acconto', method: 'cash' });
  add({ kind: 'refund', amountCents: 500, label: 'Reso', method: 'cash', note: 'Reso' });
  add({ kind: 'adjustment', amountCents: 300, label: 'Sconto', note: 'Sconto' });
  for (const { id } of [debit, payment]) store.account.reverse(patient, id, { note: 'Errore', date: '2026-03-03' });
  const run = filters => store.reports.builder.run(readDefinition({ dataset: 'entries', columns: ['label', 'kind'], sort: [{ column: 'label' }], filters }, everything))
    .rows.map(row => [row.label, row.kind]);
  assert.deepEqual(run([]), [['Acconto', 'Pagamento'], ['Reso', 'Rimborso'], ['Sconto', 'Rettifica'],
    ['Storno: Acconto', 'Storno'], ['Storno: Visita', 'Storno'], ['Visita', 'Addebito']]);
  assert.deepEqual(run([{ column: 'kind', op: 'in', value: ['refund'] }]), [['Reso', 'Rimborso']]);
  assert.deepEqual(run([{ column: 'kind', op: 'in', value: ['reversal'] }]).map(([label]) => label), ['Storno: Acconto', 'Storno: Visita']);
});

test('adds patient address, balance, billing type, primary provider and the new module datasets', t => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'Europe/Rome' });
  t.after(() => store.close());
  const { builder } = store.reports;
  const providerId = store.availability.addProvider('Dott. Builder').id;
  const patient = store.patientRegistry.register({
    firstName: 'Ada', lastName: 'Dati', birthDate: '1990-01-01', phone: '', address: 'Via Uno 1',
    billingTypeId: 'private', primaryProviderId: providerId,
  }, { name: 'test' }).id;
  store.account.add(patient, { kind: 'debit', amountCents: 10_000, date: '2026-03-02', label: 'Visita' });
  store.account.add(patient, { kind: 'payment', amountCents: 4_000, date: '2026-03-03', label: 'Acconto', method: 'cash' });
  const run = definition => builder.run(readDefinition(definition, everything));

  const patients = run({ dataset: 'patients', columns: ['lastName', 'firstName', 'address', 'balanceCents', 'billingType', 'primaryProvider'] });
  assert.deepEqual(patients.rows, [{ lastName: 'Dati', firstName: 'Ada', address: 'Via Uno 1', balanceCents: 6000,
    billingType: 'Privato', primaryProvider: 'Dott. Builder' }]);
  const reception = permissionsFor(['reception']);
  const patientDataset = builder.datasets(reception).find(set => set.id === 'patients');
  assert.equal(patientDataset.columns.some(column => column.key === 'balanceCents'), false);
  assert.throws(() => builder.run(readDefinition({ dataset: 'patients', columns: ['balanceCents'] }, reception)),
    /Colonna del report non valida/);

  const datasetIds = builder.datasets(everything).map(set => set.id);
  for (const id of ['treatmentPlans', 'prescriptions', 'referrals', 'coverages', 'carrierPayments', 'shifts']) {
    assert.ok(datasetIds.includes(id), id);
  }
  store.treatment.create(patient, { title: 'Piano builder', lines: [{ code: 'DEMO-VISITA', tooth: '',
    priority: 'normal', quantity: 2, unitCents: 5000, providerId }] });
  assert.deepEqual(run({ dataset: 'treatmentPlans', columns: ['title', 'status', 'totalCents'] }).rows,
    [{ title: 'Piano builder', status: 'In attesa', totalCents: 10000 }]);

  store.prescriptions.add(patient, { date: '2026-03-04', drug: 'Farmaco Prova', sig: '1 al giorno',
    quantity: '5', refills: 2, note: '' }, 'Dott. Builder');
  assert.deepEqual(run({ dataset: 'prescriptions', columns: ['drug', 'refills', 'voided'] }).rows,
    [{ drug: 'Farmaco Prova', refills: 2, voided: 'No' }]);

  store.referrals.referrers.save({ lastName: 'Referente', firstName: 'Rita', active: true, isDoctor: true });
  const referrer = store.referrals.referrers.list().find(item => item.lastName === 'Referente');
  store.referrals.add(patient, { referrerId: referrer.id, direction: 'from', date: '2026-03-05', status: 'open', note: '' });
  assert.deepEqual(run({ dataset: 'referrals', columns: ['referrer', 'direction', 'status'] }).rows,
    [{ referrer: 'Referente Rita', direction: 'Ricevuto da', status: 'Aperto' }]);

  store.insurance.add(patient, { insurer: 'Compagnia', policy: 'P1', coverageBps: 8000, validFrom: '2026-01-01', annualMaxCents: 50000 });
  assert.deepEqual(run({ dataset: 'coverages', columns: ['insurer', 'coverageBps', 'ordinal', 'annualMaxCents'] }).rows,
    [{ insurer: 'Compagnia', coverageBps: '80%', ordinal: 'Primaria', annualMaxCents: 50000 }]);

  store.insurance.payments.create({ carrierName: 'Compagnia', amountCents: 7000, receivedOn: '2026-03-10',
    method: 'transfer', reference: 'RIF-1', note: '' }, 'test');
  assert.deepEqual(run({ dataset: 'carrierPayments', columns: ['carrierName', 'amountCents', 'claimCount', 'differenceCents'] }).rows,
    [{ carrierName: 'Compagnia', amountCents: 7000, claimCount: 0, differenceCents: 7000 }]);

  store.availability.addWindow({ kind: 'shift', providerId, operatoryId: null,
    startMinute: Date.parse('2026-03-02T08:00:00Z') / 60_000, endMinute: Date.parse('2026-03-02T12:00:00Z') / 60_000,
    reason: '', blocking: 1 });
  const staff = store.staff.save({ name: 'Laura Staff', job: 'Segreteria', active: true });
  store.staff.addShift({ staffId: staff.id, startMinute: Date.parse('2026-03-03T09:00:00Z') / 60_000,
    endMinute: Date.parse('2026-03-03T13:00:00Z') / 60_000, note: 'Front office' });
  const shifts = run({ dataset: 'shifts', columns: ['person', 'kind', 'minutes', 'note'], sort: [{ column: 'person' }] });
  assert.deepEqual(shifts.rows.map(row => [row.person, row.kind, row.minutes]),
    [['Dott. Builder', 'Operatore', 240], ['Laura Staff', 'Personale', 240]]);
});
