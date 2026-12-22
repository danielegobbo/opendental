import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import test from 'node:test';
import { createAgendaServer } from '../agenda/server.mjs';
import { createAgendaStore } from '../agenda/store.mjs';
import { addDays, today as studioToday } from '../agenda/public/studio-zone.mjs';

// Magazzino, ordini ai fornitori e attrezzature; dati sintetici.
const today = studioToday('UTC');
const ago = days => addDays(today, -days);
const origin = 'https://studio.example.test';

function start(t) {
  const store = createAgendaStore(':memory:', { defaultTimeZone: 'UTC' });
  t.after(() => store.close());
  const { inventory } = store;
  const [alfa, beta] = ['Alfa Dentale', 'Beta Forniture'].map(name => inventory.suppliers.create({ name }));
  const supply = (description, values = {}) => inventory.supplies.create({ description, supplierId: alfa.id, categoryId: 'clinical', ...values });
  return { store, inventory, alfa, beta, supply };
}
const descriptions = result => result.supplies.map(item => item.description);

test('keeps suppliers with contacts and refuses to delete those in use', t => {
  const { inventory, alfa, beta, supply } = start(t);
  const saved = inventory.suppliers.update(alfa.id, { name: ' Alfa ', phone: '02 1', email: 'ordini@example.test', customerCode: 'C-77', website: 'alfa.example.test', userName: 'studio', note: 'Via Prova 1\nMilano', version: 1 });
  assert.equal(saved.website, 'https://alfa.example.test');
  assert.deepEqual([saved.name, saved.customerCode, saved.version], ['Alfa', 'C-77', 2]);
  assert.throws(() => inventory.suppliers.update(alfa.id, { name: 'X', version: 1 }), { status: 409 });
  for (const bad of [{ name: '' }, { name: 'X', email: 'no' }, { name: 'X', website: 'javascript:alert(1)' }, { name: 'X', website: 'https://utente:segreto@example.test' }]) assert.throws(() => inventory.suppliers.create(bad), { status: 400 });
  supply('Guanti');
  assert.throws(() => inventory.suppliers.remove(alfa.id, 2), { status: 409 });
  inventory.orders.create({ supplierId: beta.id }, 'Prova');
  assert.throws(() => inventory.suppliers.remove(beta.id, 1), { status: 409 });
  const free = inventory.suppliers.create({ name: 'Gamma' });
  inventory.suppliers.remove(free.id, 1);
  assert.deepEqual(inventory.suppliers.list().map(item => item.name), ['Alfa', 'Beta Forniture']);
});

test('filters, orders and flags the supplies below their stock level', t => {
  const { store, inventory, beta, supply } = start(t);
  const gloves = supply('Guanti misura M', { catalogNumber: 'G-10', stockLevel: 5, onHand: 2.5, priceCents: 1_250 });
  const masks = supply('Mascherine', { stockLevel: 2, onHand: 2 });
  const composite = supply('Composito A2', { hidden: true });
  const floss = supply('Filo', { supplierId: beta.id });
  const paper = supply('Carta', { categoryId: 'office', supplierId: beta.id });
  assert.deepEqual([gloves.low, masks.low, gloves.onHand], [true, false, 2.5]);
  assert.deepEqual(descriptions(inventory.supplies.list()), ['Guanti misura M', 'Mascherine', 'Filo', 'Carta']);
  assert.deepEqual(descriptions(inventory.supplies.list({ low: true })), ['Guanti misura M']);
  assert.deepEqual(descriptions(inventory.supplies.list({ query: 'g-1' })), ['Guanti misura M']);
  assert.deepEqual(descriptions(inventory.supplies.list({ supplierIds: [beta.id], categoryIds: ['office'] })), ['Carta']);
  // Gli articoli nascosti conservano il loro posto se non sono mostrati.
  inventory.supplies.move({ ids: [masks.id, floss.id], direction: 'up' });
  assert.deepEqual(descriptions(inventory.supplies.list({ hidden: true })), ['Mascherine', 'Filo', 'Composito A2', 'Guanti misura M', 'Carta']);
  inventory.supplies.move({ ids: [masks.id, floss.id], direction: 'up' });
  inventory.supplies.move({ ids: [masks.id], direction: 'down', hidden: true });
  assert.deepEqual(descriptions(inventory.supplies.list({ hidden: true })), ['Filo', 'Mascherine', 'Composito A2', 'Guanti misura M', 'Carta']);
  assert.throws(() => inventory.supplies.move({ ids: [masks.id, paper.id], direction: 'up' }), { status: 400 });

  assert.throws(() => inventory.supplies.update(composite.id, { onHand: 1, version: 9 }), { status: 409 });
  assert.equal(inventory.supplies.update(composite.id, { categoryId: 'office', hidden: false, version: 1 }).position, 2);
  for (const bad of [{ description: '' }, { categoryId: 'missing' }, { onHand: -1 }, { orderQuantity: 1.5 }, { priceCents: '3' }, { supplierId: 'x' }]) assert.throws(() => supply('Prova', bad), { status: 400 });
  // Una categoria in uso si disattiva ma non si elimina.
  const category = store.studio.definitions.list('supply-category', { includeInactive: true }).find(item => item.id === 'office');
  assert.throws(() => store.studio.definitions.remove('supply-category', 'office', category.version), { status: 409 });
});

