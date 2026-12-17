import { locale, t } from './i18n.mjs';

const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
export const formatCents = cents => euro.format(cents / 100);

// Avanzamento rispetto all'obiettivo: percentuale intera, assente senza obiettivo.
export function goalShare(productionCents, goalCents) {
  return goalCents > 0 ? Math.round(productionCents * 100 / goalCents) : null;
}

// Riepilogo della produzione del giorno per operatore (filtro operatore dell'agenda: solo la sua riga e il suo totale).
export function productionRows(report, providerId = '') {
  const rows = providerId ? report.providers.filter(row => row.providerId === providerId) : report.providers;
  const totals = rows.reduce((sum, row) => ({
    scheduledCents: sum.scheduledCents + row.scheduledCents, completedCents: sum.completedCents + row.completedCents,
    productionCents: sum.productionCents + row.productionCents, goalCents: sum.goalCents + row.goalCents,
  }), { scheduledCents: 0, completedCents: 0, productionCents: 0, goalCents: 0 });
  return { rows, totals };
}

function cell(tag, text, scope) {
  const element = document.createElement(tag);
  element.textContent = text;
  if (scope) element.scope = scope;
  return element;
}

function goalText({ productionCents, goalCents }) {
  const share = goalShare(productionCents, goalCents);
  return share === null ? '—' : t('{0} ({1}%)', formatCents(goalCents), share);
}

export function renderProduction(container, report, providerId = '') {
  const { rows, totals } = productionRows(report, providerId);
  const share = goalShare(totals.productionCents, totals.goalCents);
  container.querySelector('[data-total]').textContent = share === null
    ? t('Produzione {0}: programmata {1}, eseguita {2}. Nessun obiettivo per i turni del giorno.',
      formatCents(totals.productionCents), formatCents(totals.scheduledCents), formatCents(totals.completedCents))
    : t('Produzione {0} su un obiettivo di {1} ({2}%): programmata {3}, eseguita {4}.', formatCents(totals.productionCents),
      formatCents(totals.goalCents), share, formatCents(totals.scheduledCents), formatCents(totals.completedCents));
  const meter = container.querySelector('meter');
  meter.hidden = share === null;
  meter.max = Math.max(totals.goalCents, 1);
  meter.value = Math.min(totals.productionCents, meter.max);
  meter.low = meter.max * 0.6;
  meter.high = meter.max * 0.9;
  meter.optimum = meter.max;
  container.querySelector('tbody').replaceChildren(...rows.map(row => {
    const line = document.createElement('tr');
    line.append(cell('th', row.name ?? t('Senza operatore'), 'row'), cell('td', formatCents(row.scheduledCents)),
      cell('td', formatCents(row.completedCents)), cell('td', formatCents(row.productionCents)), cell('td', goalText(row)));
    return line;
  }));
  container.querySelector('table').hidden = rows.length === 0;
}
