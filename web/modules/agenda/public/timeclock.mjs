import { printSheet } from './agenda-print.mjs';
import { definitionLabel, definitionOptions } from './definitions.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { addDays, clockMinute, localDate, localMinuteOfDay, timeOfDay, today as studioToday, zonedFormat, zonedMinute } from './studio-zone.mjs';
import { mountTimeclockStaff } from './timeclock-staff.mjs';

export const stateLabels = { in: 'In servizio', break: 'In pausa', lunch: 'A pranzo', home: 'Fuori servizio' };
const reasonLabels = { home: 'Uscita', lunch: 'Pranzo' };
const actionLabels = { noted: 'Nota', corrected: 'Timbratura corretta', added: 'Timbratura aggiunta', removed: 'Timbratura eliminata', 'adjustment-added': 'Rettifica aggiunta',
  'adjustment-changed': 'Rettifica modificata', 'adjustment-removed': 'Rettifica eliminata' };
export const adjustmentLabels = { regular: 'Ore ordinarie', overtime: 'Straordinario', leave: 'Assenza' };
const fieldLabels = { startMinute: 'Inizio', endMinute: 'Fine', reason: 'Motivo dell’uscita', note: 'Nota', date: 'Data', kind: 'Tipo', leaveType: 'Tipo di assenza', minutes: 'Ore' };