test('builds one order per supplier from the quantities and receives it into stock', t => {
  const { inventory, alfa, beta, supply } = start(t);
  const gloves = supply('Guanti', { stockLevel: 5, onHand: 1.5, priceCents: 1_000 });
  const masks = supply('Mascherine', { orderQuantity: 3, priceCents: 500 });
  const paper = supply('Carta', { supplierId: beta.id });
  const ids = [gloves, masks, paper].map(item => item.id);
  assert.deepEqual(inventory.supplies.suggest({ ids }), { suggested: 1 }, 'a quantity already typed stays');
  assert.equal(inventory.supplies.get(gloves.id).orderQuantity, 4);
  const [first] = inventory.orders.fromSupplies({}, 'Ada').orders;
  assert.deepEqual([first.number, first.supplierId, first.itemCount, first.totalCents, first.placedOn], [1, alfa.id, 2, 5_500, null]);
  assert.equal(inventory.supplies.get(gloves.id).orderQuantity, 0);
  assert.equal(inventory.supplies.get(gloves.id).onOrder, 4);
  assert.deepEqual(inventory.supplies.suggest({ ids }), { suggested: 0 }, 'what is on order is not proposed again');
  assert.throws(() => inventory.orders.fromSupplies({}, 'Ada'), { status: 400 });
  assert.throws(() => inventory.orders.create({ supplierId: alfa.id }, 'Ada'), { status: 409 });
  // Gli articoli scelti si aggiungono all'ordine in preparazione; senza una quantità se ne ordina almeno uno.
  const more = inventory.orders.fromSupplies({ ids: [masks.id, paper.id] }, 'Ada').orders;
  assert.deepEqual(more.map(order => [order.number, order.itemCount, order.totalCents]), [[1, 2, 6_000], [2, 1, 0]]);

  let order = inventory.orders.get(first.id);
  const line = id => order.items.find(item => item.supplyId === id);
  assert.throws(() => inventory.orders.update(order.id, { receivedOn: today, version: order.version }, 'Ada'), { status: 409 });
  order = inventory.orders.update(order.id, { placedOn: ago(3), totalCents: 6_600, note: 'Sconto', version: order.version }, 'Ada');
  assert.deepEqual([order.placedBy, order.totalCents], ['Ada', 6_600]);
  assert.throws(() => inventory.orders.updateItem(order.id, line(masks.id).id, { receivedOn: ago(4), version: order.version }), { status: 400 });
  order = inventory.orders.updateItem(order.id, line(masks.id).id, { receivedOn: ago(1), addToStock: true, version: order.version });
  assert.deepEqual([order.receivedCount, order.totalCents, inventory.supplies.get(masks.id).onHand], [1, 6_600, 4], 'a receipt keeps the typed total');
  assert.throws(() => inventory.orders.removeItem(order.id, line(masks.id).id, order.version), { status: 409 });
  order = inventory.orders.updateItem(order.id, line(masks.id).id, { quantity: 3, version: order.version });
  assert.deepEqual([order.totalCents, inventory.supplies.get(masks.id).onHand], [5_500, 3]);
  order = inventory.orders.updateItem(order.id, line(masks.id).id, { receivedOn: null, version: order.version });
  assert.deepEqual([line(masks.id).stocked, inventory.supplies.get(masks.id).onHand], [false, 0]);

  assert.throws(() => inventory.orders.update(order.id, { receivedOn: addDays(today, 1), version: order.version }, 'Ada'), { status: 400 });
  order = inventory.orders.update(order.id, { receivedOn: today, receiveItems: true, addToStock: true, shippingCents: 700, version: order.version }, 'Ada');
  assert.deepEqual([order.receivedCount, order.shippingCents, inventory.supplies.get(gloves.id).onHand, inventory.supplies.get(gloves.id).onOrder], [2, 700, 5.5, 0]);
  assert.throws(() => inventory.orders.update(order.id, { placedOn: null, receivedOn: null, version: order.version }, 'Ada'), { status: 409 });
  assert.deepEqual(inventory.orders.list().orders.map(item => item.number), [2]);
  assert.deepEqual(inventory.orders.list({ received: true, supplierId: alfa.id }).orders.map(item => item.number), [1]);
  assert.throws(() => inventory.supplies.remove(gloves.id, inventory.supplies.get(gloves.id).version), { status: 409 });
  inventory.orders.remove(order.id, order.version);
  assert.equal(inventory.supplies.get(gloves.id).onHand, 5.5, 'the goods stay in stock');
  inventory.supplies.remove(gloves.id, inventory.supplies.get(gloves.id).version);
});

