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
  assert.deepEqual(builder.datasets(accountant).map(dataset => dataset.id), ['patients', 'entries', 'claims']);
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
