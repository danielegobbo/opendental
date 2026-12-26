import { moneyFormat } from '../agenda/public/currency.mjs';
import { translate } from '../agenda/public/i18n.mjs';

// Testo semplice del preventivo di un piano, per l'invio per e-mail e per il consenso generato dal piano.
// Le descrizioni delle prestazioni seguono la lingua del paziente quando hanno una traduzione.
export function quoteLines(plan, language = 'it-IT', currency = 'EUR') {
  const money = moneyFormat(language, currency);
  const format = cents => money.format(cents / 100);
  const lines = plan.lines.map(line => [
    translate(language, line.label ?? line.code),
    line.tooth ? translate(language, 'Dente') + ' ' + line.tooth + (line.surfaces ? ' ' + line.surfaces : '') : '',
    line.quantity + ' × ' + format(line.unitCents)
      + (line.discountBps ? ' (' + translate(language, 'Sconto {0}%', (line.discountBps / 100).toLocaleString(language)) + ')' : ''),
    format(line.totalCents),
  ].filter(Boolean).join(' · '));
  return [...lines.map(line => '- ' + line), translate(language, 'Totale {0}', format(plan.totalCents))];
}

export function quoteText(plan, { patientName, studioName = '', language = 'it-IT', currency = 'EUR' } = {}) {
  const dates = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone: 'UTC' });
  return [
    translate(language, 'Preventivo') + ' · ' + plan.title,
    patientName ? translate(language, 'Paziente: {0}', patientName) : null,
    translate(language, 'Proposta del {0} · revisione {1}', dates.format(new Date(plan.createdAt)), plan.version),
    '',
    ...quoteLines(plan, language, currency),
    ...plan.note ? ['', translate(language, 'Nota: {0}', plan.note)] : [],
    '',
    translate(language, 'Per domande o per confermare il piano contatta lo studio.'),
    studioName || null,
  ].filter(line => line !== null).join('\n');
}
