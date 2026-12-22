import { addDays } from '../agenda/public/studio-zone.mjs';
import { TaskError } from './error.mjs';

// Promemoria ricorrenti: ogni N giorni, settimane (con i giorni scelti, 1 = lunedì), mesi o anni a partire dalla scadenza.
const limits = { day: 365, week: 52, month: 60, year: 10 };
const weekday = date => (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7 + 1;

export function readRepeat(value, dueDate) {
  if (value === undefined || value === null || value === '') return null;
  const { every, interval = 1, days } = value;
  if (typeof value !== 'object' || !Object.hasOwn(limits, every)) throw new TaskError(400, 'Scegli come ripetere il promemoria.');
  if (!Number.isInteger(interval) || interval < 1 || interval > limits[every]) {
    throw new TaskError(400, `Ripetizione: indica un intervallo da 1 a ${limits[every]}.`);
  }
  if (!dueDate) throw new TaskError(400, 'Un promemoria ricorrente ha bisogno di una scadenza.');
  if (every === 'week') {
    const chosen = days ?? [weekday(dueDate)];
    if (!Array.isArray(chosen) || !chosen.length || new Set(chosen).size !== chosen.length || chosen.some(day => !Number.isInteger(day) || day < 1 || day > 7)) {
      throw new TaskError(400, 'Scegli almeno un giorno della settimana.');
    }
    return { every, interval, days: [...chosen].sort() };
  }
  // Il giorno di partenza resta fisso: un promemoria del 31 torna al 31 dopo i mesi più corti. Una scadenza accorciata
  // alla fine del mese non lo cambia.
  if (every === 'day') return { every, interval };
  const current = Number(dueDate.slice(8));
  const kept = Number.isInteger(value.day) && value.day > current && value.day <= 31 && addDays(dueDate, 1).endsWith('-01') ? value.day : current;
  return { every, interval, day: kept };
}

// Prima data della serie dopo la scadenza e dopo oggi; null oltre il 2099.
export function nextDate(dueDate, { every, interval, days, day }, today) {
  const after = today > dueDate ? today : dueDate;
  let next = dueDate;
  if (every === 'day' || every === 'week') {
    const monday = addDays(dueDate, 1 - weekday(dueDate));
    for (let step = 1; next <= after; step += 1) {
      const candidate = addDays(dueDate, step * (every === 'day' ? interval : 1));
      const weeks = Math.floor((Date.parse(candidate) - Date.parse(monday)) / (7 * 86_400_000));
      if (every === 'day' || (weeks % interval === 0 && days.includes(weekday(candidate)))) next = candidate;
    }
  } else {
    const [year, month] = dueDate.split('-').map(Number);
    for (let step = 1; next <= after; step += 1) {
      const months = month - 1 + step * interval * (every === 'year' ? 12 : 1);
      const last = new Date(Date.UTC(year, months + 1, 0));
      next = last.toISOString().slice(0, 8) + String(Math.min(day, last.getUTCDate())).padStart(2, '0');
    }
  }
  return next > '2099-12-31' ? null : next;
}
