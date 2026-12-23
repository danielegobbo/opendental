import { labelLines, printSheet, renderLabel } from './agenda-print.mjs';
import { t } from './i18n.mjs';
import { button, element, selection } from './list-tools.mjs';

// Azioni sulle righe degli elenchi di pazienti: etichette, lettere da modello e auguri di compleanno.
// Il testo si stampa o si copia, non si invia. Il consenso per i compleanni lo controlla il server.
const actionLists = new Set(['birthdays', 'treatment-finder', 'active-patients', 'new-patients']);
const maxLabels = 100;

/** `section` contiene la tabella del report; `update(report)` va chiamata dopo ogni disegno delle righe. */
export function createReportListActions({ request, section }) {
  const field = (label, control) => {
    const node = element('label', t(label) + ' ');
    node.append(control);
    return node;
  };
  const input = (type, options) => Object.assign(element('input'), { type, ...options });
  const row = (...nodes) => {
    const node = element('div', undefined, 'report-list-actions__row');
    node.append(...nodes);
    return node;
  };
  const toolbar = element('div', undefined, 'report-list-actions');
  toolbar.hidden = true;
  const count = element('p', undefined, 'muted');
  const labels = button(t('Stampa etichette'), () => run('labels'));
  const greetings = button(t('Prepara auguri'), () => run('greetings'));
  const template = element('select');
  const recipient = input('text', { maxLength: 120 });
  const note = input('text', { maxLength: 1500 });
  const letter = button(t('Prepara lettere'), () => run('letter', { template: template.value, recipient: recipient.value, note: note.value }));
  const letterRow = row(field('Modello di lettera', template), field('Destinatario (facoltativo)', recipient), field('Testo aggiuntivo (facoltativo)', note), letter);
  letterRow.hidden = true;
  const freeText = Object.assign(element('textarea'), { rows: 3, maxLength: 300 });
  const copies = input('number', { min: 1, max: maxLabels, value: 1 });
  const free = element('details');
  free.append(element('summary', t('Etichette con testo libero')), row(field('Testo dell’etichetta', freeText), field('Copie', copies),
    button(t('Stampa etichette con testo'), printFree)));
  const feedback = element('p', undefined, 'feedback');
  feedback.setAttribute('role', 'status');
  feedback.hidden = true;
  const output = element('pre', undefined, 'documents-letter-preview');
  const print = button(t('Stampa testo'), printTexts);
  const copy = button(t('Copia testo'), copyTexts);
  const result = element('div');
  result.append(row(print, copy), output);
  result.hidden = true;
  toolbar.append(count, row(labels, greetings), letterRow, free, feedback, result);
  section.append(toolbar);

  let report = null;
  let texts = [];
  let busy = false;
  let templates;
  // Le chiavi sono le righe: un paziente può comparire più volte nelle cure da fare.
  const selected = selection(() => sync());
  const patients = () => [...new Set([...selected.keys].map(index => report.rows[index].patientId))];

  function sync() {
    if (!report) return;
    const size = patients().length;
    count.textContent = t('Pazienti scelti: {0}', size);
    for (const node of [labels, greetings, letter]) node.disabled = busy || !size;
  }
  function say(message = '', error = false) {
    feedback.textContent = message;
    feedback.classList.toggle('error', error);
    feedback.hidden = !message;
  }
  function show(entries) {
    texts = entries;
    output.textContent = entries.map(entry => [entry.title, ...entry.paragraphs].filter((line, index) => index || line).join('\n')).join('\n\n———\n\n');
    result.hidden = !entries.length;
  }

  async function run(action, options = {}) {
    if (busy) return;
    const current = report;
    busy = true;
    sync();
    say();
    show([]);
    try {
      const data = await request('/api/reports/list-actions', { method: 'POST', body: { action, report: current.type, ids: patients(), ...options } });
      if (report !== current) return;
      if (action === 'labels') {
        const lines = data.labels.map(labelLines).filter(Boolean);
        const missing = data.labels.length - lines.length;
        if (lines.length) printSheet('label', root => { for (const item of lines) renderLabel(root, item); });
        say(t('Etichette preparate: {0}. Pazienti senza indirizzo: {1}.', lines.length, missing), !lines.length);
      } else {
        show(data.texts);
        say(t('Testi preparati: {0}. Si possono stampare o copiare.', data.texts.length));
      }
    } catch (error) {
      if (report === current) say(error.message, true);
    } finally {
      busy = false;
      sync();
    }
  }
  function printFree() {
    const lines = freeText.value.split('\n').map(line => line.trim()).filter(Boolean);
    const total = Number(copies.value);
    if (!lines.length) return say(t('Scrivi il testo dell’etichetta.'), true);
    if (!Number.isInteger(total) || total < 1 || total > maxLabels) return say(t('Indica da 1 a {0} copie.', maxLabels), true);
    say();
    printSheet('label', root => { for (let index = 0; index < total; index++) renderLabel(root, lines); });
  }
  function printTexts() {
    printSheet('report-letters', root => {
      for (const { title, paragraphs } of texts) {
        const page = element('article', undefined, 'report-letter');
        if (title) page.append(element('h1', title, 'print-title'));
        page.append(...paragraphs.map(paragraph => element('p', paragraph)));
        root.append(page);
      }
    });
  }
  async function copyTexts() {
    try {
      await navigator.clipboard.writeText(output.textContent);
      say(t('Testo copiato.'));
    } catch {
      say(t('Copia non disponibile: seleziona il testo e copialo a mano.'), true);
    }
  }

  function update(next) {
    const active = actionLists.has(next.type) && next.rows.length > 0;
    report = active ? next : null;
    toolbar.hidden = !active;
    say();
    show([]);
    const all = selected.reset();
    if (!active) return;
    greetings.hidden = next.type !== 'birthdays';
    const table = section.querySelector('table');
    const heading = element('th');
    heading.scope = 'col';
    heading.append(all);
    table.tHead.rows[0].prepend(heading);
    for (const [index, item] of next.rows.entries()) {
      table.tBodies[0].rows[index].insertCell(0).append(selected.box(String(index), t('Seleziona {0}', item.patient)));
    }
    table.tFoot.rows[0].insertCell(0);
    selected.sync();
    // I modelli di lettera compaiono solo a chi può consultare i Documenti.
    templates ??= request('/api/reports/list-actions').then(({ letterTemplates }) => {
      template.replaceChildren(...letterTemplates.map(item => new Option(t(item.title), item.id)));
      letterRow.hidden = !letterTemplates.length;
    }).catch(() => { templates = undefined; });
  }

  return { update };
}
