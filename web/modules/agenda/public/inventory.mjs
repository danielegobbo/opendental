import { can } from './access.mjs';
import { definitionEntries, definitionLabel } from './definitions.mjs';
import { t, translateMarkup } from './i18n.mjs';
import { mountEquipment } from './inventory-equipment.mjs';
import { formatDate, formatLevel, openForm, parseLevel, parseWhole, priceText } from './inventory-form.mjs';
import { mountOrders } from './inventory-orders.mjs';
import { button, element, printWindow, selection, table } from './list-tools.mjs';
import { today } from './studio-zone.mjs';

const path = '/api/inventory';
const amount = text => element('td', text, 'account-entry-amount');
const categoryName = id => definitionLabel('supply-category', id, id);

/** Magazzino (Supply Inventory): segnalazioni, articoli, ordini, fornitori e attrezzature. */
export function mountInventory({ request, container }) {
  const canWrite = can('inventory:write');
  const canOrder = can('inventory:order');
  const canSuppliers = can('inventory:suppliers');
  container.innerHTML = translateMarkup(`
    <header class="schedule-head"><h2 id="inventory-title">Magazzino</h2></header>
    <div class="inventory billing-tools">
      <div class="timeclock-tabs" role="group" aria-label="Sezioni del magazzino">
        <button type="button" data-tab="needs">In esaurimento</button><button type="button" data-tab="supplies">Articoli</button><button type="button" data-tab="orders">Ordini</button>
        <button type="button" data-tab="suppliers">Fornitori</button><button type="button" data-tab="equipment">Attrezzature</button>
      </div>
      <p class="feedback" role="status" data-status></p>
      <section data-panel="needs" aria-label="In esaurimento" hidden>
        <p class="muted">Scrivi qui ciò che sta finendo: chi prepara gli ordini lo trova in elenco.</p>
        <form class="inventory-line" data-need><label>Che cosa sta finendo <input name="description" maxlength="250" required></label><button type="submit" class="primary">Segnala</button></form>
        <div class="account-operation-actions"><button type="button" data-print-needs>Stampa segnalazioni</button></div>
        <div data-list></div>
      </section>
      <section data-panel="supplies" aria-label="Articoli" hidden>
        <form class="account-form-grid" data-filters>
          <label>Cerca descrizione o codice <input name="query" type="search" maxlength="120"></label>
          <label>Fornitore <select name="supplier"></select></label>
          <label>Categoria <select name="category"></select></label>
          <label class="billing-check"><input name="low" type="checkbox"> Solo sotto scorta</label>
          <label class="billing-check"><input name="hidden" type="checkbox"> Mostra nascosti</label>
          <button type="submit">Cerca articoli</button>
        </form>
        <div class="account-operation-actions"><button type="button" class="primary" data-new-supply>Nuovo articolo</button><button type="button" data-print-supplies>Stampa articoli</button></div>
        <div data-list></div>
        <div class="account-operation-actions" data-supply-actions>
          <button type="button" data-up>Sposta su</button><button type="button" data-down>Sposta giù</button><button type="button" data-suggest>Proponi le quantità</button>
          <button type="button" data-order-chosen>Ordina gli articoli scelti</button><button type="button" data-order-all>Crea ordini dalle quantità</button>
        </div>
      </section>
      <section data-panel="orders" aria-label="Ordini" hidden></section>
      <section data-panel="suppliers" aria-label="Fornitori" hidden>
        <div class="account-operation-actions"><button type="button" class="primary" data-new-supplier>Nuovo fornitore</button></div>
        <div data-list></div>
      </section>
      <section data-panel="equipment" aria-label="Attrezzature" hidden></section>
      <div data-editor></div>
    </div>`);
  const $ = selector => container.querySelector(selector);
  const panel = name => $(`[data-panel="${name}"]`);
  const editor = $('[data-editor]');
  let suppliers = [];
  let shown = [];

  function message(text = '', error = false) {
    $('[data-status]').textContent = text;
    $('[data-status]').classList.toggle('error', error);
  }
  const attempt = async operation => {
    message();
    try {
      return await operation();
    } catch (error) {
      message(error.message, true);
    }
  };
  async function loadSuppliers() {
    ({ suppliers } = await request(path + '/suppliers'));
    return suppliers;
  }
  const supplierOptions = () => suppliers.map(({ id, name }) => [id, name]);
  /** Finestra di stampa con titolo e data; mostra un messaggio se il browser la blocca. */
  function print(title, build) {
    const page = printWindow(title);
    if (!page) return message(t('Consenti l’apertura della finestra di stampa.'), true);
    page.add('h1', title);
    build(page);
    page.add('p', t('Documento dimostrativo con dati fittizi.'));
    page.view.print();
  }
  const tools = { request, path, attempt, message, print, editor, amount, suppliers: loadSuppliers };

  // ---- Segnalazioni -------------------------------------------------------------------------------------------------

  let needs = [];
  async function loadNeeds() {
    ({ needs } = await request(path + '/needs'));
    panel('needs').querySelector('[data-list]').replaceChildren(needs.length ? table([t('Data'), t('Descrizione'), t('Segnalato da'), ''], needs.map(need => {
      const row = element('tr');
      const actions = element('td', undefined, 'billing-actions');
      if (canWrite) actions.append(button(t('Modifica'), () => openForm(editor, {
        title: t('Articolo in esaurimento'), values: need,
        fields: [{ name: 'date', label: t('Data'), type: 'date', required: true }, { name: 'description', label: t('Descrizione'), maximum: 250, required: true, wide: true }],
        onSave: values => request(path + '/needs/' + need.id, { method: 'PATCH', body: { ...values, version: need.version } }).then(loadNeeds),
      }), t('Modifica la segnalazione {0}', need.description)), button(t('Fatto'), () => attempt(async () => {
        await request(path + '/needs/' + need.id + '?version=' + need.version, { method: 'DELETE' });
        await loadNeeds();
      }), t('Togli la segnalazione {0}', need.description)));
      row.append(element('td', formatDate(need.date)), element('td', need.description), element('td', need.createdBy), actions);
      return row;
    })) : element('p', t('Nessuna segnalazione.'), 'muted'));
  }
  $('[data-need]').hidden = !canWrite;
  $('[data-need]').addEventListener('submit', event => {
    event.preventDefault();
    const { description } = event.target.elements;
    attempt(async () => {
      await request(path + '/needs', { method: 'POST', body: { description: description.value } });
      description.value = '';
      await loadNeeds();
    });
  });
  $('[data-print-needs]').addEventListener('click', () => print(t('Articoli in esaurimento'), page => page.addTable({
    heading: [t('Data'), t('Descrizione'), t('Segnalato da')], rows: needs.map(need => [formatDate(need.date), need.description, need.createdBy]) })));

  // ---- Articoli -----------------------------------------------------------------------------------------------------

  const filters = $('[data-filters]');
  const chosen = selection(count => { for (const name of ['up', 'down', 'order-chosen']) $(`[data-${name}]`).disabled = !count; });
  const supplyFields = item => [
    { name: 'description', label: t('Descrizione'), maximum: 250, required: true, wide: true },
    ...item ? [] : [{ name: 'supplierId', label: t('Fornitore'), type: 'select', options: supplierOptions(), required: true }],
    { name: 'categoryId', label: t('Categoria'), type: 'select', required: true,
      options: definitionEntries('supply-category').filter(entry => entry.active || entry.id === item?.categoryId).map(({ id, name }) => [id, t(name)]) },
    { name: 'catalogNumber', label: t('Codice del catalogo'), maximum: 60 },
    { name: 'priceCents', label: t('Prezzo (EUR)'), type: 'euro', maximum: 13 },
    { name: 'stockLevel', label: t('Livello di scorta'), type: 'level', maximum: 10 },
    { name: 'onHand', label: t('Giacenza'), type: 'level', maximum: 10 },
    { name: 'orderQuantity', label: t('Quantità da ordinare'), type: 'whole', maximum: 6 },
    { name: 'hidden', label: t('Nascosto'), type: 'checkbox' },
  ];
  function editSupply(item) {
    openForm(editor, {
      title: item ? t('Articolo di {0}', item.supplierName) : t('Nuovo articolo'), fields: supplyFields(item),
      values: item ?? { supplierId: filters.elements.supplier.value || suppliers[0]?.id, categoryId: filters.elements.category.value || definitionEntries('supply-category').find(entry => entry.active)?.id },
      ...(canWrite && { onSave: values => request(path + '/supplies' + (item ? '/' + item.id : ''), { method: item ? 'PATCH' : 'POST', body: { ...values, ...(item && { version: item.version }) } }).then(() => loadSupplies()) }),
      ...(canWrite && item && { deleteText: t('Eliminare l’articolo {0}?', item.description),
        onDelete: () => request(path + '/supplies/' + item.id + '?version=' + item.version, { method: 'DELETE' }).then(() => loadSupplies()) }),
    });
  }
  // Giacenza e quantità da ordinare si scrivono nell'elenco, come «Enter Qty» del desktop: si salvano uscendo dalla casella.
  function cellInput(item, key, label, format, parse) {
    const cell = element('td');
    const input = Object.assign(element('input'), { value: item[key] || key === 'onHand' ? format(item[key]) : '', inputMode: 'decimal', maxLength: 10 });
    input.setAttribute('aria-label', label + ' · ' + item.description);
    input.addEventListener('keydown', event => { if (event.key === 'Enter') input.blur(); });
    input.addEventListener('change', () => attempt(async () => {
      let value;
      try {
        value = parse(input.value, label);
        const { supply } = await request(path + '/supplies/' + item.id, { method: 'PATCH', body: { [key]: value, version: item.version } });
        Object.assign(item, supply);
        input.value = item[key] || key === 'onHand' ? format(item[key]) : '';
        markLow(input.closest('tr'), item);
        message(t('Salvato: {0}.', item.description));
      } catch (error) {
        input.value = item[key] || key === 'onHand' ? format(item[key]) : '';
        throw error;
      }
    }));
    cell.append(input);
    return cell;
  }
  function markLow(row, item) {
    row.classList.toggle('inventory-low', item.low);
    row.querySelector('[data-low]').textContent = [item.low && t('sotto scorta'), item.onOrder && t('in ordine: {0}', item.onOrder), item.hidden && t('nascosto')].filter(Boolean).join(' · ');
  }
  function supplyRow(item, first) {
    const row = element('tr');
    if (canWrite || canOrder) {
      const check = element('td');
      check.append(chosen.box(item.id, t('Seleziona {0}', item.description)));
      row.append(check);
    }
    const name = element('td', item.description);
    const notes = element('small');
    notes.dataset.low = '';
    name.append(notes);
    const actions = element('td', undefined, 'billing-actions');
    actions.append(button(t('Apri'), () => editSupply(item), t('Apri l’articolo {0}', item.description)));
    row.append(element('td', first ? categoryName(item.categoryId) : '', 'inventory-category'), element('td', item.catalogNumber), element('td', item.supplierName), name, amount(priceText(item.priceCents)),
      amount(item.stockLevel ? formatLevel(item.stockLevel) : ''));
    if (canWrite) row.append(cellInput(item, 'onHand', t('Giacenza'), formatLevel, parseLevel), cellInput(item, 'orderQuantity', t('Da ordinare'), String, parseWhole));
    else row.append(amount(formatLevel(item.onHand)), amount(item.orderQuantity ? String(item.orderQuantity) : ''));
    row.append(actions);
    markLow(row, item);
    return row;
  }
  async function loadSupplies(keep = []) {
    const { query, supplier, category, low, hidden } = filters.elements;
    const search = new URLSearchParams({ query: query.value, ...(supplier.value && { supplier: supplier.value }), ...(category.value && { category: category.value }), ...(low.checked && { low: '1' }), ...(hidden.checked && { hidden: '1' }) });
    const data = await request(path + '/supplies?' + search);
    shown = data.supplies;
    const all = chosen.reset(keep.filter(id => shown.some(item => item.id === id)));
    panel('supplies').querySelector('[data-list]').replaceChildren(shown.length ? table([...canWrite || canOrder ? [all] : [],
      ...['Categoria', 'Codice', 'Fornitore', 'Descrizione', 'Prezzo', 'Scorta', 'Giacenza', 'Da ordinare', ''].map(label => label && t(label))],
    shown.map((item, index) => supplyRow(item, item.categoryId !== shown[index - 1]?.categoryId))) : element('p', t('Nessun articolo con questi filtri.'), 'muted'));
    chosen.sync();
    if (data.truncated) message(t('Sono mostrati i primi {0} articoli: restringi la ricerca.', shown.length));
  }
  function fillFilters() {
    const { supplier, category } = filters.elements;
    for (const [select, label, options] of [[supplier, 'Tutti i fornitori', supplierOptions()], [category, 'Tutte le categorie', definitionEntries('supply-category').map(({ id, name }) => [id, t(name)])]]) {
      const { value } = select;
      select.replaceChildren(new Option(t(label), ''), ...options.map(([id, name]) => new Option(name, id)));
      select.value = options.some(([id]) => id === value) ? value : '';
    }
  }
  filters.addEventListener('submit', event => {
    event.preventDefault();
    attempt(() => loadSupplies());
  });
  for (const name of ['supplier', 'category', 'low', 'hidden']) filters.elements[name].addEventListener('change', () => attempt(() => loadSupplies()));
  $('[data-new-supply]').hidden = !canWrite;
  $('[data-new-supply]').addEventListener('click', () => {
    if (!suppliers.length) return message(t('Inserisci prima un fornitore, nella scheda Fornitori.'), true);
    if (!definitionEntries('supply-category').some(entry => entry.active)) return message(t('Attiva prima una categoria del magazzino, in Gestione › Definizioni.'), true);
    editSupply();
  });
  // L'ordine cambia solo con l'elenco completo della categoria, altrimenti lo spostamento non si vedrebbe.
  const move = direction => attempt(async () => {
    const { query, supplier, low, hidden } = filters.elements;
    if (query.value || supplier.value || low.checked) throw new Error(t('Per spostare gli articoli togli la ricerca, il fornitore e il filtro sotto scorta.'));
    const ids = [...chosen.keys];
    await request(path + '/supplies/move', { method: 'POST', body: { ids, direction, hidden: hidden.checked } });
    await loadSupplies(ids);
  });
  $('[data-up]').addEventListener('click', () => move('up'));
  $('[data-down]').addEventListener('click', () => move('down'));
  for (const name of ['up', 'down', 'suggest']) $(`[data-${name}]`).hidden = !canWrite;
  for (const name of ['order-chosen', 'order-all']) $(`[data-${name}]`).hidden = !canOrder;
  $('[data-suggest]').addEventListener('click', () => attempt(async () => {
    if (!shown.length) return;
    const { suggested } = await request(path + '/supplies/suggest', { method: 'POST', body: { ids: shown.map(item => item.id) } });
    await loadSupplies();
    message(t('Articoli con una quantità proposta: {0}.', suggested));
  }));
  const createOrders = body => attempt(async () => {
    const { orders } = await request(path + '/orders/from-supplies', { method: 'POST', body });
    await loadSupplies();
    message(t('Ordini in preparazione: {0}. Li trovi nella scheda Ordini.', orders.map(order => order.number + ' ' + order.supplierName).join(', ')));
  });
  $('[data-order-chosen]').addEventListener('click', () => createOrders({ ids: [...chosen.keys] }));
  $('[data-order-all]').addEventListener('click', () => createOrders({}));
  $('[data-print-supplies]').addEventListener('click', () => {
    if (!shown.length) return message(t('L’elenco degli articoli è vuoto.'), true);
    print(t('Elenco degli articoli'), page => {
      page.add('p', t('Data: {0}', formatDate(today())));
      page.addTable({ heading: ['Categoria', 'Codice', 'Fornitore', 'Descrizione', 'Prezzo', 'Scorta', 'Giacenza', 'Da ordinare'].map(label => t(label)), numericFrom: 4,
        rows: shown.map((item, index) => [item.categoryId !== shown[index - 1]?.categoryId ? categoryName(item.categoryId) : '', item.catalogNumber, item.supplierName, item.description,
          priceText(item.priceCents), item.stockLevel ? formatLevel(item.stockLevel) : '', formatLevel(item.onHand), item.orderQuantity ? String(item.orderQuantity) : '']) });
    });
  });

  // ---- Fornitori ----------------------------------------------------------------------------------------------------

  const supplierFields = [['name', 'Nome del fornitore', 120], ['phone', 'Telefono', 40], ['email', 'E-mail', 160], ['customerCode', 'Codice cliente', 60], ['website', 'Sito web', 300],
    ['userName', 'Nome utente del sito', 120], ['note', 'Nota', 2000]];
  function editSupplier(item) {
    const save = () => loadSuppliers().then(showSuppliers);
    openForm(editor, {
      title: item ? t('Fornitore') : t('Nuovo fornitore'), values: item,
      fields: supplierFields.map(([name, label, maximum]) => ({ name, label: t(label), maximum, required: name === 'name', wide: name === 'note', type: { note: 'textarea', email: 'email' }[name] })),
      ...(canSuppliers && { onSave: values => request(path + '/suppliers' + (item ? '/' + item.id : ''), { method: item ? 'PATCH' : 'POST', body: { ...values, ...(item && { version: item.version }) } }).then(save) }),
      ...(canSuppliers && item && { deleteText: t('Eliminare il fornitore {0}?', item.name), onDelete: () => request(path + '/suppliers/' + item.id + '?version=' + item.version, { method: 'DELETE' }).then(save) }),
    });
  }
  function showSuppliers() {
    panel('suppliers').querySelector('[data-list]').replaceChildren(suppliers.length ? table([...['Nome', 'Telefono', 'E-mail', 'Codice cliente', 'Sito web', 'Nota'].map(label => t(label)), ''], suppliers.map(item => {
      const row = element('tr');
      const site = element('td');
      if (item.website) site.append(Object.assign(element('a', item.website.replace(/^https?:\/\/|\/$/g, '')), { href: item.website, target: '_blank', rel: 'noopener noreferrer' }));
      if (item.userName) site.append(element('small', t('Utente: {0}', item.userName)));
      const actions = element('td', undefined, 'billing-actions');
      actions.append(button(t('Apri'), () => editSupplier(item), t('Apri il fornitore {0}', item.name)));
      row.append(element('td', item.name), element('td', item.phone), element('td', item.email), element('td', item.customerCode), site, element('td', item.note), actions);
      return row;
    })) : element('p', t('Nessun fornitore.'), 'muted'));
  }
  $('[data-new-supplier]').hidden = !canSuppliers;
  $('[data-new-supplier]').addEventListener('click', () => editSupplier());

  // ---- Schede -------------------------------------------------------------------------------------------------------

  const orders = mountOrders(panel('orders'), tools);
  const equipment = mountEquipment(panel('equipment'), tools);
  const loaders = {
    needs: loadNeeds,
    supplies: async () => { await loadSuppliers(); fillFilters(); await loadSupplies(); },
    orders: orders.load,
    suppliers: () => loadSuppliers().then(showSuppliers),
    equipment: equipment.load,
  };
  let current = 'needs';
  function show(tab) {
    current = tab;
    for (const node of container.querySelectorAll('[data-tab]')) node.setAttribute('aria-pressed', String(node.dataset.tab === tab));
    for (const node of container.querySelectorAll('[data-panel]')) node.hidden = node.dataset.panel !== tab;
    return attempt(loaders[tab]);
  }
  for (const node of container.querySelectorAll('[data-tab]')) node.addEventListener('click', () => show(node.dataset.tab));
  return { select: () => show(current) };
}
