// Funzioni comuni degli elenchi dei Report (vedi lists.mjs).
// Colonne più usate.
export const column = (key, label, kind = 'text') => ({ key, label, kind });
/** Somma delle colonne indicate su tutte le righe. */
export const sumOf = (rows, ...keys) => Object.fromEntries(keys.map(key => [key, rows.reduce((sum, row) => sum + (row[key] ?? 0), 0)]));
/** Raggruppa le righe: `seed` crea il gruppo dalla prima riga, `add` vi somma ogni riga. */
export function groupRows(rows, keyOf, seed, add) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!groups.has(key)) groups.set(key, seed(row));
    add(groups.get(key), row);
  }
  return [...groups.values()];
}
/** Filtro degli operatori, con la voce «Senza operatore». Con ctx.providers il server lo toglie dalla pagina. */
export const providerFilter = ctx => ({ key: 'providers', label: 'Operatori (nessuna spunta: tutti)', kind: 'checks', scoped: true,
  options: [...[...ctx.names].map(([value, label]) => ({ value, label, literal: true })), { value: 'unassigned', label: 'Senza operatore' }] });
/** Vero se la riga dell'operatore va mostrata: proprio operatore o scelta della persona. */
export function keepsProvider(ctx, chosen = []) {
  if (ctx.providers) return id => ctx.providers.has(id ?? '');
  const wanted = new Set(chosen.map(id => id === 'unassigned' ? '' : id));
  return id => !wanted.size || wanted.has(id ?? '');
}
export const providerName = (ctx, id) => ctx.names.get(id) ?? 'Senza operatore';
/** Testo senza accenti e maiuscole, per i filtri «contiene». */
export const plainText = value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