export const hours = minutes => (minutes < 0 ? '−' : '') + Math.floor(Math.abs(minutes) / 60) + ':' + String(Math.abs(minutes) % 60).padStart(2, '0');
export const clockTime = minute => timeOfDay(localMinuteOfDay(minute));
export const shortDay = date => new Intl.DateTimeFormat(locale, { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(new Date(date + 'T00:00:00Z'));
export const element = (tag, text, className) => Object.assign(document.createElement(tag), { textContent: text ?? '', ...(className && { className }) });
export function button(label, action, accessibleName) {
  const node = element('button', label);
  node.type = 'button';
  if (accessibleName) node.setAttribute('aria-label', accessibleName);
  node.addEventListener('click', action);
  return node;
}
export function table(headings, rows, className = 'timecard') {
  const node = element('table', '', className);
  const row = node.createTHead().insertRow();
  for (const heading of headings) {
    const cell = element('th', heading);
    cell.scope = 'col';
    row.append(cell);
  }
  node.createTBody().append(...rows);
  const wrap = element('div', '', 'table-wrap');
  wrap.append(node);
  return wrap;
}

export const moment = minute => localDate(minute) === studioToday() ? clockTime(minute) : zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(minute * 60_000);

export const totalsText = totals => [t('Ordinarie {0}', hours(totals.regular)), t('Straordinario {0}', hours(totals.overtime)),
  ...Object.entries(totals.leaveTypes).map(([id, minutes]) => definitionLabel('leave-type', id, id) + ' ' + hours(minutes)),
  totals.open && t('Uscite mancanti: {0}', totals.open)].filter(Boolean).join(' · ');

// Ora mostrata; se è stata corretta o inserita a mano lo dice, con l'ora registrata.
function eventText(event) {
  const end = event.endMinute === null ? t('in corso') : clockTime(event.endMinute) + (localDate(event.endMinute) === localDate(event.startMinute) ? '' : ' (' + shortDay(localDate(event.endMinute)) + ')');
  const minuteOf = value => value && Math.floor(Date.parse(value) / 60_000);
  const recorded = [minuteOf(event.enteredStart) !== event.startMinute && event.enteredStart, event.endMinute !== null && event.enteredEnd && minuteOf(event.enteredEnd) !== event.endMinute && event.enteredEnd].filter(Boolean);
  const notes = [event.reason === 'lunch' && t('Pranzo'), !event.enteredStart ? t('inserita a mano') : event.endMinute !== null && !event.enteredEnd && t('fine inserita a mano'),
    recorded.length && t('corretta, registrata {0}', recorded.map(value => clockTime(minuteOf(value))).join(', '))].filter(Boolean);
  return clockTime(event.startMinute) + ' – ' + end + (notes.length ? ' (' + notes.join(', ') + ')' : '');
}

/** Tabella del cartellino. `actions(voce, tipo)` aggiunge i comandi permessi. */
export function cardTable(card, actions = () => []) {
  const rows = card.days.filter(day => day.events.length || day.breaks.length || day.adjustments.length).map(day => {
    const row = document.createElement('tr');
    const list = (items, text, kind) => {
      const cell = document.createElement('td');
      for (const item of items) {
        const line = element('p', text(item));
        if (item.note) line.append(element('span', ' · ' + item.note, 'muted'));
        line.append(...actions(item, kind));
        cell.append(line);
      }
      return cell;
    };
    row.append(element('td', shortDay(day.date)), list(day.events, eventText, 'work'), list(day.breaks, event => eventText(event) + ' · ' + hours(event.minutes), 'break'),
      list(day.adjustments, item => (item.kind === 'leave' ? definitionLabel('leave-type', item.leaveType, item.leaveType) : t(adjustmentLabels[item.kind])) + ' ' + hours(item.minutes), 'adjustment'),
      element('td', hours(day.regular)), element('td', hours(day.overtime)), element('td', hours(day.weekRegular + day.weekOvertime)));
    if (day.open) row.classList.add('is-open');
    return row;
  });
  if (!rows.length) return element('p', t('Nessuna timbratura nel periodo.'), 'muted');
  return table([t('Giorno'), t('Entrata e uscita'), t('Pause'), t('Rettifiche'), t('Ordinarie'), t('Straordinario'), t('Totale settimana')], rows);
}

export function historyList(history) {
  const value = (key, content) => content === null || content === '' ? t('nessuno')
    : ['startMinute', 'endMinute'].includes(key) ? shortDay(localDate(content)) + ' ' + clockTime(content) : key === 'minutes' ? hours(content) : key === 'date' ? shortDay(content)
      : key === 'reason' ? t(reasonLabels[content]) : key === 'kind' ? t({ work: 'Lavoro', break: 'Pausa', ...adjustmentLabels }[content]) : key === 'leaveType' ? definitionLabel('leave-type', content, content) : content;
  const details = element('details', '');
  details.append(element('summary', t('Storico delle correzioni ({0})', history.length)));
  const list = document.createElement('ul');
  list.append(...history.map(entry => {
    const row = element('li', [zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(entry.createdAt)), entry.author, t(actionLabels[entry.action]), entry.reason].filter(Boolean).join(' · '));
    for (const [key, [before, after]] of Object.entries(entry.changes)) row.append(element('p', t(fieldLabels[key] ?? key) + ': ' + value(key, before) + ' → ' + value(key, after), 'muted'));
    return row;
  }));
  details.append(list);
  return details;
}

export function printCards(cards) {
  printSheet('timecards', root => root.append(...cards.map(({ person, from, to, card }) => {
    const section = document.createElement('section');
    section.append(element('h1', t('Cartellino di {0}', person.name)),
      element('p', [t('Dal {0} al {1}', shortDay(from), shortDay(to)), card.rule.payrollId && t('Codice paga {0}', card.rule.payrollId)].filter(Boolean).join(' · ')),
      cardTable(card), element('p', totalsText(card.totals)), element('p', t('Firma: ______________________________')));
    return section;
  })));
}

// Scelta del periodo: date libere, oppure il periodo prima e dopo.
export function periodPicker(onChange) {
  const node = element('form', '', 'timeclock-period');
  node.innerHTML = translateMarkup(`<button type="button" data-shift="-1" aria-label="Periodo precedente">‹</button>
    <label>Dal <input name="from" type="date" min="2000-01-01" max="2099-12-31" required></label>
    <label>Al <input name="to" type="date" min="2000-01-01" max="2099-12-31" required></label>
    <button type="button" data-shift="1" aria-label="Periodo successivo">›</button><button type="button" data-shift="0">Periodo di oggi</button>`);
  const { from, to } = node.elements;
  for (const shift of node.querySelectorAll('[data-shift]')) shift.addEventListener('click', () => {
    const step = shift.dataset.shift;
    onChange({ date: step === '0' || !from.value || !to.value ? studioToday() : step === '1' ? addDays(to.value, 1) : addDays(from.value, -1) });
  });
  node.addEventListener('change', () => { if (node.checkValidity() && from.value <= to.value) onChange({ from: from.value, to: to.value }); });
  node.addEventListener('submit', event => event.preventDefault());
  return { node, set(range) { from.value = range.from; to.value = range.to; }, query: () => from.value && to.value ? { from: from.value, to: to.value } : {} };
}

/** Finestra di correzione: timbratura, rettifica o sola nota. */
export function mountTimeclockEditor(container, request) {
  container.innerHTML = translateMarkup(`
    <dialog class="timeclock-editor" aria-labelledby="timeclock-editor-title">
      <h2 id="timeclock-editor-title"></h2>
      <p class="muted" data-recorded></p>
      <form class="fields" method="dialog">
        <div class="fields" data-for="event">
          <label data-kind>Tipo <select name="kind"><option value="work">Lavoro</option><option value="break">Pausa</option></select></label>
          <div class="inline-fields"><label>Giorno di inizio <input name="startDate" type="date" min="2000-01-01" max="2099-12-31"></label><label>Ora di inizio <input name="startTime" type="time"></label></div>
          <div class="inline-fields"><label>Giorno di fine <input name="endDate" type="date" min="2000-01-01" max="2099-12-31"></label><label>Ora di fine <input name="endTime" type="time"></label></div>
          <label data-reason>Motivo dell’uscita <select name="reason"><option value="home">Uscita</option><option value="lunch">Pranzo</option></select></label>
        </div>
        <div class="fields" data-for="adjustment">
          <label>Data <input name="date" type="date" min="2000-01-01" max="2099-12-31"></label>
          <label>Tipo di rettifica delle ore <select name="adjustment"><option value="leave">Assenza</option><option value="regular">Ore ordinarie, aggiunte o tolte</option><option value="overtime">Da ordinarie a straordinario</option></select></label>
          <label data-leave>Tipo di assenza <select name="leaveType"></select></label>
          <label>Ore (es. 4:30, −1:00) <input name="hours" autocomplete="off" pattern="[\\-−]?[0-9]{1,3}(:[0-5][0-9])?"></label>
        </div>
        <label>Nota <textarea name="note" rows="2" maxlength="500"></textarea></label>
        <label data-for="event">Motivo della correzione <input name="why" maxlength="200"></label>
        <p class="feedback error" role="alert" hidden></p>
        <div class="dialog-actions"><button type="button" data-cancel>Annulla</button><button type="submit" class="primary">Salva</button></div>
      </form>
    </dialog>`);
  const dialog = container.querySelector('dialog');
  const form = container.querySelector('form');
  const fields = form.elements;
  const feedback = container.querySelector('.feedback');
  const $ = selector => dialog.querySelector(selector);
  let save = null;
  const parts = kind => [...dialog.querySelectorAll('[data-for]')].forEach(node => { node.hidden = node.dataset.for !== kind; });
  const showReason = () => { $('[data-reason]').hidden = fields.kind.value === 'break' || !fields.endTime.value; };
  const showLeave = () => { $('[data-leave]').hidden = fields.adjustment.value !== 'leave'; };
  fields.kind.addEventListener('change', showReason);
  fields.endTime.addEventListener('input', () => { if (fields.endTime.value && !fields.endDate.value) fields.endDate.value = fields.startDate.value; showReason(); });
  fields.adjustment.addEventListener('change', showLeave);
  $('[data-cancel]').addEventListener('click', () => dialog.close());

  function open(title, kind, onSave) {
    $('h2').textContent = title;
    $('[data-recorded]').textContent = '';
    form.reset();
    parts(kind);
    for (const name of ['startDate', 'startTime', 'why']) fields[name].required = kind === 'event';
    for (const name of ['date', 'hours']) fields[name].required = kind === 'adjustment';
    feedback.hidden = true;
    save = onSave;
    dialog.showModal();
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    try {
      await save();
      dialog.close();
    } catch (error) {
      feedback.textContent = error.message;
      feedback.hidden = false;
    }
  });
  // Un'ora non toccata resta il minuto salvato, anche quando il cambio dell'ora la rende ambigua.
  const minuteOf = (date, time, saved) => !date || !time ? null : saved && localDate(saved) === date && clockTime(saved) === time ? saved : zonedMinute(date, clockMinute(time));
  const send = (resource, id, body, onDone) => request('/api/timeclock/' + resource + (id ? '/' + encodeURIComponent(id) : ''), { method: id ? 'PATCH' : 'POST', body }).then(onDone);

  return {
    event({ item, personId, date = studioToday(), onDone }) {
      open(t(item ? 'Correggi timbratura' : 'Aggiungi timbratura'), 'event', () => {
        const endMinute = minuteOf(fields.endDate.value, fields.endTime.value, item?.endMinute);
        if (fields.endTime.value && endMinute === null) throw new Error(t('Indica anche il giorno di fine.'));
        return send('events', item?.id, { ...(item ? { version: item.version } : { personId, kind: fields.kind.value }), startMinute: minuteOf(fields.startDate.value, fields.startTime.value, item?.startMinute), endMinute,
          ...(!$('[data-reason]').hidden && { reason: fields.reason.value }), note: fields.note.value, why: fields.why.value }, onDone);
      });
      $('[data-kind]').hidden = Boolean(item);
      fields.kind.value = item?.kind ?? 'work';
      fields.startDate.value = item ? localDate(item.startMinute) : date;
      fields.startTime.value = item ? clockTime(item.startMinute) : '';
      fields.endDate.value = item?.endMinute ? localDate(item.endMinute) : date;
      if (item && !item.endMinute) fields.endDate.value = fields.startDate.value;
      fields.endTime.value = item?.endMinute ? clockTime(item.endMinute) : '';
      fields.reason.value = item?.reason ?? 'home';
      fields.note.value = item?.note ?? '';
      showReason();
      if (item) {
        const when = value => value ? zonedFormat(locale, { dateStyle: 'short', timeStyle: 'medium' }).format(new Date(value)) : t('nessuna');
        $('[data-recorded]').textContent = t('Ore registrate, che non cambiano: inizio {0}, fine {1}.', when(item.enteredStart), when(item.enteredEnd));
      }
    },
    adjustment({ item, personId, date = studioToday(), onDone }) {
      open(t(item ? 'Modifica rettifica' : 'Aggiungi rettifica'), 'adjustment', () => {
        const [, sign, whole, rest = '0'] = /^([-−]?)(\d{1,3})(?::(\d{2}))?$/.exec(fields.hours.value.trim()) ?? [];
        if (!whole) throw new Error(t('Scrivi le ore come 4:30.'));
        return send('adjustments', item?.id, { ...(item ? { version: item.version } : { personId }), date: fields.date.value, kind: fields.adjustment.value,
          minutes: (sign ? -1 : 1) * (Number(whole) * 60 + Number(rest)), ...(fields.adjustment.value === 'leave' && { leaveType: fields.leaveType.value }), note: fields.note.value }, onDone);
      });
      fields.leaveType.replaceChildren(...definitionOptions('leave-type', item?.leaveType ?? ''));
      fields.date.value = item?.date ?? date;
      fields.adjustment.value = item?.kind ?? 'leave';
      if (item?.leaveType) fields.leaveType.value = item.leaveType;
      fields.hours.value = item ? hours(item.minutes) : '';
      fields.note.value = item?.note ?? '';
      showLeave();
    },
    note({ item, onDone }) {
      open(t('Nota sulla timbratura'), 'note', () => send('notes', item.id, { version: item.version, note: fields.note.value }, onDone));
      fields.note.value = item.note;
      fields.note.focus();
    },
  };
}

