import assert from 'node:assert/strict';
import test from 'node:test';
import { portuguese } from '../agenda/public/messages-pt.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { listReports } from './lists.mjs';

const march = { from: '2026-03-01', to: '2026-03-31', asOf: '2026-03-31' };

test('every list opens on an empty archive, with typed columns, totals and translated texts', t => {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'Europe/Rome' });
  t.after(() => store.close());
  const translated = text => assert.ok(Object.hasOwn(portuguese, text), 'manca la traduzione: ' + text);
  for (const [id, list] of listReports) {
    translated(list.label);
    if (list.note) translated(list.note);
    for (const providers of [null, ['11111111-1111-4111-8111-111111111111']]) {
      const report = store.reports.run(id, { ...march, providers });
      if (id === 'receivables-breakdown') {
        assert.equal(report.rows.length, 31);
        assert.ok(report.rows.every(row => row.balanceCents === 0));
        assert.equal(report.truncated, false);
      } else {
        assert.deepEqual([report.rows, report.truncated], [[], false], id);
      }
      for (const { key, label, kind } of report.columns) {
        translated(label);
        assert.ok(['text', 'date', 'month', 'cents', 'count', 'percent', 'enum'].includes(kind), id + ' ' + key);
        if (kind === 'cents' || kind === 'count') assert.equal(report.totals[key] ?? 0, 0, id + ' ' + key);
      }
      for (const filter of report.filters) {
        translated(filter.label);
        for (const option of filter.options ?? []) if (!option.literal) translated(option.label);
      }
    }
    assert.throws(() => store.reports.run(id, { ...march, values: { inesistente: ['1'] } }), /Filtro del report non valido/);
  }
});
