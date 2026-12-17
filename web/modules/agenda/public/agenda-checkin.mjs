import { locale, t, translateMarkup } from './i18n.mjs';
import { qrCodeSvg } from './qr-code.mjs';
import { zonedFormat } from './studio-zone.mjs';

// Dialogo del codice QR di accettazione: il codice si genera nel browser dal link restituito dall'API.
export function mountAgendaCheckin({ container, request }) {
  container.innerHTML = translateMarkup(`
    <dialog id="checkin-dialog" class="confirmation-dialog agenda-checkin" aria-labelledby="checkin-title">
      <h2 id="checkin-title">Codice QR di accettazione</h2>
      <p class="muted" data-context></p>
      <p data-loading role="status">Generazione del codice…</p>
      <div data-result hidden>
        <div class="agenda-checkin__qr" data-qr></div>
        <p><span>Link di accettazione</span> <a data-url target="_blank" rel="noopener"></a></p>
        <p><span>Codice di sblocco</span> <strong data-pin></strong></p>
        <p class="muted" data-expiry></p>
      </div>
      <p class="feedback error" data-feedback role="alert" hidden></p>
      <div class="dialog-actions"><button type="button" data-close>Chiudi</button></div>
    </dialog>
  `);
  const dialog = container.querySelector('dialog');
  const context = container.querySelector('[data-context]');
  const loading = container.querySelector('[data-loading]');
  const result = container.querySelector('[data-result]');
  const qr = container.querySelector('[data-qr]');
  const link = container.querySelector('[data-url]');
  const pin = container.querySelector('[data-pin]');
  const expiry = container.querySelector('[data-expiry]');
  const feedback = container.querySelector('[data-feedback]');
  let generation = 0;

  function message(text = '') {
    feedback.hidden = !text;
    feedback.textContent = text;
  }

  async function open(appointment) {
    const current = ++generation;
    context.textContent = t('Visita di {0} · {1}', appointment.patientName,
      zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(appointment.startMinute * 60_000));
    loading.hidden = false;
    result.hidden = true;
    message();
    link.textContent = '';
    link.removeAttribute('href');
    pin.textContent = '';
    qr.replaceChildren();
    dialog.showModal();
    try {
      const code = await request('/api/agenda/' + encodeURIComponent(appointment.id) + '/checkin-code', {
        method: 'POST', body: { version: appointment.version },
      });
      if (current !== generation) return;
      link.href = code.url;
      link.textContent = code.url;
      pin.textContent = code.pin;
      expiry.textContent = t('Valido fino alle {0}.',
        zonedFormat(locale, { timeStyle: 'short' }).format(new Date(code.expiresMinute * 60_000)));
      qr.innerHTML = qrCodeSvg(code.url, { label: t('Codice QR di accettazione') });
      loading.hidden = true;
      result.hidden = false;
    } catch (error) {
      if (current !== generation) return;
      loading.hidden = true;
      message(error.message);
    }
  }

  container.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { generation++; });
  return { open };
}
