// Regole condivise di occupazione di una poltrona: le usano la vista Mese sul server e la griglia del giorno nel browser.
// Modulo senza DOM, importabile sia dal server sia dalla pagina. Gli orari restano minuti UTC; giorni e apertura
// seguono il fuso dello studio.
import { dayRange, studioTimeZone, zonedMinute } from './studio-zone.mjs';

const slotMinutes = 5;

// Giorno della settimana di una data AAAA-MM-GG: 0 = lunedì, 6 = domenica.
export function weekdayIndex(date) {
  return (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7;
}

// Una visita aperta occupa la poltrona: sono escluse quelle annullate e quelle completate.
export function isOpenVisit(appointment) {
  return appointment.status !== 'broken' && appointment.status !== 'completed';
}

export function appointmentRange(appointment) {
  return [appointment.startMinute, appointment.startMinute + appointment.pattern.length * slotMinutes];
}

// Unisce gli intervalli [inizio, fine) ritagliandoli su [from, to). Gli intervalli adiacenti diventano uno solo.
function mergeIntervals(intervals, from, to) {
  const clipped = intervals.map(([start, end]) => [Math.max(start, from), Math.min(end, to)])
    .filter(([start, end]) => end > start).sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  const merged = [];
  for (const [start, end] of clipped) {
    const last = merged.at(-1);
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

// Minuti coperti dagli intervalli [inizio, fine) ritagliati su [from, to).
export function coveredMinutes(intervals, from, to) {
  return mergeIntervals(intervals, from, to).reduce((total, [start, end]) => total + end - start, 0);
}

// Fasce libere [inizio, fine) dentro [from, to) di almeno minimumMinutes; esclude visite aperte e blocchi non prenotabili.
export function freeIntervals(intervals, from, to, minimumMinutes = 0) {
  if (!(to > from)) return [];
  const free = [];
  let cursor = from;
  for (const [start, end] of mergeIntervals(intervals, from, to)) {
    if (start > cursor && start - cursor >= minimumMinutes) free.push([cursor, start]);
    cursor = Math.max(cursor, end);
  }
  if (to > cursor && to - cursor >= minimumMinutes) free.push([cursor, to]);
  return free;
}

// Riepilogo di una poltrona in un giorno: visite aperte, minuti liberi nell'orario di apertura e fasce libere.
// Occupano la poltrona le visite aperte (non annullate, non completate) e i blocchi non prenotabili della poltrona.
// Chi vuole solo le fasce di almeno 30 minuti passa minimumFreeMinutes: 30; freeMinutes resta il totale libero.
export function chairDaySummary({
  date, timeZone = studioTimeZone(), operatoryId, appointments = [], windows = [], openingHours, minimumFreeMinutes = 0,
}) {
  const { start: dayStart, end: dayEnd } = dayRange(date, timeZone);
  const visits = appointments.filter(item => item.operatoryId === operatoryId && isOpenVisit(item)
    && item.startMinute < dayEnd && item.startMinute + item.pattern.length * slotMinutes > dayStart);
  const open = Array.isArray(openingHours) ? openingHours[weekdayIndex(date)] : null;
  if (!open) return { open: false, appointments: visits.length, freeMinutes: 0, freeRanges: [] };
  const openStart = zonedMinute(date, open.start, timeZone);
  const openEnd = open.end === 1440 ? dayEnd : zonedMinute(date, open.end, timeZone);
  const busy = [
    ...visits.map(item => appointmentRange(item)),
    ...windows.filter(window => window.kind === 'block' && window.operatoryId === operatoryId && Boolean(window.blocking))
      .map(window => [window.startMinute, window.endMinute]),
  ];
  const allFree = freeIntervals(busy, openStart, openEnd);
  const freeRanges = minimumFreeMinutes > 0
    ? allFree.filter(([start, end]) => end - start >= minimumFreeMinutes) : allFree;
  return {
    open: true, openStart, openEnd, appointments: visits.length,
    freeMinutes: allFree.reduce((total, [start, end]) => total + end - start, 0), freeRanges,
  };
}
