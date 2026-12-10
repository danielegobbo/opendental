// FatturaPA 1.2 (FPR12, verso privati) per prestazioni sanitarie esenti: natura N4, bollo virtuale oltre 77,47 euro.
// I dati dello studio arrivano dalla configurazione; i valori predefiniti sono fittizi e servono solo alla demo.
export class FatturaPaError extends Error {}

const exemptionNote = 'Operazione esente art. 10, c. 1, n. 18 DPR 633/72';
const stampThresholdCents = 7747;

export function studioFromEnv(env = {}) {
  return {
    vatNumber: env.OPENDENTAL_STUDIO_PIVA ?? '01234567890',
    taxCode: env.OPENDENTAL_STUDIO_CF ?? '',
    name: env.OPENDENTAL_STUDIO_NAME ?? 'Studio odontoiatrico dimostrativo',
    taxRegime: env.OPENDENTAL_STUDIO_REGIME ?? 'RF01',
    street: env.OPENDENTAL_STUDIO_ADDRESS ?? 'Via Esempio 1',
    postalCode: env.OPENDENTAL_STUDIO_CAP ?? '00100',
    city: env.OPENDENTAL_STUDIO_CITY ?? 'Roma',
    province: env.OPENDENTAL_STUDIO_PROVINCE ?? 'RM',
    demo: !env.OPENDENTAL_STUDIO_PIVA,
  };
}

// Fuori dalla demo senza autenticazione la fattura elettronica richiede i dati reali dello studio.
export function requireStudio(studio, { demoAllowed }) {
  if (studio.demo && !demoAllowed) {
    throw new FatturaPaError('Configura i dati dello studio (OPENDENTAL_STUDIO_PIVA e seguenti) prima di generare la fattura elettronica.');
  }
  if (!/^\d{11}$/.test(studio.vatNumber)) throw new FatturaPaError('La partita IVA dello studio deve avere 11 cifre.');
  return studio;
}

function escape(value) {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
}

// Testo latino ammesso dal Sistema di Interscambio, senza caratteri di controllo e con lunghezza massima.
function clean(value, maximum) {
  return String(value ?? '').normalize('NFC').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-').replace(/[^\x20-\x7E -ÿ]/g, '').trim().slice(0, maximum);
}

const amount = cents => (cents / 100).toFixed(2);

function tag(name, content) {
  if (Array.isArray(content)) return `<${name}>${content.join('')}</${name}>`;
  return `<${name}>${escape(content)}</${name}>`;
}

function address({ street, postalCode, city, province, country }) {
  return tag('Sede', [tag('Indirizzo', clean(street, 60)), tag('CAP', postalCode), tag('Comune', clean(city, 60)),
    ...(province ? [tag('Provincia', province)] : []), tag('Nazione', country)]);
}

// Controlla i dati obbligatori del destinatario e li restituisce nella forma attesa dallo schema.
export function customerFor(invoice) {
  const missing = [];
  const taxCode = (invoice.holderTaxCode ?? '').toUpperCase();
  if (!/^[A-Z0-9]{11,16}$/.test(taxCode)) missing.push('codice fiscale');
  const country = /^[A-Z]{2}$/.test((invoice.holderCountry ?? '').toUpperCase()) ? invoice.holderCountry.toUpperCase() : 'IT';
  const postalCode = country === 'IT' ? invoice.holderPostalCode : '00000';
  if (!clean(invoice.holderStreet, 60)) missing.push('indirizzo');
  if (!/^\d{5}$/.test(postalCode ?? '')) missing.push('CAP');
  if (!clean(invoice.holderCity, 60)) missing.push('comune');
  if (missing.length) throw new FatturaPaError('Per la fattura elettronica mancano: ' + missing.join(', ') + '.');
  return { taxCode, name: clean(invoice.holderName, 80), street: invoice.holderStreet, postalCode, city: invoice.holderCity, country };
}

export function fatturaPaFilename(studio, sequence) {
  return 'IT' + studio.vatNumber + '_' + sequence + '.xml';
}

// Progressivo di invio alfanumerico di 5 caratteri ricavato dal numero del documento (F-AAAA-N o NC-AAAA-N):
// anno 2000–2099, tipo e progressivo fino a 299.999 occupano valori distinti in base 36, senza ripetizioni tra gli anni.
const sequenceSlots = 300000;
export function transmissionSequence(number) {
  const [, kind, year, progressive] = /^(F|NC)-(20\d\d)-(\d{5,})$/.exec(number ?? '') ?? [];
  if (!kind || Number(progressive) < 1 || Number(progressive) >= sequenceSlots) throw new FatturaPaError('Numero di documento non valido.');
  const slot = ((Number(year) - 2000) * 2 + (kind === 'NC' ? 1 : 0)) * sequenceSlots + Number(progressive);
  return slot.toString(36).toUpperCase().padStart(5, '0');
}