test('adds the supplier items to an order and undoes everything when one is wrong', t => {
  const { inventory, alfa, beta, supply } = start(t);
  const gloves = supply('Guanti', { priceCents: 1_000 });
  const paper = supply('Carta', { supplierId: beta.id });
  let order = inventory.orders.create({ supplierId: alfa.id }, 'Ada');
  assert.throws(() => inventory.orders.addItems(order.id, { ids: [gloves.id, paper.id], version: 1 }), { status: 400 });
  assert.equal(inventory.orders.get(order.id).items.length, 0);
  order = inventory.orders.addItems(order.id, { ids: [gloves.id], version: 1 });
  order = inventory.orders.addItems(order.id, { ids: [gloves.id], version: order.version });
  assert.deepEqual([order.items.length, order.totalCents], [1, 1_000]);
  assert.throws(() => inventory.orders.removeItem(order.id, order.items[0].id, 1), { status: 409 });
  order = inventory.orders.removeItem(order.id, order.items[0].id, order.version);
  assert.deepEqual([order.items.length, order.totalCents], [0, 0]);
});

test('registers needed supplies and equipment with unique serial numbers', t => {
  const { inventory } = start(t);
  const need = inventory.needs.create({ description: 'Aghi corti' }, 'Bea');
  assert.deepEqual([need.date, need.createdBy], [today, 'Bea']);
  inventory.needs.update(need.id, { date: ago(1), description: 'Aghi lunghi', version: 1 });
  assert.throws(() => inventory.needs.remove(need.id, 1), { status: 409 });
  inventory.needs.remove(need.id, 2);
  assert.deepEqual(inventory.needs.list(), []);

  const { equipment } = inventory;
  assert.match(equipment.serial(), /^[1-9A-HJ-NP-Z]{4}$/);
  const chair = equipment.create({ description: 'Riunito', serialNumber: 'AB12', modelYear: '24', purchasedOn: ago(400), costCents: 900_000, valueCents: 500_000, location: 'Sala 1' });
  const lamp = equipment.create({ description: 'Lampada', serialNumber: '', purchasedOn: ago(20), soldOn: ago(2), valueCents: 10_000 });
  equipment.create({ description: 'Senza matricola', purchasedOn: ago(10) });
  assert.throws(() => equipment.create({ description: 'Doppia', serialNumber: 'ab12', purchasedOn: today }), { status: 409 });
  for (const bad of [{ description: 'X' }, { description: '', purchasedOn: today }, { description: 'X', purchasedOn: today, soldOn: ago(1) }, { description: 'X', purchasedOn: today, modelYear: 'nuovo' }]) assert.throws(() => equipment.create(bad), { status: 400 });
  const list = options => equipment.list(options).equipment.map(item => item.description);
  assert.deepEqual(list({ mode: 'purchased', from: ago(30) }), ['Lampada', 'Senza matricola']);
  assert.deepEqual(list({ mode: 'sold' }), ['Lampada']);
  assert.deepEqual(list({ query: 'sala' }), ['Riunito']);
  assert.equal(equipment.list().valueCents, 510_000);
  equipment.update(chair.id, { ...chair, status: 'In uso' });
  assert.throws(() => equipment.update(chair.id, chair), { status: 409 });
  equipment.remove(lamp.id, 1);
  assert.throws(() => equipment.get(lamp.id), { status: 404 });
});

