import { locale, t, translateMarkup } from './i18n.mjs';
import { fieldsLine } from './patient-fields.mjs';

// Scheda ortodontica (C07) dal menu della visita: una riga per data con le colonne dello studio. La riga del giorno
// della visita si compila o si aggiorna con la versione letta; con la scrittura delle Tabelle si gestiscono le colonne.
const calendarDay = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const kindLabels = { text: 'Testo', number: 'Numero', boolean: 'Sì/no' };

export function cellText(column, value) {
  if (value === undefined) return '';
  if (column.kind === 'boolean') return value ? t('Sì') : '';
  if (column.kind === 'number') return new Intl.NumberFormat(locale).format(value);
  return value;
}

export function mountOrthoChart({ container, request, can }) {
  container.innerHTML = translateMarkup(`
    <dialog aria-labelledby="ortho-title" class="ortho-chart">
      <h2 id="ortho-title">Scheda ortodontica</h2>
      <p class="muted" data-scope></p>
      <p class="muted" data-patient-fields hidden></p>
      <form class="fields" data-row>
        <label>Data della visita <input name="visitDate" type="date" min="2000-01-01" max="2099-12-31" required></label>
        <div class="ortho-chart__cells" data-cells></div>
        <div><button type="submit" class="primary">Salva la riga</button></div>
      </form>
      <div class="table-wrap"><table class="ortho-chart__table"><thead></thead><tbody></tbody></table></div>
      <p class="muted" data-empty hidden>Nessuna riga registrata.</p>
      <details data-columns hidden>
        <summary>Colonne della scheda</summary>
        <ul class="ortho-chart__columns"></ul>
        <form class="inline-fields" data-column>
          <label>Nome della colonna <input name="name" maxlength="60" required></label>
          <label>Tipo <select name="kind"><option value="text">Testo</option><option value="number">Numero</option><option value="boolean">Sì/no</option></select></label>
          <div><button type="submit">Aggiungi colonna</button></div>
        </form>
      </details>
      <p class="feedback" role="status" hidden></p>
      <form method="dialog" class="dialog-actions"><button>Chiudi</button></form>
    </dialog>
  `);
  const dialog = container.querySelector('dialog');
  const rowForm = container.querySelector('[data-row]');
  const columnForm = container.querySelector('[data-column]');
  const feedback = container.querySelector('.feedback');
  let scope = null;
  let chart = { columns: [], rows: [] };

  function say(text, error = false) {
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
    feedback.hidden = !text;
  }

  // Riga in modifica: la più recente con la data scelta, altrimenti una riga nuova.
  const editing = () => chart.rows.find(row => row.visitDate === rowForm.elements.visitDate.value) ?? null;

  function renderCells() {
    const row = editing();
    const writable = can('clinical:write');
    rowForm.hidden = !writable;
    container.querySelector('[data-cells]').replaceChildren(...chart.columns.filter(column => column.active).map(column => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.dataset.columnId = column.id;
      const value = row?.cells[column.id];
      if (column.kind === 'boolean') {
        input.type = 'checkbox';
        input.checked = value === true;
        label.className = 'checkbox';
        label.append(input, ' ' + column.name);
      } else {
        input.type = column.kind === 'number' ? 'number' : 'text';
        if (column.kind === 'number') input.step = 'any';
        input.maxLength = 500;
        input.value = value ?? '';
        label.append(column.name + ' ', input);
      }
      return label;
    }));
    rowForm.querySelector('button[type="submit"]').textContent = row ? t('Aggiorna la riga') : t('Salva la riga');
  }

  function render() {
    const shown = chart.columns.filter(column => column.active || chart.rows.some(row => row.cells[column.id] !== undefined));
    const head = document.createElement('tr');
    for (const text of [t('Data'), ...shown.map(column => column.name + (column.active ? '' : ' ' + t('(disattivata)'))), t('Ultima modifica')]) {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = text;
      head.append(cell);
    }
    container.querySelector('thead').replaceChildren(head);
    container.querySelector('tbody').replaceChildren(...chart.rows.map(row => {
      const line = document.createElement('tr');
      const date = document.createElement('th');
      date.scope = 'row';
      date.textContent = calendarDay.format(new Date(row.visitDate + 'T00:00:00Z'));
      line.append(date, ...shown.map(column => {
        const cell = document.createElement('td');
        cell.textContent = cellText(column, row.cells[column.id]);
        return cell;
      }));
      const author = document.createElement('td');
      author.textContent = row.updatedBy;
      line.append(author);
      return line;
    }));
    container.querySelector('[data-empty]').hidden = chart.rows.length > 0;
    const fieldsNote = container.querySelector('[data-patient-fields]');
    fieldsNote.textContent = fieldsLine(chart.patientFields);
    fieldsNote.hidden = !fieldsNote.textContent;
    const manage = container.querySelector('[data-columns]');
    manage.hidden = !can('tables:write');
    container.querySelector('.ortho-chart__columns').replaceChildren(...chart.columns.map(column => {
      const item = document.createElement('li');
      item.append(column.name + ' · ' + t(kindLabels[column.kind]) + (column.active ? '' : ' · ' + t('disattivata')) + ' ');
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.textContent = column.active ? t('Disattiva') : t('Riattiva');
      toggle.setAttribute('aria-label', t('{0}: {1}', toggle.textContent, column.name));
      toggle.addEventListener('click', () => saveColumn('/' + column.id, 'PATCH', { name: column.name, active: !column.active, version: column.version }));
      item.append(toggle);
      return item;
    }));
    if (!chart.columns.some(column => column.active)) {
      say(can('tables:write') ? t('Aggiungi le colonne della scheda in «Colonne della scheda».') : t('Nessuna colonna attiva: chiedi a un amministratore di configurarle.'));
    }
    renderCells();
  }

  async function load() {
    chart = await request('/api/patients/' + encodeURIComponent(scope.patientId) + '/ortho-chart');
    render();
  }

  async function saveColumn(suffix, method, body) {
    try {
      await request('/api/tables/ortho-columns' + suffix, { method, body });
      await load();
      say(t('Colonne aggiornate.'));
    } catch (error) {
      say(error.message, true);
    }
  }

  rowForm.elements.visitDate.addEventListener('change', renderCells);
  rowForm.addEventListener('submit', async event => {
    event.preventDefault();
    const row = editing();
    const cells = {};
    for (const input of rowForm.querySelectorAll('[data-column-id]')) {
      const column = chart.columns.find(item => item.id === input.dataset.columnId);
      const value = column.kind === 'boolean' ? input.checked : column.kind === 'number' ? (input.value === '' ? null : input.valueAsNumber) : input.value;
      if (row || (value !== '' && value !== null && value !== false)) cells[column.id] = value;
    }
    const base = '/api/patients/' + encodeURIComponent(scope.patientId) + '/ortho-chart';
    try {
      chart = row
        ? await request(base + '/' + row.id, { method: 'PATCH', body: { version: row.version, cells } })
        : await request(base, { method: 'POST', body: { visitDate: rowForm.elements.visitDate.value, cells,
          ...(scope.appointmentId && rowForm.elements.visitDate.value === scope.date && { appointmentId: scope.appointmentId }) } });
      render();
      say(row ? t('Riga aggiornata.') : t('Riga aggiunta alla scheda.'));
    } catch (error) {
      if (error.status === 409) await load();
      say(error.message, true);
    }
  });
  columnForm.addEventListener('submit', async event => {
    event.preventDefault();
    await saveColumn('', 'POST', { name: columnForm.elements.name.value, kind: columnForm.elements.kind.value });
    columnForm.reset();
  });

  return {
    async open({ patientId, patientName, date, appointmentId }) {
      scope = { patientId, date, appointmentId };
      container.querySelector('[data-scope]').textContent = patientName;
      rowForm.elements.visitDate.value = date;
      say('');
      chart = { columns: [], rows: [] };
      container.querySelector('tbody').replaceChildren();
      dialog.showModal();
      try {
        await load();
        if (chart.columns.some(column => column.active)) say('');
      } catch (error) {
        say(error.message, true);
      }
    },
  };
}
