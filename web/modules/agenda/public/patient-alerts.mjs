import { t } from './i18n.mjs';

const severityLabels = { medical: 'Medico', warning: 'Attenzione', info: 'Informazione' };

// Avvisi della scheda: elenco evidenziato sotto i dati anagrafici, con aggiunta e archiviazione.
export function mountPatientAlerts({ request, canWrite }) {
  const box = document.querySelector('#patient-alerts');
  const list = box.querySelector('ul');
  const form = box.querySelector('form');
  const feedback = box.querySelector('.feedback');
  form.hidden = !canWrite;
  let patientId = null;
  let token = 0;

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
      label.textContent = t(severityLabels[alert.severity]) + ': ';
      item.append(label, alert.text);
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
    if (await send('', { method: 'POST', body: { text, severity: form.elements.severity.value } }, t('Avviso aggiunto.'))) form.reset();
  });

  return {
    async select(id) {
      const current = ++token;
      patientId = id;
      show();
      form.reset();
      list.replaceChildren();
      box.hidden = !id;
      if (!id) return;
      try {
        const { alerts } = await request('/api/patients/' + encodeURIComponent(id) + '/alerts');
        if (current === token) render(alerts);
      } catch {
        if (current === token) box.hidden = true;
      }
    },
  };
}
