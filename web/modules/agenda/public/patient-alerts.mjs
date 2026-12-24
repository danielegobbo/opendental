import { bindDefinitions, definitionColor, definitionLabel } from './definitions.mjs';
import { t } from './i18n.mjs';

const svgNs = 'http://www.w3.org/2000/svg';
// Icone decorative a 16 px: croce per il medico, triangolo per l’attenzione, «i» per l’informazione.
const severityIcons = {
  medical: ['M8 1.5a6.5 6.5 0 1 1 0 13a6.5 6.5 0 0 1 0-13Z', 'M8 4.5v7M4.5 8h7'],
  warning: ['M8 1.8 15 14H1Z', 'M8 6v3.6M8 11.4v.1'],
  info: ['M8 1.5a6.5 6.5 0 1 1 0 13a6.5 6.5 0 0 1 0-13Z', 'M8 7.2v4.3M8 4.6v.1'],
};

function severityIcon(severity) {
  const svg = document.createElementNS(svgNs, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.classList.add('patient-alerts__icon');
  for (const d of severityIcons[severity] ?? severityIcons.info) {
    const path = document.createElementNS(svgNs, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

// Avvisi della scheda: elenco evidenziato sotto i dati anagrafici, con aggiunta e archiviazione. La barra del paziente li
// ripete in sola lettura, così restano visibili in ogni modulo.
export function mountPatientAlerts({ request, canWrite }) {
  const box = document.querySelector('#patient-alerts');
  const list = box.querySelector('ul');
  const mirror = document.querySelector('#patient-bar-alerts');
  const form = box.querySelector('form');
  const feedback = box.querySelector('.feedback');
  form.hidden = !canWrite;
  bindDefinitions(form.elements.severity, 'alert-category');
  let patientId = null;
  let token = 0;

  // Come nuovo avviso si propone la categoria Informazione, riservata e quindi sempre attiva.
  function resetForm() {
    form.reset();
    form.elements.severity.value = 'info';
  }

  function show(message = '', error = false) {
    feedback.textContent = message;
    feedback.classList.toggle('error', error);
    feedback.hidden = !message;
  }

  function render(alerts) {
    list.replaceChildren(...alerts.map(alert => {
      const item = document.createElement('li');
      item.dataset.severity = alert.severity;
      const label = document.createElement('strong');
      label.className = 'patient-alerts__badge';
      const name = document.createElement('span');
      name.textContent = definitionLabel('alert-category', alert.severity, t('Informazione'));
      const icon = severityIcon(alert.severity);
      // Il colore della categoria va su icona e bordo: il testo resta leggibile con qualsiasi scelta.
      const color = definitionColor('alert-category', alert.severity);
      if (color) icon.style.color = item.style.borderColor = color;
      label.append(icon, name);
      const text = document.createElement('span');
      text.className = 'patient-alerts__text';
      text.textContent = alert.text;
      item.append(label, text);
      if (canWrite) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = t('Archivia');
        remove.setAttribute('aria-label', t('Archivia avviso {0}', alert.text));
        remove.addEventListener('click', () => send('/' + alert.id, { method: 'PATCH', body: { version: alert.version } }, t('Avviso archiviato.')));
        item.append(remove);
      }
      return item;
    }));
    list.hidden = alerts.length === 0;
    mirror.replaceChildren(...[...list.children].map(item => {
      const copy = item.cloneNode(true);
      copy.querySelector('button')?.remove();
      return copy;
    }));
    mirror.hidden = list.hidden;
  }

  async function send(suffix, options, message) {
    const current = patientId;
    if (!current) return;
    try {
      const { alerts } = await request('/api/patients/' + encodeURIComponent(current) + '/alerts' + suffix, options);
      if (current !== patientId) return;
      render(alerts);
      show(message ?? '');
      return true;
    } catch (error) {
      if (current === patientId) show(error.message, true);
      return false;
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const text = form.elements.text.value;
    if (await send('', { method: 'POST', body: { text, severity: form.elements.severity.value } }, t('Avviso aggiunto.'))) resetForm();
  });

  return {
    async select(id) {
      const current = ++token;
      patientId = id;
      show();
      resetForm();
      list.replaceChildren();
      mirror.replaceChildren();
      mirror.hidden = true;
      box.hidden = !id;
      if (!id) return;
      try {
        const { alerts } = await request('/api/patients/' + encodeURIComponent(id) + '/alerts');
        if (current === token) render(alerts);
      } catch {
        if (current !== token) return;
        box.hidden = true;
        // Un avviso medico non letto non deve sembrare assente.
        const item = document.createElement('li');
        item.dataset.severity = 'warning';
        item.textContent = t('Avvisi non disponibili: riapri la scheda.');
        mirror.replaceChildren(item);
        mirror.hidden = false;
      }
    },
  };
}
