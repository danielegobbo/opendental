import { t, translateMarkup } from './i18n.mjs';

const path = '/api/tables/prescription-drugs';
const fieldNames = ['name', 'activeIngredient', 'form', 'strength', 'sig', 'quantity', 'note'];
const importActions = { create: 'Nuovo farmaco', update: 'Da aggiornare', unchanged: 'Invariato', invalid: 'Non valida' };

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function action(label, accessibleLabel, handle) {
  const button = element('button', label);
  button.type = 'button';
  button.setAttribute('aria-label', accessibleLabel);
  button.addEventListener('click', handle);
  return button;
}

// Gestione → Farmaci: elenco, modifica, attivazione, importazione ed esportazione CSV.
export function mountDrugTables({ request, container }) {
  container.innerHTML = translateMarkup(`
    <details class="price-tools" id="prescription-drugs">
      <summary>Farmaci</summary>
      <p class="muted">I farmaci attivi compaiono in Cartella › Prescrizioni con posologia, quantità e note predefinite. Principio attivo e parole chiave servono al controllo delle allergie.</p>
      <form id="prescription-drug-form" class="clinical-fields">
        <label>Nome del farmaco <input name="name" maxlength="100" required></label>
        <label>Principio attivo <input name="activeIngredient" maxlength="100" required></label>
        <label>Forma <input name="form" maxlength="24" list="prescription-drug-forms"></label>
        <datalist id="prescription-drug-forms">
          <option value="compresse"></option><option value="capsule"></option><option value="bustine"></option><option value="sospensione orale"></option>
          <option value="gocce"></option><option value="collutorio"></option><option value="gel"></option><option value="fiale"></option>
        </datalist>
        <label>Dosaggio <input name="strength" maxlength="30"></label>
        <label>Posologia predefinita <input name="sig" maxlength="400"></label>
        <label>Quantità predefinita <input name="quantity" maxlength="80"></label>
        <label>Note del farmaco <input name="note" maxlength="500"></label>
        <label>Parole chiave allergie <input name="keywords" maxlength="900" aria-describedby="prescription-drug-help"></label>
        <p id="prescription-drug-help" class="muted">Separate da virgola, da 3 a 40 caratteri ciascuna, al massimo 20.</p>
        <button type="submit">Salva farmaco</button>
        <button id="prescription-drug-new" type="button">Nuovo farmaco</button>
      </form>
      <p id="prescription-drugs-feedback" class="feedback" role="status" hidden></p>
      <label>Cerca nell’elenco <input id="prescription-drug-search" type="search" maxlength="100"></label>
      <div class="table-wrap"><table>
        <caption>Elenco dei farmaci</caption>
        <thead><tr><th scope="col">Farmaco</th><th scope="col">Principio attivo</th><th scope="col">Posologia predefinita</th>
          <th scope="col">Quantità predefinita</th><th scope="col">Parole chiave allergie</th><th scope="col">Stato</th><th scope="col">Azioni</th></tr></thead>
        <tbody id="prescription-drugs-list"></tbody>
      </table></div>
      <p id="prescription-drugs-empty" class="muted" hidden>Nessun farmaco corrisponde alla ricerca.</p>
      <form id="prescription-drug-import" class="agenda-views">
        <label>File CSV dei farmaci <input name="file" type="file" accept=".csv,text/csv" required></label>
        <button type="submit">Verifica file dei farmaci</button>
        <a class="reports-download" href="/api/tables/prescription-drugs.csv" download>Scarica farmaci CSV</a>
      </form>
      <p class="muted">Il file usa le colonne del CSV scaricabile. I farmaci si riconoscono dal nome: quelli già presenti vengono aggiornati, gli altri aggiunti.</p>
      <p id="prescription-drug-import-feedback" class="feedback" role="status" hidden></p>
      <div id="prescription-drug-preview" hidden>
        <div class="table-wrap"><table>
          <caption>Anteprima importazione farmaci</caption>
          <thead><tr><th scope="col">Riga</th><th scope="col">Farmaco</th><th scope="col">Esito</th></tr></thead>
          <tbody></tbody>
        </table></div>
        <button type="button" class="primary" id="prescription-drug-apply">Applica importazione farmaci</button>
      </div>
    </details>
    <datalist id="prescription-drug-names"></datalist>`);

  const find = id => container.querySelector('#' + id);
  const form = find('prescription-drug-form');
  const feedback = find('prescription-drugs-feedback');
  const importForm = find('prescription-drug-import');
  const importFeedback = find('prescription-drug-import-feedback');
  const preview = find('prescription-drug-preview');
  const apply = find('prescription-drug-apply');
  const search = find('prescription-drug-search');
  let drugs = [];
  let editing = null;
  let pending = null;

  function message(node, text = '', error = false) {
    node.textContent = text;
    node.classList.toggle('error', error);
    node.hidden = !text;
  }

  function load(drug = null) {
    editing = drug;
    for (const name of fieldNames) form.elements[name].value = drug?.[name] ?? '';
    form.elements.keywords.value = (drug?.allergyKeywords ?? []).join(', ');
  }

  function render() {
    const query = search.value.trim().toLocaleLowerCase();
    const shown = drugs.filter(drug => [drug.name, drug.activeIngredient, drug.form, drug.strength].join(' ').toLocaleLowerCase().includes(query));
    find('prescription-drugs-empty').hidden = shown.length > 0;
    find('prescription-drug-names').replaceChildren(...drugs.filter(drug => drug.active).map(drug => new Option(drug.name)));
    find('prescription-drugs-list').replaceChildren(...shown.map(drug => {
      const row = element('tr');
      const name = element('th', [drug.name, drug.strength, drug.form].filter((part, index) => part
        && (index === 0 || !drug.name.toLocaleLowerCase().includes(part.toLocaleLowerCase()))).join(' · '));
      name.scope = 'row';
      const actions = element('td');
      actions.append(action(t('Modifica'), t('Modifica farmaco {0}', drug.name), () => {
        load(drug);
        form.elements.name.focus();
      }), action(t(drug.active ? 'Disattiva' : 'Riattiva'), t(drug.active ? 'Disattiva farmaco {0}' : 'Riattiva farmaco {0}', drug.name), async () => {
        if (await call({ method: 'PATCH', body: { active: !drug.active, version: drug.version } }, t('Farmaco aggiornato.'), drug.id)
          && editing?.id === drug.id) load();
      }));
      row.append(name, ...[drug.activeIngredient, drug.sig || '—', drug.quantity || '—', drug.allergyKeywords.join(', ') || '—',
        t(drug.active ? 'Attivo' : 'Disattivato')].map(value => element('td', value)), actions);
      return row;
    }));
  }

  async function call(options, text, id) {
    try {
      ({ drugs } = await request(id ? path + '/' + encodeURIComponent(id) : path, options));
      render();
      message(feedback, text);
      return true;
    } catch (error) {
      message(feedback, error.message, true);
      return false;
    }
  }

  find('prescription-drugs').addEventListener('toggle', event => { if (event.target.open) call(); });
  search.addEventListener('input', render);
  find('prescription-drug-new').addEventListener('click', () => {
    load();
    form.elements.name.focus();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const drug = editing;
    const body = {
      ...Object.fromEntries(fieldNames.map(name => [name, form.elements[name].value])),
      allergyKeywords: form.elements.keywords.value.split(',').map(keyword => keyword.trim()).filter(Boolean),
      ...(drug && { active: drug.active, version: drug.version }),
    };
    if (await call({ method: drug ? 'PATCH' : 'POST', body }, t('Farmaco salvato.'), drug?.id)) load();
  });

  function clearPreview() {
    pending = null;
    preview.hidden = true;
    message(importFeedback);
  }
  importForm.elements.file.addEventListener('change', clearPreview);
  importForm.addEventListener('submit', async event => {
    event.preventDefault();
    clearPreview();
    const [file] = importForm.elements.file.files;
    if (!file) return;
    try {
      if (file.size > 120_000) throw new Error(t('Carica un CSV UTF-8 di farmaci di massimo 120 kB.'));
      const csv = await file.text();
      const { items, totals, expected } = await request(path + '/import/preview', { method: 'POST', body: { csv } });
      preview.querySelector('tbody').replaceChildren(...items.map(item => {
        const row = element('tr');
        row.append(element('td', item.row), element('td', item.drug ?? item.name ?? '—'), element('td', item.error ?? t(importActions[item.action])));
        return row;
      }));
      preview.hidden = false;
      apply.disabled = totals.invalid > 0 || totals.create + totals.update === 0;
      if (!apply.disabled) pending = { csv, expected };
      message(importFeedback, t('Nuovi {0}, aggiornati {1}, invariati {2}, non validi {3}.', totals.create, totals.update, totals.unchanged, totals.invalid),
        totals.invalid > 0);
    } catch (error) {
      message(importFeedback, error.message, true);
    }
  });
  apply.addEventListener('click', async () => {
    if (!pending) return;
    apply.disabled = true;
    try {
      const { totals } = await request(path + '/import/apply', { method: 'POST', body: pending });
      clearPreview();
      importForm.reset();
      await call();
      message(importFeedback, t('Importazione completata. Nuovi farmaci {0}, aggiornati {1}.', totals.create, totals.update));
    } catch (error) {
      clearPreview();
      message(importFeedback, error.message, true);
    }
  });
}
