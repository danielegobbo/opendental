// Fuso orario dello studio: le prenotazioni restano minuti UTC, giorni e orari si leggono e si inseriscono nel fuso dello studio.
// Modulo senza DOM, usato sia dal browser sia dal server.
const minuteMs = 60_000;
const partsCache = new Map();
let current = 'UTC';

export function isTimeZone(value) {
  if (typeof value !== 'string' || !value || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function setStudioTimeZone(value) {
  if (!isTimeZone(value)) throw new TypeError('Indica un fuso orario IANA valido, per esempio Europe/Rome.');
  current = value;
}

export const studioTimeZone = () => current;

function parts(timeZone) {
  let format = partsCache.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    });
    partsCache.set(timeZone, format);
  }
  return format;
}

// Differenza in minuti tra l'ora locale del fuso e l'UTC in un istante (positiva a est di Greenwich).
export function offsetMinutes(minute, timeZone = current) {
  const values = Object.fromEntries(parts(timeZone).formatToParts(minute * minuteMs).map(part => [part.type, part.value]));
  const local = Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day), Number(values.hour), Number(values.minute)) / minuteMs;
  return local - Math.floor(minute);
}

// Minuto UTC che corrisponde a una data e a un minuto del giorno locali; nel passaggio all'ora legale l'ora mancante avanza.
export function zonedMinute(date, minuteOfDay, timeZone = current) {
  const wall = Date.parse(date + 'T00:00:00Z') / minuteMs + minuteOfDay;
  if (!Number.isFinite(wall)) return NaN;
  let guess = wall - offsetMinutes(wall, timeZone);
  const second = wall - offsetMinutes(guess, timeZone);
  if (second !== guess) guess = Math.max(second, guess);
  return guess;
}

export function localDate(minute, timeZone = current) {
  return new Date((minute + offsetMinutes(minute, timeZone)) * minuteMs).toISOString().slice(0, 10);
}

export function localMinuteOfDay(minute, timeZone = current) {
  const local = minute + offsetMinutes(minute, timeZone);
  return ((local % 1440) + 1440) % 1440;
}

export function addDays(date, days) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
}

// Inizio e fine del giorno locale in minuti UTC: 1.380 o 1.500 minuti nei giorni del cambio d'ora.
export function dayRange(date, timeZone = current) {
  return { start: zonedMinute(date, 0, timeZone), end: zonedMinute(addDays(date, 1), 0, timeZone) };
}

export function today(timeZone = current, now = Date.now()) {
  return localDate(Math.floor(now / minuteMs), timeZone);
}

export const timeOfDay = minute => String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0');

export function clockMinute(value) {
  const [hours, minutes] = String(value).split(':').map(Number);
  return hours * 60 + minutes;
}

// Formattatore nel fuso corrente, ricreato quando lo studio cambia fuso.
const formatters = new Map();
export function zonedFormat(locale, options) {
  const key = current + '|' + locale + '|' + JSON.stringify(options);
  let format = formatters.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, { ...options, timeZone: current });
    formatters.set(key, format);
  }
  return format;
}
