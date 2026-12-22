import { locale, t, translateMarkup } from './i18n.mjs';
import { formatCents } from './agenda-production.mjs';

const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });

// Valore leggibile di un campo aggiuntivo, condiviso con il foglio dell'appuntamento.
export function fieldText(field) {
  if (field.value === null || field.value === undefined || field.value === '') return '';
  if (field.type === 'bool') return field.value ? t('Sì') : t('No');
  if (field.type === 'date') return dayFormat.format(new Date(field.value + 'T00:00:00Z'));
  if (field.type === 'currency') return formatCents(field.value);
  return String(field.value);
}

// Riga «Campi aggiuntivi» per Contabilità e Piano di cura: nome e valore dei campi compilati per quel luogo.
export function fieldsLine(fields = []) {
  const parts = fields.map(field => field.name + ': ' + fieldText(field)).filter(Boolean);
  return parts.length ? t('Campi aggiuntivi: {0}', parts.join(' · ')) : '';
}

// Campi aggiuntivi nella scheda del paziente o in Cartella (PatFields): elenco dei valori e modifica secondo il tipo.
export function mountPatientFields({ request, canWrite, location = 'patient', container, onChange }) {
  const box = document.createElement('details');
  box.id = location === 'patient' ? 'patient-fields' : location + '-patient-fields';
  box.open = Boolean(container);
  box.hidden = true;
  box.innerHTML = translateMarkup(`
    <summary>Campi aggiuntivi</summary>
    <dl class="patient-field-values"></dl>
    <form class="fields" hidden>
      <div data-inputs></div>
      <div class="patient-actions"><button type="submit">Salva campi aggiuntivi</button> <button type="button" data-cancel>Annulla</button></div>
    </form>
    <button type="button" data-edit hidden>Modifica campi aggiuntivi</button>
    <p class="feedback" role="status" hidden></p>`);
  if (container) container.append(box);
  else (document.querySelector('#patient-extras') ?? document.querySelector('#patient-changes')).before(box);
  const values = box.querySelector('dl');
  const form = box.querySelector('form');
  const inputs = form.querySelector('[data-inputs]');
  const editButton = box.querySelector('[data-edit]');
  const feedback = box.querySelector('.feedback');
  let patientId = null;
  let fields = [];
  let busy = false;

  function show(text = '', error = false) {
    feedback.textContent = text;
    feedback.classList.toggle('error', error);
    feedback.hidden = !text;
  }

  function control(field) {
    const label = document.createElement('label');
    let input;
    if (field.type === 'list') {
      input = document.createElement('select');
      input.append(new Option(t('Nessun valore'), ''), ...field.choices.map(choice => new Option(choice, choice)));
      // Una scelta tolta dalle definizioni resta selezionabile finché la scheda la usa.
      if (field.value && !field.choices.includes(field.value)) input.append(new Option(field.value, field.value));
      input.value = field.value ?? '';
    } else {
      input = document.createElement('input');
      if (field.type === 'bool') {
        input.type = 'checkbox';
        input.checked = field.value === true;
      } else if (field.type === 'date') {
        input.type = 'date';
        input.value = field.value ?? '';
      } else if (field.type === 'currency') {
        input.type = 'number';
        input.step = '0.01';
        input.value = field.value === null ? '' : (field.value / 100).toFixed(2);
      } else {
        input.maxLength = 500;
        input.value = field.value ?? '';
      }
    }
    input.name = field.id;
    if (field.type === 'bool') label.append(input, ' ' + field.name);
    else label.append(field.name + ' ', input);
    return label;
  }

  function read(field) {
    const input = form.elements.namedItem(field.id);
    if (field.type === 'bool') return input.checked;
    if (field.type === 'currency') return input.value === '' ? '' : Math.round(Number(input.value) * 100);
    return input.value;
  }

  function renderValues() {
    const filled = fields.filter(field => fieldText(field));
    values.replaceChildren(...filled.flatMap(field => {
      const term = document.createElement('dt');
      term.textContent = field.name;
      const detail = document.createElement('dd');
      detail.textContent = fieldText(field);
      return [term, detail];
    }));
    if (!filled.length) {
      const empty = document.createElement('dd');
      empty.textContent = t('Nessun campo aggiuntivo compilato.');
      values.append(empty);
    }
  }

  editButton.addEventListener('click', () => {
    inputs.replaceChildren(...fields.map(control));
    form.hidden = false;
    editButton.hidden = true;
    inputs.querySelector('input, select')?.focus();
  });
  form.querySelector('[data-cancel]').addEventListener('click', () => {
    form.hidden = true;
    editButton.hidden = !canWrite;
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!patientId || busy) return;
    const id = patientId;
    busy = true;
    show();
    try {
      const body = {
        values: Object.fromEntries(fields.map(field => [field.id, read(field)])),
        expected: Object.fromEntries(fields.map(field => [field.id, field.value])),
      };
      const result = await request('/api/patients/' + id + '/fields', { method: 'PUT', body });
      if (id !== patientId) return;
      fields = result.fields.filter(field => field.locations.includes(location));
      form.hidden = true;
      editButton.hidden = !canWrite;
      renderValues();
      show(result.changed.length ? t('Campi aggiuntivi salvati.') : t('Nessuna modifica.'));
      if (result.changed.length) onChange?.();
    } catch (error) {
      if (id === patientId) show(error.message, true);
    } finally {
      busy = false;
    }
  });

  return {
    render(patient, profile) {
      patientId = patient?.id ?? null;
      fields = profile?.fields ?? [];
      box.hidden = !patient || Boolean(patient.mergedAt) || !fields.length;
      form.hidden = true;
      editButton.hidden = !canWrite || Boolean(patient?.archivedAt);
      show();
      renderValues();
    },
  };
}
