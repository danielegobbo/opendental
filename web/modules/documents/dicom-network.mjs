import { createServer } from 'node:net';
import { implicitLittleEndian, transferSyntaxes } from './dicom.mjs';
import { maxFileBytes } from './store.mjs';

// Servizio DICOM in rete (PS3.7 e PS3.8): C-ECHO e C-STORE come SCP, Implicit e Explicit VR Little Endian.
// Gli altri servizi, classi SOP e sintassi sono rifiutati nella negoziazione o con lo stato DIMSE previsto.
export const verificationClass = '1.2.840.10008.1.1';
const applicationContext = '1.2.840.10008.3.1.1.1';
// UID dell'implementazione derivato da un UUID (PS3.5 B.2).
const implementationClassUid = '2.25.200126898384022525684004600936162799759';
const implementationVersion = 'OPENDENTAL_WEB';
// Classi a fotogramma singolo leggibili dai Documenti: radiografia digitale, endorale e acquisizione secondaria.
export const storageClasses = new Map([
  ['1.2.840.10008.5.1.4.1.1.1', 'Computed Radiography'],
  ['1.2.840.10008.5.1.4.1.1.1.1', 'Digital X-Ray (presentation)'],
  ['1.2.840.10008.5.1.4.1.1.1.1.1', 'Digital X-Ray (processing)'],
  ['1.2.840.10008.5.1.4.1.1.1.3', 'Digital Intra-Oral X-Ray (presentation)'],
  ['1.2.840.10008.5.1.4.1.1.1.3.1', 'Digital Intra-Oral X-Ray (processing)'],
  ['1.2.840.10008.5.1.4.1.1.7', 'Secondary Capture'],
]);
export const dimseStatus = {
  success: 0x0000, invalidInstance: 0x0117, classNotSupported: 0x0122, unrecognizedOperation: 0x0211,
  outOfResources: 0xa700, dataSetMismatch: 0xa900, cannotUnderstand: 0xc000,
};
const maxPduLength = 65_536;
const maxAssociateLength = 256 * 1024;
const uidPattern = /^(?=.{1,64}$)(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*))*$/;
const aeTitlePattern = /^[\x20-\x5b\x5d-\x7e]{1,16}$/;

export function readAeTitle(value, label) {
  const title = String(value ?? '').trim();
  if (!aeTitlePattern.test(title)) throw new TypeError(label + ': ogni titolo AE ha da 1 a 16 caratteri ASCII, senza barra rovesciata.');
  return title;
}

const uidText = bytes => bytes.toString('latin1').replace(/[\0 ]+$/, '');
const evenUid = uid => Buffer.from(uid.length % 2 ? uid + '\0' : uid, 'latin1');

function pdu(type, body) {
  const header = Buffer.alloc(6);
  header[0] = type;
  header.writeUInt32BE(body.length, 2);
  return Buffer.concat([header, body]);
}

function item(type, body) {
  const header = Buffer.alloc(4);
  header[0] = type;
  header.writeUInt16BE(body.length, 2);
  return Buffer.concat([header, body]);
}

function* items(data) {
  let offset = 0;
  while (offset < data.length) {
    const end = offset + 4 <= data.length ? offset + 4 + data.readUInt16BE(offset + 2) : Infinity;
    if (end > data.length) throw new Error('Negoziazione DICOM troncata.');
    yield { type: data[offset], body: data.subarray(offset + 4, end) };
    offset = end;
  }
}

// A-ASSOCIATE-RQ: titoli AE, contesti di presentazione proposti e lunghezza massima delle PDU del chiamante.
function parseAssociateRequest(body) {
  if (body.length < 68) throw new Error('Negoziazione DICOM troncata.');
  const request = {
    version: body.readUInt16BE(0), called: body.toString('latin1', 4, 20).trim(), calling: body.toString('latin1', 20, 36).trim(),
    applicationContext: '', contexts: [], maxLength: 0,
  };
  for (const { type, body: value } of items(body.subarray(68))) {
    if (type === 0x10) request.applicationContext = uidText(value);
    else if (type === 0x20) {
      if (value.length < 4) throw new Error('Negoziazione DICOM troncata.');
      const context = { id: value[0], abstract: '', transfer: [] };
      for (const part of items(value.subarray(4))) {
        if (part.type === 0x30) context.abstract = uidText(part.body);
        else if (part.type === 0x40) context.transfer.push(uidText(part.body));
      }
      request.contexts.push(context);
    } else if (type === 0x50) {
      for (const part of items(value)) if (part.type === 0x51 && part.body.length === 4) request.maxLength = part.body.readUInt32BE(0);
    }
  }
  return request;
}

