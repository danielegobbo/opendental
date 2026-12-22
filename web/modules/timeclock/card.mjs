import { addDays, localDate } from '../agenda/public/studio-zone.mjs';

// Cartellino calcolato: minuti per giorno, straordinari e totali. Nessun totale si salva, così una correzione vale subito.
export const weekStart = (date, first = 1) => addDays(date, -((new Date(date + 'T00:00:00Z').getUTCDay() - first + 7) % 7));

/**
 * `events` e `adjustments` partono dall'inizio della settimana di `from`, perché lo straordinario settimanale conta anche
 * i giorni prima del periodo. `rule`: { dailyMinutes, weeklyMinutes, exempt }; null significa senza limite.
 * Una timbratura che passa la mezzanotte appartiene al giorno in cui inizia; quelle ancora aperte non danno ore.
 */
export function buildCard({ events, adjustments, rule, from, to, timeZone, firstWeekday = 1, paidBreakMinutes = null }) {
  const first = weekStart(from, firstWeekday);
  const days = new Map();
  for (let date = first; date <= to; date = addDays(date, 1)) {
    days.set(date, { date, events: [], breaks: [], adjustments: [], worked: 0, breakMinutes: 0, deducted: 0, adjusted: 0, regular: 0, overtime: 0, leave: 0, open: false });
  }
  for (const event of events) {
    const day = days.get(localDate(event.startMinute, timeZone));
    if (!day) continue;
    const minutes = event.endMinute === null ? 0 : event.endMinute - event.startMinute;
    if (event.endMinute === null) day.open = true;
    day[event.kind === 'break' ? 'breaks' : 'events'].push({ ...event, minutes });
    day[event.kind === 'break' ? 'breakMinutes' : 'worked'] += minutes;
  }
  for (const item of adjustments) days.get(item.date)?.adjustments.push(item);

  const weeks = [];
  let week;
  for (const day of days.values()) {
    if (!week || day.date === weekStart(day.date, firstWeekday)) weeks.push(week = { start: day.date, regular: 0, overtime: 0, leave: 0 });
    const sum = kind => day.adjustments.filter(item => item.kind === kind).reduce((total, item) => total + item.minutes, 0);
    if (paidBreakMinutes !== null) day.deducted = Math.min(day.worked, Math.max(0, day.breakMinutes - paidBreakMinutes));
    day.adjusted = sum('regular');
    day.leave = sum('leave');
    // Le rettifiche di straordinario spostano ore ordinarie, non ne aggiungono.
    const base = day.worked - day.deducted + day.adjusted;
    let overtime = 0;
    if (!rule.exempt) {
      if (rule.dailyMinutes !== null) overtime = Math.max(0, base - rule.dailyMinutes);
      if (rule.weeklyMinutes !== null) overtime += Math.min(Math.max(0, base - overtime), Math.max(0, week.regular + base - overtime - rule.weeklyMinutes));
    }
    day.overtime = overtime + sum('overtime');
    day.regular = base - day.overtime;
    for (const key of ['regular', 'overtime', 'leave']) week[key] += day[key];
    day.weekRegular = week.regular;
    day.weekOvertime = week.overtime;
  }

  const shown = [...days.values()].filter(day => day.date >= from);
  const totals = { regular: 0, overtime: 0, leave: 0, breakMinutes: 0, open: 0, leaveTypes: {} };
  for (const day of shown) {
    for (const key of ['regular', 'overtime', 'leave', 'breakMinutes']) totals[key] += day[key];
    totals.open += Number(day.open);
    for (const item of day.adjustments) if (item.kind === 'leave') totals.leaveTypes[item.leaveType] = (totals.leaveTypes[item.leaveType] ?? 0) + item.minutes;
  }
  // Le settimane a cavallo del periodo restano intere: servono a capire lo straordinario del primo giorno.
  return { days: shown, weeks, totals };
}
