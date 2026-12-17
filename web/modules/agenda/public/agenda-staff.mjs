import { t, translateMarkup } from './i18n.mjs';
import { addDays, clockMinute, localMinuteOfDay, timeOfDay, zonedMinute } from './studio-zone.mjs';

// Personale non operatore (A11) e modelli di turno (G03), dentro «Disponibilità agenda». Il personale ha turni
// propri, mostrati nel giorno dell'agenda; un modello è una settimana tipo applicabile a operatori e personale.
const weekdays = ['Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato', 'Domenica'];
const clock = minute => timeOfDay(minute);

// «08:00-13:00, 14:00-18:00» → fasce in minuti dalla mezzanotte; null se il testo non è valido.
export function parseRanges(text) {
  const parts = text.split(/[,;]/).map(part => part.trim()).filter(Boolean);
  const ranges = [];
  for (const part of parts) {
    const match = /^(\d{1,2}):(\d{2})\s*[-–]\s*(\d{1,2}):(\d{2})$/.exec(part);
    if (!match) return null;
    const [start, end] = [[match[1], match[2]], [match[3], match[4]]].map(([hours, minutes]) => Number(hours) * 60 + Number(minutes));
    if (Number(match[2]) > 59 || Number(match[4]) > 59 || end > 1440 || end <= start) return null;
    ranges.push([start, end]);
  }
  return ranges;
}

