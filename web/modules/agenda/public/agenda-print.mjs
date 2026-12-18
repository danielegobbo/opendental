import { degreeName } from './patient-relationships.mjs';
import { fieldText } from './patient-fields.mjs';
import { locale, t } from './i18n.mjs';
import { appointmentStatusLabel, cardBadges, trackAppointments, wallPosition } from './agenda-grid.mjs';
import { labBadgeText, labIsLate } from './agenda-lab.mjs';
import { customFieldEntries } from './agenda-custom-fields.mjs';
import { dayRange, timeOfDay, zonedFormat, zonedMinute } from './studio-zone.mjs';

const minutesPerDay = 24 * 60;
const pixelsPerMinute = 1.2;

// Modello della stampa dell'agenda: stesse corsie della griglia, ritagliate sulla fascia oraria scelta.
// `from` e `to` sono minuti dell'orologio locale (0–1440). Le visite annullate non occupano la poltrona e non si stampano.
export function agendaPrintModel({
  appointments, operatories, providers = [], windows = [], appointmentTypes = [], appointmentFields = [], date, operatoryIds, from, to, note = false, phone = false,
  cardFields, completedColor,
}) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > minutesPerDay || to <= from) {
    throw new Error(t('Scegli una fascia oraria valida.'));
  }
  const chosen = new Set(operatoryIds);
  const chairs = operatories.filter(chair => chosen.has(chair.id));
  if (!chairs.length) throw new Error(t('Scegli almeno una poltrona.'));
  const day = dayRange(date);
  const types = new Map(appointmentTypes.map(type => [type.id, type]));
  const people = new Map(providers.map(person => [person.id, person.name]));
  const colors = new Map(providers.map(person => [person.id, person.color]));
  const span = to - from;
  const has = field => !cardFields || cardFields.includes(field);
  // Posizione in minuti dall'inizio della fascia, limitata alla fascia.
  const clip = minute => Math.min(Math.max(wallPosition(minute, day), from), to) - from;
  const rangeStart = zonedMinute(date, from);
  const rangeEnd = to === minutesPerDay ? day.end : zonedMinute(date, to);
  const columns = chairs.map(chair => {
    const visits = appointments.filter(item => item.operatoryId === chair.id && item.status !== 'broken'
      && item.startMinute < rangeEnd && item.startMinute + item.pattern.length * 5 > rangeStart);
    const { items, width } = trackAppointments(visits, day);
    return {
      id: chair.id, name: chair.name, lanes: width,
      items: items.map(({ appointment, start, end, lane, lanes }) => {
        const type = types.get(appointment.typeId);
        const customFields = customFieldEntries(appointment, appointmentFields).map(entry => ({ name: entry.name, value: entry.text }));
        return {
          id: appointment.id, top: clip(start), height: Math.max(clip(end) - clip(start), 5), lane, lanes,
          time: timeOfDay(wallPosition(start, day)) + '–' + timeOfDay(wallPosition(end, day)),
          patient: has('patient') ? appointment.patientName ?? '' : '', type: has('type') ? type?.name ?? '' : '',
          color: (appointment.status === 'completed' ? completedColor : null) ?? appointment.color ?? type?.color ?? colors.get(appointment.providerId) ?? '',
          provider: has('provider') ? people.get(appointment.providerId) ?? '' : '',
          status: appointment.status === 'scheduled' ? '' : appointmentStatusLabel(appointment.status, appointment.brokenKind),
          ...(has('badges') && appointment.lab && { labBadge: labBadgeText(appointment.lab, appointment), labLate: labIsLate(appointment.lab, appointment) }),
          ...(cardFields?.includes('badges') && { badges: cardBadges(appointment) }),
          ...(cardFields?.includes('duration') && { duration: appointment.pattern.length * 5 }),
          ...(customFields.length && { customFields }),
          ...(note && has('note') && appointment.note && { note: appointment.note }),
          ...(phone && has('phone') && appointment.patientPhone && { phone: appointment.patientPhone }),
        };
      }),
      blocks: windows.filter(window => window.kind === 'block' && window.operatoryId === chair.id
        && window.startMinute < rangeEnd && window.endMinute > rangeStart)
        .map(window => ({ top: clip(window.startMinute), height: clip(window.endMinute) - clip(window.startMinute),
          label: window.reason || t(window.blocking === 0 ? 'Fascia informativa' : 'Blocco') })),
    };
  });
  const hours = [];
  for (let minute = Math.ceil(from / 60) * 60; minute < to; minute += 60) hours.push({ top: minute - from, label: timeOfDay(minute) });
  return { date, from, to, span, columns, hours };
}

function node(tag, className, text, parent) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  parent?.append(element);
  return element;
}

const share = (value, span) => (value / span * 100).toFixed(3) + '%';

// Foglio di stampa nella pagina stessa: `@media print` mostra solo questo contenitore.
export function printSheet(kind, build) {
  document.querySelector('#print-root')?.remove();
  const root = node('div', 'print-root');
  root.id = 'print-root';
  root.dataset.kind = kind;
  build(root);
  document.body.append(root);
  window.addEventListener('afterprint', () => root.remove(), { once: true });
  window.print();
}

