// Sul telefono le tabelle diventano schede e le intestazioni di colonna non si vedono: ogni cella riceve il nome della
// propria colonna in `data-label`, mostrato dal foglio di stile. Le griglie che restano tabelle non ne hanno bisogno.
const narrow = '(max-width: 640px)';
const grids = '.agenda-month, .perio-grid, .ortho-chart__table, .account-aging, .clinical-log-table, .reports-table-wrap table, .report-sheet__table';

export function columnLabels(cells) {
  const labels = [];
  for (const { text, span = 1, hidden = false } of cells) {
    for (let index = 0; index < span; index++) labels.push(hidden ? '' : text.trim().replace(/\s+/g, ' '));
  }
  return labels;
}

function labelTable(table) {
  const head = table.tHead?.rows[table.tHead.rows.length - 1];
  if (!head || table.matches(grids)) return;
  const labels = columnLabels([...head.cells].map(cell => ({
    text: cell.textContent, span: cell.colSpan, hidden: Boolean(cell.querySelector('.visually-hidden, input')),
  })));
  for (const body of table.tBodies) {
    for (const row of body.rows) {
      let column = 0;
      for (const cell of row.cells) {
        const label = cell.colSpan === 1 && !cell.matches('.row-actions, .patient-cell, .time-cell') ? labels[column] : '';
        if (label) cell.dataset.label = label;
        else delete cell.dataset.label;
        column += cell.colSpan;
      }
    }
  }
}

export function watchTableLabels(root = document.body) {
  const media = matchMedia(narrow);
  const labelAll = () => { if (media.matches) root.querySelectorAll('table').forEach(labelTable); };
  media.addEventListener('change', labelAll);
  new MutationObserver(records => {
    if (!media.matches) return;
    const tables = new Set();
    for (const { target, addedNodes } of records) {
      const table = target.closest?.('table');
      if (table) tables.add(table);
      else for (const node of addedNodes) {
        if (node.matches?.('table')) tables.add(node);
        else node.querySelectorAll?.('table').forEach(found => tables.add(found));
      }
    }
    tables.forEach(labelTable);
  }).observe(root, { childList: true, subtree: true });
  labelAll();
}
