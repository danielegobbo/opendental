import assert from 'node:assert/strict';
import test from 'node:test';
import { quoteLines, quoteText } from './quote.mjs';

// Intl separa importo e simbolo con uno spazio non separabile.
const plain = text => text.replace(/\u00a0/g, ' ');

const plan = {
  title: 'Igiene e restauro', version: 3, createdAt: '2026-12-20T09:00:00.000Z', totalCents: 13400, note: 'Controllo a sei mesi.',
  lines: [
    { code: 'DEMO-IGIENE', label: 'Igiene', tooth: '', priority: 'normal', quantity: 1, unitCents: 6000, totalCents: 6000 },
    { code: 'DEMO-RESTAURO', label: 'Restauro', tooth: '16', surfaces: 'MO', priority: 'high', quantity: 1, unitCents: 7400,
      totalCents: 7400, feeCents: 8000, discountBps: 750 },
  ],
};

test('writes the quote lines with tooth, discount and total', () => {
  assert.deepEqual(quoteLines(plan).map(plain), [
    '- Igiene · 1 × 60,00 € · 60,00 €',
    '- Restauro · Dente 16 MO · 1 × 74,00 € (Sconto 7,5%) · 74,00 €',
    'Totale 134,00 €',
  ]);
});

test('writes the quote text with patient, revision, note and studio, also in Portuguese', () => {
  const text = plain(quoteText(plan, { patientName: 'Ada Demo', studioName: 'Studio Demo' }));
  assert.match(text, /^Preventivo · Igiene e restauro\nPaziente: Ada Demo\nProposta del 20 dic 2026 · revisione 3\n\n- Igiene/);
  assert.match(text, /\n\nNota: Controllo a sei mesi\.\n\nPer domande .*\nStudio Demo$/);
  const portuguese = quoteText({ ...plan, note: undefined }, { language: 'pt-PT' });
  assert.doesNotMatch(portuguese, /Paziente|Nota/);
  assert.match(portuguese, /Orçamento/);
});
