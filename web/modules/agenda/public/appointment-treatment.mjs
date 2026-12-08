import { t } from './i18n.mjs';

export function mountAppointmentTreatment({ dialog, request, onChanged }) {
  const patient = dialog.querySelector('#visit-treatment-patient');
  const plan = dialog.querySelector('#visit-treatment-plan');
  const lines = dialog.querySelector('#visit-treatment-lines');
  const save = dialog.querySelector('#visit-treatment-save');
  const complete = dialog.querySelector('#visit-treatment-complete');
  const close = dialog.querySelector('#visit-treatment-close');
  const feedback = dialog.querySelector('#visit-treatment-feedback');
  let endpoint;
  let detail;
  let busy = false;

  function showMessage(message = '', error = false) {
    feedback.textContent = message;
    feedback.hidden = !message;
    feedback.classList.toggle('error', error);
  }

  function selectedPositions() {
    return [...lines.querySelectorAll('input:checked')].map(input => Number(input.value));
  }

  function updateControls() {
    const open = detail?.status === 'scheduled';
    const linked = Boolean(plan.value) && plan.value === detail?.planId;
    plan.disabled = busy || !open || !detail?.plans.length;
    lines.disabled = busy || !open || !linked;
    save.disabled = busy || !open || (plan.value || null) === detail?.planId;
    complete.disabled = busy || !open || !linked || selectedPositions().length === 0;
    close.disabled = busy;
  }

  function renderLines() {
    const current = detail?.plans.find(item => item.id === plan.value);
    lines.replaceChildren(...(current?.lines ?? []).map(line => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.value = String(line.position);
      input.checked = true;
      const description = t(line.label ?? line.code) + (line.tooth ? t(' · Dente ') + line.tooth : '');
      label.append(input, description + ' × ' + line.quantity);
      return label;
    }));
    lines.hidden = !current;
    updateControls();
  }

  function render(data) {
    detail = data;
    plan.replaceChildren(new Option(t('Nessun piano collegato'), ''),
      ...data.plans.map(item => new Option(item.title, item.id)));
    plan.value = data.planId ?? '';
    renderLines();
    showMessage(data.status === 'scheduled' && !data.plans.length
      ? t('Nessun piano accettato disponibile per questo appuntamento.') : '');
  }

  async function perform(operation) {
    if (busy) return;
    busy = true;
    updateControls();
    try {
      await operation();
    } catch (error) {
      showMessage(error.message, true);
    } finally {
      busy = false;
      updateControls();
    }
  }

  function open(appointment) {
    if (busy || dialog.open) return;
    endpoint = '/api/agenda/' + encodeURIComponent(appointment.id) + '/treatment';
    detail = null;
    plan.replaceChildren();
    lines.replaceChildren();
    lines.hidden = true;
    patient.textContent = appointment.patientName;
    dialog.showModal();
    showMessage(t('Caricamento dei piani…'));
    return perform(async () => render(await request(endpoint)));
  }

  plan.addEventListener('change', renderLines);
  lines.addEventListener('change', updateControls);
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  save.addEventListener('click', () => perform(async () => {
    const body = { version: detail.version, planId: plan.value || null };
    render(await request(endpoint, { method: 'POST', body }));
    showMessage(t('Collegamento del piano aggiornato.'));
    onChanged(false);
  }));
  complete.addEventListener('click', () => perform(async () => {
    const body = { version: detail.version, positions: selectedPositions() };
    render(await request(endpoint + '/complete', { method: 'POST', body }));
    showMessage(t('Appuntamento completato. Le prestazioni sono in cartella e pronte per l’addebito.'));
    onChanged(true);
  }));

  return { open };
}