// Esito per contesto: 0 accettato, 3 classe SOP non supportata, 4 nessuna sintassi di trasferimento supportata.
function negotiate({ id, abstract, transfer }) {
  if (abstract !== verificationClass && !storageClasses.has(abstract)) return { id, abstract, result: 3, syntax: implicitLittleEndian };
  const syntax = transferSyntaxes.find(value => transfer.includes(value));
  return { id, abstract, result: syntax ? 0 : 4, syntax: syntax ?? implicitLittleEndian };
}

function associateAccept(body, contexts) {
  const maxLength = Buffer.alloc(4);
  maxLength.writeUInt32BE(maxPduLength);
  return pdu(0x02, Buffer.concat([
    Buffer.from([0, 1, 0, 0]), body.subarray(4, 68), item(0x10, Buffer.from(applicationContext)),
    ...contexts.map(({ id, result, syntax }) => item(0x21, Buffer.concat([Buffer.from([id, 0, result, 0]), item(0x40, Buffer.from(syntax))]))),
    item(0x50, Buffer.concat([item(0x51, maxLength), item(0x52, Buffer.from(implementationClassUid)), item(0x55, Buffer.from(implementationVersion))])),
  ]));
}

// Insieme di comandi DIMSE: sempre Implicit VR Little Endian, gruppo 0000, elementi in ordine crescente.
export function encodeCommand(fields) {
  const body = Buffer.concat(fields.map(([element, value]) => {
    const bytes = typeof value === 'string' ? evenUid(value) : Buffer.alloc(2);
    if (typeof value === 'number') bytes.writeUInt16LE(value);
    const header = Buffer.alloc(8);
    header.writeUInt16LE(element, 2);
    header.writeUInt32LE(bytes.length, 4);
    return Buffer.concat([header, bytes]);
  }));
  const group = Buffer.alloc(12);
  group.writeUInt32LE(4, 4);
  group.writeUInt32LE(body.length, 8);
  return Buffer.concat([group, body]);
}

export function decodeCommand(data) {
  const values = new Map();
  let offset = 0;
  while (offset < data.length) {
    const end = offset + 8 <= data.length && data.readUInt16LE(offset) === 0 ? offset + 8 + data.readUInt32LE(offset + 4) : Infinity;
    if (end > data.length) throw new Error('Comando DICOM non valido.');
    values.set(data.readUInt16LE(offset + 2), data.subarray(offset + 8, end));
    offset = end;
  }
  const word = element => values.get(element)?.length === 2 ? values.get(element).readUInt16LE(0) : undefined;
  const uid = element => uidText(values.get(element) ?? Buffer.alloc(0));
  const command = { field: word(0x0100), messageId: word(0x0110), dataSetType: word(0x0800), status: word(0x0900), sopClass: uid(0x0002), sopInstance: uid(0x1000) };
  if (command.field === undefined || command.dataSetType === undefined) throw new Error('Comando DICOM non valido.');
  return command;
}

// P-DATA-TF: suddivide il messaggio in PDV entro la lunghezza massima dichiarata dall'altro lato (0 = nessun limite).
export function dataPdus(contextId, data, { command, maxLength = 0 }) {
  const limit = (maxLength >= 12 ? Math.min(maxLength, maxPduLength) : maxPduLength) - 6;
  const frames = [];
  for (let offset = 0; offset < data.length; offset += limit) {
    const part = data.subarray(offset, offset + limit);
    const header = Buffer.alloc(6);
    header.writeUInt32BE(part.length + 2);
    header[4] = contextId;
    header[5] = (command ? 1 : 0) | (offset + limit >= data.length ? 2 : 0);
    frames.push(pdu(0x04, Buffer.concat([header, part])));
  }
  return frames;
}

