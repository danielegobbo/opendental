// Connettori verso i gateway di invio SMS ed e-mail: endpoint HTTPS JSON e chiave da file indicati nelle variabili d'ambiente.
// Nessun servizio reale nel codice: i test usano fetchImpl simulati.
export const smsHelp = 'Configura l’URL HTTPS del gateway SMS (AGENDA_SMS_ENDPOINT) e la chiave (AGENDA_SMS_KEY_FILE).';
export const emailHelp = 'Configura l’URL HTTPS del gateway e-mail (AGENDA_EMAIL_ENDPOINT) e la chiave (AGENDA_EMAIL_KEY_FILE).';

// Errore di invio con un codice breve salvato nella coda (per esempio http:503, network, sender-missing).
export class GatewayError extends Error {
  constructor(code, message = 'Invio non riuscito.') {
    super(message);
    this.code = code;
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

async function post(fetchImpl, url, key, idempotencyKey, payload, timeout = 10_000) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    throw new GatewayError(error?.name === 'TimeoutError' ? 'timeout' : 'network');
  }
  if (!response.ok) throw new GatewayError('http:' + response.status);
}

// Gateway SMS: POST { to, text } con chiave Bearer e Idempotency-Key, come i promemoria dell'agenda.
export function createSmsGateway({ endpoint, key, fetchImpl = fetch } = {}) {
  if (!endpoint && !key) return undefined;
  if (!endpoint || !key) throw new TypeError(smsHelp);
  const url = endpointUrl(endpoint, smsHelp);
  return {
    channel: 'sms',
    send: ({ to, text, key: idempotencyKey }) => post(fetchImpl, url, key, idempotencyKey, { to, text }),
  };
}

// Gateway e-mail: POST { from, to, subject, text }, con fromName, cc, bcc e attachments solo se presenti; `to` è un elenco con più
// destinatari. Il mittente è l'e-mail dello studio (Gestione › Dati dello studio),
// letta a ogni invio: senza mittente l'invio non parte.
export function createEmailGateway({ endpoint, key, from, fetchImpl = fetch } = {}) {
  if (!endpoint && !key) return undefined;
  if (!endpoint || !key) throw new TypeError(emailHelp);
  const url = endpointUrl(endpoint, emailHelp);
  const sender = typeof from === 'function' ? from : () => from;
  return {
    channel: 'email',
    sender: () => sender() || '',
    async send({ from: chosen, fromName, to, cc, bcc, subject, text, attachments, key: idempotencyKey }) {
      const address = chosen || sender();
      if (!address) throw new GatewayError('sender-missing', 'Indica l’e-mail dello studio in Gestione › Dati dello studio.');
      await post(fetchImpl, url, key, idempotencyKey, { from: address, to, subject, text,
        ...(fromName && { fromName }), ...(cc?.length && { cc }), ...(bcc?.length && { bcc }), ...(attachments?.length && { attachments }) }, attachments?.length ? 60_000 : undefined);
    },
  };
}

// Canali con un gateway configurato.
export function availableChannels(gateways = {}) {
  return ['sms', 'email'].filter(channel => gateways[channel]);
}
