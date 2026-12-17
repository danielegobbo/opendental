import { locale, t, translateMarkup } from './i18n.mjs';

// Contatto dalla scheda dell'appuntamento (C05): chiamata con l'esito nello storico, SMS libero e SMS di conferma.
const outcomeLabels = {
  reached: 'Raggiunto', 'no-response': 'Nessuna risposta', 'message-left': 'Messaggio lasciato', other: 'Altro', simulated: 'Simulato',
};
const channelLabels = { phone: 'Telefono', sms: 'SMS', email: 'E-mail', 'in-person': 'Di persona', other: 'Altro' };
const moment = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' });

// Numero da comporre per il collegamento tel: (solo cifre e +).
export function telHref(number) {
  const digits = String(number ?? '').replace(/[^\d+]/g, '');
  return digits ? 'tel:' + digits : null;
}

export function historyLabel(entry) {
  const when = moment.format(new Date(entry.at));
  if (entry.type === 'message') {
    return [when, t(entry.direction === 'in' ? 'Ricevuto' : 'Inviato'), t(channelLabels[entry.channel] ?? entry.channel), entry.note].join(' · ');
  }
  return [when, t(channelLabels[entry.channel] ?? entry.channel), t(outcomeLabels[entry.outcome] ?? entry.outcome), entry.note]
    .filter(Boolean).join(' · ');
}

export function mountAgendaContact({ container, request, can, onSent = () => {} }) {
  container.innerHTML = translateMarkup(`
    <dialog aria-labelledby="contact-title" class="agenda-contact">
      <h2 id="contact-title"></h2>
      <section data-call>
        <h3>Chiamata</h3>
        <p data-phone></p>
        <form class="fields" data-call-form>
          <div class="inline-fields">
            <label>Esito
              <select name="outcome" required>
                <option value="reached">Raggiunto</option>
                <option value="no-response">Nessuna risposta</option>
                <option value="message-left">Messaggio lasciato</option>
                <option value="other">Altro</option>
              </select>
            </label>
            <label>Nota <input name="note" maxlength="500"></label>
          </div>
          <div><button type="submit">Registra chiamata</button></div>
        </form>
      </section>
      <section data-sms>
        <h3>SMS</h3>
        <p class="muted" data-sms-blocked hidden></p>
        <form class="fields" data-sms-form>
          <label>Testo <textarea name="text" rows="3" maxlength="1000" required></textarea></label>
          <div class="dialog-actions">
            <button type="button" data-confirmation>Invia SMS di conferma</button>
            <button type="submit" class="primary">Invia SMS</button>
          </div>
          <p class="muted" data-confirmation-text></p>
        </form>
      </section>
      <section>
        <h3>Ultimi contatti</h3>
        <ul class="agenda-contact__history"></ul>
      </section>
      <p class="feedback" role="status" hidden></p>
      <div class="dialog-actions"><button type="button" data-close>Chiudi</button></div>
    </dialog>
  `);
  const dialog = container.querySelector('dialog');
  const feedback = container.querySelector('.feedback');
  const callForm = container.querySelector('[data-call-form]');
  const smsSection = container.querySelector('[data-sms]');
  const smsForm = container.querySelector('[data-sms-form]');
  const blocked = container.querySelector('[data-sms-blocked]');
  const confirmation = container.querySelector('[data-confirmation]');
  let appointment;
  let busy = false;

  function message(text = '', error = false) {
    feedback.hidden = !text;
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
  }

  function render(state) {
    container.querySelector('h2').textContent = t('Contatta {0}', state.patientName);
    const phone = container.querySelector('[data-phone]');
    const href = telHref(state.dial ?? state.phone);
    if (href) {
      const link = document.createElement('a');
      link.href = href;
      link.className = 'button';
      link.textContent = t('Chiama {0}', state.phone);
      phone.replaceChildren(link);
    } else {
      phone.textContent = t('Nessun numero di telefono in anagrafica.');
    }
    callForm.hidden = !can('agenda:write');
    smsSection.hidden = !can('messages:send');
    blocked.hidden = !state.smsBlocked;
    blocked.textContent = state.smsBlocked ?? '';
    for (const control of smsForm.querySelectorAll('textarea, button')) control.disabled = Boolean(state.smsBlocked);
    if (!smsForm.elements.text.value) smsForm.elements.text.value = state.texts.sms;
    container.querySelector('[data-confirmation-text]').textContent = t('SMS di conferma: «{0}»', state.texts.confirmation);
    container.querySelector('ul').replaceChildren(...(state.history.length ? state.history : [null]).map(entry => {
      const item = document.createElement('li');
      item.textContent = entry ? historyLabel(entry) : t('Nessun contatto registrato.');
      return item;
    }));
  }

  async function perform(task, done) {
    if (busy) return false;
    busy = true;
    dialog.setAttribute('aria-busy', 'true');
    message();
    try {
      render(await task());
      if (done) message(done);
      return true;
    } catch (error) {
      message(error.message, true);
      return false;
    } finally {
      busy = false;
      dialog.removeAttribute('aria-busy');
    }
  }

  const path = () => '/api/agenda/' + encodeURIComponent(appointment.id) + '/contact';
  const post = body => request(path(), { method: 'POST', body });

  callForm.addEventListener('submit', event => {
    event.preventDefault();
    perform(() => post({ action: 'call', outcome: callForm.elements.outcome.value, note: callForm.elements.note.value }), t('Chiamata registrata.'))
      .then(ok => ok && callForm.reset());
  });
  smsForm.addEventListener('submit', event => {
    event.preventDefault();
    perform(() => post({ action: 'sms', text: smsForm.elements.text.value }), t('SMS in coda.')).then(ok => ok && onSent());
  });
  confirmation.addEventListener('click', () => {
    perform(() => post({ action: 'confirmation' }), t('SMS di conferma in coda: la risposta «C» conferma l’appuntamento.')).then(ok => ok && onSent());
  });
  container.querySelector('[data-close]').addEventListener('click', () => dialog.close());

  return {
    open(visit) {
      appointment = visit;
      callForm.reset();
      smsForm.reset();
      message();
      container.querySelector('h2').textContent = t('Contatta {0}', visit.patientName);
      container.querySelector('ul').replaceChildren();
      if (!dialog.open) dialog.showModal();
      perform(() => request(path()));
    },
  };
}

// Pannello «Comunicazioni del paziente» nel dialogo dell'appuntamento (E18): ultimi contatti, caricati all'apertura.
export function mountAppointmentCommunications({ request, panel, onContact }) {
  const list = panel.querySelector('ul');
  const message = panel.querySelector('p');
  let appointment = null;
  let generation = 0;

  async function load() {
    const token = ++generation;
    list.replaceChildren();
    message.hidden = false;
    message.textContent = t('Caricamento delle comunicazioni…');
    try {
      const { history } = await request('/api/agenda/' + encodeURIComponent(appointment.id) + '/contact');
      if (token !== generation) return;
      list.replaceChildren(...history.map(entry => {
        const item = document.createElement('li');
        item.textContent = historyLabel(entry);
        return item;
      }));
      message.hidden = history.length > 0;
      message.textContent = t('Nessun contatto registrato.');
    } catch (error) {
      if (token === generation) message.textContent = error.message;
    }
  }

  panel.addEventListener('toggle', () => { if (panel.open && appointment) load(); });
  panel.querySelector('[data-contact]').addEventListener('click', () => onContact(appointment));
  return {
    show(visit) {
      generation++;
      appointment = visit?.patientId && visit.status === 'scheduled' ? visit : null;
      panel.hidden = !appointment;
      panel.open = false;
    },
  };
}