// File DICOM Part 10 con l'oggetto ricevuto: i byte dei dati restano quelli trasmessi dal dispositivo.
export function part10File({ sopClass, sopInstance, syntax, callingAe, data }) {
  const element = (number, vr, value) => {
    const wide = vr === 'OB';
    const header = Buffer.alloc(wide ? 12 : 8);
    header.writeUInt16LE(2);
    header.writeUInt16LE(number, 2);
    header.write(vr, 4, 'latin1');
    if (wide) header.writeUInt32LE(value.length, 8);
    else header.writeUInt16LE(value.length, 6);
    return Buffer.concat([header, value]);
  };
  const padded = value => Buffer.from(value.length % 2 ? value + ' ' : value, 'latin1');
  const meta = Buffer.concat([
    element(0x0001, 'OB', Buffer.from([0, 1])), element(0x0002, 'UI', evenUid(sopClass)), element(0x0003, 'UI', evenUid(sopInstance)),
    element(0x0010, 'UI', evenUid(syntax)), element(0x0012, 'UI', evenUid(implementationClassUid)),
    element(0x0013, 'SH', padded(implementationVersion)), element(0x0016, 'AE', padded(callingAe)),
  ]);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(meta.length);
  return Buffer.concat([Buffer.alloc(128), Buffer.from('DICM'), element(0x0000, 'UL', length), meta, data]);
}

