// Connettore HTTPS JSON verso un intermediario (pratiche assicurative elettroniche, Sistema di Interscambio).
// Stesso schema dei gateway SMS ed e-mail: endpoint e chiave da file nelle variabili d'ambiente, chiave Bearer,
// Idempotency-Key per ogni richiesta e fetchImpl iniettabile. Nessun servizio reale nel codice: i test usano gateway simulati.
export const claimsHelp = 'Configura l’URL HTTPS dell’intermediario delle pratiche (OPENDENTAL_CLAIMS_ENDPOINT) e la chiave (OPENDENTAL_CLAIMS_KEY_FILE).';
export const sdiHelp = 'Configura l’URL HTTPS dell’intermediario SdI (OPENDENTAL_SDI_ENDPOINT) e la chiave (OPENDENTAL_SDI_KEY_FILE).';

const maxResponseBytes = 256 * 1024;

// Errore di comunicazione con un codice breve salvato nella coda (per esempio http:503, network, response).
// permanent: la richiesta è stata rifiutata e ripeterla non cambierebbe l'esito.
export class IntermediaryError extends Error {
  constructor(code, { permanent = false, message = 'Comunicazione con l’intermediario non riuscita.' } = {}) {
    super(message);
    this.code = code;
    this.permanent = permanent;
  }
}

function endpointUrl(value, help) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError(help);
  }
  if (url.protocol !== 'https:' || url.username || url.password) throw new TypeError(help);
  return url;
}

// Restituisce undefined se endpoint e chiave mancano entrambi (connettore spento).
export function createIntermediary({ endpoint, key, help, fetchImpl = fetch, timeoutMs = 15_000 } = {}) {
  if (!endpoint && !key) return undefined;
  if (!endpoint || !key) throw new TypeError(help);
  const url = endpointUrl(endpoint, help);
  return {
    host: url.host,
    // POST { type, ... }: risposta JSON con un oggetto. Errori: IntermediaryError.
    async call(body, idempotencyKey) {
      let response;
      try {
        response = await fetchImpl(url, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
          headers: {
            Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Accept: 'application/json', 'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify(body),
        });
      } catch (error) {
        throw new IntermediaryError(error?.name === 'TimeoutError' ? 'timeout' : 'network');
      }
      if (!response.ok) {
        const retry = response.status >= 500 || response.status === 408 || response.status === 429;
        throw new IntermediaryError('http:' + response.status, { permanent: !retry });
      }
      const reader = response.body?.getReader();
      if (!reader) throw new IntermediaryError('response');
      const chunks = [];
      let size = 0;
      try {
        do {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxResponseBytes) {
            await reader.cancel();
            throw new IntermediaryError('response');
          }
          chunks.push(value);
        } while (true);
      } catch (error) {
        if (error instanceof IntermediaryError) throw error;
        throw new IntermediaryError(error?.name === 'TimeoutError' ? 'timeout' : 'network');
      } finally {
        reader.releaseLock();
      }
      try {
        const data = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
        if (data && typeof data === 'object' && !Array.isArray(data)) return data;
      } catch {
        // Risposta non JSON: trattata come errore temporaneo.
      }
      throw new IntermediaryError('response');
    },
  };
}

// Testo breve ricevuto dall'intermediario: senza caratteri di controllo e con lunghezza massima.
export function remoteText(value, maximum) {
  return typeof value === 'string' ? value.replace(/\p{Cc}/gu, ' ').trim().slice(0, maximum) : '';
}

// Elenco di errori { code, description } ricevuto con un esito (per esempio lo scarto dello SdI).
export function remoteErrors(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 20).filter(item => item && typeof item === 'object')
    .map(item => ({ code: remoteText(item.code, 20), description: remoteText(item.description, 300) }))
    .filter(item => item.code || item.description);
}