test('protects orders, suppliers and equipment with their permissions and records the changes', async t => {
  const { store, inventory, alfa } = start(t);
  const roles = { desk: ['reception'], chair: ['clinico'], billing: ['contabilita'], export: ['esportazione'] };
  const session = request => { const role = request.headers.cookie; return roles[role] ? { sub: role, name: 'Prova', roles: roles[role] } : null; };
  const server = createAgendaServer(store, { oidc: { session }, publicOrigin: origin });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const call = (path, { role = 'billing', method = 'GET', body } = {}) => new Promise((resolve, reject) => {
    const outgoing = httpRequest({ host: '127.0.0.1', port: server.address().port, path: '/api/inventory' + path, method,
      headers: { Host: 'studio.example.test', Origin: origin, Cookie: role, ...(body && { 'Content-Type': 'application/json' }) } }, async response => {
      const chunks = [];
      for await (const chunk of response) chunks.push(chunk);
      resolve({ status: response.statusCode, data: JSON.parse(Buffer.concat(chunks)) });
    });
    outgoing.on('error', reject);
    outgoing.end(body && JSON.stringify(body));
  });
  assert.equal((await call('/supplies', { role: 'export' })).status, 403);
  assert.equal((await call('/supplies', { role: 'chair' })).status, 200);
  const created = await call('/supplies', { role: 'chair', method: 'POST', body: { description: 'Guanti', supplierId: alfa.id, categoryId: 'clinical', orderQuantity: 2 } });
  assert.equal(created.status, 201);
  assert.equal((await call('/orders/from-supplies', { role: 'chair', method: 'POST', body: {} })).status, 403);
  const { data } = await call('/orders/from-supplies', { role: 'desk', method: 'POST', body: {} });
  assert.equal(data.orders.length, 1);
  assert.equal((await call('/suppliers/' + alfa.id, { role: 'desk', method: 'PATCH', body: { name: 'X', version: 1 } })).status, 403);
  assert.equal((await call('/equipment', { role: 'desk', method: 'POST', body: { description: 'X', purchasedOn: today } })).status, 403);
  const { data: { item } } = await call('/equipment', { method: 'POST', body: { description: 'Riunito', purchasedOn: today } });
  assert.equal((await call('/equipment/serial')).status, 200);
  const [orderId] = data.orders.map(order => order.id);
  const line = inventory.orders.get(orderId).items[0];
  const changed = await call(`/orders/${orderId}/items/${line.id}`, { method: 'PATCH', body: { quantity: 5, version: 2 } });
  assert.equal(changed.data.order.items[0].quantity, 5);
  assert.equal((await call('/orders/' + orderId, { method: 'PATCH', body: { note: 'x', version: 2 } })).status, 409);
  assert.equal((await call('/orders/serial')).status, 404);
  assert.equal((await call('/needs/' + orderId, { method: 'PUT', body: {} })).status, 405);
  assert.equal((await call('/equipment/' + item.id + '?version=1', { method: 'DELETE' })).status, 200);
  const events = store.audit.page({ operation: 'inventory:write', category: 'inventory-edit' }).events;
  assert.ok(events.some(event => event.targetId === orderId && event.status === 200 && JSON.stringify(event).includes('quantity')));
});