// Ascoltatore: onStore({ callingAe, sopClass, sopInstance, file }) restituisce lo stato DIMSE della risposta C-STORE.
export function createDicomListener({ aeTitle, callingAes = [], allows, onStore, onRefused = () => {}, onError = () => {},
  idleTimeoutMs = 60_000, associationTimeoutMs = 10_000, maxConnections = 8 }) {
  const ownTitle = readAeTitle(aeTitle, 'OPENDENTAL_DICOM_AE_TITLE');
  const allowed = new Set(callingAes.map(value => readAeTitle(value, 'OPENDENTAL_DICOM_CALLING_AES')));
  // allows aggiunge o toglie dispositivi mentre il servizio è attivo (Gestione).
  const admitted = title => allows ? allows(title, allowed.has(title)) : allowed.has(title);
  if (!allowed.size && !allows) throw new TypeError('Indica in OPENDENTAL_DICOM_CALLING_AES i titoli AE dei dispositivi ammessi.');
  const sockets = new Set();

  const server = createServer(socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    let buffer = Buffer.alloc(0);
    let association;
    let message = null;
    let ended = false;

    const finish = data => {
      ended = true;
      buffer = Buffer.alloc(0);
      socket.end(data);
      // Il chiamante ha due secondi per chiudere la connessione.
      setTimeout(() => socket.destroy(), 2000).unref();
    };
    // Origine 2 (fornitore del servizio): 0 non indicato, 1 PDU sconosciuta, 2 PDU inattesa, 6 valore non valido.
    const abort = reason => {
      message = null;
      if (!ended) finish(pdu(0x07, Buffer.from([0, 0, 2, reason])));
    };
    socket.setTimeout(associationTimeoutMs, () => abort(0));

    function associate(body) {
      if (association) return abort(2);
      const request = parseAssociateRequest(body);
      // Rifiuto permanente: origine 1 (utente del servizio) o 2 (ACSE) e motivo secondo PS3.8, tabella 9-21.
      const refuse = (source, reason) => {
        onRefused({ callingAe: request.calling, reason });
        finish(pdu(0x03, Buffer.from([0, 1, source, reason])));
      };
      if (!(request.version & 1)) return refuse(2, 2);
      if (request.applicationContext !== applicationContext) return refuse(1, 2);
      if (request.called !== ownTitle) return refuse(1, 7);
      if (!admitted(request.calling)) return refuse(1, 3);
      const contexts = request.contexts.map(negotiate);
      if (!contexts.length || new Set(contexts.map(({ id }) => id)).size !== contexts.length || contexts.some(({ id }) => id % 2 === 0)) return abort(6);
      association = { calling: request.calling, maxLength: request.maxLength,
        contexts: new Map(contexts.filter(({ result }) => result === 0).map(context => [context.id, context])) };
      socket.setTimeout(idleTimeoutMs);
      socket.write(associateAccept(body, contexts));
    }

    function reply(context, command, status) {
      const response = encodeCommand([
        [0x0002, command.sopClass || context.abstract], [0x0100, command.field | 0x8000], [0x0120, command.messageId ?? 0],
        [0x0800, 0x0101], [0x0900, status], ...(command.field === 0x0001 ? [[0x1000, command.sopInstance]] : []),
      ]);
      for (const frame of dataPdus(context.id, response, { command: true, maxLength: association.maxLength })) socket.write(frame);
    }

    function storeStatus(context, { sopClass, sopInstance }, data, tooLarge) {
      if (!storageClasses.has(sopClass) || sopClass !== context.abstract) return dimseStatus.classNotSupported;
      if (!uidPattern.test(sopInstance)) return dimseStatus.invalidInstance;
      if (tooLarge) return dimseStatus.outOfResources;
      if (!data.length) return dimseStatus.cannotUnderstand;
      try {
        return onStore({ callingAe: association.calling, sopClass, sopInstance,
          file: part10File({ sopClass, sopInstance, syntax: context.syntax, callingAe: association.calling, data }) });
      } catch (error) {
        onError(error);
        return dimseStatus.outOfResources;
      }
    }

    function complete(context, command, data, tooLarge = false) {
      message = null;
      if (command.field === 0x0030) reply(context, command, dimseStatus.success);
      else if (command.field === 0x0001) reply(context, command, storeStatus(context, command, data, tooLarge));
      // C-CANCEL non prevede risposta; gli altri servizi ricevono «operazione non riconosciuta».
      else if (command.field !== 0x0fff) reply(context, command, dimseStatus.unrecognizedOperation);
    }

    function transfer(body) {
      if (!association) return abort(2);
      let offset = 0;
      while (offset < body.length && !ended) {
        const length = offset + 6 <= body.length ? body.readUInt32BE(offset) : 0;
        if (length < 2 || offset + 4 + length > body.length) return abort(6);
        const context = association.contexts.get(body[offset + 4]);
        const control = body[offset + 5];
        const part = body.subarray(offset + 6, offset + 4 + length);
        offset += 4 + length;
        // Prima il comando, poi i dati dello stesso contesto: ogni altro ordine è un errore di protocollo.
        const isCommand = Boolean(control & 1);
        if (!context || (message ? message.context !== context || Boolean(message.command) === isCommand : !isCommand)) return abort(6);
        message ??= { context, parts: [], size: 0, tooLarge: false, command: null };
        message.size += part.length;
        if (!message.command && message.size > maxPduLength) return abort(6);
        // Oltre il limite i dati si scartano, ma si leggono fino in fondo per rispondere con lo stato corretto.
        if (message.command && message.size > maxFileBytes) {
          message.tooLarge = true;
          message.parts = [];
        } else message.parts.push(Buffer.from(part));
        if (!(control & 2)) continue;
        const data = Buffer.concat(message.parts);
        if (message.command) complete(context, message.command, data, message.tooLarge);
        else {
          const command = decodeCommand(data);
          if (command.dataSetType === 0x0101) complete(context, command, Buffer.alloc(0));
          else message = { context, parts: [], size: 0, tooLarge: false, command };
        }
      }
    }

    function handlePdu(type, body) {
      if (type === 0x01) associate(body);
      else if (type === 0x04) transfer(body);
      else if (type === 0x05 && association) finish(pdu(0x06, Buffer.alloc(4)));
      else if (type === 0x07) {
        ended = true;
        socket.destroy();
      } else abort(type >= 1 && type <= 7 ? 2 : 1);
    }

    socket.on('data', chunk => {
      if (ended) return;
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      try {
        while (!ended && buffer.length >= 6) {
          const type = buffer[0];
          const length = buffer.readUInt32BE(2);
          if (type < 1 || type > 7) abort(1);
          else if (length > (type === 0x01 ? maxAssociateLength : maxPduLength)) abort(6);
          else {
            if (buffer.length < 6 + length) break;
            const body = buffer.subarray(6, 6 + length);
            buffer = buffer.subarray(6 + length);
            handlePdu(type, body);
          }
        }
      } catch (error) {
        onError(error);
        abort(6);
      }
    });
    socket.on('error', error => { if (error.code !== 'ECONNRESET') onError(error); });
  });
  server.maxConnections = maxConnections;
  // Arresto: chiude l'ascolto e le associazioni rimaste aperte.
  server.closeAll = () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  return server;
}
