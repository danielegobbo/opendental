import { printSheet } from './agenda-print.mjs';
import { locale, t } from './i18n.mjs';
import { button, element } from './list-tools.mjs';

const stamp = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Foglio di un report: studio, titolo, periodo, filtri e una o più tabelle.
 * `sections`: [{ title, columns: [{ label, numeric }], rows: [[testo]], totals: [testo] }].
 */
export function renderReportSheet(root, { studio, title, period, filters = [], notes = [], sections, userName }) {
  const head = element('header', undefined, 'report-sheet__head');
  if (studio) head.append(element('p', studio, 'report-sheet__studio'));
  head.append(element('h1', title, 'print-title'));
  if (period) head.append(element('p', period, 'report-sheet__period'));
  if (filters.length) head.append(element('p', t('Filtri: {0}', filters.join(' · ')), 'report-sheet__filters'));
  for (const note of notes) head.append(element('p', note, 'report-sheet__note'));
  root.append(head);
  for (const { title: heading, columns, rows, totals } of sections) {
    if (heading) root.append(element('h2', heading, 'report-sheet__heading'));
    if (!rows.length) {
      root.append(element('p', t('Nessun dato nel periodo selezionato.')));
      continue;
    }
    const table = element('table', undefined, 'report-sheet__table');
    const line = (cells, tag, parent) => {
      const row = element('tr');
      cells.forEach((text, index) => {
        const cell = element(tag, text, columns[index].numeric ? 'numeric' : undefined);
        if (tag === 'th' && parent.tagName === 'THEAD') cell.scope = 'col';
        row.append(cell);
      });
      parent.append(row);
    };
    line(columns.map(column => column.label), 'th', table.createTHead());
    const body = table.createTBody();
    for (const row of rows) line(row, 'td', body);
    if (totals) line(totals, 'th', table.createTFoot());
    root.append(table);
  }
  root.append(element('p', t('Stampato il {0} da {1}', stamp.format(new Date()), userName), 'print-footer'));
}

/** Anteprima del foglio con la scelta dell'orientamento; la stampa numera le pagine e ripete l'intestazione delle colonne. */
export function openReportPreview(model, { orientation = 'portrait' } = {}) {
  const dialog = element('dialog', undefined, 'report-preview');
  dialog.setAttribute('aria-labelledby', 'report-preview-title');
  const heading = element('h2', t('Anteprima di stampa'));
  heading.id = 'report-preview-title';
  const choice = element('select');
  for (const [value, label] of [['portrait', 'Verticale'], ['landscape', 'Orizzontale']]) choice.append(new Option(t(label), value, false, value === orientation));
  const label = element('label', t('Orientamento') + ' ');
  label.append(choice);
  const sheet = element('div', undefined, 'report-sheet');
  sheet.tabIndex = 0;
  sheet.setAttribute('role', 'region');
  sheet.setAttribute('aria-label', t('Foglio del report'));
  renderReportSheet(sheet, model);
  const turn = () => { sheet.dataset.orientation = choice.value; };
  choice.addEventListener('change', turn);
  turn();
  const print = button(t('Stampa'), () => printSheet('report-' + choice.value, root => renderReportSheet(root, model)));
  print.className = 'primary';
  const actions = element('div', undefined, 'report-preview__actions');
  actions.append(label, print, button(t('Chiudi'), () => dialog.close()));
  dialog.append(heading, actions, sheet);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}
