// FatturaPA 1.2 (FPR12, verso privati) per prestazioni sanitarie esenti: natura N4, bollo virtuale oltre 77,47 euro.
// I dati dello studio arrivano dalla configurazione; i valori predefiniti sono fittizi e servono solo alla demo.
export class FatturaPaError extends Error {}

const exemptionNote = 'Operazione esente art. 10, c. 1, n. 18 DPR 633/72';
const stampThresholdCents = 7747;
// Descrizione generica delle righe per le fatture a società ed enti: nessun dato clinico verso terzi.
export const minimizedDescription = 'Prestazione sanitaria odontoiatrica';
export const holderKinds = ['person', 'company', 'entity'];
export const personSdiBlock = 'Fattura sanitaria a persona fisica: la legge vieta di trasmetterla al Sistema di Interscambio '
  + '(art. 10-bis DL 119/2018). Per gli adempimenti applicabili usa il Sistema Tessera Sanitaria e consegna al paziente la fattura fuori dallo SdI. '
  + 'Il canale SdI dello studio è riservato alle fatture intestate a società o enti.';

// Partita IVA italiana: 11 cifre con carattere di controllo.
export function italianVatValid(value) {
  if (!/^\d{11}$/.test(value ?? '') || value === '00000000000') return false;
  let sum = 0;
  for (let index = 0; index < 10; index++) {
    const digit = Number(value[index]);
    sum += index % 2 ? (digit * 2 > 9 ? digit * 2 - 9 : digit * 2) : digit;
  }
  return (10 - sum % 10) % 10 === Number(value[10]);
}

function field(body, name) {
  const value = body[name] ?? '';
  if (typeof value !== 'string') throw new TypeError('Dati dell’intestatario non validi.');
  return value.trim();
}

// Dati di fatturazione elettronica dell'intestatario, validati. taxCode: codice fiscale già normalizzato.
export function recipientInput(body, taxCode = '') {
  const kind = body.holderKind ?? 'person';
  if (!holderKinds.includes(kind)) throw new TypeError('Tipo di intestatario non valido.');
  const country = (field(body, 'holderCountry') || 'IT').toUpperCase();
  let vatNumber = field(body, 'holderVatNumber').replace(/\s/g, '').toUpperCase();
  if (vatNumber.startsWith(country) && vatNumber.length > 2) vatNumber = vatNumber.slice(2);
  if (vatNumber && (country === 'IT' ? !italianVatValid(vatNumber) : !/^[A-Z0-9]{2,28}$/.test(vatNumber))) {
    throw new TypeError('Partita IVA dell’intestatario non valida.');
  }
  const recipientCode = field(body, 'holderRecipientCode').toUpperCase();
  if (recipientCode && !/^[A-Z0-9]{7}$/.test(recipientCode)) {
    throw new TypeError('Il codice destinatario ha 7 caratteri alfanumerici (le fatture alla pubblica amministrazione non sono gestite).');
  }
  const pec = field(body, 'holderPec');
  if (pec && (pec.length > 160 || /\p{Cc}/u.test(pec) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(pec))) {
    throw new TypeError('Indirizzo PEC del destinatario non valido.');
  }
  if (kind === 'company' && !vatNumber) throw new TypeError('Per una società indica la partita IVA.');
  if (kind === 'entity' && !vatNumber && !/^\d{11}$/.test(taxCode)) {
    throw new TypeError('Per un ente indica la partita IVA o il codice fiscale numerico di 11 cifre.');
  }
  if (kind === 'person' && !vatNumber && (recipientCode || pec)) {
    throw new TypeError('Codice destinatario e PEC servono solo per società, enti o intestatari con partita IVA.');
  }
  return { kind, vatNumber, recipientCode, pec };
}

// Motivo per cui la fattura non può andare allo SdI, oppure null.
export function sdiBlock(invoice) {
  return ['company', 'entity'].includes(invoice.holderKind) ? null : personSdiBlock;
}

export function studioFromEnv(env = {}, { demoDefaults = true } = {}) {
  const configured = (key, demoValue = '') => env['OPENDENTAL_STUDIO_' + key]?.trim() || (demoDefaults ? demoValue : '');
  return {
    vatNumber: configured('PIVA', '01234567890'),
    taxCode: configured('CF'),
    name: configured('NAME', 'Studio odontoiatrico dimostrativo'),
    taxRegime: configured('REGIME', 'RF01'),
    street: configured('ADDRESS', 'Via Esempio 1'),
    postalCode: configured('CAP', '00100'),
    city: configured('CITY', 'Roma'),
    province: configured('PROVINCE', 'RM'),
    demo: !env.OPENDENTAL_STUDIO_PIVA?.trim(),
  };
}

// Fuori dalla demo senza autenticazione la fattura elettronica richiede i dati reali dello studio.
export function requireStudio(studio, { demoAllowed }) {
  if ((studio.currency ?? 'EUR') !== 'EUR') throw new FatturaPaError('La fattura elettronica italiana si emette solo quando la valuta dello studio è Euro.');
  if (studio.demo && !demoAllowed) {
    throw new FatturaPaError('Configura i dati dello studio (OPENDENTAL_STUDIO_PIVA e seguenti) prima di generare la fattura elettronica.');
  }
  if (!/^\d{11}$/.test(studio.vatNumber)) throw new FatturaPaError('La partita IVA dello studio deve avere 11 cifre.');
  return studio;
}

