import assert from 'node:assert/strict';
import test from 'node:test';
import { customerFor, fatturaPaFilename, fatturaPaXml, requireStudio, studioFromEnv, transmissionSequence } from './fatturapa.mjs';

const studio = studioFromEnv({});
const invoice = {
  number: 'F-2026-00012', date: '2026-03-05', holderName: 'Ana D’Arco & figli', holderTaxCode: 'DMOANA90A01H501X',
  holderStreet: 'Via <Prova> 2', holderPostalCode: '00100', holderCity: 'Roma', holderCountry: '', note: 'Ciclo di igiene',
  lines: [{ label: 'Otturazione', amountCents: 8000 }, { label: 'Visita', amountCents: 4000 }],
};

test('fatturaPaXml writes an FPR12 exempt invoice with escaped text and virtual stamp', () => {
  const xml = fatturaPaXml(invoice, studio);
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<p:FatturaElettronica versione="FPR12"/);
  for (const fragment of ['<TipoDocumento>TD01</TipoDocumento>', '<Numero>F-2026-00012</Numero>', '<CodiceDestinatario>0000000</CodiceDestinatario>',
    '<ProgressivoInvio>9AD1O</ProgressivoInvio>', '<BolloVirtuale>SI</BolloVirtuale>', '<ImportoTotaleDocumento>120.00</ImportoTotaleDocumento>',
    '<Denominazione>Ana D&apos;Arco &amp; figli</Denominazione>', '<Indirizzo>Via &lt;Prova&gt; 2</Indirizzo>', '<Nazione>IT</Nazione>',
    '<NumeroLinea>2</NumeroLinea>', '<Natura>N4</Natura>', '<ImponibileImporto>120.00</ImponibileImporto>', '<Causale>Ciclo di igiene</Causale>']) {
    assert.ok(xml.includes(fragment), fragment);
  }
  assert.equal(xml.match(/<DettaglioLinee>/g).length, 2);
  assert.doesNotMatch(fatturaPaXml({ ...invoice, lines: [{ label: 'Visita', amountCents: 7747 }] }, studio), /DatiBollo/);
  assert.throws(() => fatturaPaXml({ ...invoice, voidedAt: '2026-03-06T10:00:00Z' }, studio), /nota di credito/);
});

test('fatturaPaXml issues a TD04 credit note only for a voided invoice', () => {
  assert.throws(() => fatturaPaXml(invoice, studio, { credit: true }), /annullata/);
  const xml = fatturaPaXml({ ...invoice, voidedAt: '2026-03-06T10:00:00Z', voidReason: 'Intestatario errato', creditNumber: 'NC-2026-00001' },
    studio, { credit: true });
  assert.throws(() => fatturaPaXml({ ...invoice, voidedAt: '2026-03-06T10:00:00Z' }, studio, { credit: true }), /non ha ancora un numero/);
  for (const fragment of ['<TipoDocumento>TD04</TipoDocumento>', '<Numero>NC-2026-00001</Numero>', '<Data>2026-03-06</Data>',
    '<DatiFattureCollegate><IdDocumento>F-2026-00012</IdDocumento><Data>2026-03-05</Data></DatiFattureCollegate>',
    '<ProgressivoInvio>9GSIP</ProgressivoInvio>', 'Storno della fattura F-2026-00012: Intestatario errato']) {
    assert.ok(xml.includes(fragment), fragment);
  }
});

test('customerFor lists the missing mandatory data and accepts foreign addresses', () => {
  assert.throws(() => customerFor({ ...invoice, holderTaxCode: '', holderStreet: '', holderPostalCode: '1', holderCity: '' }),
    /mancano: codice fiscale, indirizzo, CAP, comune/);
  assert.deepEqual(customerFor({ ...invoice, holderCountry: 'pt', holderPostalCode: '1000-001' }).postalCode, '00000');
  assert.equal(fatturaPaFilename(studio, transmissionSequence('F-2026-00001')), 'IT01234567890_9AD1D.xml');
  assert.equal(studioFromEnv({ OPENDENTAL_STUDIO_PIVA: '11111111111' }).demo, false);
});

test('transmissionSequence never repeats across years, kinds and the 2000-2099 range', () => {
  const seen = new Set();
  for (const year of [2000, 2010, 2026, 2036, 2099]) {
    for (const kind of ['F', 'NC']) {
      for (const progressive of [1, 2, 46655, 299999]) {
        const sequence = transmissionSequence(kind + '-' + year + '-' + String(progressive).padStart(5, '0'));
        assert.match(sequence, /^[0-9A-Z]{5}$/);
        assert.ok(!seen.has(sequence), sequence);
        seen.add(sequence);
      }
    }
  }
  assert.throws(() => transmissionSequence('F-2026-300000'), /non valido/);
  assert.throws(() => transmissionSequence('F-2026-00012-NC'), /non valido/);
});

test('requireStudio refuses the fictitious studio data outside the unauthenticated demo', () => {
  assert.throws(() => requireStudio(studio, { demoAllowed: false }), /Configura i dati dello studio/);
  assert.equal(requireStudio(studio, { demoAllowed: true }), studio);
  assert.throws(() => requireStudio(studioFromEnv({ OPENDENTAL_STUDIO_PIVA: '123' }), { demoAllowed: false }), /11 cifre/);
});

test('invoices keep the structured holder address for the electronic invoice', async t => {
  const { createAgendaStore } = await import('../agenda/store.mjs');
  const store = createAgendaStore();
  t.after(() => store.close());
  const patient = store.patientRegistry.register({ firstName: 'Ana', lastName: 'Demo', address: 'Via Roma 1', postalCode: '20100', city: 'Milano', country: 'IT' });
  store.account.add(patient.id, { kind: 'debit', amountCents: 9000, date: '2026-03-01', label: 'Corona' });
  const [entry] = store.account.invoices.list(patient.id).invoiceable;
  store.account.invoices.create(patient.id, { entryIds: [entry.id], date: '2026-03-02', holderTaxCode: 'DMOANA90A01F205X' });
  const [saved] = store.account.invoices.list(patient.id).invoices;
  assert.deepEqual([saved.holderStreet, saved.holderPostalCode, saved.holderCity, saved.holderCountry], ['Via Roma 1', '20100', 'Milano', 'IT']);
  assert.equal(store.account.invoices.get(patient.id, saved.id).number, 'F-2026-00001');
  assert.match(fatturaPaXml(saved, studio), /<CAP>20100<\/CAP><Comune>Milano<\/Comune>/);
});
