import { createConnection, createServer } from 'node:net';

// MLLP (Minimal Lower Layer Protocol, HL7 v2): ogni messaggio è racchiuso tra VT (0x0B) e FS CR (0x1C 0x0D).
const start = 0x0b;
const end = 0x1c;
const carriageReturn = 0x0d;
export const maxFrameBytes = 1024 * 1024;

export function mllpFrame(message) {
  return Buffer.concat([Buffer.from([start]), Buffer.from(message, 'utf8'), Buffer.from([end, carriageReturn])]);
}

// Set di caratteri da MSH-18: ISO 8859-1 se dichiarato, altrimenti UTF-8.
function decode(bytes) {
  const header = bytes.toString('latin1').split(/[\r\n]/, 1)[0];
  return bytes.toString(/8859\/1$/.test(header.split(header[3])[17] ?? '') ? 'latin1' : 'utf8');
}

// Lettore incrementale: riceve blocchi TCP e restituisce i messaggi completi. Dati fuori cornice o troppo lunghi: errore.
export function createMllpReader({ limit = maxFrameBytes } = {}) {
  let buffer = Buffer.alloc(0);
  return chunk => {
    buffer = Buffer.concat([buffer, chunk]);
    const messages = [];
    for (;;) {
      if (!buffer.length) break;
      if (buffer[0] !== start) {
        // Tra un messaggio e l'altro sono tollerati solo a capo e spazi.
        const next = buffer.indexOf(start);
        const gap = next === -1 ? buffer : buffer.subarray(0, next);
        if (gap.some(byte => ![0x0a, 0x0d, 0x20].includes(byte))) throw new Error('Cornice MLLP non valida.');
        buffer = next === -1 ? Buffer.alloc(0) : buffer.subarray(next);
        continue;
      }
      const stop = buffer.indexOf(end);
      if (stop === -1 || stop + 1 >= buffer.length) {
        if (buffer.length > limit + 3) throw new Error('Messaggio MLLP troppo lungo.');
        break;
      }
      if (buffer[stop + 1] !== carriageReturn) throw new Error('Cornice MLLP non valida.');
      messages.push(decode(buffer.subarray(1, stop)));
      buffer = buffer.subarray(stop + 2);
    }
    return messages;
  };
}

// Invia un messaggio e attende la risposta (ACK) sulla stessa connessione.
export function sendMllp({ host, port, message, timeoutMs = 10_000 }) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port });
    const read = createMllpReader();
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    socket.setTimeout(timeoutMs, () => finish(new Error('Nessuna risposta dal sistema HL7 entro il tempo previsto.')));
    socket.once('connect', () => socket.write(mllpFrame(message)));
    socket.on('data', chunk => {
      try {
        const [reply] = read(chunk);
        if (reply !== undefined) finish(null, reply);
      } catch (error) {
        finish(error);
      }
    });
    socket.once('error', error => finish(new Error('Connessione HL7 non riuscita: ' + (error.code ?? error.message) + '.')));
    socket.once('close', () => finish(new Error('Il sistema HL7 ha chiuso la connessione senza ACK.')));
  });
}

// Ascoltatore MLLP: ogni messaggio ricevuto passa a onMessage, che restituisce il testo dell'ACK da rispedire.
export function createMllpListener({ onMessage, idleTimeoutMs = 60_000, onError = () => {} }) {
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    const read = createMllpReader();
    let queue = Promise.resolve();
    socket.setTimeout(idleTimeoutMs, () => socket.destroy());
    socket.on('data', chunk => {
      let messages;
      try {
        messages = read(chunk);
      } catch (error) {
        onError(error);
        socket.destroy();
        return;
      }
      // Risposte nello stesso ordine dei messaggi ricevuti.
      for (const message of messages) {
        queue = queue.then(async () => {
          const reply = await onMessage(message);
          if (!socket.destroyed) socket.write(mllpFrame(reply));
        }).catch(error => {
          onError(error);
          socket.destroy();
        });
      }
    });
    socket.on('error', onError);
  });
  server.maxConnections = 20;
  // Arresto: chiude l'ascolto e le connessioni rimaste aperte.
  server.closeAll = () => {
    server.close();
    for (const socket of sockets) socket.destroy();
  };
  return server;
}
