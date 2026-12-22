// Registro della Cartella: tipi di voce, impostazioni di una vista e filtro. Senza DOM: lo usano il browser e il server.
import { addDays } from './studio-zone.mjs';

export const logTypes = ['procedure', 'note', 'appointment', 'contact', 'message', 'task', 'laboratory', 'prescription', 'sheet'];
export const logStatuses = ['planned', 'done', 'existing', 'existing-other', 'referred', 'condition'];
export const logPeriods = ['all', 'today', 'yesterday', 'this-year', 'last-year'];
export const logFlags = ['procedureNotes', 'voided', 'selectedTeeth', 'automated', 'household'];
export const defaultLogSettings = () => ({ types: [...logTypes], statuses: [...logStatuses], period: 'all',
  procedureNotes: true, voided: false, selectedTeeth: false, automated: false, household: false });

/** Intervallo di date di un periodo, estremi inclusi; vuoto = nessun limite. */
export function periodRange(period, today) {
  const year = Number(today.slice(0, 4));
  if (period === 'today') return { from: today, to: today };
  if (period === 'yesterday') return { from: addDays(today, -1), to: addDays(today, -1) };
  if (period === 'this-year') return { from: `${year}-01-01`, to: `${year}-12-31` };
  if (period === 'last-year') return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` };
  return { from: '', to: '' };
}

const plain = value => value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * Filtri combinati. Stato e denti riguardano solo le prestazioni, come nel desktop; la ricerca vuole tutte le parole,
 * senza distinguere accenti e maiuscole. Dalla voce più recente; a parità di giorno prima quelle senza orario.
 */
export function filterLog(entries, settings, { from = '', to = '', teeth = new Set(), search = '' } = {}) {
  const types = new Set(settings.types);
  const statuses = new Set(settings.statuses);
  const words = plain(search).split(/\s+/).filter(Boolean);
  return entries.filter(entry => {
    if (!types.has(entry.type) || (entry.voided && !settings.voided) || (entry.automated && !settings.automated)) return false;
    if (entry.otherPatient && !settings.household) return false;
    if ((from && entry.date < from) || (to && entry.date > to)) return false;
    if (entry.type === 'procedure' && (!statuses.has(entry.status) || (settings.selectedTeeth && !teeth.has(entry.tooth)))) return false;
    if (!words.length) return true;
    const text = plain([entry.typeLabel, entry.tooth, entry.title, entry.statusLabel, entry.person, entry.note].filter(Boolean).join(' '));
    return words.every(word => text.includes(word));
  }).sort((a, b) => b.date.localeCompare(a.date) || Number(Boolean(a.at)) - Number(Boolean(b.at)) || (b.at ?? '').localeCompare(a.at ?? ''));
}
