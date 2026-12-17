import { t, translateMarkup } from './i18n.mjs';
import { clockMinute, timeOfDay } from './studio-zone.mjs';

const cardLabels = {
  patient: 'Paziente', type: 'Tipo', note: 'Nota', provider: 'Operatore',
  badges: 'Sigle', phone: 'Telefono', duration: 'Durata',
};

export function mountAgendaSettings({ request, container, writable, onChange }) {
  container.innerHTML = translateMarkup(`
    <details class="price-tools" id="studio-agenda-views">
      <summary>Viste dell’agenda dello studio</summary>
      <form class="agenda-views">
        <label>Vista <select name="record"></select></label>
        <fieldset>
          <label>Nome <input name="name" required maxlength="50"></label>
          <label>Ordine <input name="position" type="number" min="1" max="999" required></label>
          <label>Minuti per riga <select name="minutesPerRow"><option>5</option><option>10</option><option>15</option></select></label>
          <label><input name="active" type="checkbox"> Attiva</label>
          <label>Poltrone in ordine <select name="chairs" multiple required></select></label>
          <label>Poltrona da spostare <select name="chairToMove"></select></label>
          <button type="button" data-direction="-1">Sposta su</button>
          <button type="button" data-direction="1">Sposta giù</button>
          <label>Operatori <select name="people" multiple required></select></label>
          <fieldset data-card-fields><legend>Campi della scheda in griglia</legend></fieldset>
          <button type="submit">Salva</button>
        </fieldset>
      </form>
      <p class="feedback" role="status" hidden></p>
    </details>
    <details class="price-tools" id="studio-agenda-preferences">
      <summary>Preferenze dell’agenda</summary>
      <form class="agenda-views">
        <fieldset>
          <label>Durata predefinita (minuti) <input name="defaultDuration" type="number" min="5" max="540" step="5" required></label>
          <label>Ora di scorrimento iniziale <input name="scrollStart" type="time"></label>
          <label><input name="warnOutsideHours" type="checkbox"> Avvisa fuori orario di apertura</label>
          <label><input name="showBroken" type="checkbox"> Mostra visite disdette in griglia</label>
          <label><input name="useColor" type="checkbox"> Usa un colore per le visite completate</label>
          <label>Colore delle visite completate <input name="completedColor" type="color"></label>
          <label>Primo giorno della settimana <select name="weekStartsOn">
            <option value="monday">Lunedì</option><option value="sunday">Domenica</option>
          </select></label>
          <button type="submit">Salva</button>
        </fieldset>
      </form>
      <p class="feedback" role="status" hidden></p>
    </details>`);
  const views = container.querySelector('#studio-agenda-views');
  const preferences = container.querySelector('#studio-agenda-preferences');
  const fields = views.querySelector('form').elements;
  const prefs = preferences.querySelector('form').elements;
  const viewPath = '/api/tables/agenda-views';
  const preferencePath = '/api/tables/agenda-preferences';
  const defaultFields = ['patient', 'type', 'note', 'provider', 'badges'];
  let records = [];
  let chairs = [];
  let people = [];
  let currentPreferences;
  const cardInputs = Object.entries(cardLabels).map(([id, label]) => {
    const wrapper = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = id;
    wrapper.append(input, ' ' + t(label));
    views.querySelector('[data-card-fields]').append(wrapper);
    return input;
  });

  function showView() {
    const view = records.find(item => item.id === fields.record.value);
    fields.name.value = view?.name ?? '';
    fields.position.value = view?.position ?? 1;
    fields.minutesPerRow.value = view?.minutesPerRow ?? 5;
    fields.active.checked = view?.active ?? true;
    const ids = view?.operatoryIds ?? [];
    const ordered = [...ids.map(id => chairs.find(chair => chair.id === id)).filter(Boolean), ...chairs.filter(chair => !ids.includes(chair.id))];
    fields.chairs.replaceChildren(...ordered.map(chair => new Option(chair.name, chair.id, false, ids.includes(chair.id))));
    fields.chairToMove.replaceChildren(...ordered.map(chair => new Option(chair.name, chair.id)));
    fields.people.replaceChildren(...people.map(person => new Option(person.name, person.id, false, view?.providerIds.includes(person.id))));
    for (const input of cardInputs) input.checked = (view?.cardFields ?? defaultFields).includes(input.value);
  }

  function showViews(list, selected) {
    records = list;
    fields.record.replaceChildren(new Option(t('Nuova vista'), ''), ...records.map(view =>
      new Option(view.active ? view.name : t('{0} (disattivata)', view.name), view.id)));
    if (selected) fields.record.value = selected;
    showView();
  }

  function showPreferences(value) {
    currentPreferences = value;
    prefs.defaultDuration.value = value.defaultDuration;
    prefs.scrollStart.value = value.scrollStart === null ? '' : timeOfDay(value.scrollStart);
    prefs.warnOutsideHours.checked = value.warnOutsideHours;
    prefs.showBroken.checked = value.showBroken;
    prefs.useColor.checked = value.completedColor !== null;
    prefs.completedColor.value = value.completedColor ?? '#378057';
    prefs.weekStartsOn.value = value.weekStartsOn;
  }

  function bind(section, load, save) {
    const form = section.querySelector('form');
    const controls = form.querySelector('fieldset');
    const feedback = section.querySelector('[role="status"]');
    let busy = false;
    let loaded = false;
    controls.disabled = true;
    async function run(operation, writing) {
      if (busy) return;
      busy = true;
      controls.disabled = true;
      feedback.hidden = true;
      try {
        await operation();
        loaded = true;
        if (writing) {
          feedback.textContent = t('Impostazioni salvate.');
          feedback.hidden = false;
          onChange?.();
        }
      } catch (error) {
        feedback.textContent = error.message;
        feedback.hidden = false;
      } finally {
        busy = false;
        controls.disabled = !loaded || !writable;
      }
    }
    section.addEventListener('toggle', () => { if (section.open) run(load, false); });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (writable && loaded) run(save, true);
    });
  }

  fields.record.addEventListener('change', showView);
  for (const button of views.querySelectorAll('[data-direction]')) button.addEventListener('click', () => {
    const direction = Number(button.dataset.direction);
    const id = fields.chairToMove.value;
    for (const select of [fields.chairs, fields.chairToMove]) {
      const option = [...select.options].find(item => item.value === id);
      const neighbor = direction < 0 ? option?.previousElementSibling : option?.nextElementSibling;
      if (!neighbor) continue;
      const selected = option.selected;
      if (direction < 0) neighbor.before(option);
      else neighbor.after(option);
      option.selected = selected;
    }
    fields.chairToMove.value = id;
  });
  bind(views, async () => {
    const [result, operatories, providers] = await Promise.all([
      request(viewPath), request('/api/tables/operatories'), request('/api/tables/providers'),
    ]);
    chairs = operatories.operatories;
    people = providers.providers;
    showViews(result.studioViews, fields.record.value);
  }, async () => {
    const selected = records.find(view => view.id === fields.record.value);
    const { studioViews } = await request(viewPath, {
      method: 'PUT', body: {
        ...(selected && { id: selected.id, version: selected.version }),
        name: fields.name.value, position: fields.position.valueAsNumber, minutesPerRow: Number(fields.minutesPerRow.value),
        active: fields.active.checked, operatoryIds: [...fields.chairs.selectedOptions].map(option => option.value),
        providerIds: [...fields.people.selectedOptions].map(option => option.value),
        cardFields: cardInputs.filter(input => input.checked).map(input => input.value),
      },
    });
    showViews(studioViews, selected?.id);
  });
  bind(preferences, async () => showPreferences((await request(preferencePath)).preferences), async () => {
    const { preferences: updated } = await request(preferencePath, {
      method: 'PUT', body: {
        version: currentPreferences.version, defaultDuration: prefs.defaultDuration.valueAsNumber,
        scrollStart: prefs.scrollStart.value ? clockMinute(prefs.scrollStart.value) : null,
        warnOutsideHours: prefs.warnOutsideHours.checked, showBroken: prefs.showBroken.checked,
        completedColor: prefs.useColor.checked ? prefs.completedColor.value : null, weekStartsOn: prefs.weekStartsOn.value,
      },
    });
    showPreferences(updated);
  });
}