export function documentNumber(invoice, credit = false) {
  if (!credit) return invoice.number;
  if (!invoice.creditNumber) throw new FatturaPaError('La nota di credito non ha ancora un numero.');
  return invoice.creditNumber;
}

export function fatturaPaXml(invoice, studio, { credit = false } = {}) {
  if (credit && !invoice.voidedAt) throw new FatturaPaError('La nota di credito si genera solo per una fattura annullata.');
  if (!credit && invoice.voidedAt) throw new FatturaPaError('La fattura è annullata: scarica la nota di credito.');
  const customer = customerFor(invoice);
  const total = invoice.lines.reduce((sum, line) => sum + line.amountCents, 0);
  const number = documentNumber(invoice, credit);
  const date = credit ? invoice.creditDate ?? invoice.voidedAt.slice(0, 10) : invoice.date;
  const causale = credit ? 'Storno della fattura ' + invoice.number + ': ' + clean(invoice.voidReason, 150) : clean(invoice.note, 200);
  const general = [
    tag('TipoDocumento', credit ? 'TD04' : 'TD01'), tag('Divisa', 'EUR'), tag('Data', date), tag('Numero', number),
    ...(total > stampThresholdCents ? [tag('DatiBollo', [tag('BolloVirtuale', 'SI'), tag('ImportoBollo', '2.00')])] : []),
    tag('ImportoTotaleDocumento', amount(total)),
    ...(causale ? [tag('Causale', causale)] : []),
  ];
  const lines = invoice.lines.map((line, index) => tag('DettaglioLinee', [
    tag('NumeroLinea', String(index + 1)), tag('Descrizione', clean(line.label, 1000) || 'Prestazione sanitaria'),
    tag('PrezzoUnitario', amount(line.amountCents)), tag('PrezzoTotale', amount(line.amountCents)),
    tag('AliquotaIVA', '0.00'), tag('Natura', 'N4'),
  ]));
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<p:FatturaElettronica versione="FPR12" xmlns:ds="http://www.w3.org/2000/09/xmldsig#"'
    + ' xmlns:p="http://ivaservizi.agenziaentrate.gov.it/docs/xsd/fatture/v1.2"'
    + ' xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
    + tag('FatturaElettronicaHeader', [
      tag('DatiTrasmissione', [
        tag('IdTrasmittente', [tag('IdPaese', 'IT'), tag('IdCodice', studio.taxCode || studio.vatNumber)]),
        tag('ProgressivoInvio', transmissionSequence(number)), tag('FormatoTrasmissione', 'FPR12'),
        tag('CodiceDestinatario', '0000000'),
      ]),
      tag('CedentePrestatore', [
        tag('DatiAnagrafici', [
          tag('IdFiscaleIVA', [tag('IdPaese', 'IT'), tag('IdCodice', studio.vatNumber)]),
          ...(studio.taxCode ? [tag('CodiceFiscale', studio.taxCode)] : []),
          tag('Anagrafica', [tag('Denominazione', clean(studio.name, 80))]), tag('RegimeFiscale', studio.taxRegime),
        ]),
        address({ ...studio, country: 'IT' }),
      ]),
      tag('CessionarioCommittente', [
        tag('DatiAnagrafici', [tag('CodiceFiscale', customer.taxCode), tag('Anagrafica', [tag('Denominazione', customer.name)])]),
        address(customer),
      ]),
    ])
    + tag('FatturaElettronicaBody', [
      tag('DatiGenerali', [
        tag('DatiGeneraliDocumento', general),
        ...(credit ? [tag('DatiFattureCollegate', [tag('IdDocumento', invoice.number), tag('Data', invoice.date)])] : []),
      ]),
      tag('DatiBeniServizi', [...lines, tag('DatiRiepilogo', [
        tag('AliquotaIVA', '0.00'), tag('Natura', 'N4'), tag('ImponibileImporto', amount(total)), tag('Imposta', '0.00'),
        tag('RiferimentoNormativo', exemptionNote),
      ])]),
    ])
    + '</p:FatturaElettronica>\n';
}
