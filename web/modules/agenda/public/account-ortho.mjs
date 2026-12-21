import { today as studioToday } from './studio-zone.mjs';
import { t, translateMarkup } from './i18n.mjs';
import { can } from './access.mjs';

// Contabilità › Casi ortodontici: onorario con quota dell'assicurazione, date del trattamento e addebiti
// di bandaggio, visite e rimozione collegati al caso.
function element(tag, properties = {}, children = []) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

export function mountAccountOrtho({ container, request, path, patient, formatAmount, parseAmount, dateLabel, onAccount }) {
  container.innerHTML = translateMarkup(`
    <details id="account-ortho" class="account-ledger">
      <summary>Casi ortodontici</summary>
      <form class="account-form-grid">
        <label>Onorario totale (EUR)<input name="fee" inputmode="decimal" maxlength="18" required placeholder="0,00"></label>
        <label>Quota dell’assicurazione (EUR)<input name="insurance" inputmode="decimal" maxlength="18" placeholder="0,00"></label>
        <label>Bandaggio (EUR)<input name="banding" inputmode="decimal" maxlength="18" placeholder="0,00"></label>
        <label>Visita (EUR)<input name="visit" inputmode="decimal" maxlength="18" placeholder="0,00"></label>
        <label>Rimozione (EUR)<input name="debond" inputmode="decimal" maxlength="18" placeholder="0,00"></label>
        <label>Data del bandaggio<input name="bandingDate" type="date" required></label>
        <label>Rimozione prevista<input name="expected" type="date"></label>
        <label>Nota<input name="note" maxlength="300"></label>
        <label class="planning-consent"><input name="transfer" type="checkbox"> Caso trasferito (bandaggio fatto altrove)</label>
        <button type="submit">Crea caso ortodontico</button>
      </form>
      <div data-cases></div>
      <p class="feedback" role="status" hidden></p>
    </details>`);
  const box = container.querySelector('#account-ortho');
  const form = box.querySelector('form');
  const feedback = box.querySelector('[role="status"]');
  const show = (message = '', error = false) => {
    feedback.textContent = message;
    feedback.classList.toggle('error', error);
    feedback.hidden = !message;
  };
  const base = () => path(patient()) + '/ortho-cases';

  async function call(suffix, options, message) {
    const current = patient();
    try {
      const result = await request(base() + suffix, options);
      if (current !== patient()) return;
      render(result.cases);
      if (result.account) onAccount(result.account, '');
      show(message ?? '');
    } catch (error) {
      if (current === patient()) show(error.message, true);
    }
  }

  function render(cases) {
    form.hidden = !can('account:write') || cases.some(item => item.active);
    box.querySelector('[data-cases]').replaceChildren(...cases.map(item => {
      const card = element('div', { className: 'account-plan' });
      card.dataset.active = String(item.active);
      card.append(element('h4', { textContent: item.active ? t('Caso ortodontico attivo') : t('Caso ortodontico chiuso') }));
      const dates = [t('bandaggio {0}', dateLabel(item.bandingDate))];
      if (item.isTransfer) dates.push(t('trasferito'));
      if (item.expectedDebondDate) dates.push(t('rimozione prevista {0}', dateLabel(item.expectedDebondDate)));
      if (item.debondDate) dates.push(t('rimozione {0}', dateLabel(item.debondDate)));
      card.append(element('p', { className: 'account-meta', textContent: dates.join(' · ') }));
      card.append(element('p', { className: 'account-meta', textContent: [
        t('Onorario {0}', formatAmount(item.feeCents)),
        t('assicurazione {0}', formatAmount(item.insuranceCents)),
        t('paziente {0}', formatAmount(item.patientCents)),
        t('addebitato {0}', formatAmount(item.chargedCents)),
        t('pagato {0}', formatAmount(item.paidCents)),
        t('da addebitare {0}', formatAmount(item.remainingCents)),
      ].join(' · ') }));
      card.append(element('p', { className: 'account-meta', textContent: t('Visite {0} di {1} da {2} · bandaggio {3} · rimozione {4}',
        item.visitsCharged, item.plannedVisits, formatAmount(item.visitCents), formatAmount(item.bandingCents), formatAmount(item.debondCents)) }));
      if (item.charges.length) {
        card.append(element('ul', { className: 'account-repeating-list' }, item.charges.map(charge =>
          element('li', { textContent: dateLabel(charge.date) + ' · ' + t(charge.label) + ' · ' + formatAmount(charge.amountCents) }))));
      }
      if (item.note) card.append(element('p', { className: 'muted', textContent: item.note }));
      if (can('account:write')) {
        const actions = element('div', { className: 'account-quick-buttons' });
        const button = (text, handler) => {
          const node = element('button', { type: 'button', textContent: text });
          node.addEventListener('click', handler);
          actions.append(node);
        };
        const charge = (kind, message) => () => call('/' + item.id + '/charges', { method: 'POST', body: { kind, date: studioToday() } }, message);
        if (item.active) {
          if (!item.isTransfer && !item.bandingCharged && item.bandingCents) button(t('Addebita il bandaggio'), charge('banding', t('Bandaggio addebitato.')));
          if (item.visitsCharged < item.plannedVisits) button(t('Addebita una visita'), charge('visit', t('Visita addebitata.')));
          button(t('Rimozione e chiusura'), charge('debond', t('Caso chiuso con la rimozione.')));
          button(t('Disattiva'), () => call('/' + item.id, { method: 'PATCH', body: { version: item.version, active: false } }, t('Caso disattivato.')));
        } else if (!item.debondCharged) {
          button(t('Riattiva'), () => call('/' + item.id, { method: 'PATCH', body: { version: item.version, active: true } }, t('Caso riattivato.')));
        }
        card.append(actions);
      }
      return card;
    }));
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const values = {};
    for (const [field, name] of [['feeCents', 'fee'], ['insuranceCents', 'insurance'], ['bandingCents', 'banding'], ['visitCents', 'visit'], ['debondCents', 'debond']]) {
      const text = form.elements[name].value.trim();
      const cents = text ? parseAmount(text) : 0;
      if (cents === null) {
        show(t('Inserisci un importo positivo con al massimo due decimali, ad esempio 25,50.'), true);
        return;
      }
      values[field] = cents;
    }
    call('', { method: 'POST', body: { ...values, bandingDate: form.elements.bandingDate.value,
      ...(form.elements.expected.value && { expectedDebondDate: form.elements.expected.value }),
      isTransfer: form.elements.transfer.checked, note: form.elements.note.value } }, t('Caso ortodontico creato.'))
      .then(() => {
        if (feedback.classList.contains('error')) return;
        form.reset();
        form.elements.bandingDate.value = studioToday();
      });
  });

  async function load() {
    const current = patient();
    if (!form.elements.bandingDate.value) form.elements.bandingDate.value = studioToday();
    try {
      const { cases } = await request(base());
      if (current === patient()) render(cases);
    } catch {
      // Il riquadro resta vuoto: gli errori del conto compaiono già nel modulo.
    }
  }

  return {
    load,
    reset() {
      form.reset();
      show();
      box.querySelector('[data-cases]').replaceChildren();
    },
  };
}