export function requireSdiIssuer(studio) {
  requireStudio(studio, { demoAllowed: false });
  if (!italianVatValid(studio.vatNumber) || !clean(studio.name, 80) || !clean(studio.street, 60)
    || !clean(studio.city, 60) || !/^\d{5}$/.test(studio.postalCode) || !/^RF\d{2}$/.test(studio.taxRegime)
    || (studio.province && !/^[A-Z]{2}$/.test(studio.province))
    || (studio.taxCode && !/^(?:\d{11}|[A-Z0-9]{16})$/.test(studio.taxCode))) {
    throw new FatturaPaError('Per l’invio allo SdI completa i dati fiscali e l’indirizzo dello studio.');
  }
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
  const vatNumber = invoice.holderVatNumber ?? '';
  // Con la partita IVA il codice fiscale è facoltativo.
  if (vatNumber ? taxCode && !/^[A-Z0-9]{11,16}$/.test(taxCode) : !/^[A-Z0-9]{11,16}$/.test(taxCode)) missing.push('codice fiscale');
  const country = /^[A-Z]{2}$/.test((invoice.holderCountry ?? '').toUpperCase()) ? invoice.holderCountry.toUpperCase() : 'IT';
  const postalCode = country === 'IT' ? invoice.holderPostalCode : '00000';
  if (!clean(invoice.holderStreet, 60)) missing.push('indirizzo');
  if (!/^\d{5}$/.test(postalCode ?? '')) missing.push('CAP');
  if (!clean(invoice.holderCity, 60)) missing.push('comune');
  if (missing.length) throw new FatturaPaError('Per la fattura elettronica mancano: ' + missing.join(', ') + '.');
  return { taxCode, vatNumber, name: clean(invoice.holderName, 80), street: invoice.holderStreet, postalCode, city: invoice.holderCity, country,
    recipientCode: invoice.holderRecipientCode || (country === 'IT' ? '0000000' : 'XXXXXXX'), pec: invoice.holderPec ?? '' };
}

export function fatturaPaFilename(studio, sequence) {
  return 'IT' + (studio.taxCode || studio.vatNumber) + '_' + sequence + '.xml';
}

// Progressivo di invio alfanumerico di 5 caratteri ricavato dal numero del documento (F-AAAA-N o NC-AAAA-N):
// anno 2000–2099, tipo e progressivo fino a 299.999 occupano valori distinti in base 36, senza ripetizioni tra gli anni.
const sequenceSlots = 300000;
// Valori in base 36 di 5 caratteri oltre quelli dei numeri di documento: progressivi dei reinvii dopo uno scarto.
const resendBase = 200 * sequenceSlots;
export const maxResends = 36 ** 5 - resendBase;
export function resendSequence(counter) {
  if (!Number.isSafeInteger(counter) || counter < 0 || counter >= maxResends) throw new FatturaPaError('Progressivi di reinvio esauriti.');
  return (resendBase + counter).toString(36).toUpperCase();
}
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

// sequence: progressivo di invio (predefinito: ricavato dal numero del documento; diverso per il reinvio dopo uno scarto).
export function fatturaPaXml(invoice, studio, { credit = false, sequence } = {}) {
  if (credit && !invoice.voidedAt) throw new FatturaPaError('La nota di credito si genera solo per una fattura annullata.');
  if (!credit && invoice.voidedAt) throw new FatturaPaError('La fattura è annullata: scarica la nota di credito.');
  const customer = customerFor(invoice);
  const total = invoice.lines.reduce((sum, line) => sum + line.amountCents, 0);
  const number = documentNumber(invoice, credit);
  const minimize = !sdiBlock(invoice);
  const date = credit ? invoice.creditDate ?? invoice.voidedAt.slice(0, 10) : invoice.date;
  const voidReason = credit && !minimize ? clean(invoice.voidReason, 150) : '';
  const causale = credit ? 'Storno della fattura ' + invoice.number + (voidReason ? ': ' + voidReason : '')
    : minimize ? '' : clean(invoice.note, 200);
  const general = [
    tag('TipoDocumento', credit ? 'TD04' : 'TD01'), tag('Divisa', 'EUR'), tag('Data', date), tag('Numero', number),
    ...(total > stampThresholdCents ? [tag('DatiBollo', [tag('BolloVirtuale', 'SI'), tag('ImportoBollo', '2.00')])] : []),
    tag('ImportoTotaleDocumento', amount(total)),
    ...(causale ? [tag('Causale', causale)] : []),
  ];
  const lines = invoice.lines.map((line, index) => tag('DettaglioLinee', [
    tag('NumeroLinea', String(index + 1)),
    tag('Descrizione', minimize ? minimizedDescription : clean(line.label, 1000) || 'Prestazione sanitaria'),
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
        tag('ProgressivoInvio', sequence ?? transmissionSequence(number)), tag('FormatoTrasmissione', 'FPR12'),
        tag('CodiceDestinatario', customer.recipientCode),
        ...(customer.pec && customer.recipientCode === '0000000' ? [tag('PECDestinatario', customer.pec)] : []),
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
        tag('DatiAnagrafici', [
          ...(customer.vatNumber ? [tag('IdFiscaleIVA', [tag('IdPaese', customer.country), tag('IdCodice', customer.vatNumber)])] : []),
          ...(customer.taxCode ? [tag('CodiceFiscale', customer.taxCode)] : []),
          tag('Anagrafica', [tag('Denominazione', customer.name)]),
        ]),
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
