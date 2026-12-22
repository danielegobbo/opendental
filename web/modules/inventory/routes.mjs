import { InventoryError } from './store.mjs';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const pattern = new RegExp(`^/api/inventory/(suppliers|supplies|needs|orders|equipment)(?:/(move|suggest|from-supplies|serial)|/(${uuid})(?:/(items)(?:/(${uuid}))?)?)?$`);
const names = { suppliers: 'supplier', supplies: 'supply', needs: 'need', orders: 'order', equipment: 'item' };
const commands = { supplies: ['move', 'suggest'], orders: ['from-supplies'], equipment: ['serial'] };

/** Magazzino: articoli, fornitori, segnalazioni, ordini e attrezzature. I permessi per funzione sono in auth/permissions.mjs. */
export function createInventoryRoutes({ store, json, parseBody, changesOf }) {
  const { inventory } = store;
  const fail = (status, message) => { throw new InventoryError(status, message); };

  return async function handle({ request, response, url, user }) {
    const match = pattern.exec(url.pathname);
    if (!match) return false;
    const [, resource, command, id, items, itemId] = match;
    const { method } = request;
    const actor = user?.name ?? 'Demo locale';
    const only = (...methods) => { if (!methods.includes(method)) fail(405, 'Metodo non supportato.'); };
    const param = name => url.searchParams.get(name) ?? '';
    const version = () => Number(param('version'));
    const body = () => parseBody(request, 131_072);
    const part = inventory[resource];
    const send = (status, value) => json(response, status, { [names[resource]]: value });
    const read = resource === 'orders' ? inventory.orders.head : part.get;

    if (command) {
      if (!commands[resource]?.includes(command)) return false;
      if (command === 'serial') {
        only('GET');
        json(response, 200, { serialNumber: part.serial() });
        return true;
      }
      only('POST');
      const result = command === 'from-supplies' ? part.fromSupplies(await body(), actor) : part[command](await body());
      response.auditChanges = command === 'from-supplies' ? { ordini: [null, result.orders.map(order => order.number).join(', ')] } : { [command]: [null, result.moved ?? result.suggested] };
      json(response, 200, result);
      return true;
    }
    if (items) {
      if (resource !== 'orders') return false;
      response.auditTarget = id;
      if (!itemId) {
        only('POST');
        const before = part.head(id);
        const order = part.addItems(id, await body());
        response.auditChanges = changesOf(before, part.head(id));
        send(200, order);
        return true;
      }
      only('PATCH', 'DELETE');
      const line = order => order.items.find(item => item.id === itemId);
      const input = method === 'PATCH' ? await body() : null;
      const before = line(part.get(id));
      const order = input ? part.updateItem(id, itemId, input) : part.removeItem(id, itemId, version());
      response.auditChanges = changesOf(before, line(order) ?? {});
      send(200, order);
      return true;
    }
    if (!id) {
      only('GET', 'POST');
      if (method === 'POST') {
        const created = part.create(await body(), actor);
        response.auditTarget = created.id;
        response.auditChanges = changesOf({}, read(created.id));
        send(201, created);
      } else {
        const lists = {
          suppliers: () => ({ suppliers: part.list() }),
          supplies: () => part.list({ supplierIds: url.searchParams.getAll('supplier'), categoryIds: url.searchParams.getAll('category'), query: param('query'), hidden: param('hidden') === '1', low: param('low') === '1' }),
          needs: () => ({ needs: part.list() }),
          orders: () => part.list({ supplierId: param('supplier'), received: param('received') === '1' }),
          equipment: () => part.list({ mode: param('mode') || 'all', from: param('from'), to: param('to'), query: param('query') }),
        };
        json(response, 200, lists[resource]());
      }
      return true;
    }
    only('GET', 'PATCH', 'DELETE');
    response.auditTarget = id;
    if (method === 'GET') send(200, part.get(id));
    else if (method === 'PATCH') {
      const input = await body();
      const before = read(id);
      const saved = part.update(id, input, actor);
      response.auditChanges = changesOf(before, read(id));
      send(200, saved);
    } else {
      response.auditChanges = changesOf(part.remove(id, version()), {});
      json(response, 200, { removed: true });
    }
    return true;
  };
}
