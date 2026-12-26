import { today as studioToday } from './studio-zone.mjs';
import { t, translateMarkup, translateValue } from './i18n.mjs';
import { can } from './access.mjs';

// Contabilità › strumenti: prestazioni rapide, pagamento ripartito su più addebiti, acconti,
// addebiti ricorrenti e riepilogo di fine visita.
function element(tag, properties = {}, children = []) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

export function mountAccountTools({ container, request, path, patient, formatAmount, parseAmount, printWindow, dateLabel,
  methodOptions, procedureOptions, onAccount }) {
  container.innerHTML = translateMarkup(`
    <section id="account-quick" class="account-ledger" hidden>
      <h3>Prestazioni rapide</h3>
      <div class="account-quick-buttons" data-buttons></div>
      <p class="feedback" role="status" hidden></p>
    </section>
    <details id="account-split" class="account-ledger">
      <summary>Pagamento ripartito</summary>
      <p class="muted">Un pagamento imputato a più addebiti aperti nella stessa operazione.</p>
      <form>
        <div class="account-form-grid">
          <label>Importo in EUR<input name="amount" inputmode="decimal" maxlength="18" placeholder="Somma delle quote"></label>
          <label>Data<input name="date" type="date" required></label>
          <label>Metodo<select name="method" required></select></label>
        </div>
        <ul class="account-split-debits" role="list" data-debits></ul>
        <p class="account-meta" data-total aria-live="polite"></p>
        <button type="submit">Registra pagamento ripartito</button>
      </form>
      <p class="feedback" role="status" hidden></p>
    </details>
    <details id="account-prepayments" class="account-ledger">
      <summary>Acconti</summary>
      <p class="muted">Un acconto resta da parte, senza coprire gli addebiti, finché non lo applichi.</p>
      <form class="account-form-grid">
        <label>Importo in EUR<input name="amount" inputmode="decimal" maxlength="18" required placeholder="0,00"></label>
        <label>Data<input name="date" type="date" required></label>
        <label>Metodo<select name="method" required></select></label>
        <label>Nota<input name="note" maxlength="300"></label>
        <button type="submit">Registra acconto</button>
      </form>
      <ul class="account-prepayment-list" role="list" data-list></ul>
      <p class="account-meta" data-total></p>
      <button type="button" data-apply hidden>Applica agli addebiti aperti</button>
      <p class="feedback" role="status" hidden></p>
    </details>
    <details id="account-repeating" class="account-ledger">
      <summary>Addebiti ricorrenti</summary>
      <p class="muted">Addebito mensile dalla data di inizio; «Registra gli addebiti scaduti» registra le scadenze passate non ancora addebitate.</p>
      <form class="account-form-grid">
        <label>Prestazione<select name="procedure" required></select></label>
        <label>Importo in EUR<input name="amount" inputmode="decimal" maxlength="18" placeholder="Prezzo del listino"></label>
        <label>Inizio<input name="start" type="date" required></label>
        <label>Fine<input name="stop" type="date"></label>
        <label>Nota<input name="note" maxlength="300"></label>
        <button type="submit">Aggiungi addebito ricorrente</button>
      </form>
      <ul class="account-repeating-list" role="list" data-list></ul>
      <button type="button" data-post>Registra gli addebiti scaduti</button>
      <p class="feedback" role="status" hidden></p>
    </details>
    <div class="account-walkout">
      <label>Riepilogo del giorno<input id="account-walkout-date" type="date"></label>
      <button type="button" id="account-walkout">Riepilogo di fine visita</button>
      <p class="feedback" role="status" hidden></p>
    </div>`);
  const find = id => container.querySelector('#' + id);
  const status = (section, message = '', error = false) => {
    const node = section.querySelector(':scope > [role="status"], :scope > .feedback');
    node.textContent = message;
    node.classList.toggle('error', error);
    node.hidden = !message;
  };
  const quick = find('account-quick');
  const split = find('account-split');
  const prepay = find('account-prepayments');
  const repeating = find('account-repeating');
  const walkoutBox = container.querySelector('.account-walkout');
  const base = () => path(patient());
  let openDebits = [];

  async function call(section, suffix, options, message) {
    const current = patient();
    try {
      const result = await request(base() + suffix, options);
      if (current !== patient()) return null;
      if (result.account) onAccount(result.account, '');
      status(section, message ?? '');
      return result;
    } catch (error) {
      if (current === patient()) status(section, error.message, true);
      return null;
    }
  }

  // Prestazioni rapide.
  async function loadQuick() {
    const current = patient();
    const { quickCharges } = await request(base() + '/quick-charges').catch(() => ({ quickCharges: [] }));
    if (current !== patient()) return;
    quick.hidden = !quickCharges.length || !can('account:write');
    quick.querySelector('[data-buttons]').replaceChildren(...quickCharges.map(item => {
      const button = element('button', { type: 'button', textContent: t(item.name), title: item.codes.join(' + ') });
      button.addEventListener('click', () => call(quick, '/quick-charges', { method: 'POST',
        body: { quickChargeId: item.id, date: studioToday() } }, t('Addebitato: {0}', t(item.name))));
      return button;
    }));
  }

  // Pagamento ripartito: una quota per ogni addebito aperto scelto.
  const splitForm = split.querySelector('form');
  function splitTotal() {
    let total = 0;
    for (const input of splitForm.querySelectorAll('[data-debit]')) {
      if (!input.value.trim()) continue;
      const cents = parseAmount(input.value);
      if (cents === null) return null;
      total += cents;
    }
    return total;
  }
  function syncSplitTotal() {
    const total = splitTotal();
    split.querySelector('[data-total]').textContent = total === null ? t('Controlla le quote.') : t('Quote: {0}', formatAmount(total));
  }
  splitForm.addEventListener('input', syncSplitTotal);
  splitForm.addEventListener('submit', event => {
    event.preventDefault();
    const splits = [...splitForm.querySelectorAll('[data-debit]')].filter(input => input.value.trim())
      .map(input => ({ debitId: input.dataset.debit, amountCents: parseAmount(input.value) }));
    const total = splitTotal();
    const typed = splitForm.elements.amount.value.trim();
    const amountCents = typed ? parseAmount(typed) : total;
    if (!splits.length || total === null || amountCents === null || splits.some(item => item.amountCents === null)) {
      status(split, t('Indica almeno una quota con al massimo due decimali, ad esempio 25,50.'), true);
      return;
    }
    call(split, '/payments', { method: 'POST', body: { amountCents, date: splitForm.elements.date.value, label: t('Pagamento ripartito'),
      method: splitForm.elements.method.value, splits } }, t('Pagamento ripartito registrato.'))
      .then(result => { if (result) splitForm.elements.amount.value = ''; });
  });

  // Acconti.
  const prepayForm = prepay.querySelector('form');
  async function loadPrepayments() {
    const current = patient();
    const data = await request(base() + '/prepayments').catch(() => null);
    if (!data || current !== patient()) return;
    prepay.querySelector('[data-list]').replaceChildren(...data.items.map(item =>
      element('li', { textContent: dateLabel(item.date) + ' · ' + item.label + ' · ' + t('disponibile {0}', formatAmount(item.openCents)) })));
    prepay.querySelector('[data-total]').textContent = data.totalCents ? t('Acconti disponibili: {0}', formatAmount(data.totalCents)) : t('Nessun acconto disponibile.');
    prepay.querySelector('[data-apply]').hidden = !data.totalCents || !openDebits.length || !can('account:write');
  }
  prepayForm.addEventListener('submit', event => {
    event.preventDefault();
    const amountCents = parseAmount(prepayForm.elements.amount.value);
    if (amountCents === null) {
      status(prepay, t('Inserisci un importo positivo con al massimo due decimali, ad esempio 25,50.'), true);
      return;
    }
    const current = patient();
    request(base() + '?include=allocations,summary', { method: 'POST', body: { kind: 'payment', prepayment: true, amountCents, date: prepayForm.elements.date.value,
      label: t('Acconto'), method: prepayForm.elements.method.value, ...(prepayForm.elements.note.value.trim() && { note: prepayForm.elements.note.value }) } })
      .then(result => {
        if (current !== patient()) return;
        prepayForm.elements.amount.value = '';
        prepayForm.elements.note.value = '';
        onAccount(result.account ?? result, '');
        status(prepay, t('Acconto registrato.'));
      })
      .catch(error => { if (current === patient()) status(prepay, error.message, true); });
  });
  prepay.querySelector('[data-apply]').addEventListener('click', () =>
    call(prepay, '/prepayments', { method: 'POST', body: {} }).then(result => {
      if (result) status(prepay, t('Acconti applicati: {0}', formatAmount(result.result)));
    }));

  // Addebiti ricorrenti.
  const repeatingForm = repeating.querySelector('form');
  function renderRepeating(charges) {
    repeating.querySelector('[data-list]').replaceChildren(...charges.map(charge => {
      const parts = [t(charge.label), t('{0} al mese', formatAmount(charge.amountCents)), t('dal {0}', dateLabel(charge.startDate))];
      if (charge.stopDate) parts.push(t('fino al {0}', dateLabel(charge.stopDate)));
      parts.push(t('registrati {0}', charge.posted));
      if (charge.pending) parts.push(t('da registrare {0}', charge.pending));
      if (charge.nextDue) parts.push(t('prossimo {0}', dateLabel(charge.nextDue)));
      if (charge.note) parts.push(charge.note);
      const item = element('li', {}, [element('span', { textContent: parts.join(' · ') })]);
      if (charge.active && can('account:write')) {
        const stop = element('button', { type: 'button', textContent: t('Termina oggi') });
        stop.addEventListener('click', async () => {
          const result = await call(repeating, '/repeating-charges/' + charge.id, { method: 'PATCH',
            body: { version: charge.version, stopDate: studioToday() } }, t('Addebito ricorrente terminato.'));
          if (result) renderRepeating(result.charges);
        });
        item.append(' ', stop);
      }
      return item;
    }));
    repeating.querySelector('[data-post]').hidden = !charges.some(charge => charge.pending) || !can('account:write');
  }
  async function loadRepeating() {
    const current = patient();
    const data = await request(base() + '/repeating-charges').catch(() => null);
    if (data && current === patient()) renderRepeating(data.charges);
  }
  repeatingForm.addEventListener('submit', async event => {
    event.preventDefault();
    const typed = repeatingForm.elements.amount.value.trim();
    const amountCents = typed ? parseAmount(typed) : undefined;
    if (amountCents === null) {
      status(repeating, t('Inserisci un importo positivo con al massimo due decimali, ad esempio 25,50.'), true);
      return;
    }
    const result = await call(repeating, '/repeating-charges', { method: 'POST', body: { procedureCode: repeatingForm.elements.procedure.value,
      startDate: repeatingForm.elements.start.value, ...(repeatingForm.elements.stop.value && { stopDate: repeatingForm.elements.stop.value }),
      ...(amountCents !== undefined && { amountCents }), note: repeatingForm.elements.note.value } }, t('Addebito ricorrente aggiunto.'));
    if (result) {
      renderRepeating(result.charges);
      repeatingForm.elements.amount.value = '';
      repeatingForm.elements.note.value = '';
    }
  });
  repeating.querySelector('[data-post]').addEventListener('click', async () => {
    const result = await call(repeating, '/repeating-charges/post', { method: 'POST', body: {} });
    if (!result) return;
    status(repeating, t('Addebiti ricorrenti registrati: {0}', result.result.length));
    void loadRepeating();
  });

  // Riepilogo di fine visita (Walkout).
  find('account-walkout').addEventListener('click', async () => {
    const date = find('account-walkout-date').value || studioToday();
    const page = printWindow(t('Riepilogo di fine visita'));
    if (!page) return;
    try {
      const data = await request(base() + '/walkout?' + new URLSearchParams({ date }));
      page.add('h1', t('Riepilogo di fine visita'));
      page.add('p', t('Paziente: {0}', data.patient.firstName + ' ' + data.patient.lastName));
      page.add('p', t('Data: {0}', dateLabel(data.date)));
      const table = page.add('table');
      table.style.borderCollapse = 'collapse';
      table.style.width = '100%';
      const row = (cells, tag = 'td') => {
        const tr = page.add('tr', undefined, table);
        cells.forEach((text, index) => {
          const td = page.add(tag, text, tr);
          td.style.borderBottom = '1px solid #ccc';
          td.style.padding = '.3rem';
          if (index === 1) td.style.textAlign = 'right';
        });
      };
      row([t('Descrizione'), t('Importo')], 'th');
      for (const entry of data.entries) row([translateValue(entry.label), formatAmount(entry.kind === 'payment' ? -entry.amountCents : entry.amountCents)]);
      if (!data.entries.length) page.add('p', t('Nessun movimento nel giorno.'));
      page.add('p', t('Prestazioni del giorno {0} · Pagamenti e accrediti {1}', formatAmount(data.chargesCents), formatAmount(data.creditsCents)));
      page.add('p', t('Saldo del conto: {0}', formatAmount(data.balanceCents)));
      page.add('p', data.nextAppointment
        ? t('Prossimo appuntamento: {0}', new Intl.DateTimeFormat(document.documentElement.lang || undefined, { dateStyle: 'full', timeStyle: 'short' })
          .format(new Date(data.nextAppointment.startMinute * 60_000)))
        : t('Nessun appuntamento futuro in agenda.'));
      page.add('p', t('Documento dimostrativo con dati fittizi, senza valore fiscale.'));
      page.view.print();
      status(walkoutBox);
    } catch (error) {
      page.view.close();
      status(walkoutBox, error.message, true);
    }
  });

  function fillSelects() {
    for (const form of [splitForm, prepayForm]) {
      const select = form.elements.method;
      const chosen = select.value;
      select.replaceChildren(...methodOptions().map(([value, label]) => new Option(label, value)));
      if ([...select.options].some(option => option.value === chosen)) select.value = chosen;
    }
    const procedure = repeatingForm.elements.procedure;
    const chosen = procedure.value;
    procedure.replaceChildren(...procedureOptions().map(([value, label]) => new Option(label, value)));
    if ([...procedure.options].some(option => option.value === chosen)) procedure.value = chosen;
  }

  return {
    // Dopo ogni aggiornamento del conto: addebiti aperti per la ripartizione, elenchi e acconti.
    render(account, residual, entryLabel) {
      openDebits = account.entries.filter(entry => entry.kind === 'debit' && !entry.reversesId && !entry.reversedBy && residual(entry) > 0);
      const debits = split.querySelector('[data-debits]');
      debits.replaceChildren(...openDebits.map(entry => {
        const input = element('input', { inputMode: 'decimal', maxLength: 18, placeholder: '0,00' });
        input.dataset.debit = entry.id;
        input.setAttribute('aria-label', t('Quota per {0}', entryLabel(entry)));
        const fill = element('button', { type: 'button', textContent: t('Residuo') });
        fill.addEventListener('click', () => {
          input.value = formatAmount(residual(entry)).replace(/[^\d,.-]/g, '');
          syncSplitTotal();
        });
        return element('li', {}, [element('span', { textContent: dateLabel(entry.date) + ' · ' + entryLabel(entry) + ' · '
          + t('residuo {0}', formatAmount(residual(entry))) }), ' ', input, ' ', fill]);
      }));
      split.hidden = !openDebits.length || !can('account:write');
      syncSplitTotal();
      fillSelects();
      for (const form of [splitForm, prepayForm]) if (!form.elements.date.value) form.elements.date.value = studioToday();
      if (!repeatingForm.elements.start.value) repeatingForm.elements.start.value = studioToday();
      prepayForm.hidden = repeatingForm.hidden = !can('account:write');
      void loadPrepayments();
    },
    load() {
      void loadQuick();
      void loadRepeating();
    },
    reset() {
      for (const section of [quick, split, prepay, repeating, walkoutBox]) status(section);
      for (const form of [splitForm, prepayForm, repeatingForm]) form.reset();
      find('account-walkout-date').value = '';
      quick.hidden = true;
    },
  };
}
