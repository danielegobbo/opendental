import { locale, t } from './i18n.mjs';
import { localDate, zonedFormat } from './studio-zone.mjs';

const endpoint = '/api/agenda/insurance-verification';
const statuses = { verified: 'Verificata', review: 'Da ricontrollare', invalid: 'Non valida' };
const description = coverage => [coverage.insurer, coverage.plan, t(statuses[coverage.verificationStatus]),
  coverage.verifiedOn].filter(Boolean).join(' · ');

export function mountAppointmentInsurance({ request, allowed, date }) {
  const panel = document.querySelector('#appointment-insurance');
  const message = panel.querySelector('[role=status]');
  const selects = [...panel.querySelectorAll('select')];
  let context;
  let loading = 0;
  let dirty = false;
  let ready = false;

  async function load() {
    const serial = ++loading;
    const { appointment, patientId, writable } = context;
    const day = context.trackDate ? date.value : localDate(appointment.startMinute);
    const previous = ready || dirty ? selects.map(select => select.value) : null;
    ready = false;
    for (const select of selects) select.disabled = true;
    if (!day) return;
    message.textContent = t('Caricamento…');
    try {
      const [{ coverages }, { appointment: saved }] = await Promise.all([
        request('/api/patients/' + encodeURIComponent(patientId) + '/insurance?include=appointment&date=' + encodeURIComponent(day)),
        appointment && !appointment.insurance
          ? request('/api/agenda/' + encodeURIComponent(appointment.id) + '?include=insurance')
          : { appointment },
      ]);
      if (serial !== loading) return;
      const choices = dirty ? previous : saved
        ? [saved.insurance?.primary?.id, saved.insurance?.secondary?.id]
        : coverages.slice(0, 2).map(coverage => coverage.id);
      selects.forEach((select, index) => {
        select.replaceChildren(new Option(t('Nessuna copertura'), ''),
          ...coverages.map(coverage => new Option(description(coverage), coverage.id)));
        select.value = coverages.some(coverage => coverage.id === choices?.[index]) ? choices[index] : '';
        select.disabled = !writable;
      });
      ready = true;
      message.textContent = '';
    } catch (error) {
      if (serial === loading) message.textContent = error.message;
    }
  }

  date.addEventListener('change', () => { if (context?.writable || context?.trackDate) load(); });
  selects.forEach((select, index) => select.addEventListener('change', () => {
    dirty = true;
    const other = selects[1 - index];
    if (select.value && other.value === select.value) other.value = '';
  }));
  return {
    show(appointment, patientId, mode) {
      ++loading;
      dirty = ready = false;
      context = null;
      panel.hidden = !patientId || !allowed.has('insurance:read') || !['create', 'move', 'history'].includes(mode);
      if (panel.hidden) return;
      selects.forEach(select => select.replaceChildren());
      context = { appointment, patientId, writable: mode !== 'history' && allowed.has('insurance:write'), trackDate: mode !== 'history' };
      load();
    },
    selection() {
      if (!dirty) return {};
      if (!ready) throw new Error(t('Attendi il caricamento delle coperture.'));
      return { insurance: { primaryId: selects[0].value || null, secondaryId: selects[1].value || null } };
    },
  };
}

export function mountInsuranceVerification({ request, allowed, onSaved }) {
  const open = document.querySelector('#insurance-verification-open');
  const dialog = document.querySelector('#insurance-verification-dialog');
  const filters = dialog.querySelector('form');
  const results = dialog.querySelector('ul');
  const feedback = dialog.querySelector('[role=status]');
  let search = 0;

  function verificationForm(coverage) {
    const form = document.createElement('form');
    form.className = 'dialog-actions';
    const outcome = document.createElement('select');
    outcome.setAttribute('aria-label', t('Esito'));
    outcome.replaceChildren(...Object.entries(statuses).map(([value, label]) => new Option(t(label), value)));
    outcome.value = coverage.verificationStatus;
    const note = document.createElement('input');
    note.setAttribute('aria-label', t('Nota'));
    note.placeholder = t('Nota');
    note.maxLength = 500;
    note.value = coverage.verificationNote;
    const save = document.createElement('button');
    save.textContent = t('Registra verifica');
    const quick = document.createElement('button');
    quick.type = 'button';
    quick.textContent = t('Segna verificata');
    async function record(status) {
      quick.disabled = save.disabled = true;
      feedback.textContent = '';
      try {
        await request(endpoint, { method: 'POST', body: { coverageId: coverage.id, version: coverage.version, status, note: note.value } });
        await load();
        await onSaved();
      } catch (error) {
        feedback.textContent = error.message;
      } finally {
        quick.disabled = save.disabled = false;
      }
    }
    quick.addEventListener('click', () => record('verified'));
    form.addEventListener('submit', event => { event.preventDefault(); record(outcome.value); });
    form.append(outcome, note, save, quick);
    return form;
  }

  async function load() {
    const serial = ++search;
    results.replaceChildren();
    feedback.textContent = t('Caricamento…');
    try {
      const { appointments } = await request(endpoint + '?' + new URLSearchParams(new FormData(filters)));
      if (serial !== search) return;
      feedback.textContent = appointments.length ? '' : t('Nessuna copertura da verificare.');
      for (const visit of appointments) {
        const row = document.createElement('li');
        const title = document.createElement('strong');
        const format = zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' });
        title.textContent = visit.patientName + ' · ' + format.format(visit.startMinute * 60_000);
        row.append(title);
        for (const coverage of [visit.insurance.primary, visit.insurance.secondary].filter(item => item?.needsVerification)) {
          const label = document.createElement('p');
          label.textContent = [description(coverage), coverage.verificationNote].filter(Boolean).join(' · ');
          row.append(label);
          if (allowed.has('insurance:write')) row.append(verificationForm(coverage));
        }
        results.append(row);
      }
    } catch (error) {
      if (serial === search) feedback.textContent = error.message;
    }
  }

  open.addEventListener('click', () => { dialog.showModal(); load(); });
  filters.addEventListener('submit', event => { event.preventDefault(); load(); });
  return { show: () => { open.hidden = !allowed.has('agenda:read') || !allowed.has('insurance:read'); } };
}
