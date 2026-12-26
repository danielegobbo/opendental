import { currencySymbol, defaultCurrency } from '../agenda/public/currency.mjs';

const maxBytes = 48_000;
const maxRows = 250;

const csvMessages = {
  size: 'Carica un CSV UTF-8 di massimo 48 kB.',
  structure: 'Il CSV deve usare il punto e virgola come separatore e virgolette valide.',
  header: 'Il CSV deve contenere le colonne Codice, Descrizione e Prezzo (EUR).',
  rows: 'Il CSV deve contenere da 1 a 250 righe di prestazioni.',
  fields: 'Numero di colonne diverso dall’intestazione.',
  code: 'Codice della prestazione non valido.',
  duplicate: 'Codice duplicato nel CSV.',
  label: 'Descrizione della prestazione non valida.',
  price: 'Prezzo non valido. Usa un importo positivo con al massimo due decimali.',
  active: 'Valore della colonna Attiva non valido.',
};

export function readRows(csv, { limit = maxRows, rowsMessage = csvMessages.rows } = {}) {
  const rows = [];
  let fields = [];
  let cell = '';
  let state = 'start';
  let line = 1;
  let rowLine = 1;
  const endCell = () => {
    fields.push(cell);
    cell = '';
    state = 'start';
  };
  const endRow = () => {
    endCell();
    if (fields.length !== 1 || fields[0].trim()) rows.push({ row: rowLine, fields });
    if (rows.length > limit + 1) throw new TypeError(rowsMessage);
    fields = [];
  };
  for (let i = 0; i < csv.length; i++) {
    const char = csv[i];
    if (state === 'quoted') {
      if (char === '"' && csv[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        state = 'closed';
      } else {
        cell += char;
        if (char === '\n' || (char === '\r' && csv[i + 1] !== '\n')) line++;
      }
    } else if (char === ';') {
      endCell();
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && csv[i + 1] === '\n') i++;
      endRow();
      rowLine = ++line;
    } else if (char === '"' && state === 'start') {
      state = 'quoted';
    } else if (state === 'closed' || char === '"') {
      throw new TypeError(csvMessages.structure);
    } else {
      cell += char;
      state = 'plain';
    }
  }
  if (state === 'quoted') throw new TypeError(csvMessages.structure);
  endRow();
  return rows;
}

const normalized = text => text.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
const headerFields = new Map([
  ['codice', 'code'], ['codigo', 'code'],
  ['descrizione', 'label'], ['descricao', 'label'],
  ['attiva', 'active'], ['ativa', 'active'], ['activa', 'active'],
]);

// Il prezzo indica la valuta: un listino esportato in un'altra valuta non viene importato come se fosse in quella dello studio.
export const priceHeaders = currency => [currency, currencySymbol(currency)].flatMap(unit =>
  ['prezzo', 'preco'].map(name => [`${name} (${unit.toLowerCase()})`, 'price']));

export function readProcedureCsv(csv, { requireProcedureCode, procedureValues, currency = defaultCurrency }) {
  if (typeof csv !== 'string' || Buffer.byteLength(csv) > maxBytes || csv.includes('\uFFFD')) {
    throw new TypeError(csvMessages.size);
  }
  const [header, ...rows] = readRows(csv.replace(/^\uFEFF/, ''));
  const names = new Map([...headerFields, ...priceHeaders(currency)]);
  const columns = header?.fields.map(text => names.get(normalized(text))) ?? [];
  if (columns.some(column => !column) || new Set(columns).size !== columns.length
    || !['code', 'label', 'price'].every(column => columns.includes(column))) {
    throw new TypeError(csvMessages.header);
  }
  if (!rows.length) throw new TypeError(csvMessages.rows);

  const codes = new Set();
  return rows.map(({ row, fields }) => {
    if (fields.length !== columns.length) return { row, error: csvMessages.fields };
    const values = Object.fromEntries(columns.map((column, i) => [column, fields[i]]));
    let code;
    try { code = requireProcedureCode(values.code); } catch { return { row, error: csvMessages.code }; }
    if (codes.has(code)) return { row, code, error: csvMessages.duplicate };
    codes.add(code);
    const amount = /^(\d+)(?:[,.](\d{1,2}))?$/.exec(values.price.trim());
    const priceCents = amount ? Number(amount[1] + (amount[2] ?? '').padEnd(2, '0')) : 0;
    if (!Number.isSafeInteger(priceCents) || priceCents <= 0) return { row, code, error: csvMessages.price };
    let valuesForProcedure;
    try { valuesForProcedure = procedureValues({ label: values.label, priceCents }); }
    catch { return { row, code, error: csvMessages.label }; }
    const active = normalized(values.active ?? 'si');
    if (!['si', 'sim', 'no', 'nao'].includes(active)) return { row, code, error: csvMessages.active };
    return { row, code, ...valuesForProcedure, skip: active === 'no' || active === 'nao' };
  });
}
