import { today as studioToday } from './studio-zone.mjs';
import { t, translateMarkup } from './i18n.mjs';

// Griglia dei movimenti del conto (scheda Main e Show del modulo Account di Open Dental): filtro per date,
// saldo progressivo, imputazioni sotto gli addebiti, vista per data di servizio; riepilogo con anzianità del saldo,
// credito non imputato e quota attesa dalle pratiche assicurative.
const bucketLabels = [['days0to30', '0–30 giorni'], ['days31to60', '31–60 giorni'], ['days61to90', '61–90 giorni'], ['days90plus', 'Oltre 90 giorni']];

function shiftDays(date, days) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
}

function cell(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function mountLedger({ section, summaryContainer, formatAmount, dateLabel, entryLabel, typeLine, entryActions }) {
  section.innerHTML = translateMarkup(`
    <h3 id="account-ledger-title">Movimenti</h3>
    <form id="account-ledger-filter" class="account-ledger-filter" aria-label="Filtro dei movimenti">
      <div class="account-ledger-presets" role="group" aria-label="Periodo">
        <button type="button" data-days="0">Oggi</button>
        <button type="button" data-days="45">Ultimi 45 giorni</button>
        <button type="button" data-days="90">Ultimi 90 giorni</button>
        <button type="button" data-days="all" aria-pressed="true">Tutte le date</button>
      </div>
      <label>Dal <input name="from" type="date"></label>
      <label>Al <input name="to" type="date"></label>
      <label class="planning-consent"><input name="breakdown" type="checkbox"> Mostra le imputazioni</label>
      <label class="planning-consent"><input name="service" type="checkbox"> Vista per data di servizio</label>
    </form>
    <p id="account-empty" class="account-meta">Nessun movimento registrato.</p>
    <div id="account-table-wrap" class="table-wrap" role="region" aria-labelledby="account-ledger-title" tabindex="0" hidden>
      <table aria-labelledby="account-ledger-title">
        <thead>
          <tr><th scope="col">Data</th><th scope="col">Descrizione</th><th scope="col">Tipo</th><th scope="col">Importo</th><th scope="col">Residuo</th><th scope="col">Saldo</th><th scope="col"><span class="visually-hidden">Azioni</span></th></tr>
        </thead>
        <tbody id="account-entries"></tbody>
      </table>
    </div>`);
  summaryContainer.innerHTML = translateMarkup(`
    <dl class="account-summary">
      <div id="account-insurance-pending" hidden><dt>Quota assicurativa attesa</dt><dd></dd></div>
      <div id="account-estimated" hidden><dt>Saldo stimato dopo l’assicurazione</dt><dd></dd></div>
    </dl>
    <table class="account-aging" aria-label="Anzianità del saldo">
      <thead><tr><th scope="col">0–30 giorni</th><th scope="col">31–60 giorni</th><th scope="col">61–90 giorni</th><th scope="col">Oltre 90 giorni</th></tr></thead>
      <tbody><tr></tr></tbody>
    </table>
    <details id="account-unallocated" hidden>
      <summary></summary>
      <ul class="account-unallocated" role="list"></ul>
    </details>`);
  const find = id => section.querySelector('#' + id);
  const filter = find('account-ledger-filter');
  const body = find('account-entries');
  const presets = [...filter.querySelectorAll('[data-days]')];
  let account = null;

  function markPreset(button) {
    for (const item of presets) item.setAttribute('aria-pressed', String(item === button));
  }
  for (const button of presets) {
    button.addEventListener('click', () => {
      const today = studioToday();
      const days = button.dataset.days;
      filter.elements.from.value = days === 'all' ? '' : shiftDays(today, -Number(days));
      filter.elements.to.value = days === 'all' ? '' : today;
      markPreset(button);
      draw();
    });
  }
  for (const name of ['from', 'to']) filter.elements[name].addEventListener('change', () => { markPreset(null); draw(); });
  for (const name of ['breakdown', 'service']) filter.elements[name].addEventListener('change', draw);

  function range() {
    const { from, to } = filter.elements;
    return { from: from.value || null, to: to.value || null };
  }
  const inRange = (date, { from, to }) => (!from || date >= from) && (!to || date <= to);

  function row(entry, { balance = null, residual, subrow = false, amount = null }) {
    const tr = document.createElement('tr');
    const signed = amount ?? (entry.kind === 'payment' ? -entry.amountCents : entry.amountCents);
    const label = cell('th', (subrow ? '↳ ' : '') + entryLabel(entry), 'account-entry-label');
    label.scope = 'row';
    tr.append(
      cell('td', dateLabel(entry.date), 'account-entry-date'),
      label,
      cell('td', typeLine(entry)),
      cell('td', formatAmount(signed), 'account-entry-amount'),
      cell('td', residual === null ? '' : formatAmount(residual), 'account-entry-amount'),
      cell('td', balance === null ? '' : formatAmount(balance), 'account-entry-amount'),
      subrow ? cell('td', '', 'account-entry-actions') : entryActions(entry),
    );
    if (entry.reversedBy) tr.classList.add('account-reversed');
    if (subrow) tr.classList.add('account-subrow');
    else {
      if (entry.note) label.append(cell('small', entry.note, 'account-entry-note'));
      const related = entry.relatedEntryId && account.entries.find(item => item.id === entry.relatedEntryId);
      if (related) label.append(cell('small', t('Riferita a: {0}', entryLabel(related)), 'account-entry-note'));
    }
    return tr;
  }

  function noteRow(text, cents) {
    const tr = document.createElement('tr');
    tr.className = 'account-opening';
    const label = cell('th', text);
    label.scope = 'row';
    label.colSpan = 5;
    tr.append(label, cell('td', formatAmount(cents), 'account-entry-amount'), cell('td', ''));
    return tr;
  }

  function draw() {
    if (!account) return;
    const { entries, allocations = [] } = account;
    const byId = new Map(entries.map(entry => [entry.id, entry]));
    const assigned = new Map();
    for (const { paymentId, debitId, amountCents } of allocations) {
      for (const id of [paymentId, debitId]) assigned.set(id, (assigned.get(id) ?? 0) + amountCents);
    }
    const residual = entry => entry.amountCents - (assigned.get(entry.id) ?? 0);
    // Saldo progressivo in ordine cronologico (le voci arrivano dalla più recente).
    const running = new Map();
    let total = 0;
    for (const entry of [...entries].reverse()) {
      total += entry.kind === 'payment' ? -entry.amountCents : entry.amountCents;
      running.set(entry.id, total);
    }
    const period = range();
    const rows = document.createDocumentFragment();
    let shown = 0;
    if (filter.elements.service.checked) {
      // Per data di servizio: ogni addebito con i crediti imputati e il suo storno; poi gli altri movimenti.
      const placed = new Set();
      const groups = entries.filter(entry => entry.kind === 'debit' && !entry.reversesId);
      for (const debit of groups) {
        if (!inRange(debit.date, period)) continue;
        const reversal = debit.reversedBy && byId.get(debit.reversedBy);
        rows.append(row(debit, { residual: reversal ? 0 : residual(debit) }));
        placed.add(debit.id);
        shown++;
        for (const allocation of allocations.filter(item => item.debitId === debit.id)) {
          const credit = byId.get(allocation.paymentId);
          if (credit) rows.append(row(credit, { residual: null, subrow: true, amount: -allocation.amountCents }));
        }
        if (reversal) {
          rows.append(row(reversal, { residual: null, subrow: true }));
          placed.add(reversal.id);
        }
      }
      const others = entries.filter(entry => !placed.has(entry.id) && inRange(entry.date, period)
        && !(entry.kind === 'payment' && !entry.reversedBy && residual(entry) === 0));
      if (others.length) {
        const heading = document.createElement('tr');
        heading.className = 'account-group';
        const label = cell('th', t('Crediti non imputati e altri movimenti'));
        label.colSpan = 7;
        label.scope = 'rowgroup';
        heading.append(label);
        rows.append(heading);
        for (const entry of others) {
          rows.append(row(entry, { residual: residual(entry) }));
          shown++;
        }
      }
      rows.append(noteRow(t('Saldo attuale'), account.balanceCents));
    } else {
      for (const entry of entries) {
        if (!inRange(entry.date, period)) continue;
        rows.append(row(entry, { balance: running.get(entry.id), residual: residual(entry) }));
        shown++;
        if (filter.elements.breakdown.checked && entry.kind === 'debit') {
          for (const allocation of allocations.filter(item => item.debitId === entry.id)) {
            const credit = byId.get(allocation.paymentId);
            if (credit) rows.append(row(credit, { residual: null, subrow: true, amount: -allocation.amountCents }));
          }
        }
      }
      // Con un periodo, il saldo precedente chiude la tabella (le voci sono dalla più recente).
      if (period.from) {
        const before = entries.find(entry => entry.date < period.from);
        const opening = before ? running.get(before.id) : 0;
        rows.append(noteRow(t('Saldo precedente al {0}', dateLabel(period.from)), opening));
      }
    }
    body.replaceChildren(rows);
    find('account-empty').hidden = shown > 0;
    find('account-empty').textContent = entries.length ? t('Nessun movimento nel periodo scelto.') : t('Nessun movimento registrato.');
    find('account-table-wrap').hidden = !entries.length;
  }

  function drawSummary(summary) {
    summaryContainer.hidden = !summary;
    if (!summary) return;
    const pending = summary.insurancePendingCents;
    const pendingBox = summaryContainer.querySelector('#account-insurance-pending');
    const estimatedBox = summaryContainer.querySelector('#account-estimated');
    pendingBox.hidden = estimatedBox.hidden = !pending;
    pendingBox.querySelector('dd').textContent = formatAmount(pending);
    estimatedBox.querySelector('dd').textContent = formatAmount(account.balanceCents - pending);
    summaryContainer.querySelector('.account-aging tbody tr').replaceChildren(
      ...bucketLabels.map(([key]) => cell('td', formatAmount(summary.aging[key]), 'account-entry-amount')));
    const unallocated = summaryContainer.querySelector('#account-unallocated');
    unallocated.hidden = !summary.unallocatedCents;
    unallocated.querySelector('summary').textContent = t('Credito non imputato: {0}', formatAmount(summary.unallocatedCents));
    unallocated.querySelector('ul').replaceChildren(...summary.unallocated.map(item =>
      cell('li', dateLabel(item.date) + ' · ' + item.label + ' · ' + formatAmount(item.openCents))));
  }

  return {
    render(next) {
      account = next;
      drawSummary(next.summary);
      draw();
    },
    reset() {
      account = null;
      filter.reset();
      markPreset(presets.at(-1));
      body.replaceChildren();
    },
  };
}
