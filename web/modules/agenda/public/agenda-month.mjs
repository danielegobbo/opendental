import { locale, t } from './i18n.mjs';

const calendar = options => new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' });
const at = date => Date.parse(date + 'T00:00:00Z');

// Durata leggibile dei minuti liberi: «45 min», «2 h», «3 h 30 min».
export function freeLabel(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return t('{0} min', rest);
  return rest ? t('{0} h {1} min', hours, rest) : t('{0} h', hours);
}

// Settimane del mese da lunedì a domenica: le caselle fuori dal mese restano vuote (null).
export function monthWeeks(days) {
  const lead = (new Date(at(days[0].date)).getUTCDay() + 6) % 7;
  const cells = [...Array(lead).fill(null), ...days];
  while (cells.length % 7) cells.push(null);
  const weeks = [];
  for (let index = 0; index < cells.length; index += 7) weeks.push(cells.slice(index, index + 7));
  return weeks;
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

// Vista mensile in sola lettura: una casella per giorno con visite e minuti liberi per poltrona; il clic apre il giorno.
export function renderMonth(container, { days, operatories, today, onDay }) {
  const shown = new Set(operatories.map(chair => chair.id));
  const names = new Map(operatories.map(chair => [chair.id, chair.name]));
  const table = node('table', 'agenda-month');
  table.setAttribute('aria-label', calendar({ month: 'long', year: 'numeric' }).format(at(days[0].date)));
  const head = table.createTHead().insertRow();
  const weekday = calendar({ weekday: 'short' });
  for (let index = 0; index < 7; index++) {
    const cell = node('th', '', weekday.format(at('2024-01-0' + (index + 1))));
    cell.scope = 'col';
    head.append(cell);
  }
  const body = table.createTBody();
  const full = calendar({ dateStyle: 'full' });
  for (const week of monthWeeks(days)) {
    const row = body.insertRow();
    for (const day of week) {
      const cell = node('td', 'agenda-month__day');
      row.append(cell);
      if (!day) {
        cell.classList.add('agenda-month__day--outside');
        continue;
      }
      cell.dataset.date = day.date;
      if (day.closed) cell.classList.add('agenda-month__day--closed');
      if (day.date === today) cell.classList.add('agenda-month__day--today');
      const open = node('button', 'agenda-month__open', String(Number(day.date.slice(8))));
      open.type = 'button';
      open.setAttribute('aria-label', t('Apri {0}', full.format(at(day.date))));
      open.addEventListener('click', () => onDay(day.date));
      cell.append(open);
      if (day.closed) cell.append(node('span', 'agenda-month__closed', t('Chiuso')));
      const list = node('ul', 'agenda-month__chairs');
      for (const chair of day.chairs) {
        if (!shown.has(chair.operatoryId) || (day.closed && !chair.appointments)) continue;
        const visits = chair.appointments === 1 ? t('1 visita') : t('{0} visite', chair.appointments);
        const free = t('{0} liberi', freeLabel(chair.freeMinutes));
        const text = day.closed ? visits : chair.appointments ? visits + ' · ' + free : free;
        const item = node('li', chair.freeMinutes === 0 && !day.closed ? 'agenda-month__full' : '');
        item.append(node('strong', '', names.get(chair.operatoryId) + ': '), text);
        list.append(item);
      }
      if (list.childElementCount) cell.append(list);
    }
  }
  container.replaceChildren(table);
}
