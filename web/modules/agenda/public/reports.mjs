const day = new Intl.DateTimeFormat('it-IT', { dateStyle: 'medium', timeZone: 'UTC' });
const integer = new Intl.NumberFormat('it-IT');
const euro = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const formatDate = value => day.format(new Date(value + 'T00:00:00Z'));

function formatCents(value) {
  const cents = BigInt(value);
  const amount = cents < 0n ? -cents : cents;
  const fraction = String(amount % 100n).padStart(2, '0');
  const formatted = euro.formatToParts(amount / 100n)
    .map(part => part.type === 'fraction' ? fraction : part.value).join('');
  return cents < 0n ? '-' + formatted : formatted;
}

const columns = [
  ['scheduled', 'Prenotati', value => integer.format(value)],
  ['broken', 'Disdetti', value => integer.format(value)],
  ['procedures', 'Prestazioni', value => integer.format(value)],
  ['receivedCents', 'Incassato', formatCents],
  ['billedCents', 'Addebitato', formatCents],
];

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountReports({ request, container }) {
  container.classList.add('reports-panel');
  container.setAttribute('aria-labelledby', 'reports-title');
  container.innerHTML = `
    <header class="schedule-head">
      <div>
        <h2 id="reports-title">Report operativi</h2>
        <p class="muted">Dati aggregati per giorno UTC.</p>
      </div>
      <a id="reports-download" class="reports-download" download hidden>Scarica CSV</a>
    </header>
    <div class="reports-workspace">
      <form id="reports-filter" class="reports-filter">
        <label for="reports-from">Dal
          <input id="reports-from" type="date" min="2000-01-01" max="2099-12-31" required>
        </label>
        <label for="reports-to">Al
          <input id="reports-to" type="date" min="2000-01-01" max="2099-12-31" required>
        </label>
        <button type="submit" class="primary">Aggiorna report</button>
      </form>
      <p class="feedback" id="reports-feedback" role="status" hidden></p>
      <div id="reports-content" hidden>
        <h3 id="reports-period" class="reports-heading"></h3>
        <dl id="reports-summary" class="reports-summary" aria-label="Totali del periodo"></dl>
        <section class="reports-breakdown" aria-labelledby="reports-days-title">
          <h3 id="reports-days-title" class="reports-heading">Dati giornalieri</h3>
          <p id="reports-empty" class="muted" hidden>Nessun dato nel periodo selezionato.</p>
          <div id="reports-table-wrap" class="reports-table-wrap" role="region" aria-labelledby="reports-days-title" tabindex="0">
            <table aria-labelledby="reports-days-title">
              <thead><tr id="reports-columns"><th scope="col">Data UTC</th></tr></thead>
              <tbody id="reports-days"></tbody>
            </table>
          </div>
        </section>
      </div>
    </div>`;

  const $ = (selector) => container.querySelector(selector);
  const form = $('#reports-filter');
  const from = $('#reports-from');
  const to = $('#reports-to');
  const feedback = $('#reports-feedback');
  const download = $('#reports-download');
  const summary = $('#reports-summary');
  const rows = $('#reports-days');
  const content = $('#reports-content');
  const table = $('#reports-table-wrap');
  const empty = $('#reports-empty');
  const today = new Date().toISOString().slice(0, 10);
  let currentRange = { from: today.slice(0, 8) + '01', to: today };
  let generation = 0;
  from.value = currentRange.from;
  to.value = currentRange.to;

  const values = new Map();
  for (const [field, label] of columns) {
    const column = element('th', label);
    column.scope = 'col';
    $('#reports-columns').append(column);
    const metric = element('div');
    const value = element('dd');
    values.set(field, value);
    metric.append(element('dt', label), value);
    summary.append(metric);
  }

  function notify(message = '', error = false) {
    feedback.textContent = message;
    feedback.classList.toggle('error', error);
    feedback.hidden = !message;
  }

  function showReport(report) {
    $('#reports-period').textContent = 'Dal ' + formatDate(report.from) + ' al ' + formatDate(report.to);
    for (const [field, , format] of columns) values.get(field).textContent = format(report.totals[field]);
    rows.replaceChildren(...report.days.map(entry => {
      const row = element('tr');
      const heading = element('th', formatDate(entry.date));
      heading.scope = 'row';
      row.append(heading, ...columns.map(([field, , format]) => element('td', format(entry[field]))));
      return row;
    }));
    table.hidden = report.days.length === 0;
    empty.hidden = report.days.length > 0;
    currentRange = { from: report.from, to: report.to };
    download.href = '/api/reports.csv?' + new URLSearchParams(currentRange);
    download.hidden = false;
    content.hidden = false;
  }

  async function load(range) {
    const token = ++generation;
    const duration = (Date.parse(range.to + 'T00:00:00Z') - Date.parse(range.from + 'T00:00:00Z')) / 86_400_000 + 1;
    if (!Number.isInteger(duration) || duration < 1 || duration > 366) {
      content.removeAttribute('aria-busy');
      notify('Scegli un intervallo valido da 1 a 366 giorni.', true);
      return;
    }
    content.setAttribute('aria-busy', 'true');
    notify('Caricamento del report…');
    try {
      const report = await request('/api/reports?' + new URLSearchParams(range));
      if (token !== generation) return;
      showReport(report);
      notify('Report aggiornato.');
    } catch (error) {
      if (token === generation) notify(error.message, true);
    } finally {
      if (token === generation) content.removeAttribute('aria-busy');
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    load({ from: from.value, to: to.value });
  });

  return { select: () => load(currentRange) };
}
