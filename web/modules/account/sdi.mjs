import { IntermediaryError } from '../submissions/connector.mjs';
import { readResponse } from '../submissions/queue.mjs';
import {
  FatturaPaError, documentNumber, fatturaPaFilename, fatturaPaXml, requireSdiIssuer, resendSequence, sdiBlock, transmissionSequence,
} from './fatturapa.mjs';
import { InvoiceError } from './invoices.mjs';

// Canale SdI: invio dell'XML FatturaPA a un intermediario accreditato, coda con esiti (consegnata, scartata con errori,
// mancata consegna), numero SdI e reinvio dopo uno scarto con un nuovo progressivo. Bloccato per le persone fisiche.
const invoiceStates = { submit: { received: 'submitted', rejected: 'rejected' },
  status: { pending: null, received: null, delivered: 'accepted', discarded: 'rejected', 'not-delivered': 'undelivered' } };
const transmitted = new Set(['accepted', 'undelivered']);

export function attachSdi(db, write, { invoices, submissions }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sdi_resend_counter (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      next INTEGER NOT NULL CHECK (next >= 0)
    ) STRICT;
  `);
  const nextResend = db.prepare(`INSERT INTO sdi_resend_counter (id, next) VALUES (1, 1)
    ON CONFLICT (id) DO UPDATE SET next = next + 1 RETURNING next - 1 AS value`);
  const latest = (invoiceId, document) => submissions.history('invoice', invoiceId).find(row => row.document === document) ?? null;

  // Controlli prima dell'invio: destinatario ammesso e documento nello stato giusto.
  function readiness(invoice, document) {
    const block = sdiBlock(invoice);
    if (block) return block;
    if (document === 'invoice' && invoice.voidedAt) return 'La fattura è annullata: invia la nota di credito.';
    if (document === 'credit') {
      if (!invoice.voidedAt) return 'La nota di credito si invia solo per una fattura annullata.';
      if (!transmitted.has(latest(invoice.id, 'invoice')?.state)) return 'La nota di credito si invia solo per una fattura già trasmessa allo SdI.';
    }
    return null;
  }

  // Mette in coda l'invio della fattura o della nota di credito. issuer: dati del cedente (profilo dello studio o variabili).
  function submit(patientId, invoiceId, body, { issuer, actor }) {
    if (!body || typeof body !== 'object') throw new TypeError('Indica il documento da inviare.');
    const document = body.document ?? 'invoice';
    if (!['invoice', 'credit'].includes(document)) throw new TypeError('Scegli se inviare la fattura o la nota di credito.');
    if (!Number.isSafeInteger(body.version)) throw new TypeError('Versione della fattura non valida.');
    return write(() => {
      const invoice = invoices.get(patientId, invoiceId);
      if (!invoice) throw new InvoiceError(404, 'Fattura non trovata.');
      if (invoice.version !== body.version) throw new InvoiceError(409, 'La fattura è cambiata. Aggiorna e riprova.');
      const reason = readiness(invoice, document);
      if (reason) throw new InvoiceError(409, reason);
      const previous = latest(invoiceId, document);
      if (previous && previous.state !== 'rejected' && previous.state !== 'cancelled') {
        throw new InvoiceError(409, 'Il documento è già in invio o è stato trasmesso allo SdI.');
      }
      try {
        const studio = requireSdiIssuer(issuer());
        // Dopo uno scarto il file deve avere un nome nuovo: progressivo di reinvio.
        const sequence = previous ? resendSequence(nextResend.get().value) : transmissionSequence(documentNumber(invoice, document === 'credit'));
        const xml = fatturaPaXml(invoice, studio, { credit: document === 'credit', sequence });
        const fileName = fatturaPaFilename(studio, sequence);
        return submissions.enqueueWithin({ kind: 'invoice', patientId, subjectId: invoiceId, document, fileName, sequence, actor,
          payload: { fileName, xmlBase64: Buffer.from(xml).toString('base64') } });
      } catch (error) {
        if (error instanceof FatturaPaError) throw new InvoiceError(409, error.message);
        throw error;
      }
    });
  }

  function change(patientId, invoiceId, body, actor) {
    if (!invoices.get(patientId, invoiceId)) throw new InvoiceError(404, 'Fattura non trovata.');
    const row = submissions.history('invoice', invoiceId).find(item => item.id === body?.submissionId);
    if (!row) throw new InvoiceError(404, 'Invio elettronico non trovato.');
    if (body.action === 'retry') return submissions.retry(row.id, body.version, 'invoice');
    if (body.action === 'cancel') return submissions.cancel(row.id, body.version, 'invoice', actor);
    if (body.action === 'check') return submissions.check(row.id, body.version, 'invoice');
    throw new TypeError('Scegli se ritentare, annullare o verificare l’invio.');
  }

  // Correzione dei dati del destinatario: solo per società ed enti, prima della trasmissione o dopo uno scarto.
  function updateRecipient(patientId, invoiceId, body) {
    if (!body || typeof body !== 'object' || !Number.isSafeInteger(body.version)) throw new TypeError('Versione della fattura non valida.');
    return write(() => {
      const invoice = invoices.get(patientId, invoiceId);
      if (!invoice) throw new InvoiceError(404, 'Fattura non trovata.');
      if (sdiBlock(invoice)) throw new InvoiceError(409, 'I dati SdI si correggono solo per società o enti.');
      const previous = latest(invoiceId, 'invoice');
      if (previous && previous.state !== 'rejected' && previous.state !== 'cancelled') {
        throw new InvoiceError(409, 'La fattura è in invio o già trasmessa allo SdI: i dati del destinatario non si modificano.');
      }
      if (!invoices.updateRecipientWithin(patientId, invoice, body)) throw new InvoiceError(409, 'La fattura è cambiata o è annullata. Aggiorna e riprova.');
      return 'saved';
    });
  }

  // Annullamento bloccato finché l'esito della trasmissione non è noto.
  function guardVoid(invoiceId) {
    const row = submissions.active('invoice', invoiceId, 'invoice');
    if (row) throw new InvoiceError(409, 'La fattura ha un invio allo SdI in corso o non riuscito: attendi l’esito o annulla l’invio.');
  }

  submissions.handle('invoice', {
    submit: (row, payload) => ({ type: 'invoice.submit', submission: row.id, fileName: payload.fileName, xml: payload.xmlBase64 }),
    status: row => ({ type: 'invoice.status', id: row.remoteId }),
    read(response, phase) {
      const result = readResponse(response, invoiceStates[phase]);
      if (phase === 'submit' && result.state === 'submitted' && !result.remoteId) throw new IntermediaryError('response');
      return result;
    },
  });

  function decorate(list, { configured }) {
    return list.map(invoice => {
      const block = sdiBlock(invoice);
      const sent = latest(invoice.id, 'invoice');
      const credit = latest(invoice.id, 'credit');
      return {
        ...invoice,
        sdi: {
          ...(block ? { blocked: block } : !configured ? { blocked: 'Intermediario SdI non configurato.' } : {}),
          ...(sent && { invoice: sent }), ...(credit && { credit }),
          ...(!block && { ready: { invoice: readiness(invoice, 'invoice'), credit: readiness(invoice, 'credit') } }),
        },
      };
    });
  }

  return { submit, change, updateRecipient, guardVoid, decorate, latest };
}
