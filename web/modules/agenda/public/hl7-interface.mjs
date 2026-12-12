import { locale, t, translateError, translateMarkup } from './i18n.mjs';
import { zonedFormat } from './studio-zone.mjs';

const stateLabels = { pending: 'In attesa', sending: 'In invio', sent: 'Confermato', failed: 'Non riuscito',
  accepted: 'Accettato', rejected: 'Rifiutato' };

function showMessage(node, text = '', error = false) {
  node.textContent = text;
  node.classList.toggle('error', error);
  node.hidden = !text;
}

// Scambio dati › Interfaccia HL7: stato della coda, registro dei messaggi, dettaglio e reinvio.
export function mountHl7Interface({ request, container, canWrite }) {
  const card = document.createElement('section');
  card.className = 'exchange-card';
  card.id = 'hl7-interface';
  card.setAttribute('aria-labelledby', 'hl7-title');
  card.innerHTML = translateMarkup(`
    <h3 id="hl7-title">Interfaccia HL7</h3>
    <p class="muted">Invia in continuo ADT^A04/A08 e SIU^S12/S14/S15/S17 e riceve ADT^A04/A08 via MLLP. I messaggi in uscita partono in ordine; dopo cinque tentativi non riusciti passano a «Non riuscito».</p>
    <p id="hl7-configuration"></p>
    <p id="hl7-counts" role="status"></p>
    <form id="hl7-filters" class="exchange-range">
      <label>Direzione <select name="direction"><option value="">Tutte</option><option value="out">In uscita</option><option value="in">In entrata</option></select></label>
      <label>Stato <select name="state"><option value="">Tutti</option></select></label>
      <button type="submit">Aggiorna registro</button>
      <button type="button" id="hl7-deliver">Invia ora</button>
    </form>
    <div class="table-wrap"><table aria-labelledby="hl7-title">
      <thead><tr><th>Data e ora</th><th>Direzione</th><th>Messaggio</th><th>Stato</th><th>Tentativi</th><th>Esito</th><th>Azioni</th></tr></thead>
      <tbody id="hl7-messages"></tbody>
    </table></div>
    <p id="hl7-empty" hidden>Nessun messaggio HL7.</p>
    <div class="patient-actions"><button type="button" id="hl7-previous">Pagina precedente</button><button type="button" id="hl7-next">Pagina successiva</button></div>
    <p id="hl7-feedback" class="feedback" role="status" hidden></p>
    <section id="hl7-detail" aria-labelledby="hl7-detail-title" hidden>
      <h4 id="hl7-detail-title" tabindex="-1"></h4>
      <pre id="hl7-payload" tabindex="0" aria-label="Contenuto del messaggio"></pre>
      <p id="hl7-ack"></p>
      <button type="button" id="hl7-detail-close">Chiudi dettaglio</button>
    </section>`);
  container.append(card);
  const $ = id => card.querySelector('#hl7-' + id);
  const filters = $('filters');
  const feedback = $('feedback');
  const deliver = $('deliver');
  filters.elements.namedItem('state').append(...Object.entries(stateLabels).map(([value, label]) => new Option(t(label), value)));
  let page = 1;
  let sequence = 0;

  function button(label, accessible, run) {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = label;
    node.setAttribute('aria-label', accessible);
    node.addEventListener('click', run);
    return node;
  }

  async function showDetail(id) {
    try {
      const { message } = await request('/api/exchange/hl7/' + id);
      $('detail-title').textContent = t('Messaggio {0}', message.event + ' · ' + message.controlId);
      $('payload').textContent = message.payload.replaceAll('\r\n', '\n').replaceAll('\r', '\n');
      $('ack').textContent = message.ackCode ? t('Risposta: {0}', [message.ackCode, message.ack.replaceAll('\r', ' ')].filter(Boolean).join(' · ')) : '';
      $('detail').hidden = false;
      $('detail-title').focus();
    } catch (error) {
      showMessage(feedback, error.message, true);
    }
  }

  async function load() {
    const current = ++sequence;
    const params = new URLSearchParams({ page });
    for (const [key, value] of new FormData(filters)) if (value) params.set(key, value);
    const data = await request('/api/exchange/hl7?' + params);
    if (current !== sequence) return;
    const { outbound, inbound, delivery } = data.configuration;
    $('configuration').textContent = [
      outbound ? t('In uscita verso {0}.', outbound) : t('Invio non configurato.'),
      inbound ? t('In ascolto su {0}.', inbound) : t('Ricezione non attiva.'),
    ].join(' ');
    $('counts').textContent = t('In attesa: {0} · Non riusciti: {1} · Rifiutati in entrata: {2}',
      (data.counts.out.pending ?? 0) + (data.counts.out.sending ?? 0), data.counts.out.failed ?? 0, data.counts.in.rejected ?? 0);
    deliver.hidden = !canWrite || !delivery;
    const format = zonedFormat(locale, { dateStyle: 'short', timeStyle: 'medium' });
    $('messages').replaceChildren(...data.messages.map(message => {
      const row = document.createElement('tr');
      const label = message.event + ' ' + message.controlId;
      for (const value of [format.format(new Date(message.createdAt)), t(message.direction === 'out' ? 'In uscita' : 'In entrata'),
        message.event, t(stateLabels[message.state]), message.direction === 'out' ? message.attempts : '—',
        [message.ackCode, message.lastError && translateError(locale, message.lastError)].filter(Boolean).join(' · ') || '—']) row.insertCell().textContent = value;
      const actions = row.insertCell();
      actions.append(button(t('Dettaglio'), t('Dettaglio del messaggio {0}', label), () => showDetail(message.id)));
      if (canWrite && outbound && message.direction === 'out' && ['sent', 'failed'].includes(message.state)) {
        actions.append(' ', button(t('Reinvia'), t('Reinvia il messaggio {0}', label), async () => {
          try {
            await request('/api/exchange/hl7/' + message.id + '/resend', { method: 'POST' });
            page = 1;
            await load();
            showMessage(feedback, t('Messaggio rimesso in coda.'));
          } catch (error) {
            showMessage(feedback, error.message, true);
          }
        }));
      }
      return row;
    }));
    $('empty').hidden = data.messages.length > 0;
    $('previous').disabled = page === 1;
    $('next').disabled = !data.hasMore;
  }

  async function refresh(message = '') {
    try {
      await load();
      showMessage(feedback, message);
    } catch (error) {
      showMessage(feedback, error.message, true);
    }
  }

  filters.addEventListener('submit', event => {
    event.preventDefault();
    page = 1;
    refresh();
  });
  $('previous').addEventListener('click', () => { page--; refresh(); });
  $('next').addEventListener('click', () => { page++; refresh(); });
  $('detail-close').addEventListener('click', () => { $('detail').hidden = true; });
  deliver.addEventListener('click', async () => {
    deliver.disabled = true;
    try {
      const { delivery } = await request('/api/exchange/hl7/deliver', { method: 'POST' });
      await refresh(t('Consegna eseguita: {0} confermati, {1} da ritentare, {2} non riusciti.', delivery.sent, delivery.retry, delivery.failed));
    } catch (error) {
      showMessage(feedback, error.message, true);
    } finally {
      deliver.disabled = false;
    }
  });
  return { refresh };
}
