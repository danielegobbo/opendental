import { locale, t, translateMarkup } from './i18n.mjs';
import { can } from './access.mjs';
import { definitionLabel } from './definitions.mjs';
import { mountPatientFields } from './patient-fields.mjs';
import { today } from './studio-zone.mjs';
import { viewedImage } from './image-view.mjs';

const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
const day = value => dayFormat.format(new Date(value.length === 10 ? value + 'T00:00:00Z' : value));
const planStatus = { accepted: 'Accettato', declined: 'Rifiutato' };

function create(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function action(text, label, run) {
  const button = create('button', text);
  button.type = 'button';
  if (label) button.setAttribute('aria-label', label);
  button.addEventListener('click', run);
  return button;
}

/** Età in anni compiuti alla data indicata. */
export function ageOn(birthDate, date) {
  return Number(date.slice(0, 4)) - Number(birthDate.slice(0, 4)) - (date.slice(5) < birthDate.slice(5) ? 1 : 0);
}

/**
 * Paziente in Cartella: informazioni, campi aggiuntivi, nota di trattamento, premedicazione, visite pianificate, piani e immagini,
 * con i comandi verso gli altri moduli. Ogni parte compare solo se il server la invia, secondo i permessi.
 */
export function mountClinicalSummary({ request, container, canWrite, links = {}, onCommunication, onExamSheets }) {
  container.innerHTML = translateMarkup(`
    <div class="clinical-card-head">
      <h3 id="clinical-summary-title">Paziente</h3>
      <div class="clinical-summary-links" role="group" aria-label="Comandi del paziente">
        <button type="button" data-link="exam">Schede di visita</button>
        <button type="button" data-link="ortho">Scheda ortodontica</button>
        <button type="button" data-link="consent">Raccogli consenso</button>
        <button type="button" data-link="communication">Nuova comunicazione</button>
      </div>
    </div>
    <p class="clinical-premedication" hidden></p>
    <p class="feedback" role="status" hidden></p>
    <div class="clinical-summary-columns">
      <div>
        <dl class="clinical-info"></dl>
        <div data-fields></div>
      </div>
      <form class="clinical-fields" data-care>
        <label for="clinical-treatment-note">Nota di trattamento</label>
        <textarea id="clinical-treatment-note" name="treatmentNote" rows="4" maxlength="2000"></textarea>
        <label class="clinical-check"><input name="premedication" type="checkbox"> Premedicazione necessaria</label>
        <label data-premedication hidden>Nota sulla premedicazione <input name="premedicationNote" maxlength="300"></label>
        <div class="patient-actions">
          <button class="primary" type="submit" disabled>Salva nota di trattamento</button>
          <button type="button" data-discard hidden>Scarta e ricarica</button>
        </div>
        <p class="feedback" role="status" hidden></p>
        <details data-care-history hidden><summary>Storico della nota di trattamento</summary><ul class="clinical-history"></ul></details>
      </form>
    </div>
    <div class="clinical-summary-lists">
      <section data-area="planned" aria-labelledby="clinical-planned-title">
        <div class="clinical-card-head"><h4 id="clinical-planned-title">Visite pianificate</h4>
          <button type="button" data-link="planned">Nuova visita pianificata</button></div>
        <ul class="clinical-history"></ul>
        <p class="clinical-empty">Nessuna visita pianificata.</p>
      </section>
      <section data-area="plans" aria-labelledby="clinical-plans-title">
        <div class="clinical-card-head"><h4 id="clinical-plans-title">Piani di cura</h4>
          <span><button type="button" data-link="plans">Apri i piani</button> <button type="button" data-link="newPlan">Nuovo piano</button></span></div>
        <ul class="clinical-history"></ul>
        <p class="clinical-empty">Nessun piano registrato.</p>
      </section>
      <section data-area="images" aria-labelledby="clinical-images-title">
        <div class="clinical-card-head"><h4 id="clinical-images-title">Immagini</h4>
          <label>Cartella <select name="folder"></select></label></div>
        <ul class="clinical-images"></ul>
        <p class="clinical-empty">Nessuna immagine del paziente.</p>
      </section>
    </div>
    <dialog class="clinical-communication" aria-labelledby="clinical-communication-title">
      <h2 id="clinical-communication-title">Nuova comunicazione</h2>
      <form class="clinical-fields">
        <label>Canale <select name="channel">
          <option value="phone">Telefono</option><option value="email">E-mail</option><option value="sms">SMS</option>
          <option value="in-person">Di persona</option><option value="other">Altro</option></select></label>
        <label>Esito <select name="outcome">
          <option value="reached">Raggiunto</option><option value="no-response">Nessuna risposta</option>
          <option value="message-left">Messaggio lasciato</option><option value="other">Altro</option></select></label>
        <label>Nota del contatto <textarea name="note" rows="4" maxlength="1000"></textarea></label>
        <p class="feedback" role="status" hidden></p>
        <div class="dialog-actions">
          <button type="button" data-close>Chiudi</button>
          <button type="submit" class="primary">Registra contatto</button>
        </div>
      </form>
    </dialog>
    <dialog class="clinical-image-large" aria-labelledby="clinical-image-title">
      <h2 id="clinical-image-title"></h2>
      <div data-picture></div>
      <div class="dialog-actions"><button type="button" data-close>Chiudi</button></div>
    </dialog>`);

  const find = selector => container.querySelector(selector);
  const feedback = find(':scope > .feedback');
  const care = find('[data-care]');
  const careFeedback = care.querySelector('.feedback');
  const communication = find('.clinical-communication');
  const communicationForm = communication.querySelector('form');
  const large = find('.clinical-image-large');
  const folder = find('[name="folder"]');
  // I primi comandi passano nella colonna delle azioni: si tengono i riferimenti ai pulsanti, ovunque siano.
  const linkButtons = [...container.querySelectorAll('[data-link]')];
  const area = name => find(`[data-area="${name}"]`);
  const fields = mountPatientFields({ request, canWrite: can('patients:write'), location: 'clinical', container: find('[data-fields]'),
    onChange: links.patientChanged });
  let patient = null;
  let summary = null;
  let base = null;
  let token = 0;
  let saving = false;

  const path = () => '/api/patients/' + encodeURIComponent(patient.id);
  function say(target, text = '', error = false) {
    target.textContent = text;
    target.classList.toggle('error', error);
    target.hidden = !text;
  }

  const draft = () => ({ treatmentNote: care.elements.treatmentNote.value, premedication: care.elements.premedication.checked,
    premedicationNote: care.elements.premedication.checked ? care.elements.premedicationNote.value : '' });
  const dirty = () => Boolean(base) && Object.entries(draft()).some(([key, value]) => value !== base[key]);
  function updateCare() {
    care.querySelector('[data-premedication]').hidden = !care.elements.premedication.checked;
    care.querySelector('[type="submit"]').disabled = !canWrite || saving || !dirty();
  }
  function applyCare(value) {
    base = value;
    care.elements.treatmentNote.value = value.treatmentNote;
    care.elements.premedication.checked = value.premedication;
    care.elements.premedicationNote.value = value.premedicationNote;
    care.querySelector('[data-discard]').hidden = true;
  }
  // L'avviso segue il valore salvato, non la bozza; la bozza non salvata resta dopo un aggiornamento della scheda.
  function renderCare(value, { force = false } = {}) {
    if (force || !dirty()) applyCare(value);
    const alert = find('.clinical-premedication');
    alert.hidden = !value.premedication;
    alert.textContent = t('Premedicazione necessaria') + (value.premedicationNote ? ': ' + value.premedicationNote : '');
    const history = value.history ?? [];
    const box = find('[data-care-history]');
    box.hidden = !history.length;
    box.querySelector('ul').replaceChildren(...history.map(item => {
      const row = create('li');
      row.append(create('strong', day(item.recordedAt) + ' · ' + item.author), create('p', item.treatmentNote || '—', 'clinical-detail'));
      if (item.premedication) row.append(create('p', t('Premedicazione necessaria') + (item.premedicationNote ? ': ' + item.premedicationNote : ''), 'clinical-meta'));
      return row;
    }));
    updateCare();
  }

  function renderInfo({ info, insurance }) {
    const rows = [];
    if (info) {
      rows.push([t('Età'), info.birthDate ? t('{0} anni · nascita {1}', ageOn(info.birthDate, today()), day(info.birthDate)) : '—'],
        [t('Tipo di fatturazione'), info.billingTypeId ? definitionLabel('billing-type', info.billingTypeId, info.billingTypeId) : '—'],
        [t('Operatore di riferimento'), info.providers.join(' · ') || '—'],
        [t('Inviato da'), info.referredBy.join(' · ') || '—'],
        [t('Prima visita'), info.firstVisit ? day(info.firstVisit) : '—']);
    }
    if (insurance) rows.push([t('Assicurazioni'), insurance.map(item => [item.insurer, item.planName].filter(Boolean).join(' – ')).join(' · ') || t('Nessuna copertura attiva')]);
    find('.clinical-info').replaceChildren(...rows.flatMap(([name, value]) => [create('dt', name), create('dd', value)]));
  }

  function renderList(name, items, render) {
    const box = area(name);
    box.hidden = !items;
    if (!items) return;
    box.querySelector('ul').replaceChildren(...items.map(render));
    box.querySelector('ul').hidden = !items.length;
    box.querySelector('.clinical-empty').hidden = items.length > 0;
  }

  function plannedRow(visit) {
    const item = create('li');
    const name = [visit.typeName, t('{0} min', visit.minutes)].filter(Boolean).join(' · ');
    item.append(create('strong', name), create('p', [visit.planTitle && t('Piano: {0}', visit.planTitle), visit.note,
      t('Pianificata il {0}', day(visit.createdAt))].filter(Boolean).join(' · '), 'clinical-meta'));
    if (links.canPin?.()) {
      item.append(action(t('Nel pinboard'), t('Nel pinboard: {0}', name), () => {
        if (links.pin(visit)) say(feedback, t('Visita nel pinboard: apri l’Agenda per scegliere giorno e ora.'));
        else say(feedback, t('Il pinboard contiene già 20 voci: posane o togline qualcuna.'), true);
      }), ' ');
    }
    if (can('agenda:write')) {
      item.append(action(t('Togli dall’elenco'), t('Togli dall’elenco: {0}', name), async event => {
        event.currentTarget.disabled = true;
        try {
          await request('/api/agenda/planned-visits/' + encodeURIComponent(visit.id), { method: 'PATCH', body: { removed: true, version: visit.version } });
          await refresh();
          say(feedback, t('Visita pianificata tolta dall’elenco.'));
        } catch (error) {
          await refresh();
          say(feedback, error.message, true);
        }
      }));
    }
    return item;
  }

  function planRow(plan) {
    const item = create('li');
    item.append(create('strong', plan.title), create('p', [t(planStatus[plan.status] ?? 'Proposto'), day(plan.createdAt),
      t('Prestazioni eseguite: {0} di {1}', plan.completed, plan.lines), euro.format(plan.totalCents / 100)].join(' · '), 'clinical-meta'));
    return item;
  }

  function renderImages() {
    const images = summary.images;
    if (images) {
      const present = [...new Set(images.map(image => image.folder))];
      const chosen = present.includes(folder.value) ? folder.value : '';
      folder.replaceChildren(new Option(t('Tutte'), ''), ...present.map(id => new Option(definitionLabel('document-folder', id, t('Altro')), id)));
      folder.value = chosen;
    }
    renderList('images', images?.filter(image => !folder.value || image.folder === folder.value), image => {
      const item = create('li');
      const source = path() + '/documents/' + encodeURIComponent(image.id) + '?preview=1';
      const open = action(undefined, t('Ingrandisci {0}', image.name), () => {
        find('#clinical-image-title').textContent = image.name;
        large.querySelector('[data-picture]').replaceChildren(viewedImage(source, image.description || image.name, image.view, { largest: 2400 }));
        large.showModal();
      });
      open.append(viewedImage(source, '', image.view, { largest: 240 }), create('span', [day(image.date), definitionLabel('document-folder', image.folder, t('Altro'))].join(' · ')));
      item.append(open);
      return item;
    });
  }

  function render() {
    renderCare(summary.care);
    renderInfo(summary);
    fields.render(patient, { fields: summary.fields ?? [] });
    renderList('planned', summary.planned, plannedRow);
    renderList('plans', summary.plans, planRow);
    renderImages();
    for (const button of linkButtons) {
      const { link } = button.dataset;
      button.hidden = link === 'exam' ? !onExamSheets : link === 'communication' ? !can('recalls:write') : !links.available?.(link);
    }
  }

  async function refresh() {
    const current = ++token;
    if (!patient) return;
    try {
      const next = await request(path() + '/clinical/summary');
      if (current !== token) return;
      summary = next;
      render();
    } catch (error) {
      if (current === token) say(feedback, error.message, true);
    }
  }

  folder.addEventListener('change', renderImages);
  for (const dialog of [communication, large]) dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  care.addEventListener('input', updateCare);
  care.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || !dirty()) return;
    const current = patient;
    saving = true;
    updateCare();
    say(careFeedback);
    try {
      const saved = await request(path() + '/clinical/summary', { method: 'PUT', body: { ...draft(), version: base.version } });
      if (current !== patient) return;
      summary.care = saved.care;
      renderCare(saved.care, { force: true });
      say(careFeedback, t('Nota di trattamento salvata.'));
    } catch (error) {
      if (current !== patient) return;
      care.querySelector('[data-discard]').hidden = error.status !== 409;
      say(careFeedback, error.message, true);
    } finally {
      saving = false;
      updateCare();
    }
  });
  care.querySelector('[data-discard]').addEventListener('click', async () => {
    applyCare(summary.care);
    say(careFeedback);
    await refresh();
  });

  communicationForm.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = communicationForm.querySelector('[type="submit"]');
    const { channel, outcome, note } = communicationForm.elements;
    submit.disabled = true;
    try {
      await request(path() + '/communications', { method: 'POST', body: { channel: channel.value, outcome: outcome.value, note: note.value } });
      communication.close();
      say(feedback, t('Contatto registrato.'));
      onCommunication?.();
    } catch (error) {
      say(communicationForm.querySelector('.feedback'), error.message, true);
    } finally {
      submit.disabled = false;
    }
  });

  for (const button of linkButtons) button.addEventListener('click', async () => {
    const { link } = button.dataset;
    if (!patient) return;
    say(feedback);
    if (link === 'exam') return void onExamSheets();
    if (link === 'communication') {
      communicationForm.reset();
      say(communicationForm.querySelector('.feedback'));
      communication.showModal();
      return;
    }
    try {
      await links.open(link, patient);
    } catch (error) {
      say(feedback, error.message, true);
      feedback.scrollIntoView({ block: 'center' });
    }
  });

  return {
    refresh,
    async select(next) {
      patient = next;
      token += 1;
      summary = null;
      base = null;
      folder.replaceChildren();
      for (const dialog of [communication, large]) if (dialog.open) dialog.close();
      large.querySelector('[data-picture]').replaceChildren();
      say(feedback);
      say(careFeedback);
      await refresh();
    },
  };
}
