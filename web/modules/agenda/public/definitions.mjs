import { t } from './i18n.mjs';

// Voci delle Definizioni e nomi dei listini condivisi dalle schermate: caricati all'avvio e dopo ogni modifica in Gestione.
let definitions = {};
let feeSchedules = [];
const listeners = new Set();

export async function loadDefinitions(request) {
  ({ definitions, feeSchedules } = await request('/api/definitions'));
  for (const listener of listeners) listener();
}

export function onDefinitions(listener) {
  listeners.add(listener);
}

export const definitionEntries = category => definitions[category] ?? [];
export const definitionColor = (category, id) => definitionEntries(category).find(entry => entry.id === id)?.color ?? '';
export const availableFeeSchedules = () => feeSchedules;

// Nome della voce; le voci predefinite sono tradotte, quelle dello studio restano come scritte.
export function definitionLabel(category, id, fallback = '') {
  const entry = definitionEntries(category).find(item => item.id === id);
  return entry ? t(entry.name) : fallback;
}

// Riempie le voci di un menu lasciando al loro posto quelle fisse. Le opzioni con data-definition sono i valori
// iniziali della pagina. Le voci disattivate compaiono solo nei filtri o se sono il valore corrente della scheda.
function fill(select, category, { includeInactive = false, byName = false } = {}, current = select.value) {
  const entries = definitionEntries(category);
  if (!entries.length) return;
  const initial = [...select.querySelectorAll('option[data-definition]')];
  const anchor = initial.at(-1)?.nextElementSibling ?? null;
  for (const option of initial) option.remove();
  for (const entry of entries) {
    const value = byName ? entry.name : entry.id;
    if (!entry.active && !includeInactive && value !== current) continue;
    const option = new Option(entry.active ? t(entry.name) : t('{0} (disattivata)', t(entry.name)), value);
    option.dataset.definition = '';
    select.insertBefore(option, anchor);
  }
  if ([...select.options].some(option => option.value === current)) select.value = current;
  else select.selectedIndex = 0;
}

export function bindDefinitions(select, category, options) {
  const refresh = () => fill(select, category, options);
  onDefinitions(refresh);
  refresh();
  return {
    // Imposta il valore di una scheda, anche se la voce è stata disattivata.
    set(value) { fill(select, category, options, value); },
  };
}

// Opzioni per i menu creati di volta in volta: voci attive più il valore corrente della scheda.
export function definitionOptions(category, current = '', { byName = false } = {}) {
  return definitionEntries(category).filter(entry => entry.active || (byName ? entry.name : entry.id) === current)
    .map(entry => new Option(entry.active ? t(entry.name) : t('{0} (disattivata)', t(entry.name)), byName ? entry.name : entry.id));
}

// Listini assegnabili a paziente e operatore: il listino dello studio vale quando non c'è assegnazione.
export function fillFeeSchedules(select, current = '') {
  select.replaceChildren(new Option(t('Listino dello studio'), ''), ...feeSchedules
    .filter(schedule => !schedule.isDefault && (schedule.active || schedule.id === current))
    .map(schedule => new Option(schedule.active ? schedule.name : t('{0} (disattivato)', schedule.name), schedule.id)));
  select.value = current;
}

export const feeScheduleName = id => feeSchedules.find(schedule => schedule.id === id)?.name ?? '';
