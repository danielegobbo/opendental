import { randomInt, randomUUID } from 'node:crypto';
import { studioClock } from '../studio/clock.mjs';

// Magazzino e attrezzature (Supply Inventory del desktop): articoli con giacenza e livello di scorta, fornitori, ordini,
// segnalazioni libere di ciò che sta finendo e registro delle attrezzature.
export class InventoryError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'InventoryError';
    this.status = status;
  }
}
const fail = (status, message) => { throw new InventoryError(status, message); };
// Limite di sicurezza uguale per ogni valuta (un miliardo): basta anche per gli importi in kwanza.
const maxCents = 100_000_000_000;
const maxLevel = 1_000_000;
const maxQuantity = 100_000;
const listLimit = 2000;
const orderLimit = 500;
// Come nel desktop: niente zero né lettera O, che si confondono sull'etichetta.
const serialAlphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZ';

function object(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Inserisci i dati richiesti.');
  return body;
}
function requireDate(value) {
  const time = typeof value === 'string' && /^(?:19|20)\d\d-\d\d-\d\d$/.test(value) ? Date.parse(value + 'T00:00:00Z') : NaN;
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value) fail(400, 'Inserisci una data valida.');
  return value;
}
const optionalDate = value => value === null || value === undefined || value === '' ? null : requireDate(value);
function text(value, label, maximum, required = false) {
  const result = typeof value === 'string' ? value.trim() : value === undefined || value === null ? '' : null;
  if (result === null || result.length > maximum || /[[\p{Cc}\p{Bidi_Control}]--[\n\t\r]]/v.test(result)) fail(400, `${label}: inserisci al massimo ${maximum} caratteri.`);
  if (required && !result) fail(400, `${label}: campo obbligatorio.`);
  return result;
}
function whole(value, label, maximum) {
  const result = value ?? 0;
  if (!Number.isSafeInteger(result) || result < 0 || result > maximum) fail(400, `${label}: inserisci un numero intero da 0 a ${maximum}.`);
  return result;
}
const cents = (value, label) => {
  const result = value ?? 0;
  if (!Number.isSafeInteger(result) || result < 0 || result > maxCents) fail(400, `${label}: inserisci un importo valido.`);
  return result;
};
// Livelli anche frazionari (mezza confezione), con due decimali.
function level(value, label) {
  const result = value ?? 0;
  if (typeof result !== 'number' || !Number.isFinite(result) || result < 0 || result > maxLevel) fail(400, `${label}: inserisci un numero da 0 a ${maxLevel}.`);
  return Math.round(result * 100) / 100;
}
function website(value) {
  const result = text(value, 'Sito web', 300);
  if (!result) return '';
  const address = /^https?:\/\//i.test(result) ? result : 'https://' + result;
  if (!URL.canParse(address) || new URL(address).username || new URL(address).password) fail(400, 'Inserisci un indirizzo web valido.');
  return address;
}
const uuids = (ids, maximum = listLimit) => {
  if (!Array.isArray(ids) || !ids.length || ids.length > maximum || ids.some(id => typeof id !== 'string') || new Set(ids).size !== ids.length) fail(400, 'Scegli almeno un articolo.');
  return ids;
};
const flag = value => {
  if (typeof value !== 'boolean') fail(400, 'Scelta non valida.');
  return value;
};