/** Finestra Timbrature: le proprie, il giorno e, con il permesso dedicato, personale, regole e periodi. */
export function mountTimeclock({ container, request, can, onState }) {
  container.innerHTML = translateMarkup(`
    <dialog class="timeclock" aria-labelledby="timeclock-title">
      <h2 id="timeclock-title">Timbrature</h2>
      <div class="timeclock-tabs" role="group" aria-label="Sezioni delle timbrature">
        <button type="button" data-tab="mine">Il mio cartellino</button><button type="button" data-tab="day">In servizio nel giorno</button><button type="button" data-tab="staff">Personale</button><button type="button" data-tab="setup">Regole e periodi</button>
      </div>
      <section data-panel="mine" aria-label="Il mio cartellino">
        <p class="timeclock-state" role="status"></p>
        <div class="task-actions" data-punch></div>
        <div data-period></div>
        <p class="timeclock-totals"></p>
        <div data-card></div>
        <div class="task-actions"><button type="button" data-print>Stampa cartellino</button></div>
      </section>
      <section data-panel="day" aria-label="In servizio nel giorno" hidden></section>
      <section data-panel="staff" aria-label="Personale" hidden></section>
      <section data-panel="setup" aria-label="Regole e periodi" hidden></section>
      <p class="feedback" role="status" hidden></p>
      <div class="dialog-actions"><button type="button" data-close>Chiudi</button></div>
    </dialog>
    <div data-editor></div>`);
  const dialog = container.querySelector('dialog.timeclock');
  const $ = selector => dialog.querySelector(selector);
  const feedback = $('.feedback');
  const editor = mountTimeclockEditor(container.querySelector('[data-editor]'), request);
  let current = null;

  function message(text = '', error = false) {
    feedback.hidden = !text;
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
  }
  const attempt = async operation => {
    message();
    try {
      await operation();
    } catch (error) {
      message(error.message, true);
    }
  };
  const picker = periodPicker(range => attempt(() => load(range)));
  $('[data-period]').append(picker.node);
  const staff = mountTimeclockStaff({ panels: { day: $('[data-panel="day"]'), staff: $('[data-panel="staff"]'), setup: $('[data-panel="setup"]') }, request, can, editor, attempt, message });

  function paint(data) {
    current = data;
    picker.set(data);
    $('.timeclock-state').textContent = t(stateLabels[data.state]) + (data.since === null ? '' : ' · ' + t('dalle {0}', moment(data.since)));
    const actions = { in: [['home', 'Uscita'], ['lunch', 'Uscita per pranzo'], ['break', 'Pausa']], break: [['in', 'Rientro dalla pausa']] }[data.state] ?? [['in', 'Entrata']];
    $('[data-punch]').replaceChildren(...actions.map(([action, label], index) => {
      const node = button(t(label), () => punch(action, node));
      if (!index) node.className = 'primary';
      return node;
    }));
    const pay = data.periods.find(period => period.from === data.from && period.to === data.to)?.payDate;
    $('.timeclock-totals').textContent = totalsText(data.card.totals) + (pay ? ' · ' + t('Paga il {0}', shortDay(pay)) : '');
    $('[data-card]').replaceChildren(cardTable(data.card, (item, kind) => kind === 'adjustment' ? [] : [button(t('Nota'), () => editor.note({ item, onDone: () => load() }),
      t('Nota sulla timbratura delle {0}', clockTime(item.startMinute)))]), historyList(data.history));
    onState(data.state);
  }
  async function load(range = picker.query()) {
    paint(await request('/api/timeclock?' + new URLSearchParams(range)));
  }
  async function punch(action, node) {
    node.disabled = true;
    await attempt(async () => {
      try {
        await request('/api/timeclock/punch', { method: 'POST', body: { action } });
      } finally {
        // Timbrato da un altro computer: lo stato mostrato torna quello vero.
        await load({ date: studioToday() });
      }
      message(t('Timbratura registrata.'));
    });
    node.disabled = false;
  }
  async function show(tab) {
    for (const node of dialog.querySelectorAll('[data-tab]')) node.setAttribute('aria-pressed', String(node.dataset.tab === tab));
    for (const node of dialog.querySelectorAll('[data-panel]')) node.hidden = node.dataset.panel !== tab;
    await attempt(() => tab === 'mine' ? load() : staff.show(tab));
  }
  for (const node of dialog.querySelectorAll('[data-tab]')) node.addEventListener('click', () => show(node.dataset.tab));
  $('[data-print]').addEventListener('click', () => current && printCards([current]));
  $('[data-close]').addEventListener('click', () => dialog.close());

  return {
    open() {
      for (const tab of ['staff', 'setup']) $(`[data-tab="${tab}"]`).hidden = !can('timeclock:manage');
      picker.set({ from: '', to: '' });
      dialog.showModal();
      return show('mine');
    },
  };
}
