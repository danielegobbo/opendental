import { t } from './i18n.mjs';
import { can } from './access.mjs';

export function mountAppointmentTreatment({ dialog, request, onChanged }) {
  const patient = dialog.querySelector('#visit-treatment-patient');
  const plan = dialog.querySelector('#visit-treatment-plan');
  const lines = dialog.querySelector('#visit-treatment-lines');
  const save = dialog.querySelector('#visit-treatment-save');
  const complete = dialog.querySelector('#visit-treatment-complete');
  const close = dialog.querySelector('#visit-treatment-close');
  const feedback = dialog.querySelector('#visit-treatment-feedback');
  const insurance = dialog.querySelector('#visit-treatment-insurance');
  const extrasBox = dialog.querySelector('#visit-treatment-extras');
  const code = dialog.querySelector('#visit-treatment-code');
  const toothInput = dialog.querySelector('#visit-treatment-tooth');
  const surfacesInput = dialog.querySelector('#visit-treatment-surfaces');
  const add = dialog.querySelector('#visit-treatment-add');
  const extraList = dialog.querySelector('#visit-treatment-extra-list');
  let extras = [];
  let proposed = false;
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
    const planned = linked ? selectedPositions().length : 0;
    complete.hidden = !can('workflow:complete');
    complete.disabled = busy || !open || planned + extras.length === 0 || complete.hidden;
    extrasBox.disabled = busy || !open || !detail?.catalog?.length;
    add.disabled = extrasBox.disabled || !code.value;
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
      const description = t(line.label ?? line.code) + (line.tooth ? t(' · Dente ') + line.tooth + (line.surfaces ? ' ' + line.surfaces : '') : '');
      label.append(input, description + ' × ' + line.quantity);
      return label;
    }));
    lines.hidden = !current;
    updateControls();
  }

  // Prestazioni aggiunte dal listino: compaiono in Cartella da addebitare, come quelle inserite direttamente.
  function renderExtras() {
    const labels = new Map((detail?.catalog ?? []).map(item => [item.code, item.label]));
    extraList.replaceChildren(...extras.map((item, index) => {
      const row = document.createElement('li');
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = t('Rimuovi');
      remove.addEventListener('click', () => {
        extras.splice(index, 1);
        renderExtras();
      });
      row.append(t(labels.get(item.code) ?? item.code) + (item.tooth ? t(' · Dente ') + item.tooth : '')
        + (item.surfaces ? ' ' + item.surfaces : '') + ' ', remove);
      return row;
    }));
    updateControls();
  }

  function render(data) {
    detail = data;
    const warnings = can('insurance:read') ? data.insuranceWarnings ?? [] : [];
    insurance.replaceChildren();
    insurance.hidden = !warnings.length;
    if (warnings.length) {
      const heading = document.createElement('strong');
      heading.textContent = t('Avvisi assicurativi');
      const list = document.createElement('ul');
      for (const { code, reason, insurer } of warnings) {
        const item = document.createElement('li');
        item.textContent = [code, insurer, t(reason)].join(' · ');
        list.append(item);
      }
      insurance.append(heading, list);
    }
    if (data.catalog && code.options.length !== data.catalog.length) {
      code.replaceChildren(...data.catalog.map(item => new Option(t(item.label) + ' · ' + item.code, item.code)));
    }
    plan.replaceChildren(new Option(t('Nessun piano collegato'), ''),
      ...data.plans.map(item => new Option(item.title, item.id)));
    plan.value = data.planId ?? '';
    // Prestazioni predefinite del tipo (G02): proposte una volta all'apertura, si possono togliere.
    if (!proposed && data.typeProcedures?.length) {
      proposed = true;
      extras = data.typeProcedures.map(item => ({ code: item }));
      renderExtras();
    }
    renderLines();
    showMessage(data.status === 'scheduled' && !data.plans.length
      ? t('Nessun piano accettato: aggiungi le prestazioni eseguite dal listino.') : '');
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
    insurance.hidden = true;
    insurance.replaceChildren();
    plan.replaceChildren();
    lines.replaceChildren();
    lines.hidden = true;
    extras = [];
    proposed = false;
    extraList.replaceChildren();
    toothInput.value = '';
    surfacesInput.value = '';
    patient.textContent = appointment.patientName;
    dialog.showModal();
    showMessage(t('Caricamento dei piani…'));
    return perform(async () => render(await request(endpoint)));
  }

  plan.addEventListener('change', renderLines);
  code.addEventListener('change', updateControls);
  add.addEventListener('click', () => {
    const tooth = toothInput.value.trim();
    const surfaces = [...new Set(surfacesInput.value.toUpperCase().replace(/[^MODBLVP]/g, ''))].join('');
    if ((tooth && !/^[1-8][1-8]$/.test(tooth)) || (surfaces && !tooth)) {
      showMessage(t('Indica un dente FDI valido; le superfici richiedono il dente.'), true);
      toothInput.focus();
      return;
    }
    extras.push({ code: code.value, ...(tooth && { tooth }), ...(surfaces && { surfaces }) });
    toothInput.value = '';
    surfacesInput.value = '';
    showMessage('');
    renderExtras();
  });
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
    const linked = Boolean(plan.value) && plan.value === detail.planId;
    const body = { version: detail.version, positions: linked ? selectedPositions() : [], procedures: extras };
    render(await request(endpoint + '/complete', { method: 'POST', body }));
    extras = [];
    renderExtras();
    showMessage(t('Appuntamento completato. Le prestazioni sono in cartella e pronte per l’addebito.'));
    onChanged(true);
  }));

  return { open };
}
