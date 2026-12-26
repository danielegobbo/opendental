import test from 'node:test';
import assert from 'node:assert/strict';
import { columnLabels } from './public/table-labels.mjs';

test('column labels follow spans and leave hidden headings empty', () => {
  assert.deepEqual(columnLabels([
    { text: ' Prezzo\n  (EUR) ' }, { text: 'Periodo', span: 2 }, { text: 'Azioni', hidden: true },
  ]), ['Prezzo (EUR)', 'Periodo', 'Periodo', '']);
});
