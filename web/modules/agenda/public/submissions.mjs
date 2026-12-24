import { locale, t } from './i18n.mjs';
import { zonedFormat } from './studio-zone.mjs';

// Testi comuni per gli invii elettronici (pratiche assicurative e fatture allo SdI).
// Data e ora nel fuso dello studio, letto a ogni uso perché arriva dopo il caricamento della pagina.
export const formatTime = value => zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value));
const claimLabels = {
  pending: 'In coda', sending: 'In invio', submitted: 'Consegnata all’intermediario, in attesa di esito', accepted: 'Accettata',
  rejected: 'Respinta', undelivered: 'Mancata consegna', failed: 'Invio non riuscito', cancelled: 'Invio annullato',
};
const sdiLabels = {
  pending: 'In coda', sending: 'In invio', submitted: 'Inviata allo SdI, in attesa di esito', accepted: 'Consegnata',
  rejected: 'Scartata dallo SdI', undelivered: 'Mancata consegna: disponibile nell’area riservata del destinatario',
  failed: 'Invio non riuscito', cancelled: 'Invio annullato',
};

export function stateLabel(row, kind) {
  return t((kind === 'invoice' ? sdiLabels : claimLabels)[row.state] ?? row.state);
}

export function errorLabel(code) {
  if (!code) return '';
  if (code === 'network') return t('intermediario non raggiungibile');
  if (code === 'timeout') return t('nessuna risposta entro il tempo massimo');
  if (code === 'response') return t('risposta dell’intermediario non valida');
  if (code === 'interrupted') return t('richiesta interrotta');
  if (code.startsWith('http:')) return t('risposta HTTP {0}', code.slice(5));
  return code;
}

// Riepilogo di una riga della coda: stato, tentativi, ultimo errore, numero SdI ed esito.
export function submissionSummary(row, kind) {
  const parts = [stateLabel(row, kind), formatTime(row.resolvedAt ?? row.submittedAt ?? row.createdAt)];
  if (row.sdiId) parts.push(t('Numero SdI {0}', row.sdiId));
  if (row.attempts > 1 || row.lastError) parts.push(t('Tentativi: {0}', row.attempts));
  if (row.lastError) parts.push(t('Ultimo errore: {0}', errorLabel(row.lastError)));
  if (row.state === 'pending' && row.nextAt && Date.parse(row.nextAt) > Date.now()) parts.push(t('Prossimo tentativo {0}', formatTime(row.nextAt)));
  if (row.checkBlocked) parts.push(t('Verifica dell’esito bloccata: controlla la configurazione dell’intermediario'));
  if (row.state === 'submitted' && row.lastError && row.nextAt) parts.push(t('Prossima verifica {0}', formatTime(row.nextAt)));
  if (row.message) parts.push(row.message);
  return parts.join(' · ');
}

// Avvisi della coda: verifiche bloccate e invii sospesi dopo un ripristino, con il comando per riprenderli.
export function submissionWarnings(data, { canWrite = true, onRelease }) {
  const nodes = [];
  const warning = text => {
    const node = document.createElement('p');
    node.className = 'feedback error';
    node.textContent = text;
    nodes.push(node);
  };
  if (data.blockedChecks) warning(t('Verifiche dell’esito bloccate: {0}. Correggi la configurazione, poi usa «Riprendi verifica».', data.blockedChecks));
  if (data.heldSince) {
    warning(t('Invii sospesi dal {0} per il ripristino di una copia. Controlla presso l’intermediario che cosa ha già ricevuto e annulla gli invii in coda già trasmessi, poi riprendi.', formatTime(data.heldSince)));
    if (canWrite) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = t('Confronto fatto: riprendi gli invii');
      button.addEventListener('click', () => { button.disabled = true; onRelease(data.heldSince); });
      nodes.push(button);
    }
  }
  return nodes;
}

export function submissionErrors(row) {
  const list = document.createElement('ul');
  list.className = 'submission-errors';
  for (const error of row.errors ?? []) {
    const item = document.createElement('li');
    item.textContent = [error.code, error.description].filter(Boolean).join(' · ');
    list.append(item);
  }
  return list;
}