export function attachInventory(db, write, { definitions }) {
  write(() => db.exec(`
    CREATE TABLE IF NOT EXISTS supply_suppliers (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      customer_code TEXT NOT NULL DEFAULT '',
      website TEXT NOT NULL DEFAULT '',
      user_name TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS supplies (
      id TEXT PRIMARY KEY NOT NULL,
      supplier_id TEXT NOT NULL REFERENCES supply_suppliers(id),
      category_id TEXT NOT NULL,
      catalog_number TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL,
      position INTEGER NOT NULL,
      stock_level REAL NOT NULL DEFAULT 0 CHECK (stock_level >= 0),
      on_hand REAL NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
      order_quantity INTEGER NOT NULL DEFAULT 0 CHECK (order_quantity >= 0),
      price_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
      hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS supplies_category ON supplies (category_id, position);
    CREATE INDEX IF NOT EXISTS supplies_supplier ON supplies (supplier_id);
    CREATE TABLE IF NOT EXISTS supply_needs (
      id TEXT PRIMARY KEY NOT NULL,
      date TEXT NOT NULL,
      description TEXT NOT NULL,
      created_by TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    -- placed_on vuoto: ordine in preparazione, al massimo uno per fornitore.
    CREATE TABLE IF NOT EXISTS supply_orders (
      id TEXT PRIMARY KEY NOT NULL,
      number INTEGER NOT NULL UNIQUE CHECK (number > 0),
      supplier_id TEXT NOT NULL REFERENCES supply_suppliers(id),
      placed_on TEXT,
      placed_by TEXT NOT NULL DEFAULT '',
      received_on TEXT,
      total_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
      shipping_cents INTEGER NOT NULL DEFAULT 0 CHECK (shipping_cents >= 0),
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      created_by TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      CHECK (received_on IS NULL OR placed_on IS NOT NULL)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS supply_orders_pending ON supply_orders (supplier_id) WHERE placed_on IS NULL;
    -- stocked: la quantità ricevuta è già stata aggiunta alla giacenza.
    CREATE TABLE IF NOT EXISTS supply_order_items (
      id TEXT PRIMARY KEY NOT NULL,
      order_id TEXT NOT NULL REFERENCES supply_orders(id) ON DELETE CASCADE,
      supply_id TEXT NOT NULL REFERENCES supplies(id),
      quantity INTEGER NOT NULL CHECK (quantity >= 0),
      price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
      received_on TEXT,
      stocked INTEGER NOT NULL DEFAULT 0 CHECK (stocked IN (0, 1)),
      UNIQUE (order_id, supply_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS supply_order_items_supply ON supply_order_items (supply_id);
    CREATE TABLE IF NOT EXISTS equipment (
      id TEXT PRIMARY KEY NOT NULL,
      description TEXT NOT NULL,
      serial_number TEXT NOT NULL DEFAULT '',
      model_year TEXT NOT NULL DEFAULT '',
      purchased_on TEXT NOT NULL,
      sold_on TEXT,
      cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (cost_cents >= 0),
      value_cents INTEGER NOT NULL DEFAULT 0 CHECK (value_cents >= 0),
      location TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT '',
      entered_on TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS equipment_serial ON equipment (serial_number COLLATE NOCASE) WHERE serial_number <> '';
  `));
  const clock = studioClock(db);
  const changed = (result, message) => { if (!result.changes) fail(409, message); };
  const contains = (value, query) => value.toLocaleLowerCase('it').includes(query);

  // ---- Fornitori ----------------------------------------------------------------------------------------------------

  const supplierColumns = 'id, name, phone, email, customer_code AS customerCode, website, user_name AS userName, note, version';
  const supplierRows = db.prepare(`SELECT ${supplierColumns} FROM supply_suppliers ORDER BY name COLLATE NOCASE, id`);
  const supplierById = db.prepare(`SELECT ${supplierColumns} FROM supply_suppliers WHERE id = ?`);
  const insertSupplier = db.prepare('INSERT INTO supply_suppliers (name, phone, email, customer_code, website, user_name, note, id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const updateSupplier = db.prepare('UPDATE supply_suppliers SET name = ?, phone = ?, email = ?, customer_code = ?, website = ?, user_name = ?, note = ?, version = version + 1 WHERE id = ? AND version = ?');
  const deleteSupplier = db.prepare('DELETE FROM supply_suppliers WHERE id = ? AND version = ?');
  const supplierOrder = db.prepare('SELECT 1 FROM supply_orders WHERE supplier_id = ? LIMIT 1');
  const supplierSupply = db.prepare('SELECT 1 FROM supplies WHERE supplier_id = ? LIMIT 1');
  const getSupplier = id => ({ ...supplierById.get(id) ?? fail(404, 'Fornitore non trovato.') });
  function supplierValues(body) {
    object(body);
    const email = text(body.email, 'E-mail', 160);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Inserisci un indirizzo e-mail valido.');
    return [text(body.name, 'Nome del fornitore', 120, true), text(body.phone, 'Telefono', 40), email, text(body.customerCode, 'Codice cliente', 60),
      website(body.website), text(body.userName, 'Nome utente del sito', 120), text(body.note, 'Nota', 2000)];
  }
  const suppliers = {
    get: getSupplier,
    list: () => supplierRows.all().map(row => ({ ...row })),
    create(body) {
      const id = randomUUID();
      const values = supplierValues(body);
      write(() => insertSupplier.run(...values, id));
      return getSupplier(id);
    },
    update(id, body) {
      const values = supplierValues(body);
      return write(() => {
        getSupplier(id);
        changed(updateSupplier.run(...values, id, body.version ?? 0), 'Il fornitore è cambiato. Aggiorna e riprova.');
        return getSupplier(id);
      });
    },
    remove(id, version) {
      return write(() => {
        const current = getSupplier(id);
        if (supplierOrder.get(id)) fail(409, 'Il fornitore è usato in un ordine: non si può eliminare.');
        if (supplierSupply.get(id)) fail(409, 'Il fornitore ha articoli in elenco: non si può eliminare.');
        changed(deleteSupplier.run(id, version), 'Il fornitore è cambiato. Aggiorna e riprova.');
        return current;
      });
    },
  };

  // ---- Articoli -----------------------------------------------------------------------------------------------------

  const supplyColumns = `s.id, s.supplier_id AS supplierId, f.name AS supplierName, s.category_id AS categoryId, s.catalog_number AS catalogNumber, s.description,
    s.position, s.stock_level AS stockLevel, s.on_hand AS onHand, s.order_quantity AS orderQuantity, s.price_cents AS priceCents, s.hidden, s.version,
    (SELECT COALESCE(SUM(i.quantity), 0) FROM supply_order_items i JOIN supply_orders o ON o.id = i.order_id
      WHERE i.supply_id = s.id AND i.received_on IS NULL AND o.received_on IS NULL) AS onOrder`;
  const supplySource = 'supplies s JOIN supply_suppliers f ON f.id = s.supplier_id';
  const supplyRows = db.prepare(`SELECT ${supplyColumns} FROM ${supplySource}
    LEFT JOIN studio_definitions d ON d.category = 'supply-category' AND d.id = s.category_id
    WHERE ($hidden = 1 OR s.hidden = 0) ORDER BY d.position, s.category_id, s.position, s.id`);
  const supplyById = db.prepare(`SELECT ${supplyColumns} FROM ${supplySource} WHERE s.id = ?`);
  const lastPosition = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS position FROM supplies WHERE category_id = ?');
  const insertSupply = db.prepare(`INSERT INTO supplies (supplier_id, category_id, catalog_number, description, stock_level, on_hand, order_quantity, price_cents, hidden, position, id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateSupply = db.prepare(`UPDATE supplies SET category_id = ?, catalog_number = ?, description = ?, stock_level = ?, on_hand = ?, order_quantity = ?, price_cents = ?,
    hidden = ?, position = ?, version = version + 1 WHERE id = ? AND version = ?`);
  const setOrderQuantity = db.prepare('UPDATE supplies SET order_quantity = ?, version = version + 1 WHERE id = ?');
  const addOnHand = db.prepare('UPDATE supplies SET on_hand = MAX(0, ROUND(on_hand + ?, 2)), version = version + 1 WHERE id = ?');
  const deleteSupply = db.prepare('DELETE FROM supplies WHERE id = ? AND version = ?');
  const supplyInOrder = db.prepare('SELECT 1 FROM supply_order_items WHERE supply_id = ? LIMIT 1');
  const categoryRows = db.prepare('SELECT id, hidden, position FROM supplies WHERE category_id = ? ORDER BY position, id');
  const setPosition = db.prepare('UPDATE supplies SET position = ? WHERE id = ?');
  // Sotto scorta: la giacenza non arriva al livello voluto.
  const presentSupply = ({ hidden, ...row }) => ({ ...row, hidden: hidden === 1, low: row.stockLevel > 0 && row.onHand < row.stockLevel });
  const getSupply = id => presentSupply(supplyById.get(id) ?? fail(404, 'Articolo non trovato.'));
  function supplyValues(body, current) {
    object(body);
    const value = key => Object.hasOwn(body, key) ? body[key] : current?.[key];
    const categoryId = value('categoryId');
    if (categoryId !== current?.categoryId && (typeof categoryId !== 'string' || !definitions.isActive('supply-category', categoryId))) fail(400, 'Scegli una categoria attiva.');
    return { categoryId, rest: [text(value('catalogNumber'), 'Codice del catalogo', 60), text(value('description'), 'Descrizione', 250, true), level(value('stockLevel'), 'Livello di scorta'),
      level(value('onHand'), 'Giacenza'), whole(value('orderQuantity'), 'Quantità da ordinare', maxQuantity), cents(value('priceCents'), 'Prezzo'), Number(flag(value('hidden') ?? false))] };
  }
  const supplies = {
    get: getSupply,
    list({ supplierIds = [], categoryIds = [], query = '', hidden = false, low = false } = {}) {
      if ([...supplierIds, ...categoryIds].some(id => typeof id !== 'string' || id.length > 60)) fail(400, 'Filtri del magazzino non validi.');
      const words = text(query, 'Cerca', 120).toLocaleLowerCase('it');
      const rows = supplyRows.all({ hidden: Number(hidden) }).map(presentSupply).filter(row => (!supplierIds.length || supplierIds.includes(row.supplierId))
        && (!categoryIds.length || categoryIds.includes(row.categoryId)) && (!low || row.low) && (!words || contains(row.description, words) || contains(row.catalogNumber, words)));
      return { supplies: rows.slice(0, listLimit), truncated: rows.length > listLimit };
    },
    create(body) {
      const { categoryId, rest } = supplyValues(body);
      return write(() => {
        if (typeof body.supplierId !== 'string' || !supplierById.get(body.supplierId)) fail(400, 'Scegli il fornitore dell’articolo.');
        const id = randomUUID();
        insertSupply.run(body.supplierId, categoryId, ...rest, lastPosition.get(categoryId).position, id);
        return getSupply(id);
      });
    },
    // Il fornitore non cambia: gli ordini già fatti contengono l'articolo di quel catalogo.
    update(id, body) {
      return write(() => {
        const current = getSupply(id);
        const { categoryId, rest } = supplyValues(body, current);
        changed(updateSupply.run(categoryId, ...rest, categoryId === current.categoryId ? current.position : lastPosition.get(categoryId).position, id, body.version ?? 0), 'L’articolo è cambiato. Aggiorna e riprova.');
        return getSupply(id);
      });
    },
    remove(id, version) {
      return write(() => {
        const current = getSupply(id);
        if (supplyInOrder.get(id)) fail(409, 'L’articolo è in un ordine: nascondilo invece di eliminarlo.');
        changed(deleteSupply.run(id, version), 'L’articolo è cambiato. Aggiorna e riprova.');
        return current;
      });
    },
    // Sposta di un posto gli articoli scelti dentro la loro categoria. Gli articoli nascosti, se non mostrati, restano dove sono.
    move(body) {
      const { ids, direction, hidden = false } = object(body);
      uuids(ids);
      if (!['up', 'down'].includes(direction)) fail(400, 'Direzione non valida.');
      flag(hidden);
      return write(() => {
        const categories = new Set(ids.map(id => getSupply(id).categoryId));
        if (categories.size !== 1) fail(400, 'Gli articoli da spostare devono essere della stessa categoria.');
        const all = categoryRows.all([...categories][0]);
        const shown = all.filter(row => hidden || row.hidden === 0).map(row => row.id);
        if (direction === 'down') shown.reverse();
        const chosen = new Set(ids);
        for (let index = 1; index < shown.length; index++) {
          if (chosen.has(shown[index]) && !chosen.has(shown[index - 1])) [shown[index - 1], shown[index]] = [shown[index], shown[index - 1]];
        }
        if (direction === 'down') shown.reverse();
        const next = shown[Symbol.iterator]();
        all.forEach((row, index) => setPosition.run(index + 1, hidden || row.hidden === 0 ? next.next().value : row.id));
        return { moved: ids.length };
      });
    },
    // Quantità mancante al livello di scorta, tolto quello che è già in ordine; non cambia una quantità già scritta.
    suggest(body) {
      const ids = uuids(object(body).ids);
      return write(() => {
        let count = 0;
        for (const id of ids) {
          const { stockLevel, onHand, onOrder, orderQuantity, hidden } = getSupply(id);
          const missing = Math.min(maxQuantity, Math.ceil(stockLevel - onHand - onOrder));
          if (hidden || orderQuantity || missing <= 0) continue;
          setOrderQuantity.run(missing, id);
          count++;
        }
        return { suggested: count };
      });
    },
  };

  // ---- Segnalazioni di articoli in esaurimento ----------------------------------------------------------------------

  const needColumns = 'id, date, description, created_by AS createdBy, version';
  const needRows = db.prepare(`SELECT ${needColumns} FROM supply_needs ORDER BY date, rowid LIMIT ${listLimit}`);
  const needById = db.prepare(`SELECT ${needColumns} FROM supply_needs WHERE id = ?`);
  const insertNeed = db.prepare('INSERT INTO supply_needs (id, date, description, created_by) VALUES (?, ?, ?, ?)');
  const updateNeed = db.prepare('UPDATE supply_needs SET date = ?, description = ?, version = version + 1 WHERE id = ? AND version = ?');
  const deleteNeed = db.prepare('DELETE FROM supply_needs WHERE id = ? AND version = ?');
  const getNeed = id => ({ ...needById.get(id) ?? fail(404, 'Segnalazione non trovata.') });
  const needValues = body => [requireDate(object(body).date ?? clock.today()), text(body.description, 'Descrizione', 250, true)];
  const needs = {
    get: getNeed,
    list: () => needRows.all().map(row => ({ ...row })),
    create(body, actor) {
      const id = randomUUID();
      const values = needValues(body);
      write(() => insertNeed.run(id, ...values, actor));
      return getNeed(id);
    },
    update(id, body) {
      const values = needValues(body);
      return write(() => {
        getNeed(id);
        changed(updateNeed.run(...values, id, body.version ?? 0), 'La segnalazione è cambiata. Aggiorna e riprova.');
        return getNeed(id);
      });
    },
    remove(id, version) {
      return write(() => {
        const current = getNeed(id);
        changed(deleteNeed.run(id, version), 'La segnalazione è cambiata. Aggiorna e riprova.');
        return current;
      });
    },
  };

  // ---- Ordini -------------------------------------------------------------------------------------------------------

  const orderColumns = `o.id, o.number, o.supplier_id AS supplierId, f.name AS supplierName, o.placed_on AS placedOn, o.placed_by AS placedBy, o.received_on AS receivedOn,
    o.total_cents AS totalCents, o.shipping_cents AS shippingCents, o.note, o.created_at AS createdAt, o.created_by AS createdBy, o.version,
    (SELECT COUNT(*) FROM supply_order_items i WHERE i.order_id = o.id) AS itemCount,
    (SELECT COUNT(*) FROM supply_order_items i WHERE i.order_id = o.id AND i.received_on IS NOT NULL) AS receivedCount`;
  const orderSource = 'supply_orders o JOIN supply_suppliers f ON f.id = o.supplier_id';
  // Prima quelli da ricevere, in preparazione in testa; poi i ricevuti dal più recente.
  const orderRows = db.prepare(`SELECT ${orderColumns} FROM ${orderSource} WHERE ($supplier = '' OR o.supplier_id = $supplier) AND ($received = 1 OR o.received_on IS NULL)
    ORDER BY o.received_on IS NOT NULL, o.placed_on IS NOT NULL, o.placed_on DESC, o.number DESC LIMIT ${orderLimit + 1}`);
  const orderById = db.prepare(`SELECT ${orderColumns} FROM ${orderSource} WHERE o.id = ?`);
  const pendingOf = db.prepare('SELECT id FROM supply_orders WHERE supplier_id = ? AND placed_on IS NULL');
  const nextNumber = db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS number FROM supply_orders');
  const insertOrder = db.prepare('INSERT INTO supply_orders (id, number, supplier_id, created_at, created_by) VALUES (?, ?, ?, ?, ?)');
  const updateOrder = db.prepare(`UPDATE supply_orders SET placed_on = ?, placed_by = ?, received_on = ?, total_cents = ?, shipping_cents = ?, note = ?, version = version + 1
    WHERE id = ? AND version = ?`);
  const deleteOrder = db.prepare('DELETE FROM supply_orders WHERE id = ? AND version = ?');
  const itemColumns = `i.id, i.supply_id AS supplyId, s.catalog_number AS catalogNumber, s.description, i.quantity, i.price_cents AS priceCents,
    i.quantity * i.price_cents AS subtotalCents, i.received_on AS receivedOn, i.stocked`;
  const itemRows = db.prepare(`SELECT ${itemColumns} FROM supply_order_items i JOIN supplies s ON s.id = i.supply_id WHERE i.order_id = ? ORDER BY i.rowid`);
  const itemById = db.prepare(`SELECT ${itemColumns} FROM supply_order_items i JOIN supplies s ON s.id = i.supply_id WHERE i.order_id = ? AND i.id = ?`);
  const itemOfSupply = db.prepare('SELECT id, stocked, received_on AS receivedOn FROM supply_order_items WHERE order_id = ? AND supply_id = ?');
  const insertItem = db.prepare('INSERT INTO supply_order_items (id, order_id, supply_id, quantity, price_cents) VALUES (?, ?, ?, ?, ?)');
  const growItem = db.prepare('UPDATE supply_order_items SET quantity = MIN(quantity + ?, ?) WHERE id = ?');
  const updateItem = db.prepare('UPDATE supply_order_items SET quantity = ?, price_cents = ?, received_on = ?, stocked = ? WHERE id = ?');
  const deleteItem = db.prepare('DELETE FROM supply_order_items WHERE id = ?');
  // Il totale segue le righe; quello scritto a mano resta finché le righe non cambiano, come nel desktop.
  const retotal = db.prepare(`UPDATE supply_orders SET total_cents = MIN(${maxCents}, (SELECT COALESCE(SUM(quantity * price_cents), 0) FROM supply_order_items WHERE order_id = $id)), version = version + 1 WHERE id = $id`);
  const touch = db.prepare('UPDATE supply_orders SET version = version + 1 WHERE id = ?');
  const orderHead = id => ({ ...orderById.get(id) ?? fail(404, 'Ordine non trovato.') });
  const getOrder = id => ({ ...orderHead(id), items: itemRows.all(id).map(({ stocked, ...row }) => ({ ...row, stocked: stocked === 1 })) });
  function currentOrder(id, version) {
    const order = orderHead(id);
    if (order.version !== version) fail(409, 'L’ordine è cambiato. Aggiorna e riprova.');
    return order;
  }
  function newOrder(supplierId, actor) {
    const id = randomUUID();
    insertOrder.run(id, nextNumber.get().number, supplierId, new Date().toISOString(), actor);
    return id;
  }
  // Data di ricezione di una riga, con il movimento di giacenza quando richiesto o quando si annulla la ricezione.
  function receiveItem(item, receivedOn, toStock) {
    let stocked = item.stocked;
    if (receivedOn && toStock && !stocked) {
      addOnHand.run(item.quantity, item.supplyId);
      stocked = 1;
    } else if (!receivedOn && stocked) {
      addOnHand.run(-item.quantity, item.supplyId);
      stocked = 0;
    }
    updateItem.run(item.quantity, item.priceCents, receivedOn, Number(stocked), item.id);
  }
  function receiptDate(value, order) {
    const date = optionalDate(value);
    if (date && !order.placedOn) fail(409, 'Indica prima la data dell’ordine.');
    if (date && date < order.placedOn) fail(400, 'La data di ricezione precede quella dell’ordine.');
    if (date && date > clock.today()) fail(400, 'La data di ricezione non può essere futura.');
    return date;
  }
  const orders = {
    get: getOrder,
    head: orderHead,
    list({ supplierId = '', received = false } = {}) {
      const rows = orderRows.all({ supplier: text(supplierId, 'Fornitore', 60), received: Number(received) });
      return { orders: rows.slice(0, orderLimit).map(row => ({ ...row })), truncated: rows.length > orderLimit };
    },
    create(body, actor) {
      const { supplierId } = object(body);
      return write(() => {
        if (typeof supplierId !== 'string' || !supplierById.get(supplierId)) fail(400, 'Scegli il fornitore dell’ordine.');
        if (pendingOf.get(supplierId)) fail(409, 'C’è già un ordine in preparazione per questo fornitore: completa quello.');
        return getOrder(newOrder(supplierId, actor));
      });
    },
    // Un ordine per fornitore dagli articoli scelti, oppure da tutti quelli con una quantità da ordinare. Se c'è già un
    // ordine in preparazione le righe si aggiungono a quello. La quantità da ordinare torna a zero.
    fromSupplies(body, actor) {
      const { ids = null } = object(body);
      return write(() => {
        const rows = ids === null ? supplyRows.all({ hidden: 1 }).map(presentSupply).filter(row => row.orderQuantity > 0) : uuids(ids).map(getSupply);
        if (!rows.length) fail(400, 'Scrivi prima le quantità da ordinare.');
        const made = new Map();
        for (const supply of rows) {
          if (!made.has(supply.supplierId)) made.set(supply.supplierId, pendingOf.get(supply.supplierId)?.id ?? newOrder(supply.supplierId, actor));
          const orderId = made.get(supply.supplierId);
          const quantity = supply.orderQuantity || Math.min(maxQuantity, Math.max(1, Math.ceil(supply.stockLevel - supply.onHand - supply.onOrder)));
          const existing = itemOfSupply.get(orderId, supply.id);
          if (existing) growItem.run(quantity, maxQuantity, existing.id);
          else insertItem.run(randomUUID(), orderId, supply.id, quantity, supply.priceCents);
          if (supply.orderQuantity) setOrderQuantity.run(0, supply.id);
        }
        for (const id of made.values()) retotal.run({ id });
        return { orders: [...made.values()].map(orderHead) };
      });
    },
    update(id, body, actor) {
      object(body);
      return write(() => {
        const current = currentOrder(id, body.version);
        const value = key => Object.hasOwn(body, key) ? body[key] : current[key];
        const placedOn = optionalDate(value('placedOn'));
        if (placedOn && placedOn > clock.today()) fail(400, 'La data dell’ordine non può essere futura.');
        if (!placedOn && current.placedOn && pendingOf.get(current.supplierId)) fail(409, 'C’è già un ordine in preparazione per questo fornitore: completa quello.');
        const items = itemRows.all(id);
        if (!placedOn && (value('receivedOn') || items.some(item => item.receivedOn))) fail(409, 'L’ordine ha articoli ricevuti: annulla prima la ricezione.');
        if (placedOn && items.some(item => item.receivedOn && item.receivedOn < placedOn)) fail(400, 'La data di ricezione precede quella dell’ordine.');
        const receivedOn = receiptDate(value('receivedOn'), { placedOn });
        const receiveAll = flag(body.receiveItems ?? false);
        const toStock = flag(body.addToStock ?? false);
        if ((receiveAll || toStock) && !receivedOn) fail(400, 'Indica la data di ricezione.');
        const placedBy = placedOn ? text(body.placedBy ?? (current.placedBy || actor), 'Ordinato da', 120) : '';
        updateOrder.run(placedOn, placedBy, receivedOn, cents(value('totalCents'), 'Totale'), cents(value('shippingCents'), 'Spese di spedizione'), text(value('note'), 'Nota', 2000), id, body.version);
        if (receiveAll) for (const item of items) if (!item.receivedOn) receiveItem(item, receivedOn, toStock);
        return getOrder(id);
      });
    },
    // La merce già aggiunta alla giacenza resta: l'eliminazione toglie solo il documento.
    remove(id, version) {
      return write(() => {
        const current = currentOrder(id, version);
        deleteOrder.run(id, version);
        return current;
      });
    },
    // Aggiunge articoli del fornitore; quelli già presenti si saltano, come nel desktop.
    addItems(id, body) {
      const ids = uuids(object(body).ids);
      return write(() => {
        const order = currentOrder(id, body.version);
        for (const supplyId of ids) {
          const supply = getSupply(supplyId);
          if (supply.supplierId !== order.supplierId) fail(400, 'Un articolo scelto è di un altro fornitore.');
          if (!itemOfSupply.get(id, supplyId)) insertItem.run(randomUUID(), id, supplyId, 1, supply.priceCents);
        }
        retotal.run({ id });
        return getOrder(id);
      });
    },
    updateItem(id, itemId, body) {
      object(body);
      return write(() => {
        const order = currentOrder(id, body.version);
        const item = itemById.get(id, itemId) ?? fail(404, 'Riga dell’ordine non trovata.');
        const value = key => Object.hasOwn(body, key) ? body[key] : item[key];
        const next = { ...item, quantity: whole(value('quantity'), 'Quantità', maxQuantity), priceCents: cents(value('priceCents'), 'Prezzo') };
        const receivedOn = receiptDate(value('receivedOn'), order);
        // La giacenza riceve la nuova quantità al posto di quella già aggiunta.
        if (item.stocked && next.quantity !== item.quantity && receivedOn) addOnHand.run(next.quantity - item.quantity, item.supplyId);
        else if (item.stocked && next.quantity !== item.quantity) fail(409, 'Annulla la ricezione prima di cambiare la quantità.');
        receiveItem(next, receivedOn, flag(body.addToStock ?? false));
        if (next.quantity !== item.quantity || next.priceCents !== item.priceCents) retotal.run({ id });
        else touch.run(id);
        return getOrder(id);
      });
    },
    removeItem(id, itemId, version) {
      return write(() => {
        currentOrder(id, version);
        const item = itemById.get(id, itemId) ?? fail(404, 'Riga dell’ordine non trovata.');
        if (item.stocked) fail(409, 'L’articolo è già nella giacenza: annulla prima la sua ricezione.');
        deleteItem.run(itemId);
        retotal.run({ id });
        return getOrder(id);
      });
    },
  };

  // ---- Attrezzature -------------------------------------------------------------------------------------------------

  const equipmentColumns = `id, description, serial_number AS serialNumber, model_year AS modelYear, purchased_on AS purchasedOn, sold_on AS soldOn, cost_cents AS costCents,
    value_cents AS valueCents, location, status, entered_on AS enteredOn, version`;
  const equipmentRows = db.prepare(`SELECT ${equipmentColumns} FROM equipment WHERE
      ($mode <> 'sold' AND purchased_on BETWEEN $from AND $to OR $mode <> 'purchased' AND sold_on BETWEEN $from AND $to) ORDER BY purchased_on, rowid`);
  const equipmentById = db.prepare(`SELECT ${equipmentColumns} FROM equipment WHERE id = ?`);
  const serialUsed = db.prepare("SELECT id FROM equipment WHERE serial_number = ? COLLATE NOCASE AND serial_number <> ''");
  const insertEquipment = db.prepare(`INSERT INTO equipment (description, serial_number, model_year, purchased_on, sold_on, cost_cents, value_cents, location, status, id, entered_on)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const updateEquipment = db.prepare(`UPDATE equipment SET description = ?, serial_number = ?, model_year = ?, purchased_on = ?, sold_on = ?, cost_cents = ?, value_cents = ?,
    location = ?, status = ?, version = version + 1 WHERE id = ? AND version = ?`);
  const deleteEquipment = db.prepare('DELETE FROM equipment WHERE id = ? AND version = ?');
  const getEquipment = id => ({ ...equipmentById.get(id) ?? fail(404, 'Attrezzatura non trovata.') });
  function equipmentValues(body, id) {
    object(body);
    const serialNumber = text(body.serialNumber, 'Matricola', 60);
    const modelYear = text(body.modelYear, 'Anno del modello', 4);
    if (modelYear && !/^(?:\d\d|\d{4})$/.test(modelYear)) fail(400, 'Scrivi l’anno del modello con due o quattro cifre.');
    const purchasedOn = requireDate(body.purchasedOn);
    const soldOn = optionalDate(body.soldOn);
    if (soldOn && soldOn < purchasedOn) fail(400, 'La data di vendita precede quella di acquisto.');
    const used = serialUsed.get(serialNumber);
    if (used && used.id !== id) fail(409, 'Matricola già usata: inseriscine un’altra.');
    return [text(body.description, 'Descrizione', 250, true), serialNumber, modelYear, purchasedOn, soldOn, cents(body.costCents, 'Costo di acquisto'), cents(body.valueCents, 'Valore stimato'),
      text(body.location, 'Luogo', 120), text(body.status, 'Stato', 500)];
  }
  const equipment = {
    get: getEquipment,
    list({ mode = 'all', from = '', to = '', query = '' } = {}) {
      if (!['purchased', 'sold', 'all'].includes(mode)) fail(400, 'Filtri delle attrezzature non validi.');
      const range = { from: optionalDate(from) ?? '0000', to: optionalDate(to) ?? '9999' };
      if (range.to < range.from) fail(400, 'La data finale precede quella iniziale.');
      const words = text(query, 'Cerca', 120).toLocaleLowerCase('it');
      const rows = equipmentRows.all({ mode, ...range }).filter(row => !words || [row.serialNumber, row.description, row.location].some(value => contains(value, words)));
      return { equipment: rows.slice(0, listLimit).map(row => ({ ...row })), truncated: rows.length > listLimit, valueCents: rows.reduce((sum, row) => sum + row.valueCents, 0) };
    },
    serial() {
      for (let attempt = 0; attempt < 1000; attempt++) {
        const serial = Array.from({ length: 4 }, () => serialAlphabet[randomInt(serialAlphabet.length)]).join('');
        if (!serialUsed.get(serial)) return serial;
      }
      return fail(503, 'Nessuna matricola libera: scrivila a mano.');
    },
    create(body) {
      return write(() => {
        const id = randomUUID();
        insertEquipment.run(...equipmentValues(body, id), id, clock.today());
        return getEquipment(id);
      });
    },
    update(id, body) {
      return write(() => {
        getEquipment(id);
        changed(updateEquipment.run(...equipmentValues(body, id), id, body.version ?? 0), 'L’attrezzatura è cambiata. Aggiorna e riprova.');
        return getEquipment(id);
      });
    },
    remove(id, version) {
      return write(() => {
        const current = getEquipment(id);
        changed(deleteEquipment.run(id, version), 'L’attrezzatura è cambiata. Aggiorna e riprova.');
        return current;
      });
    },
  };

  return { suppliers, supplies, needs, orders, equipment };
}
