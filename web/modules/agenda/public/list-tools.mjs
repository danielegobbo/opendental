import { t } from './i18n.mjs';

// Elementi comuni degli elenchi con selezione: estratti conto, distinte di versamento e pratiche assicurative.
export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
export function button(label, action, accessibleName) {
  const node = element('button', label);
  node.type = 'button';
  if (accessibleName) node.setAttribute('aria-label', accessibleName);
  node.addEventListener('click', action);
  return node;
}
export function table(headings, rows, caption) {
  const node = element('table');
  if (caption) node.append(element('caption', caption));
  const head = node.createTHead().insertRow();
  for (const heading of headings) {
    const cell = element('th');
    cell.scope = 'col';
    cell.append(heading);
    head.append(cell);
  }
  node.createTBody().append(...rows);
  const wrap = element('div', undefined, 'table-wrap');
  wrap.tabIndex = 0;
  wrap.append(node);
  return wrap;
}
export const fullName = person => person.lastName + ' ' + person.firstName;

// Selezione con casella generale: `keys` resta allineata alle righe mostrate.
export function selection(onChange) {
  const keys = new Set();
  let boxes = [];
  let all;
  const sync = () => {
    all.checked = boxes.length > 0 && keys.size === boxes.length;
    all.indeterminate = keys.size > 0 && keys.size < boxes.length;
    onChange(keys.size);
  };
  return {
    keys,
    reset(checked = []) {
      keys.clear();
      for (const key of checked) keys.add(key);
      boxes = [];
      all = Object.assign(document.createElement('input'), { type: 'checkbox' });
      all.setAttribute('aria-label', t('Seleziona tutti'));
      all.addEventListener('change', () => {
        for (const box of boxes) {
          box.checked = all.checked;
          if (all.checked) keys.add(box.value); else keys.delete(box.value);
        }
        sync();
      });
      return all;
    },
    box(key, name) {
      const box = Object.assign(document.createElement('input'), { type: 'checkbox', value: key, checked: keys.has(key) });
      box.setAttribute('aria-label', name);
      box.addEventListener('change', () => {
        if (box.checked) keys.add(key); else keys.delete(key);
        sync();
      });
      boxes.push(box);
      return box;
    },
    sync,
  };
}

/** Finestra di stampa vuota con un aiuto per aggiungere elementi; null se il browser la blocca. */
export function printWindow(title) {
  const view = window.open('', '_blank', 'width=780,height=720');
  if (!view) return null;
  const doc = view.document;
  doc.title = title;
  doc.body.style.fontFamily = 'system-ui, sans-serif';
  doc.body.style.margin = '2rem';
  const add = (tag, text, parent = doc.body) => {
    const node = doc.createElement(tag);
    if (text !== undefined) node.textContent = text;
    parent.append(node);
    return node;
  };
  // Tabella con le ultime colonne allineate a destra; `heading` e `footer` sono righe in grassetto.
  const addTable = ({ heading, rows, footer, numericFrom }, parent) => {
    const node = add('table', undefined, parent);
    node.style.width = '100%';
    node.style.borderCollapse = 'collapse';
    const line = (cells, tag) => {
      const row = add('tr', undefined, node);
      cells.forEach((text, index) => {
        const cell = add(tag, text, row);
        cell.style.borderBottom = '1px solid #ccc';
        cell.style.padding = '.3rem';
        cell.style.textAlign = index >= numericFrom ? 'right' : 'left';
      });
    };
    line(heading, 'th');
    for (const row of rows) line(row, 'td');
    if (footer) line(footer, 'th');
    return node;
  };
  return { view, add, addTable };
}