export function renderAgendaPrint(root, model, { title, subtitle }) {
  node('h1', 'print-title', title, root);
  node('p', 'print-subtitle', subtitle, root);
  const grid = node('div', 'agenda-print', undefined, root);
  const ruler = node('div', 'agenda-print__ruler', undefined, grid);
  node('div', 'agenda-print__heading', '', ruler);
  const scale = node('div', 'agenda-print__track', undefined, ruler);
  for (const hour of model.hours) node('span', 'agenda-print__hour', hour.label, scale).style.top = share(hour.top, model.span);
  for (const column of model.columns) {
    const section = node('section', 'agenda-print__column', undefined, grid);
    section.dataset.operatoryId = column.id;
    node('h2', 'agenda-print__heading', column.name, section);
    const track = node('div', 'agenda-print__track', undefined, section);
    for (const hour of model.hours) node('span', 'agenda-print__line', undefined, track).style.top = share(hour.top, model.span);
    for (const block of column.blocks) {
      const element = node('div', 'agenda-print__block', block.label, track);
      element.style.top = share(block.top, model.span);
      element.style.height = share(block.height, model.span);
    }
    for (const item of column.items) {
      const card = node('div', 'agenda-print__event', undefined, track);
      card.dataset.appointmentId = item.id;
      card.style.top = share(item.top, model.span);
      card.style.height = share(item.height, model.span);
      card.style.left = share(item.lane, item.lanes);
      card.style.width = share(1, item.lanes);
      if (item.color) card.style.setProperty('--print-color', item.color);
      node('strong', '', item.time + ' ' + item.patient, card);
      if (item.labBadge) node('span', 'agenda-print__lab' + (item.labLate ? ' agenda-print__lab--late' : ''), item.labBadge, card);
      const details = [item.status, item.type, item.provider, item.badges, item.duration && t('{0} min', item.duration),
        item.phone && t('Tel. {0}', item.phone)].filter(Boolean).join(' · ');
      if (details) node('span', '', details, card);
      for (const field of item.customFields ?? []) node('span', 'agenda-print__custom', t('{0}: {1}', field.name, field.value), card);
      if (item.note) node('em', '', item.note, card);
    }
  }
  if (model.columns.every(column => !column.items.length)) node('p', 'print-subtitle', t('Nessun appuntamento nella fascia scelta.'), root);
}

// Foglio di percorso: ogni sezione compare se il server l'ha inviata, cioè se l'utente ha il permesso del modulo.
export function renderRouteSheet(root, sheet) {
  const { appointment, patient } = sheet;
  const dayLabel = zonedFormat(locale, { dateStyle: 'full' }).format(appointment.startMinute * 60_000);
  const clock = zonedFormat(locale, { timeStyle: 'short' });
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
  const calendar = value => dates.format(new Date(value + 'T00:00:00Z'));
  node('h1', 'print-title', t('Foglio di percorso'), root);
  const name = patient ? patient.firstName + ' ' + patient.lastName : appointment.patientName;
  node('p', 'print-subtitle', name + ' · ' + dayLabel + ' · ' + clock.format(appointment.startMinute * 60_000) + '–'
    + clock.format(appointment.endMinute * 60_000), root);
  const facts = node('dl', 'route-sheet__facts', undefined, root);
  const fact = (label, value) => {
    if (!value) return;
    node('dt', '', label, facts);
    node('dd', '', value, facts);
  };
  fact(t('Poltrona'), appointment.operatory);
  fact(t('Tipo'), appointment.type);
  fact(t('Operatore'), appointment.provider);
  fact(t('Igienista'), appointment.hygienist);
  fact(t('Assistente'), appointment.assistant);
  if (patient) {
    fact(t('Data di nascita'), patient.birthDate && calendar(patient.birthDate));
    fact(t('Telefono'), patient.phone);
  }
  if (sheet.guardians?.length) {
    fact(t('Tutori'), sheet.guardians.map(item => item.name + (item.degree ? ' (' + degreeName(item.degree) + ')' : '')).join(', '));
  }
  for (const field of sheet.fields ?? []) fact(field.name, fieldText(field));
  fact(t('Nota'), appointment.note);
  const section = (title, entries, emptyText, single = false) => {
    const block = node('section', 'route-sheet__section', undefined, root);
    node('h2', '', title, block);
    if (!entries.length || single) {
      node('p', '', entries[0] ?? emptyText, block);
      return;
    }
    const list = node('ul', '', undefined, block);
    for (const entry of entries) node('li', '', entry, list);
  };
  if (sheet.alerts || sheet.allergies !== undefined) {
    section(t('Avvisi medici'), [
      ...(sheet.allergies ? [t('Allergie: {0}', sheet.allergies)] : []),
      ...(sheet.alerts ?? []).map(alert => alert.text),
    ], t('Nessun avviso registrato.'));
  }
  if (sheet.procedures) {
    section(sheet.plan ? t('Prestazioni previste · {0}', sheet.plan) : t('Prestazioni previste'), sheet.procedures.map(line =>
      [line.code, t(line.label), line.tooth && t('Dente {0}', line.tooth + (line.surfaces ? ' ' + line.surfaces : ''))].filter(Boolean).join(' · ')),
    t('Nessun piano di cura collegato alla visita.'));
  }
  if (sheet.balanceCents !== undefined) {
    const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
    section(t('Saldo'), [euro.format(sheet.balanceCents / 100)], '', true);
  }
  if (sheet.nextRecall !== undefined) {
    section(t('Prossimo richiamo'), sheet.nextRecall ? [calendar(sheet.nextRecall)] : [], t('Nessun richiamo in programma.'), true);
  }
  node('p', 'print-footer', t('Documento dimostrativo con dati fittizi.'), root);
}

// Righe dell'etichetta: nome e indirizzo come nelle lettere. Senza indirizzo non si stampa.
export function labelLines(person) {
  if (!person?.address) return null;
  return [person.firstName + ' ' + person.lastName, person.address,
    [person.postalCode, person.city].filter(Boolean).join(' '), person.country].filter(Boolean);
}

export function renderLabel(root, lines) {
  const label = node('div', 'print-label', undefined, root);
  for (const line of lines) node('p', '', line, label);
}
