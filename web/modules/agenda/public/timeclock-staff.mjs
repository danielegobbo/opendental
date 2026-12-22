import { definitionLabel } from './definitions.mjs';
import { locale, t, translateMarkup } from './i18n.mjs';
import { button, cardTable, clockTime, element, historyList, hours, moment, periodPicker, printCards, shortDay, stateLabels, table, totalsText } from './timeclock.mjs';
import { addDays, today as studioToday } from './studio-zone.mjs';

const ruleFields = `<label>Straordinario oltre le ore al giorno <input name="daily" type="number" min="0" max="24" step="0.25"></label>
  <label>Straordinario oltre le ore alla settimana <input name="weekly" type="number" min="0" max="168" step="0.25"></label>`;
const toMinutes = input => input.value === '' ? null : Math.round(Number(input.value) * 60);
const fromMinutes = minutes => minutes === null ? '' : String(minutes / 60);

/** Pannelli di Timbrature: giorno, cartellini del personale, regole e periodi di paga. */
export function mountTimeclockStaff({ panels, request, can, editor, attempt, message }) {
  let data = null;
  let person = null;

  // ---- Giorno -------------------------------------------------------------------------------------------------------

  panels.day.innerHTML = translateMarkup(`<div class="timeclock-period"><button type="button" data-day="-1" aria-label="Giorno precedente">‹</button>
    <label>Data <input type="date" min="2000-01-01" max="2099-12-31"></label><button type="button" data-day="1" aria-label="Giorno successivo">›</button></div>
    <p class="muted" data-legend></p><div class="timeclock-graph"></div>`);
  const dayInput = panels.day.querySelector('input');
  for (const step of panels.day.querySelectorAll('[data-day]')) step.addEventListener('click', () => {
    dayInput.value = addDays(dayInput.value || studioToday(), Number(step.dataset.day));
    attempt(loadDay);
  });
  dayInput.addEventListener('change', () => { if (dayInput.value) attempt(loadDay); });

  async function loadDay() {
    const { start, end, now, planned, actual, manage } = await request('/api/timeclock/day?date=' + dayInput.value);
    panels.day.querySelector('[data-legend]').textContent = manage ? t('Barra chiara: turno previsto. Barra scura: presenza timbrata. A righe: pausa.') : t('Turni previsti dal calendario del personale.');
    const people = new Map();
    for (const [kind, items] of [['planned', planned], ['actual', actual]]) for (const item of items) {
      if (!people.has(item.key)) people.set(item.key, { name: item.name, job: item.job, planned: [], actual: [] });
      people.get(item.key)[kind].push({ ...item, to: Math.min(item.endMinute ?? Math.max(now, item.startMinute), end), from: Math.max(item.startMinute, start) });
    }
    const graph = panels.day.querySelector('.timeclock-graph');
    if (!people.size) return graph.replaceChildren(element('p', t('Nessun turno e nessuna presenza in questo giorno.'), 'muted'));
    const spans = [...people.values()].flatMap(item => [...item.planned, ...item.actual]);
    const first = Math.max(start, Math.floor((Math.min(...spans.map(span => span.from)) - start) / 60) * 60 + start);
    const last = Math.min(end, Math.max(first + 60, Math.ceil((Math.max(...spans.map(span => span.to)) - start) / 60) * 60 + start));
    const place = (node, from, to) => {
      node.style.left = (from - first) / (last - first) * 100 + '%';
      node.style.width = Math.max(.4, (to - from) / (last - first) * 100) + '%';
      return node;
    };
    const line = (name, spansText, children) => {
      const row = element('div', '', 'timeclock-graph__row');
      const track = element('div', '', 'timeclock-graph__track');
      track.append(...children);
      const label = element('div', name, 'timeclock-graph__name');
      if (spansText) label.append(element('span', spansText, 'muted'));
      row.append(label, track);
      return row;
    };
    const text = span => clockTime(span.startMinute) + '–' + (span.endMinute === null ? t('in corso') : clockTime(span.endMinute));
    const slots = [];
    for (let minute = first; minute < last; minute += 60) slots.push(minute);
    const present = spans.filter(span => span.kind !== 'break');
    // Persone per ora: presenti per chi gestisce e nei giorni passati, altrimenti previste.
    const source = manage && actual.length ? 'actual' : 'planned';
    const count = minute => [...people.values()].filter(item => item[source].some(span => span.kind !== 'break' && present.includes(span) && span.from < minute + 60 && span.to > minute)).length;
    graph.replaceChildren(
      line(t('Ora'), '', slots.map(minute => place(element('span', clockTime(minute), 'timeclock-graph__hour'), minute, Math.min(last, minute + 60)))),
      ...[...people.values()].sort((left, right) => left.name.localeCompare(right.name, locale)).map(item => line(item.name, [item.job, item.planned.length && t('turno {0}', item.planned.map(text).join(', ')),
        item.actual.some(span => span.kind === 'work') && t('presenza {0}', item.actual.filter(span => span.kind === 'work').map(text).join(', '))].filter(Boolean).join(' · '),
      [...item.planned.map(span => place(element('span', '', 'timeclock-graph__planned'), span.from, span.to)),
        ...item.actual.map(span => place(element('span', '', span.kind === 'break' ? 'timeclock-graph__break' : 'timeclock-graph__actual'), span.from, span.to))])),
      line(t(source === 'actual' ? 'Presenti nell’ora' : 'Previsti nell’ora'), '', slots.map(minute => place(element('span', String(count(minute)), 'timeclock-graph__hour'), minute, Math.min(last, minute + 60)))));
  }

  // ---- Personale ----------------------------------------------------------------------------------------------------

  panels.staff.innerHTML = translateMarkup(`<div data-period></div>
    <div data-list><label class="timeclock-filter">Cerca una persona <input type="search" maxlength="80"></label><div data-people></div>
      <div class="task-actions"><button type="button" data-print>Stampa tutti i cartellini</button><a class="button" data-csv hidden>Esporta CSV</a></div></div>
    <div data-person hidden><div class="task-actions"><button type="button" data-back>Torna al personale</button><button type="button" data-add>Aggiungi timbratura</button><button type="button" data-adjust>Aggiungi rettifica</button><button type="button" data-print-one>Stampa cartellino</button></div>
      <h3></h3><p class="timeclock-totals"></p><div data-card></div>
      <details data-rule><summary>Codice paga e regola degli straordinari</summary><form class="fields"><label>Codice paga <input name="payrollId" maxlength="40"></label>
        <label class="task-check"><input name="exempt" type="checkbox"> Senza straordinario</label><label class="task-check"><input name="custom" type="checkbox"> Regola diversa da quella dello studio</label>
        <div class="task-grid" data-limits>${ruleFields}</div><div><button type="submit">Salva regola</button></div></form></details></div>`);
  const $ = selector => panels.staff.querySelector(selector);
  const picker = periodPicker(range => attempt(() => loadStaff(range)));
  $('[data-period]').append(picker.node);
  const ruleForm = $('[data-rule] form');
  const search = $('[type="search"]');
  const cardPath = (id, range) => '/api/timeclock/card?' + new URLSearchParams({ person: id, ...range });

  function paintPeople() {
    const query = search.value.trim().toLocaleLowerCase(locale);
    const people = data.people.filter(item => item.name.toLocaleLowerCase(locale).includes(query));
    $('[data-people]').replaceChildren(people.length ? table([t('Nome'), t('Stato'), t('Ordinarie'), t('Straordinario'), t('Assenze'), t('Uscite mancanti'), t('Codice paga'), ''], people.map(item => {
      const row = document.createElement('tr');
      const state = t(stateLabels[item.state]) + (item.state !== 'home' && item.since !== null ? ' ' + t('dalle {0}', moment(item.since)) : '');
      row.append(element('td', item.name + (item.inactive ? ' · ' + t('non attivo') : '')), element('td', state), element('td', hours(item.totals.regular)), element('td', hours(item.totals.overtime)),
        element('td', Object.entries(item.totals.leaveTypes).map(([id, minutes]) => definitionLabel('leave-type', id, id) + ' ' + hours(minutes)).join(', ')),
        element('td', item.totals.open || ''), element('td', item.rule.payrollId));
      const cell = document.createElement('td');
      cell.append(button(t('Cartellino'), () => attempt(() => openPerson(item.id)), t('Cartellino di {0}', item.name)));
      row.append(cell);
      if (item.totals.open && !['in', 'break'].includes(item.state)) row.classList.add('is-open');
      return row;
    })) : element('p', t('Nessuna persona trovata.'), 'muted'));
  }
  search.addEventListener('input', paintPeople);

  async function loadStaff(range = picker.query()) {
    if (person) return openPerson(person.person.id, range);
    data = await request('/api/timeclock/staff?' + new URLSearchParams(range));
    picker.set(data);
    $('[data-list]').hidden = false;
    $('[data-person]').hidden = true;
    const csv = $('[data-csv]');
    csv.hidden = !can('data:export');
    csv.href = '/api/timeclock/staff.csv?' + new URLSearchParams({ from: data.from, to: data.to });
    paintPeople();
  }

  function removeItem(item, kind) {
    const event = kind !== 'adjustment';
    const why = event ? window.prompt(t('Perché elimini questa timbratura? Il motivo resta nello storico.')) : window.confirm(t('Eliminare questa rettifica? Resta nello storico.')) || null;
    if (why === null) return;
    attempt(async () => {
      await request('/api/timeclock/' + (event ? 'events/' : 'adjustments/') + encodeURIComponent(item.id), { method: 'DELETE', body: { version: item.version, ...(event && { why }) } });
      await openPerson(person.person.id);
    });
  }
  async function openPerson(id, range = picker.query()) {
    person = await request(cardPath(id, range));
    picker.set(person);
    const { card, history } = person;
    $('[data-list]').hidden = true;
    $('[data-person]').hidden = false;
    $('h3').textContent = t('Cartellino di {0}', person.person.name) + ' · ' + t(stateLabels[person.state]);
    $('.timeclock-totals').textContent = totalsText(card.totals);
    const refresh = () => openPerson(id);
    $('[data-card]').replaceChildren(cardTable(card, (item, kind) => {
      const name = kind === 'adjustment' ? shortDay(item.date) : clockTime(item.startMinute);
      return [button(t('Correggi'), () => kind === 'adjustment' ? editor.adjustment({ item, onDone: refresh }) : editor.event({ item, onDone: refresh }), t('Correggi {0}', name)),
        button(t('Elimina'), () => removeItem(item, kind), t('Elimina {0}', name))];
    }), historyList(history));
    ruleForm.elements.payrollId.value = card.rule.payrollId;
    ruleForm.elements.exempt.checked = card.rule.exempt;
    ruleForm.elements.custom.checked = card.rule.custom;
    ruleForm.elements.daily.value = fromMinutes(card.rule.dailyMinutes);
    ruleForm.elements.weekly.value = fromMinutes(card.rule.weeklyMinutes);
    ruleForm.querySelector('[data-limits]').hidden = !card.rule.custom;
  }
  const newDate = () => studioToday() >= person.from && studioToday() <= person.to ? studioToday() : person.from;
  $('[data-add]').addEventListener('click', () => editor.event({ personId: person.person.id, date: newDate(), onDone: () => openPerson(person.person.id) }));
  $('[data-adjust]').addEventListener('click', () => editor.adjustment({ personId: person.person.id, date: newDate(), onDone: () => openPerson(person.person.id) }));
  $('[data-back]').addEventListener('click', () => { person = null; attempt(loadStaff); });
  $('[data-print-one]').addEventListener('click', () => printCards([person]));
  $('[data-print]').addEventListener('click', () => attempt(async () => {
    const range = { from: data.from, to: data.to };
    const cards = [];
    for (const { id } of data.people) cards.push(await request(cardPath(id, range)));
    printCards(cards);
  }));
  ruleForm.elements.custom.addEventListener('change', event => { ruleForm.querySelector('[data-limits]').hidden = !event.target.checked; });
  ruleForm.addEventListener('submit', event => {
    event.preventDefault();
    const { payrollId, exempt, custom, daily, weekly } = ruleForm.elements;
    attempt(async () => {
      await request('/api/timeclock/rules', { method: 'PUT', body: { personId: person.person.id, version: person.card.rule.version, payrollId: payrollId.value, exempt: exempt.checked, custom: custom.checked,
        dailyMinutes: toMinutes(daily), weeklyMinutes: toMinutes(weekly) } });
      await openPerson(person.person.id);
      message(t('Regola salvata.'));
    });
  });

  // ---- Regole e periodi ---------------------------------------------------------------------------------------------

  panels.setup.innerHTML = translateMarkup(`<h3>Regole dello studio</h3><p class="muted">Un campo vuoto significa nessun limite. I totali si ricalcolano subito, anche nei periodi passati.</p>
    <form class="fields" data-settings><div class="task-grid">${ruleFields}
      <label>Minuti di pausa retribuiti al giorno <input name="paidBreak" type="number" min="0" max="480"></label><label>La settimana inizia di <select name="firstWeekday"></select></label></div>
      <div><button type="submit">Salva regole</button></div></form>
    <h3>Periodi di paga</h3><p class="muted">Senza periodi il cartellino mostra il mese.</p>
    <form class="fields" data-generate><div class="task-grid"><label>Primo giorno <input name="from" type="date" min="2000-01-01" max="2099-12-31" required></label>
      <label>Durata <select name="interval"><option value="month">Mese</option><option value="half-month">Metà mese</option><option value="fortnight">Due settimane</option><option value="week">Settimana</option></select></label>
      <label>Numero di periodi <input name="count" type="number" min="1" max="60" value="12" required></label><label>Paga dopo la fine, in giorni <input name="payAfterDays" type="number" min="0" max="60" value="10" required></label></div>
      <div><button type="submit">Crea periodi</button></div></form><div data-periods></div>`);
  const settingsForm = panels.setup.querySelector('[data-settings]');
  const generateForm = panels.setup.querySelector('[data-generate]');
  settingsForm.elements.firstWeekday.append(...[1, 2, 3, 4, 5, 6, 0].map(day => new Option(new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(Date.UTC(2024, 0, day || 7)), day)));
  let settings = null;

  function paintPeriods(periods) {
    panels.setup.querySelector('[data-periods]').replaceChildren(periods.length ? table([t('Dal'), t('Al'), t('Data di paga'), ''], periods.map(period => {
      const row = document.createElement('tr');
      const inputs = ['from', 'to', 'payDate'].map((key, index) => {
        const input = Object.assign(document.createElement('input'), { type: 'date', value: period[key] ?? '', required: index < 2, min: '2000-01-01', max: '2099-12-31' });
        input.setAttribute('aria-label', [t('Dal'), t('Al'), t('Data di paga')][index] + ' · ' + shortDay(period.from));
        const cell = document.createElement('td');
        cell.append(input);
        row.append(cell);
        return input;
      });
      const cell = document.createElement('td');
      cell.append(button(t('Salva'), () => attempt(async () => {
        const [from, to, payDate] = inputs.map(input => input.value);
        paintPeriods((await request('/api/timeclock/periods/' + period.id, { method: 'PATCH', body: { version: period.version, from, to, payDate } })).periods);
        message(t('Periodo salvato.'));
      }), t('Salva periodo {0}', shortDay(period.from))), button(t('Elimina'), () => {
        if (window.confirm(t('Eliminare il periodo dal {0}? Le timbrature restano.', shortDay(period.from)))) attempt(async () =>
          paintPeriods((await request('/api/timeclock/periods/' + period.id + '?version=' + period.version, { method: 'DELETE' })).periods));
      }, t('Elimina periodo {0}', shortDay(period.from))));
      row.append(cell);
      return row;
    })) : element('p', t('Nessun periodo configurato.'), 'muted'));
  }
  async function loadSetup() {
    const loaded = await request('/api/timeclock/staff');
    settings = loaded.settings;
    const { daily, weekly, paidBreak, firstWeekday } = settingsForm.elements;
    daily.value = fromMinutes(settings.dailyMinutes);
    weekly.value = fromMinutes(settings.weeklyMinutes);
    paidBreak.value = settings.paidBreakMinutes ?? '';
    firstWeekday.value = settings.firstWeekday;
    const last = loaded.periods[0];
    generateForm.elements.from.value = last ? addDays(last.to, 1) : studioToday().slice(0, 8) + '01';
    paintPeriods(loaded.periods);
  }
  settingsForm.addEventListener('submit', event => {
    event.preventDefault();
    const { daily, weekly, paidBreak, firstWeekday } = settingsForm.elements;
    attempt(async () => {
      ({ settings } = await request('/api/timeclock/settings', { method: 'PUT', body: { version: settings.version, dailyMinutes: toMinutes(daily), weeklyMinutes: toMinutes(weekly),
        paidBreakMinutes: paidBreak.value === '' ? null : Number(paidBreak.value), firstWeekday: Number(firstWeekday.value) } }));
      message(t('Regole salvate.'));
    });
  });
  generateForm.addEventListener('submit', event => {
    event.preventDefault();
    const { from, interval, count, payAfterDays } = generateForm.elements;
    attempt(async () => {
      await request('/api/timeclock/periods', { method: 'POST', body: { from: from.value, interval: interval.value, count: Number(count.value), payAfterDays: Number(payAfterDays.value) } });
      await loadSetup();
      message(t('Periodi creati.'));
    });
  });

  return {
    show(tab) {
      if (tab === 'day') {
        dayInput.value ||= studioToday();
        return loadDay();
      }
      if (tab === 'setup') return loadSetup();
      person = null;
      return loadStaff();
    },
  };
}
