import { addDays } from './public/studio-zone.mjs';
import { chairDaySummary, weekdayIndex } from './public/agenda-free.mjs';

// Giorni del mese di una data AAAA-MM-GG, dal primo all'ultimo.
export function monthDates(date) {
  const month = date.slice(0, 7);
  const dates = [];
  for (let day = month + '-01'; day.startsWith(month); day = addDays(day, 1)) dates.push(day);
  return dates;
}

// Vista mensile (A03): per ogni giorno e poltrona, visite non annullate e minuti liberi nell'orario di apertura.
// Occupano la poltrona le visite non annullate e i blocchi non prenotabili della poltrona; i giorni senza apertura sono chiusi.
export function monthSummary({ date, appointments, windows, operatories, openingHours, timeZone }) {
  return monthDates(date).map(day => {
    const open = openingHours[weekdayIndex(day)];
    const chairs = operatories.map(({ id }) => {
      const summary = chairDaySummary({ date: day, timeZone, operatoryId: id, appointments, windows, openingHours });
      return { operatoryId: id, appointments: summary.appointments, freeMinutes: summary.freeMinutes };
    });
    return { date: day, closed: !open, chairs };
  });
}
