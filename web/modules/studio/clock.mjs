import { addDays, dayRange, localDate, today } from '../agenda/public/studio-zone.mjs';

// Orologio dello studio per database: date di oggi, giorni e limiti dei giorni nel fuso di studio_settings.
// Senza le impostazioni dello studio (moduli usati da soli) vale l'UTC.
const clocks = new WeakMap();

export function studioClock(db) {
  let clock = clocks.get(db);
  if (clock) return clock;
  let query;
  let lockQuery;
  let currencyQuery;
  const timeZone = () => {
    query ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_settings'").get()
      ? db.prepare('SELECT time_zone AS timeZone FROM studio_settings WHERE id = 1')
      : undefined;
    return query?.get()?.timeZone ?? 'UTC';
  };
  clock = {
    timeZone,
    // Data di oggi nello studio (AAAA-MM-GG).
    today: (now = Date.now()) => today(timeZone(), now),
    // Giorno locale di un minuto UTC o di un istante in millisecondi.
    dateOfMinute: minute => localDate(minute, timeZone()),
    dateOfTime: time => localDate(Math.floor(time / 60_000), timeZone()),
    // Limiti del giorno locale in minuti UTC.
    dayRange: date => dayRange(date, timeZone()),
    addDays,
    // Valuta di Gestione › Impostazioni dello studio.
    currency() {
      currencyQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_settings'").get()
        ? db.prepare('SELECT currency FROM studio_settings WHERE id = 1') : undefined;
      return currencyQuery?.get()?.currency ?? 'EUR';
    },
    // Data di blocco contabile di Gestione › Impostazioni dello studio, oppure null.
    lockDate() {
      lockQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_settings'").get()
        ? db.prepare('SELECT lock_date AS lockDate FROM studio_settings WHERE id = 1') : undefined;
      return lockQuery?.get()?.lockDate ?? null;
    },
  };
  clocks.set(db, clock);
  return clock;
}
