import { can } from './access.mjs';
import { t, translateMarkup } from './i18n.mjs';
import { euroText, formatCents, formatDate, openForm, parseCents, parseWhole, priceText } from './inventory-form.mjs';
import { button, element, selection, table } from './list-tools.mjs';
import { today } from './studio-zone.mjs';

/** Ordini ai fornitori (Supply Orders): preparazione, invio, ricezione anche parziale, spese e stampa. */
export function mountOrders(container, { request, path: root, attempt, message, print, editor, amount, suppliers: loadSuppliers }) {
  const path = root + '/orders';
  const canOrder = can('inventory:order');
  container.innerHTML = translateMarkup(`
    <form class="account-form-grid" data-filters>
      <label>Fornitore degli ordini <select name="supplier"></select></label>
      <label class="billing-check"><input name="received" type="checkbox"> Mostra ricevuti</label>
      <button type="button" class="primary" data-new>Nuovo ordine</button>
    </form>
    <div data-orders></div>
    <section data-detail hidden aria-labelledby="supply-order-title">
      <h3 id="supply-order-title" tabindex="-1"></h3>
      <p class="muted" data-info></p>
      <div data-items></div>
      <p data-total></p>
      <div class="account-operation-actions"><button type="button" class="primary" data-place>Segna come ordinato</button><button type="button" class="primary" data-receive>Ricevi l’ordine</button>
        <button type="button" data-add>Aggiungi articoli</button><button type="button" data-edit>Dati dell’ordine</button><button type="button" data-print>Stampa ordine</button></div>
      <div data-picker></div>
    </section>`);
  const $ = selector => container.querySelector(selector);
  const filters = $('[data-filters]');
  const { supplier, received } = filters.elements;
  let suppliers = [];
  let order = null;
  const placed = item => item.placedOn ? formatDate(item.placedOn) : t('in preparazione');

  async function loadOrders() {
    const data = await request(path + '?' + new URLSearchParams({ supplier: supplier.value, ...(received.checked && { received: '1' }) }));
    $('[data-orders]').replaceChildren(data.orders.length ? table([...['N.', 'Ordinato il', 'Ricevuto il', 'Fornitore', 'Articoli', 'Totale', 'Spedizione', 'Nota', 'Ordinato da'].map(label => t(label)), ''], data.orders.map(item => {
      const row = element('tr');
      row.setAttribute('aria-current', String(item.id === order?.id));
      const actions = element('td', undefined, 'billing-actions');
      actions.append(button(t('Apri'), () => attempt(() => open(item.id)), t('Apri l’ordine {0}', item.number)));
      row.append(element('td', String(item.number)), element('td', placed(item)),
        element('td', item.receivedOn ? formatDate(item.receivedOn) : item.receivedCount ? t('{0} di {1} articoli', item.receivedCount, item.itemCount) : ''),
        element('td', item.supplierName), element('td', String(item.itemCount)), amount(formatCents(item.totalCents)), amount(priceText(item.shippingCents)), element('td', item.note), element('td', item.placedBy), actions);
      return row;
    })) : element('p', t('Nessun ordine da mostrare.'), 'muted'));
    if (data.truncated) message(t('Sono mostrati i primi {0} ordini: scegli un fornitore.', data.orders.length));
  }
  async function open(id) {
    paint((await request(path + '/' + id)).order);
    await loadOrders();
    $('#supply-order-title').focus();
  }
  async function change(suffix, options) {
    try {
      paint((await request(path + '/' + order.id + suffix, options)).order);
    } catch (error) {
      // Dati cambiati altrove o valore rifiutato: si torna a quelli salvati, poi si mostra il motivo.
      paint((await request(path + '/' + order.id)).order);
      throw error;
    } finally {
      await loadOrders();
    }
  }
  const patch = body => change('', { method: 'PATCH', body: { ...body, version: order.version } });

  function itemInput(item, key, label, text, parse) {
    const cell = element('td');
    const input = Object.assign(element('input'), { value: text, inputMode: 'decimal', maxLength: 13 });
    input.setAttribute('aria-label', label + ' · ' + item.description);
    input.addEventListener('keydown', event => { if (event.key === 'Enter') input.blur(); });
    input.addEventListener('change', () => attempt(() => {
      let value;
      try {
        value = parse(input.value, label);
      } catch (error) {
        input.value = text;
        throw error;
      }
      return change('/items/' + item.id, { method: 'PATCH', body: { [key]: value, version: order.version } });
    }));
    cell.append(input);
    return cell;
  }
  const receiptFields = [{ name: 'receivedOn', label: t('Data di ricezione'), type: 'date', required: true }, { name: 'addToStock', label: t('Aggiungi le quantità alla giacenza'), type: 'checkbox' }];
  const limitDate = elements => { elements.receivedOn.max = today(); elements.receivedOn.min = order.placedOn; };

  function paint(current) {
    if (order?.id !== current?.id) $('[data-picker]').replaceChildren();
    order = current;
    $('[data-detail]').hidden = !order;
    if (!order) return;
    $('#supply-order-title').textContent = t('Ordine {0} · {1}', order.number, order.supplierName);
    $('[data-info]').textContent = [order.placedOn ? t('Ordinato il {0}', formatDate(order.placedOn)) + (order.placedBy ? ' · ' + order.placedBy : '') : t('In preparazione: non ancora inviato al fornitore'),
      order.receivedOn && t('Ricevuto il {0}', formatDate(order.receivedOn)), order.note].filter(Boolean).join(' · ');
    $('[data-items]').replaceChildren(order.items.length ? table([...['Codice', 'Descrizione', 'Quantità', 'Prezzo', 'Importo', 'Ricevuto il'].map(label => t(label)), ''], order.items.map(item => {
      const row = element('tr');
      const receipt = element('td', item.receivedOn ? formatDate(item.receivedOn) : t('da ricevere'));
      if (item.stocked) receipt.append(element('small', t('aggiunto alla giacenza')));
      const actions = element('td', undefined, 'billing-actions');
      if (canOrder && order.placedOn) actions.append(item.receivedOn
        ? button(t('Annulla ricezione'), () => attempt(() => change('/items/' + item.id, { method: 'PATCH', body: { receivedOn: null, version: order.version } })), t('Annulla la ricezione di {0}', item.description))
        : button(t('Ricevi'), () => openForm(editor, { title: t('Ricevi {0}', item.description), fields: receiptFields, values: { receivedOn: today(), addToStock: true }, setup: limitDate,
          onSave: values => change('/items/' + item.id, { method: 'PATCH', body: { ...values, version: order.version } }) }), t('Ricevi {0}', item.description)));
      if (canOrder && !item.stocked) actions.append(button(t('Togli'), () => attempt(() => change('/items/' + item.id + '?version=' + order.version, { method: 'DELETE' })), t('Togli {0} dall’ordine', item.description)));
      row.append(element('td', item.catalogNumber), element('td', item.description));
      if (canOrder) row.append(itemInput(item, 'quantity', t('Quantità'), String(item.quantity), parseWhole), itemInput(item, 'priceCents', t('Prezzo'), euroText(item.priceCents), parseCents));
      else row.append(amount(String(item.quantity)), amount(priceText(item.priceCents)));
      row.append(amount(formatCents(item.subtotalCents)), receipt, actions);
      return row;
    })) : element('p', t('Nessun articolo nell’ordine.'), 'muted'));
    $('[data-total]').textContent = [t('Totale articoli {0}', formatCents(order.totalCents)), t('Spedizione {0}', formatCents(order.shippingCents)), t('Totale ordine {0}', formatCents(order.totalCents + order.shippingCents))].join(' · ');
    $('[data-place]').hidden = !canOrder || Boolean(order.placedOn) || !order.items.length;
    $('[data-receive]').hidden = !canOrder || !order.placedOn || Boolean(order.receivedOn);
    for (const name of ['add', 'edit']) $(`[data-${name}]`).hidden = !canOrder;
    $('[data-print]').hidden = !order.items.length;
  }

  $('[data-place]').addEventListener('click', () => attempt(() => patch({ placedOn: today() })));
  $('[data-receive]').addEventListener('click', () => openForm(editor, { title: t('Ricevi l’ordine {0}', order.number), setup: limitDate,
    fields: [receiptFields[0], ...order.receivedCount < order.itemCount ? [{ name: 'receiveItems', label: t('Segna ricevuti gli articoli ancora da ricevere'), type: 'checkbox' }, receiptFields[1]] : [],
      { name: 'shippingCents', label: t('Spese di spedizione (EUR)'), type: 'euro', maximum: 13 }],
    values: { receivedOn: today(), receiveItems: true, addToStock: true, shippingCents: order.shippingCents },
    onSave: values => patch({ ...values, ...(values.addToStock && !values.receiveItems && { addToStock: false }) }) }));
  $('[data-edit]').addEventListener('click', () => openForm(editor, {
    title: t('Ordine {0}', order.number), values: order,
    fields: [{ name: 'placedOn', label: t('Ordinato il'), type: 'date' }, { name: 'placedBy', label: t('Ordinato da'), maximum: 120 }, { name: 'receivedOn', label: t('Ricevuto il'), type: 'date' },
      { name: 'totalCents', label: t('Totale articoli (EUR)'), type: 'euro', maximum: 13 }, { name: 'shippingCents', label: t('Spese di spedizione (EUR)'), type: 'euro', maximum: 13 },
      { name: 'note', label: t('Nota'), type: 'textarea', maximum: 2000, wide: true }],
    setup: elements => { elements.placedOn.max = elements.receivedOn.max = today(); },
    onSave: ({ placedBy, ...values }) => patch({ ...values, ...(placedBy && { placedBy }) }),
    deleteText: t('Eliminare l’ordine {0}? La giacenza non cambia.', order.number),
    onDelete: async () => {
      await request(path + '/' + order.id + '?version=' + order.version, { method: 'DELETE' });
      paint(null);
      await loadOrders();
    },
  }));

  // Articoli del fornitore non ancora nell'ordine.
  $('[data-add]').addEventListener('click', () => attempt(async () => {
    const { supplies } = await request(root + '/supplies?' + new URLSearchParams({ supplier: order.supplierId }));
    const present = new Set(order.items.map(item => item.supplyId));
    const free = supplies.filter(item => !present.has(item.id));
    const picker = $('[data-picker]');
    if (!free.length) return picker.replaceChildren(element('p', t('Il fornitore non ha altri articoli in elenco.'), 'muted'));
    const confirm = button(t('Aggiungi all’ordine'), () => attempt(async () => {
      await change('/items', { method: 'POST', body: { ids: [...picked.keys], version: order.version } });
      picker.replaceChildren();
    }));
    const picked = selection(count => { confirm.disabled = !count; });
    const all = picked.reset();
    picker.replaceChildren(table([all, ...['Codice', 'Descrizione', 'Prezzo'].map(label => t(label))], free.map(item => {
      const row = element('tr');
      const check = element('td');
      check.append(picked.box(item.id, t('Seleziona {0}', item.description)));
      row.append(check, element('td', item.catalogNumber), element('td', item.description), amount(priceText(item.priceCents)));
      return row;
    }), t('Articoli del fornitore')), confirm);
    picked.sync();
  }));

  $('[data-print]').addEventListener('click', () => {
    const contact = suppliers.find(item => item.id === order.supplierId);
    print(t('Ordine {0}', order.number), page => {
      for (const line of [t('Data: {0}', placed(order)), order.supplierName, contact?.phone, contact?.email, contact?.customerCode && t('Codice cliente: {0}', contact.customerCode), contact?.note, order.note]) if (line) page.add('p', line);
      page.addTable({ heading: ['Codice', 'Descrizione', 'Quantità', 'Prezzo', 'Importo'].map(label => t(label)), numericFrom: 2,
        rows: order.items.map(item => [item.catalogNumber, item.description, String(item.quantity), priceText(item.priceCents), formatCents(item.subtotalCents)]),
        footer: ['', '', '', t('Totale'), formatCents(order.totalCents)] });
      if (order.shippingCents) page.add('p', t('Spedizione {0}', formatCents(order.shippingCents)) + ' · ' + t('Totale ordine {0}', formatCents(order.totalCents + order.shippingCents)));
    });
  });
  $('[data-new]').hidden = !canOrder;
  $('[data-new]').addEventListener('click', () => {
    if (!supplier.value) return message(t('Scegli prima il fornitore dell’ordine.'), true);
    return attempt(async () => open((await request(path, { method: 'POST', body: { supplierId: supplier.value } })).order.id));
  });
  for (const control of [supplier, received]) control.addEventListener('change', () => attempt(loadOrders));
  filters.addEventListener('submit', event => event.preventDefault());

  return {
    async load() {
      suppliers = await loadSuppliers();
      const { value } = supplier;
      supplier.replaceChildren(new Option(t('Tutti i fornitori'), ''), ...suppliers.map(({ id, name }) => new Option(name, id)));
      supplier.value = suppliers.some(({ id }) => id === value) ? value : '';
      if (order) paint(await request(path + '/' + order.id).then(data => data.order, () => null));
      await loadOrders();
    },
  };
}
