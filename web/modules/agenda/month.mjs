import { weekdayIndex } from '../studio/store.mjs';
import { addDays, dayRange, zonedMinute } from './public/studio-zone.mjs';

// Giorni del mese di una data AAAA-MM-GG, dal primo all'ultimo.
export function monthDates(date) {
  const month = date.slice(0, 7);
  const dates = [];
  for (let day = month + '-01'; day.startsWith(month); day = addDays(day, 1)) dates.push(day);
  return dates;
}

// Somma degli intervalli [inizio, fine) dopo averli uniti, ritagliati su [from, to).
function coveredMinutes(intervals, from, to) {
  const clipped = intervals.map(([start, end]) => [Math.max(start, from), Math.min(end, to)])
    .filter(([start, end]) => end > start).sort((left, right) => left[0] - right[0]);
  let total = 0;
  let current = null;
  for (const [start, end] of clipped) {
    if (current && start <= current[1]) current[1] = Math.max(current[1], end);
    else {
      if (current) total += current[1] - current[0];
      current = [start, end];
    }
  }
  return total + (current ? current[1] - current[0] : 0);
}

// Vista mensile (A03): per ogni giorno e poltrona, visite non annullate e minuti liberi nell'orario di apertura.
// Occupano la poltrona le visite e i blocchi non prenotabili della poltrona; i giorni senza apertura sono chiusi.
export function monthSummary({ date, appointments, windows, operatories, openingHours, timeZone }) {
  return monthDates(date).map(day => {
    const { start: dayStart, end: dayEnd } = dayRange(day, timeZone);
    const open = openingHours[weekdayIndex(day)];
    const openStart = open ? zonedMinute(day, open.start, timeZone) : 0;
    const openEnd = open ? (open.end === 1440 ? dayEnd : zonedMinute(day, open.end, timeZone)) : 0;
    const chairs = operatories.map(({ id }) => {
      const visits = appointments.filter(item => item.operatoryId === id && item.status !== 'broken'
        && item.startMinute < dayEnd && item.startMinute + item.pattern.length * 5 > dayStart);
      const busy = [
        ...visits.map(item => [item.startMinute, item.startMinute + item.pattern.length * 5]),
        ...windows.filter(window => window.kind === 'block' && window.operatoryId === id && Boolean(window.blocking))
          .map(window => [window.startMinute, window.endMinute]),
      ];
      return {
        operatoryId: id, appointments: visits.length,
        freeMinutes: open ? openEnd - openStart - coveredMinutes(busy, openStart, openEnd) : 0,
      };
    });
    return { date: day, closed: !open, chairs };
  });
}