export function mountStaffSection({ container, request, canWrite = () => true }) {
  container.innerHTML = translateMarkup(`
    <h3>Personale e modelli di turno</h3>
    <p class="muted">Il personale che non prende visite (segreteria, amministrazione…) ha turni propri, visibili nel giorno dell’agenda.</p>
    <form id="staff-person" class="fields inline-fields">
      <label>Nome <input name="name" maxlength="80" required></label>
      <label>Mansione <input name="job" maxlength="60" placeholder="Segreteria"></label>
      <div><button type="submit">Aggiungi persona</button></div>
    </form>
    <ul id="staff-people" class="availability-windows" aria-label="Personale"></ul>
    <form id="staff-shift" class="fields inline-fields">
      <label>Persona <select name="staffId" required></select></label>
      <label>Inizio <input name="start" type="time" step="300" value="08:00" required></label>
      <label>Fine <input name="end" type="time" step="300" value="14:00" required></label>
      <label>Nota <input name="note" maxlength="120"></label>
      <div><button type="submit">Aggiungi turno del personale</button></div>
    </form>
    <ul id="staff-shifts" class="availability-windows" aria-label="Turni del personale del giorno"></ul>
    <form id="shift-template" class="fields">
      <h4>Nuovo modello di turno</h4>
      <label>Nome del modello <input name="name" maxlength="60" required></label>
      <p class="muted">Per ogni giorno, fasce come 08:00-13:00, 14:00-18:00; vuoto se il giorno è libero.</p>
      <div class="staff-template-days"></div>
      <div><button type="submit">Salva modello</button></div>
    </form>
    <form id="apply-template" class="fields inline-fields">
      <label>Modello <select name="templateId" required></select></label>
      <label>Persona <select name="target" required></select></label>
      <label>Dal <input name="from" type="date" min="2000-01-01" max="2099-12-31" required></label>
      <label>Al <input name="to" type="date" min="2000-01-01" max="2099-12-31" required></label>
      <div><button type="submit">Applica modello</button></div>
    </form>
    <p class="feedback" role="status" hidden></p>
  `);
  const find = selector => container.querySelector(selector);
  const feedback = find('p.feedback');
  const personForm = find('#staff-person');
  const shiftForm = find('#staff-shift');
  const templateForm = find('#shift-template');
  const applyForm = find('#apply-template');
  find('.staff-template-days').replaceChildren(...weekdays.map((day, index) => {
    const label = document.createElement('label');
    label.textContent = t(day) + ' ';
    const input = document.createElement('input');
    input.name = 'day' + index;
    input.placeholder = index < 5 ? '08:00-13:00, 14:00-18:00' : '';
    label.append(input);
    return label;
  }));
  let day = '';
  let staff = [];

  function say(text, error = false) {
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
    feedback.hidden = !text;
  }

  function button(label, aria, run) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.setAttribute('aria-label', aria);
    element.addEventListener('click', run);
    return element;
  }

  async function act(run, success) {
    try {
      await run();
      await load(day);
      say(success);
    } catch (error) {
      say(error.message, true);
    }
  }

  async function load(date) {
    day = date;
    const [{ staff: people, templates }, { shifts }, { providers }] = await Promise.all([
      request('/api/tables/agenda/staff'),
      request('/api/tables/agenda/staff-shifts?' + new URLSearchParams({ date })),
      request('/api/tables/agenda?' + new URLSearchParams({ date })),
    ]);
    staff = people;
    find('#staff-people').replaceChildren(...people.map(person => {
      const item = document.createElement('li');
      const label = person.name + (person.job ? ' · ' + person.job : '') + (person.active ? '' : ' · ' + t('non attiva'));
      item.append(document.createTextNode(label));
      if (canWrite()) {
        item.append(button(person.active ? t('Disattiva') : t('Riattiva'), t('{0}: {1}', person.active ? t('Disattiva') : t('Riattiva'), person.name), () =>
          act(() => request('/api/tables/agenda/staff/' + person.id, { method: 'PATCH',
            body: { name: person.name, job: person.job, active: !person.active, version: person.version } }), t('Personale aggiornato.'))));
      }
      return item;
    }));
    const active = people.filter(person => person.active);
    shiftForm.elements.staffId.replaceChildren(...active.map(person => new Option(person.name, person.id)));
    shiftForm.hidden = !canWrite() || !active.length;
    const list = find('#staff-shifts');
    list.replaceChildren(...shifts.map(shift => {
      const item = document.createElement('li');
      const label = shift.name + ' · ' + clock(localMinuteOfDay(shift.startMinute)) + '–' + clock(localMinuteOfDay(shift.endMinute))
        + (shift.note ? ' · ' + shift.note : '');
      item.append(document.createTextNode(label));
      if (canWrite()) {
        item.append(button(t('Elimina'), t('Elimina turno {0}', label), () =>
          act(() => request('/api/tables/agenda/staff-shifts/' + shift.id + '?version=' + shift.version, { method: 'DELETE' }), t('Turno eliminato.'))));
      }
      return item;
    }));
    if (!shifts.length) {
      const item = document.createElement('li');
      item.textContent = t('Nessun turno del personale in questa data.');
      list.append(item);
    }
    const usable = templates.filter(template => template.active);
    applyForm.elements.templateId.replaceChildren(...usable.map(template => new Option(template.name, template.id)));
    const operators = document.createElement('optgroup');
    operators.label = t('Operatori');
    operators.append(...providers.filter(provider => provider.active !== false).map(provider => new Option(provider.name, 'provider:' + provider.id)));
    const team = document.createElement('optgroup');
    team.label = t('Personale');
    team.append(...active.map(person => new Option(person.name, 'staff:' + person.id)));
    applyForm.elements.target.replaceChildren(operators, team);
    if (!applyForm.elements.from.value) {
      applyForm.elements.from.value = date;
      applyForm.elements.to.value = addDays(date, 27);
    }
    for (const form of [personForm, templateForm]) form.hidden = !canWrite();
    applyForm.hidden = !canWrite() || !usable.length;
  }

  personForm.addEventListener('submit', event => {
    event.preventDefault();
    const { name, job } = personForm.elements;
    act(async () => {
      await request('/api/tables/agenda/staff', { method: 'POST', body: { name: name.value, job: job.value } });
      personForm.reset();
    }, t('Persona aggiunta al personale.'));
  });
  shiftForm.addEventListener('submit', event => {
    event.preventDefault();
    const { staffId, start, end, note } = shiftForm.elements;
    const finish = clockMinute(end.value) || 1440;
    act(() => request('/api/tables/agenda/staff-shifts', { method: 'POST', body: {
      staffId: staffId.value, startMinute: zonedMinute(day, clockMinute(start.value)),
      endMinute: finish === 1440 ? zonedMinute(addDays(day, 1), 0) : zonedMinute(day, finish), note: note.value,
    } }), t('Turno del personale aggiunto.'));
  });
  templateForm.addEventListener('submit', event => {
    event.preventDefault();
    const entries = [];
    for (let index = 0; index < 7; index++) {
      const ranges = parseRanges(templateForm.elements['day' + index].value);
      if (!ranges) {
        say(t('Controlla le fasce di {0}: usa il formato 08:00-13:00.', t(weekdays[index])), true);
        templateForm.elements['day' + index].focus();
        return;
      }
      entries.push(...ranges.map(([start, end]) => ({ weekday: index, start, end })));
    }
    act(async () => {
      await request('/api/tables/agenda/templates', { method: 'POST', body: { name: templateForm.elements.name.value, entries } });
      templateForm.reset();
    }, t('Modello di turno salvato.'));
  });
  applyForm.addEventListener('submit', event => {
    event.preventDefault();
    const { templateId, target, from, to } = applyForm.elements;
    const [kind, id] = target.value.split(':');
    let result;
    act(async () => {
      result = await request('/api/tables/agenda/apply-template', { method: 'POST', body: {
        templateId: templateId.value, [kind === 'provider' ? 'providerId' : 'staffId']: id, from: from.value, to: to.value,
      } });
    }, '').then(() => {
      if (result) say(t('Turni creati: {0}; giorni già coperti saltati: {1}.', result.created, result.skipped));
    });
  });

  return { load, staffCount: () => staff.length };
}
