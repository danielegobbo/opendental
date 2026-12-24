import { bindDefinitions, definitionLabel, feeScheduleName, fillFeeSchedules } from './definitions.mjs';
import { locale, t } from './i18n.mjs';
import { degreeName, mountPatientHouseholds, mountPatientRelationships } from './patient-relationships.mjs';
import { mountPatientAlerts } from './patient-alerts.mjs';
import { mountPatientExtras, mountPatientStatusTool } from './patient-extras.mjs';
import { mountPatientFamilyLinks } from './patient-family-links.mjs';
import { mountPatientFields } from './patient-fields.mjs';
import { mountPatientMessages } from './communications.mjs';
import { zonedFormat } from './studio-zone.mjs';

// Appuntamenti nel fuso dello studio.
const dateTime = { format: value => zonedFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(value) };
const birthDate = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const euro = new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' });
const formatBirthDate = value => birthDate.format(new Date(value + 'T00:00:00Z'));

function fullName(patient) {
  return patient.firstName + ' ' + patient.lastName;
}

const fieldLabels = {
  firstName: 'Nome', lastName: 'Cognome', middleName: 'Secondo nome', preferredName: 'Nome preferito',
  title: 'Titolo', salutation: 'Saluto', birthDate: 'Data di nascita', sex: 'Sesso', preferredPronoun: 'Pronome preferito',
  phone: 'Cellulare', phoneHome: 'Telefono casa', phoneWork: 'Telefono lavoro', email: 'E-mail',
  additionalEmail1: 'E-mail aggiuntiva 1', additionalEmail2: 'E-mail aggiuntiva 2', additionalEmail3: 'E-mail aggiuntiva 3',
  reference: 'Numero scheda', address: 'Indirizzo', address2: 'Indirizzo riga 2', city: 'Città', province: 'Provincia',
  postalCode: 'Codice postale', country: 'Paese', addressNote: 'Note su indirizzo e telefono',
  preferredLanguage: 'Lingua di contatto', preferredContactChannel: 'Canale di contatto preferito',
  preferredConfirmationChannel: 'Canale preferito per le conferme', preferredRecallChannel: 'Canale preferito per i richiami',
  referralSource: 'Fonte di invio', consentSms: 'Consenso SMS', consentEmail: 'Consenso e-mail',
  consentMarketing: 'Comunicazioni promozionali', deceasedOn: 'Data del decesso', deceasedTime: 'Ora del decesso',
  firstVisit: 'Data della prima visita', arriveEarlyMinutes: 'Arrivo anticipato',
  billingTypeId: 'Tipo di fatturazione', primaryProviderId: 'Operatore primario', secondaryProviderId: 'Operatore secondario',
  feeScheduleId: 'Listino', photo: 'Foto del paziente', patientClassId: 'Classe del paziente', creditTypeId: 'Tipo di credito',
  siteId: 'Sede', schedulingRestricted: 'Prenotazione limitata', messageOptOuts: 'Messaggi rifiutati',
};
const consentLabels = { yes: 'dato', no: 'negato' };
const sexLabels = { female: 'Femmina', male: 'Maschio', other: 'Altro', unknown: 'Sconosciuto' };
const pronounLabels = { 'he-him': 'Lui (he/him)', 'she-her': 'Lei (she/her)', 'they-them': 'Loro (they/them)' };
const languages = { 'it-IT': 'Italiano', 'pt-AO': 'Português (Angola)', 'pt-PT': 'Português (Portugal)' };
const contactChannels = { phone: 'Telefono', email: 'E-mail', sms: 'SMS', 'in-person': 'Di persona' };

function contactPreference(channel, general, label) {
  if (channel) return t(label, t(contactChannels[channel]));
  return general ? t(label, t('{0} (canale generale)', t(contactChannels[general]))) : '';
}
const changeLabels = {
  created: 'Anagrafica creata', 'created-after-duplicate-check': 'Anagrafica creata dopo verifica duplicati',
  updated: 'Anagrafica aggiornata', 'updated-after-duplicate-check': 'Anagrafica aggiornata dopo verifica duplicati',
  archived: 'Paziente archiviato', reactivated: 'Paziente riattivato', inactivated: 'Paziente segnato come inattivo',
  'relationship-added': 'Collegamento aggiunto', 'relationship-updated': 'Collegamento aggiornato',
  'relationship-removed': 'Collegamento rimosso',
  'duplicate-linked': 'Scheda collegata come duplicato', 'duplicate-received': 'Duplicato collegato alla scheda',
  'merged-into': 'Scheda unita a un’altra', 'merge-received': 'Dati uniti da una scheda duplicata',
  'household-created': 'Nucleo familiare creato', 'household-joined': 'Aggiunta al nucleo familiare',
  'household-left': 'Rimozione dal nucleo familiare', 'household-updated': 'Nucleo familiare aggiornato',
  'household-contact-changed': 'Referente del nucleo aggiornato',
  'household-guarantor-changed': 'Garante del nucleo assegnato', 'household-moved': 'Spostamento in un altro nucleo familiare',
};

// Dati spostati dall'unione delle schede, per tabella dell'archivio.
const mergeLabels = {
  appointments: 'Appuntamenti', agenda_waitlist: 'Lista d’attesa', account_entries: 'Movimenti contabili',
  account_invoices: 'Fatture', account_payment_plans: 'Piani di pagamento', clinical_profiles: 'Anamnesi',
  clinical_notes: 'Note cliniche', clinical_procedures: 'Prestazioni', clinical_medications: 'Farmaci in uso',
  clinical_prescriptions: 'Prescrizioni', clinical_problems: 'Problemi clinici', clinical_teeth: 'Stato dei denti',
  clinical_care_notes: 'Nota di trattamento e premedicazione', clinical_exam_sheets: 'Schede di visita',
  clinical_tooth_layouts: 'Dentizione e movimenti dei denti', clinical_chart_marks: 'Disegni sull’odontogramma',
  clinical_tooth_events: 'Storico dei denti', perio_exams: 'Parodontogrammi', treatment_plans: 'Piani di cura',
  patient_documents: 'Documenti e immagini', patient_document_mounts: 'Montaggi radiografici',
  patient_consents: 'Consensi firmati', patient_insurance: 'Coperture assicurative', insurance_claims: 'Pratiche assicurative',
  patient_recalls: 'Richiami', patient_communications: 'Comunicazioni', patient_alerts: 'Avvisi',
  outbound_messages: 'Messaggi in uscita', patient_messages: 'Messaggi', online_booking_links: 'Link di prenotazione online',
  online_booking_requests: 'Richieste online',
  patient_relationships: 'Familiari, tutori e contatti', patient_household_members: 'Nucleo familiare',
  patient_photos: 'Foto del paziente',
};

/** Riga di riepilogo: nome, nascita, recapito e stati della scheda. */
export function patientSummary(patient, { name = true } = {}) {
  return [name && fullName(patient), patient.birthDate && formatBirthDate(patient.birthDate), patient.phone,
    patient.reference, patient.deceasedOn && t('Deceduto'), patient.archivedAt && t('Archiviato'),
    patient.inactive && t('Inattivo')].filter(Boolean).join(' · ');
}

const summary = patient => patientSummary(patient);

function message(element, value = '') {
  element.textContent = value;
  element.hidden = !value;
}

export function mountPatients({ request, canWrite, canMerge = false, canDelete = false, canArchive = false, messaging, onSelect, onAppointment, onRegistrationChanged, onModule,
  appointmentActions = () => [], onAppointmentAction = () => {} }) {
  const search = document.querySelector('#patient-search');
  const query = document.querySelector('#patient-query');
  const filter = document.querySelector('#patient-search-filter');
  const guarantor = document.querySelector('#patient-search-guarantor');
  const liveSearch = document.querySelector('#patient-search-live');
  const advancedFields = Object.fromEntries(['firstName', 'lastName', 'phone', 'address', 'city', 'postalCode', 'reference', 'birthDate', 'email',
    'invoice', 'billingTypeId', 'siteId', 'patientClassId'].map(key => [key, search.querySelector('[name="' + key + '"]')]));
  // Filtri per voce di Definizioni: comprese le voci disattivate, per ritrovare le schede che le usano ancora.
  for (const [key, category] of [['billingTypeId', 'billing-type'], ['siteId', 'studio-site'], ['patientClassId', 'patient-class']]) {
    bindDefinitions(advancedFields[key], category, { includeInactive: true });
  }
  const pagination = document.querySelector('#patient-pagination');
  const prev = document.querySelector('#patient-prev');
  const next = document.querySelector('#patient-next');
  const pageIndicator = document.querySelector('#patient-page');
  const searchStatus = document.querySelector('#patient-search-status');
  const results = document.querySelector('#patient-results');
  const name = document.querySelector('#patient-name');
  const details = document.querySelector('#patient-details');
  const context = document.querySelector('#patient-context');
  const recall = document.querySelector('#patient-recall');
  const insurance = document.querySelector('#patient-insurance');
  const balance = document.querySelector('#patient-balance');
  const actions = document.querySelector('#patient-profile-actions');
  const edit = document.querySelector('#edit-patient');
  const status = document.querySelector('#status-patient');
  const inactiveButton = document.querySelector('#inactive-patient');
  const primaryPanel = document.querySelector('#patient-primary');
  const primaryOpen = document.querySelector('#patient-primary-open');
  const review = document.querySelector('#patient-duplicates');
  const reviewStatus = document.querySelector('#patient-duplicate-status');
  const reviewList = document.querySelector('#patient-duplicates-list');
  const changes = document.querySelector('#patient-changes');
  const changeList = document.querySelector('#patient-change-list');
  const historyTitle = document.querySelector('#patient-history-title');
  const history = document.querySelector('#patient-history');
  const dialog = document.querySelector('#patient-dialog');
  const form = document.querySelector('#patient-form');
  const save = document.querySelector('#save-patient');
  const close = document.querySelector('#close-patient');
  const error = document.querySelector('#patient-form-error');
  const photoPanel = document.querySelector('#patient-photo-panel');
  const photoImage = document.querySelector('#patient-photo');
  const photoInput = document.querySelector('#patient-photo-input');
  const photoUploadLabel = document.querySelector('#patient-photo-upload-label');
  const photoRemove = document.querySelector('#patient-photo-remove');
  const photoFeedback = document.querySelector('#patient-photo-feedback');
  const billingTypes = bindDefinitions(form.elements.billingTypeId, 'billing-type');
  const referralSources = bindDefinitions(form.elements.referralSource, 'referral-source', { byName: true });
  const assignmentLists = [['preferredLanguage', 'patient-language'], ['patientClassId', 'patient-class'], ['creditTypeId', 'credit-type'],
    ['siteId', 'studio-site']].map(([key, category]) => [key, bindDefinitions(form.elements.namedItem(key), category)]);
  let requiredRules = [];
  let patientProviders = [];
  const patientOptions = request('/api/patients/options')
    .then(data => { patientProviders = data.providers ?? []; requiredRules = data.requiredFields ?? []; })
    .catch(() => {});
  function fillProviderSelect(select, current = '') {
    select.replaceChildren(new Option(t('Nessun operatore'), ''), ...patientProviders
      .filter(person => person.active || person.id === current)
      .map(person => new Option(person.active ? person.name : t('{0} (disattivato)', person.name), person.id)));
    select.value = current;
  }
  const providerName = id => patientProviders.find(person => person.id === id)?.name ?? '';
  function readFileBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
      reader.onerror = () => reject(new Error(t('Lettura del file non riuscita.')));
      reader.readAsDataURL(file);
    });
  }
  const duplicatePanel = document.querySelector('#patient-duplicate-check');
  const duplicateList = duplicatePanel.querySelector('ul');
  const confirmDuplicate = document.querySelector('#patient-confirm-duplicate');
  const statusDialog = document.querySelector('#patient-status-dialog');
  const statusForm = statusDialog.querySelector('form');
  const statusError = statusDialog.querySelector('[role="alert"]');
  const statusSave = statusDialog.querySelector('[data-save]');
  const statusClose = statusDialog.querySelector('[data-close]');
  const mergeDialog = document.querySelector('#patient-merge-dialog');
  const mergeForm = mergeDialog.querySelector('form');
  const mergeContext = mergeDialog.querySelector('#patient-merge-context');
  const mergeList = mergeDialog.querySelector('#patient-merge-list');
  const mergeFilled = mergeDialog.querySelector('#patient-merge-filled');
  const mergeError = mergeDialog.querySelector('[role="alert"]');
  const mergeSave = mergeDialog.querySelector('[data-save]');
  const mergeClose = mergeDialog.querySelector('[data-close]');
  let mergePlan;
  const relationships = mountPatientRelationships({
    request, canWrite, onSelect: select, refresh: id => selectedId === id ? select(id) : undefined,
  });
  const households = mountPatientHouseholds({
    request, canWrite, onSelect: select, refresh: id => selectedId === id ? select(id) : undefined,
  });
  const familyLinks = mountPatientFamilyLinks({
    request, canWrite, onSelect: select, refresh: id => selectedId === id ? select(id) : undefined, providers: () => patientProviders,
  });
  const alerts = mountPatientAlerts({ request, canWrite });
  const patientFields = mountPatientFields({ request, canWrite });
  const extras = mountPatientExtras({ request, canWrite, canDelete, onModule: module => onModule(module),
    onDeleted() {
      selectedId = undefined;
      selectedPatient = undefined;
      name.textContent = t('Scheda eliminata');
      details.textContent = '';
      for (const node of [actions, context, historyTitle, changes, review, photoPanel]) node.hidden = true;
      history.replaceChildren();
      relationships.render(null);
      households.render(null);
      familyLinks.render(null);
      patientFields.render(null);
      alerts.select(null);
      messages?.select(null);
      extras.render(null);
      onSelect(null);
      loadResults(page);
    } });
  if (canArchive) mountPatientStatusTool({ request, onChanged: () => { loadResults(page); if (selectedId) select(selectedId); } });
  const messages = messaging && mountPatientMessages({ request, ...messaging });
  let selectedId;
  let selectedPatient;
  let editing;
  let statusPatient;
  let duplicateTarget;
  let statusMode = 'archive';
  // Modalità del dialogo di stato: archiviazione/riattivazione, duplicato oppure inattivo.
  let possibleDuplicates = [];
  const reviewedDuplicates = new Set();
  let page = 1;
  let searchSequence = 0;
  let profileSequence = 0;
  let reviewSequence = 0;
  let searchTimer;

  function clearSearchTimer() {
    clearTimeout(searchTimer);
    searchTimer = undefined;
  }

  function scheduleSearch() {
    clearSearchTimer();
    if (!liveSearch.checked) return;
    searchTimer = setTimeout(() => {
      searchTimer = undefined;
      loadResults();
    }, 300);
  }

  async function loadResults(requestedPage = 1) {
    const sequence = ++searchSequence;
    prev.disabled = true;
    next.disabled = true;
    searchStatus.textContent = t('Ricerca in corso…');
    try {
      const parameters = new URLSearchParams({ q: query.value, status: filter.value, page: requestedPage, include: 'registration' });
      for (const [key, input] of Object.entries(advancedFields)) {
        const value = input.value.trim();
        if (value) parameters.set(key, value);
      }
      if (guarantor.checked) parameters.set('guarantor', '1');
      const { patients, hasMore } = await request('/api/patients?' + parameters);
      if (sequence !== searchSequence) return;
      page = requestedPage;
      pagination.hidden = !hasMore && page === 1;
      pageIndicator.textContent = t('Pagina {0}', page);
      prev.disabled = page === 1;
      next.disabled = !hasMore;
      results.replaceChildren(...patients.map(patient => {
        const row = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.patient = patient.id;
        button.textContent = summary(patient);
        button.setAttribute('aria-pressed', String(patient.id === selectedId));
        button.addEventListener('click', () => select(patient.id));
        row.append(button);
        return row;
      }));
      searchStatus.textContent = patients.length > 0 ? '' : t('Nessun paziente trovato.');
    } catch (failure) {
      if (sequence === searchSequence) {
        searchStatus.textContent = failure.message;
        pagination.hidden = true;
      }
    }
  }

  function showChanges(events = []) {
    changes.hidden = !canWrite;
    changeList.replaceChildren(...events.map(event => {
      const item = document.createElement('li');
      const fields = event.fields.map(key => t(fieldLabels[key] ?? key)).join(', ');
      item.textContent = [dateTime.format(new Date(event.occurredAt)), t(changeLabels[event.action]), event.actor, fields]
        .filter(Boolean).join(' · ');
      return item;
    }));
    if (!events.length) {
      const item = document.createElement('li');
      item.textContent = t('Nessuna modifica registrata.');
      changeList.append(item);
    }
  }

  async function select(id) {
    const sequence = ++profileSequence;
    const changing = selectedId !== id;
    selectedId = id;
    if (changing) {
      selectedPatient = undefined;
      onSelect(null);
      name.textContent = t('Caricamento scheda…');
      details.textContent = '';
      historyTitle.hidden = true;
      history.replaceChildren();
      actions.hidden = true;
      context.hidden = true;
      primaryPanel.hidden = true;
      review.hidden = true;
      review.open = false;
      changes.hidden = true;
      photoPanel.hidden = true;
      photoImage.hidden = true;
      photoImage.removeAttribute('src');
      photoRemove.hidden = true;
      message(photoFeedback);
      photoInput.value = '';
      relationships.render(null);
      households.render(null);
      familyLinks.render(null);
      patientFields.render(null);
      alerts.select(id ?? null);
      messages?.select(id ?? null);
      extras.render(null);
    }
    for (const button of results.querySelectorAll('button[data-patient]')) {
      button.setAttribute('aria-pressed', String(button.dataset.patient === id));
    }
    try {
      const profile = await request('/api/patients/' + encodeURIComponent(id) + '?include=registration');
      if (sequence !== profileSequence) return;
      const { patient, appointments } = profile;
      selectedPatient = patient;
      name.textContent = fullName(patient);
      const address = [patient.address, patient.address2, patient.postalCode, patient.city, patient.province, patient.country]
        .filter(Boolean).join(', ');
      const deceased = patient.deceasedOn
        ? formatBirthDate(patient.deceasedOn) + (patient.deceasedTime ? ' ' + t('alle {0}', patient.deceasedTime) : '') : '';
      const additionalEmails = [patient.additionalEmail1, patient.additionalEmail2, patient.additionalEmail3].filter(Boolean);
      const summaryEntries = [
        ['patientNumber', patient.patientNumber && t('Numero paziente: {0}', patient.patientNumber)],
        [null, patient.mergedAt && t('Unita a un’altra scheda il {0}', dateTime.format(new Date(patient.mergedAt)))],
        [null, patient.deceasedOn && t('Deceduto il {0}', deceased)],
        [null, patient.archivedAt && t('Archiviato')],
        [null, patient.inactive && t('Inattivo')],
        ['reference', patient.reference && t('Numero scheda: {0}', patient.reference)],
        ['middleName', patient.middleName && t('Secondo nome: {0}', patient.middleName)],
        ['preferredName', patient.preferredName && t('Nome preferito: {0}', patient.preferredName)],
        ['title', patient.title && t('Titolo: {0}', patient.title)],
        ['salutation', patient.salutation && t('Saluto: {0}', patient.salutation)],
        ['birthDate', patient.birthDate && t('Data di nascita ') + formatBirthDate(patient.birthDate)],
        ['sex', patient.sex && t('Sesso: {0}', t(sexLabels[patient.sex]))],
        ['preferredPronoun', patient.preferredPronoun && t('Pronome preferito: {0}', t(pronounLabels[patient.preferredPronoun]))],
        ['phone', patient.phone && t('Cellulare: {0}', patient.phone)],
        ['phoneHome', patient.phoneHome && t('Telefono casa: {0}', patient.phoneHome)],
        ['phoneWork', patient.phoneWork && t('Telefono lavoro: {0}', patient.phoneWork)],
        ['email', patient.email && t('E-mail: {0}', patient.email)],
        ['additionalEmails', additionalEmails.length && t('Altre e-mail: {0}', additionalEmails.join(', '))],
        ['address', address],
        ['addressNote', patient.addressNote && t('Note su indirizzo e telefono: {0}', patient.addressNote)],
        ['firstVisit', patient.firstVisit && t('Data della prima visita: {0}', formatBirthDate(patient.firstVisit))],
        ['arriveEarlyMinutes', patient.arriveEarlyMinutes > 0 && t('Arrivo anticipato: {0} minuti', patient.arriveEarlyMinutes)],
        ['billingTypeId', patient.billingTypeId && t('Tipo di fatturazione: {0}',
          definitionLabel('billing-type', patient.billingTypeId, patient.billingTypeId))],
        ['primaryProviderId', patient.primaryProviderId && t('Operatore primario: {0}',
          providerName(patient.primaryProviderId) || patient.primaryProviderId)],
        ['secondaryProviderId', patient.secondaryProviderId && t('Operatore secondario: {0}',
          providerName(patient.secondaryProviderId) || patient.secondaryProviderId)],
        ['preferredLanguage', patient.preferredLanguage && t('Lingua di contatto: {0}',
          definitionLabel('patient-language', patient.preferredLanguage, languages[patient.preferredLanguage] ?? patient.preferredLanguage))],
        ['patientClassId', patient.patientClassId && t('Classe del paziente: {0}', definitionLabel('patient-class', patient.patientClassId, patient.patientClassId))],
        ['creditTypeId', patient.creditTypeId && t('Tipo di credito: {0}', definitionLabel('credit-type', patient.creditTypeId, patient.creditTypeId))],
        ['siteId', patient.siteId && t('Sede: {0}', definitionLabel('studio-site', patient.siteId, patient.siteId))],
        ['schedulingRestricted', patient.schedulingRestricted === 'yes' && t('Prenotazione limitata')],
        ['messageOptOuts', patient.messageOptOuts && t('Messaggi rifiutati: {0}', patient.messageOptOuts.split(',')
          .map(key => t({ recall: 'Richiami', reminder: 'Promemoria degli appuntamenti', booking: 'Link di prenotazione e posti liberi' }[key] ?? key)).join(', '))],
        ['preferredContactChannel', patient.preferredContactChannel && t('Canale di contatto preferito: {0}', t(contactChannels[patient.preferredContactChannel]))],
        ['preferredConfirmationChannel', contactPreference(patient.preferredConfirmationChannel, patient.preferredContactChannel, 'Canale preferito per le conferme: {0}')],
        ['preferredRecallChannel', contactPreference(patient.preferredRecallChannel, patient.preferredContactChannel, 'Canale preferito per i richiami: {0}')],
        ['referralSource', patient.referralSource && t('Fonte di invio: {0}', patient.referralSource)],
        ['feeScheduleId', patient.feeScheduleId && t('Listino: {0}', feeScheduleName(patient.feeScheduleId))],
        ['consents', ['consentSms', 'consentEmail', 'consentMarketing'].some(key => patient[key]) && t('Consensi: {0}',
          [['consentSms', 'SMS'], ['consentEmail', 'E-mail'], ['consentMarketing', 'Promozioni']]
            .filter(([key]) => patient[key]).map(([key, label]) => t(label) + ' ' + t(consentLabels[patient[key]])).join(', '))],
        ['guardians', profile.guardians?.length && t('Tutori: {0}', profile.guardians
          .map(item => item.name + (item.degree ? ' (' + degreeName(item.degree) + ')' : '')).join(', '))],
      ];
      // Campi della sintesi scelti in Gestione, nell'ordine configurato; gli stati della scheda restano sempre visibili.
      const chosen = profile.summaryFields ?? summaryEntries.map(([key]) => key).filter(Boolean);
      const values = new Map(summaryEntries.filter(([key]) => key));
      details.textContent = [...summaryEntries.filter(([key]) => !key).map(([, value]) => value),
        ...chosen.map(key => values.get(key))].filter(Boolean).join('\n');
      details.classList.add('patient-registration-line');
      const hasPhoto = Boolean(patient.hasPhoto);
      photoPanel.hidden = !canWrite && !hasPhoto;
      photoUploadLabel.hidden = !canWrite;
      photoImage.hidden = !hasPhoto;
      photoRemove.hidden = !canWrite || !hasPhoto;
      if (hasPhoto) {
        photoImage.src = '/api/patients/' + encodeURIComponent(id) + '/photo?v='
          + encodeURIComponent(patient.photoUpdatedAt ?? patient.version ?? '');
        photoImage.alt = t('Foto di {0}', fullName(patient));
      } else {
        photoImage.removeAttribute('src');
      }
      recall.hidden = !Object.hasOwn(profile, 'nextRecall');
      if (!recall.hidden) recall.textContent = profile.nextRecall
        ? t('Prossimo richiamo: {0}', formatBirthDate(profile.nextRecall)) : t('Nessun richiamo in programma');
      insurance.hidden = !Object.hasOwn(profile, 'activeInsurance');
      if (!insurance.hidden) insurance.textContent = t('Coperture attive: {0}', profile.activeInsurance);
      balance.hidden = !Object.hasOwn(profile, 'balanceCents');
      if (!balance.hidden) balance.textContent = profile.balanceCents > 0
        ? t('Saldo: {0} da incassare', euro.format(profile.balanceCents / 100))
        : profile.balanceCents < 0 ? t('Saldo: {0} a credito', euro.format(-profile.balanceCents / 100)) : t('Saldo in pari');
      context.hidden = recall.hidden && insurance.hidden && balance.hidden;
      actions.hidden = !canWrite;
      status.textContent = t(patient.archivedAt ? 'Riattiva paziente' : 'Archivia paziente');
      status.hidden = Boolean(patient.mergedAt);
      inactiveButton.textContent = t(patient.inactive ? 'Riattiva paziente' : 'Segna inattivo');
      inactiveButton.hidden = Boolean(patient.mergedAt) || Boolean(patient.archivedAt) || (!patient.inactive && Boolean(patient.deceasedOn));
      primaryPanel.hidden = !profile.primaryPatient;
      if (profile.primaryPatient) primaryOpen.textContent = t('Apri scheda principale di {0}', fullName(profile.primaryPatient));
      review.hidden = !canWrite || Boolean(patient.mergedAt);
      if (review.open) loadDuplicates();
      relationships.render(id, profile.relationships);
      households.render(patient, profile.household);
      familyLinks.render(patient, profile);
      patientFields.render(patient, profile);
      extras.render(patient, profile);
      showChanges(profile.changes);
      historyTitle.hidden = false;
      history.replaceChildren(...appointments.map(appointment => {
        const row = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = dateTime.format(appointment.startMinute * 60_000)
          + (appointment.status === 'completed' ? t(' · Completato')
            : appointment.status === 'broken' ? t(appointment.brokenKind === 'missed' ? ' · Mancato' : ' · Disdetto') : t(' · Prenotato'));
        button.addEventListener('click', () => onAppointment(appointment));
        row.append(button);
        // Azioni della visita come nel menu della griglia (B08), senza passare dall'agenda.
        const actions = appointmentActions({ ...appointment, patientName: fullName(patient) });
        if (actions.length) {
          const menu = document.createElement('details');
          menu.className = 'row-menu';
          const summary = document.createElement('summary');
          summary.textContent = t('Azioni');
          summary.setAttribute('aria-label', t('Azioni dell’appuntamento del {0}', dateTime.format(appointment.startMinute * 60_000)));
          menu.append(summary, ...actions.map(([label, mode]) => {
            const action = document.createElement('button');
            action.type = 'button';
            action.textContent = label;
            action.addEventListener('click', () => {
              menu.open = false;
              onAppointmentAction(mode, { ...appointment, patientName: fullName(patient) });
            });
            return action;
          }));
          row.append(menu);
        }
        return row;
      }));
      if (appointments.length === 0) {
        const empty = document.createElement('li');
        empty.textContent = t('Nessun appuntamento.');
        history.append(empty);
      }
      onSelect(patient);
    } catch (failure) {
      if (sequence !== profileSequence) return;
      details.textContent = failure.message;
      if (changing) name.textContent = t('Scheda non disponibile');
    }
  }

  async function loadDuplicates() {
    const patient = selectedPatient;
    const token = ++reviewSequence;
    if (!patient || !canWrite || !review.open) return;
    reviewList.replaceChildren();
    reviewStatus.textContent = t('Ricerca in corso…');
    try {
      const { duplicates } = await request('/api/patients/' + patient.id + '/duplicates');
      if (token !== reviewSequence || selectedPatient?.id !== patient.id || !review.open) return;
      reviewStatus.textContent = duplicates.length ? '' : t('Nessun possibile duplicato.');
      for (const duplicate of duplicates) {
        const row = document.createElement('li');
        row.append(document.createTextNode(summary(duplicate)));
        const buttons = document.createElement('div');
        buttons.className = 'patient-actions';
        const open = document.createElement('button');
        open.type = 'button';
        open.textContent = t('Apri scheda');
        open.addEventListener('click', () => select(duplicate.id));
        buttons.append(open);
        if (!duplicate.archivedAt && patient.duplicateOf !== duplicate.id) {
          const link = document.createElement('button');
          link.type = 'button';
          link.textContent = t('Collega come duplicato');
          link.addEventListener('click', () => openStatus(duplicate));
          buttons.append(link);
        }
        if (canMerge && !duplicate.archivedAt) {
          const merge = document.createElement('button');
          merge.type = 'button';
          merge.textContent = t('Unisci in questa scheda');
          merge.addEventListener('click', () => openMerge(duplicate));
          buttons.append(merge);
        }
        row.append(buttons);
        reviewList.append(row);
      }
    } catch (failure) {
      if (token === reviewSequence && selectedPatient?.id === patient.id && review.open) reviewStatus.textContent = failure.message;
    }
  }

  review.addEventListener('toggle', loadDuplicates);
  primaryOpen.addEventListener('click', () => {
    if (selectedPatient?.duplicateOf) select(selectedPatient.duplicateOf);
  });

  search.addEventListener('submit', event => {
    event.preventDefault();
    clearSearchTimer();
    loadResults();
  });
  query.addEventListener('input', scheduleSearch);
  for (const input of Object.values(advancedFields)) input.addEventListener(input.tagName === 'SELECT' ? 'change' : 'input', scheduleSearch);
  filter.addEventListener('change', () => {
    clearSearchTimer();
    loadResults();
  });
  guarantor.addEventListener('change', () => {
    clearSearchTimer();
    loadResults();
  });
  recall.addEventListener('click', () => onModule('recalls'));
  insurance.addEventListener('click', () => onModule('insurance'));
  balance.addEventListener('click', () => onModule('account'));
  prev.addEventListener('click', () => loadResults(page - 1));
  next.addEventListener('click', () => loadResults(page + 1));

  function resetDuplicates({ keepReviewed = false } = {}) {
    if (!keepReviewed) reviewedDuplicates.clear();
    possibleDuplicates = [];
    duplicatePanel.hidden = true;
    confirmDuplicate.checked = false;
    duplicateList.replaceChildren();
  }

  async function openEditor(patient) {
    if (!canWrite) return;
    await patientOptions;
    editing = patient;
    form.reset();
    resetDuplicates();
    message(error);
    dialog.querySelector('h2').textContent = t(patient ? 'Modifica anagrafica' : 'Registra paziente');
    fillFeeSchedules(form.elements.feeScheduleId, patient?.feeScheduleId ?? '');
    fillProviderSelect(form.elements.primaryProviderId, patient?.primaryProviderId ?? '');
    fillProviderSelect(form.elements.secondaryProviderId, patient?.secondaryProviderId ?? '');
    if (patient) {
      for (const key of Object.keys(fieldLabels)) {
        const control = form.elements.namedItem(key);
        if (control && !['schedulingRestricted', 'messageOptOuts'].includes(key)) control.value = patient[key] ?? '';
      }
    }
    billingTypes.set(patient?.billingTypeId ?? '');
    referralSources.set(patient?.referralSource ?? '');
    for (const [key, list] of assignmentLists) list.set(patient?.[key] ?? '');
    form.elements.namedItem('schedulingRestricted').checked = patient?.schedulingRestricted === 'yes';
    const optOuts = (patient?.messageOptOuts ?? '').split(',');
    for (const box of form.querySelectorAll('[name="messageOptOuts"]')) box.checked = optOuts.includes(box.value);
    // Campi sempre obbligatori (Gestione › Campi obbligatori): segnati nel modulo; quelli con condizione li controlla il server.
    const always = new Set(requiredRules.filter(rule => rule.condition === 'always').map(rule => rule.field));
    for (const key of Object.keys(fieldLabels)) {
      const control = form.elements.namedItem(key);
      if (!control || !('required' in control) || ['firstName', 'lastName'].includes(key)) continue;
      control.required = always.has(key);
      control.removeAttribute('aria-invalid');
    }
    dialog.showModal();
  }

  document.querySelector('#new-patient').addEventListener('click', () => openEditor());
  edit.addEventListener('click', () => { if (selectedPatient) openEditor(selectedPatient); });

  photoInput.addEventListener('change', async () => {
    const file = photoInput.files?.[0];
    if (!file || !selectedPatient || !canWrite) return;
    message(photoFeedback);
    photoInput.disabled = true;
    try {
      if (!['image/png', 'image/jpeg'].includes(file.type)) throw new Error(t('Scegli un’immagine PNG o JPEG.'));
      if (file.size < 1 || file.size > 1024 * 1024) throw new Error(t('La foto del paziente deve essere di massimo 1 MiB.'));
      const contentBase64 = await readFileBase64(file);
      const id = selectedPatient.id;
      await request('/api/patients/' + encodeURIComponent(id) + '/photo', {
        method: 'PUT', body: { version: selectedPatient.version, mimeType: file.type, contentBase64 },
      });
      await select(id);
      message(photoFeedback, t('Foto del paziente salvata.'));
    } catch (failure) {
      message(photoFeedback, failure.message);
      if (failure.details?.code === 'stale-patient' && selectedPatient) select(selectedPatient.id);
    } finally {
      photoInput.disabled = false;
      photoInput.value = '';
    }
  });
  photoRemove.addEventListener('click', async () => {
    if (!selectedPatient || !canWrite) return;
    message(photoFeedback);
    photoRemove.disabled = true;
    try {
      const id = selectedPatient.id;
      await request('/api/patients/' + encodeURIComponent(id) + '/photo', {
        method: 'DELETE', body: { version: selectedPatient.version },
      });
      await select(id);
      message(photoFeedback, t('Foto del paziente rimossa.'));
    } catch (failure) {
      message(photoFeedback, failure.message);
      if (failure.details?.code === 'stale-patient' && selectedPatient) select(selectedPatient.id);
    } finally {
      photoRemove.disabled = false;
    }
  });
  form.addEventListener('input', event => {
    if (event.target !== confirmDuplicate && possibleDuplicates.length) {
      resetDuplicates();
      message(error);
    }
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => {
    if (save.disabled) event.preventDefault();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (save.disabled || !canWrite) return;
    if (possibleDuplicates.length && !confirmDuplicate.checked) {
      message(error, t('Verifica i possibili duplicati prima di salvare.'));
      confirmDuplicate.focus();
      return;
    }
    save.disabled = true;
    close.disabled = true;
    form.querySelector('.fields').inert = true;
    error.hidden = true;
    try {
      const body = Object.fromEntries(new FormData(form));
      // Caselle: inviate sempre, così togliere la spunta azzera il valore.
      body.schedulingRestricted = form.elements.namedItem('schedulingRestricted').checked ? 'yes' : '';
      body.messageOptOuts = [...form.querySelectorAll('[name="messageOptOuts"]:checked')].map(box => box.value);
      for (const patient of possibleDuplicates) reviewedDuplicates.add(patient.id);
      if (reviewedDuplicates.size) body.duplicateIds = [...reviewedDuplicates];
      if (editing) body.version = editing.version;
      const endpoint = editing ? '/api/patients/' + encodeURIComponent(editing.id) : '/api/patients';
      const before = editing;
      const { patient } = await request(endpoint, { method: editing ? 'PATCH' : 'POST', body });
      dialog.close();
      query.value = fullName(patient);
      filter.value = patient.archivedAt ? 'archived' : patient.deceasedOn ? 'deceased' : patient.inactive ? 'inactive' : 'active';
      for (const input of Object.values(advancedFields)) input.value = '';
      guarantor.checked = false;
      await Promise.all([select(patient.id), loadResults()]);
      if (before) onRegistrationChanged(before, patient);
    } catch (failure) {
      message(error, failure.message);
      if (Array.isArray(failure.details?.missing)) {
        message(error, t('Compila i campi obbligatori: {0}.', failure.details.missing.map(key => t(fieldLabels[key] ?? key)).join(', ')));
        const controls = failure.details.missing.map(key => form.elements.namedItem(key)).filter(Boolean);
        for (const control of controls) control.setAttribute('aria-invalid', 'true');
        controls[0]?.focus();
      }
      if (failure.details?.code === 'stale-patient' && editing?.id === selectedId) select(selectedId);
      if (Array.isArray(failure.details?.duplicates)) {
        resetDuplicates({ keepReviewed: true });
        possibleDuplicates = failure.details.duplicates;
        duplicatePanel.hidden = false;
        for (const patient of possibleDuplicates) {
          const item = document.createElement('li');
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = summary(patient);
          button.addEventListener('click', () => { dialog.close(); select(patient.id); });
          item.append(button);
          duplicateList.append(item);
        }
        confirmDuplicate.focus();
      }
    } finally {
      save.disabled = false;
      close.disabled = false;
      form.querySelector('.fields').inert = false;
    }
  });

  function openStatus(primary) {
    if (!selectedPatient || !canWrite) return;
    statusPatient = selectedPatient;
    duplicateTarget = primary;
    statusMode = primary ? 'duplicate' : 'archive';
    statusDialog.querySelector('h2').textContent = t(primary ? 'Collega come duplicato'
      : statusPatient.archivedAt ? 'Riattiva paziente' : 'Archivia paziente');
    statusDialog.querySelector('#patient-status-context').textContent = primary
      ? t('Collegare la scheda di {0} a quella di {1}? La scheda duplicata verrà archiviata e lo storico resterà consultabile.',
        fullName(statusPatient), fullName(primary))
      : statusPatient.archivedAt
      ? t('Riattivare {0} per nuove prenotazioni?', fullName(statusPatient))
      : t('Archiviare {0}? La scheda e lo storico restano consultabili.', fullName(statusPatient));
    message(statusError);
    statusDialog.showModal();
  }

  function openInactive() {
    if (!selectedPatient || !canWrite) return;
    statusPatient = selectedPatient;
    duplicateTarget = null;
    statusMode = 'inactive';
    statusDialog.querySelector('h2').textContent = t(statusPatient.inactive ? 'Riattiva paziente' : 'Segna inattivo');
    statusDialog.querySelector('#patient-status-context').textContent = statusPatient.inactive
      ? t('Riattivare {0}?', fullName(statusPatient))
      : t('Segnare {0} come inattivo? La scheda resta consultabile e non compare tra i pazienti attivi.', fullName(statusPatient));
    message(statusError);
    statusDialog.showModal();
  }

  status.addEventListener('click', () => openStatus());
  inactiveButton.addEventListener('click', openInactive);
  statusClose.addEventListener('click', () => statusDialog.close());
  statusDialog.addEventListener('cancel', event => { if (statusSave.disabled) event.preventDefault(); });
  statusForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (statusSave.disabled || !statusPatient) return;
    const { id, version, archivedAt, inactive } = statusPatient;
    if (statusMode === 'duplicate' && !duplicateTarget) return;
    statusSave.disabled = true;
    statusClose.disabled = true;
    message(statusError);
    try {
      await request('/api/patients/' + id + (statusMode === 'duplicate' ? '/duplicates' : '/registration-status'), {
        method: 'PATCH',
        body: statusMode === 'duplicate' ? { version, primaryId: duplicateTarget.id }
          : statusMode === 'inactive' ? { version, inactive: !inactive } : { version, archived: !archivedAt },
      });
      statusDialog.close();
      await Promise.all([select(id), loadResults()]);
      onRegistrationChanged();
    } catch (failure) {
      message(statusError, failure.message);
      if (failure.details?.code === 'stale-patient' && id === selectedId) select(id);
    } finally {
      statusSave.disabled = false;
      statusClose.disabled = false;
    }
  });

  // Unione: anteprima dei dati spostati, poi conferma con le versioni lette nell'anteprima.
  async function openMerge(target) {
    if (!selectedPatient || !canMerge) return;
    const source = selectedPatient;
    mergePlan = undefined;
    mergeContext.textContent = t('Caricamento anteprima…');
    mergeList.replaceChildren();
    mergeFilled.hidden = true;
    message(mergeError);
    mergeSave.disabled = true;
    mergeDialog.showModal();
    try {
      const plan = await request('/api/patients/' + source.id + '/merge?' + new URLSearchParams({ into: target.id }));
      if (!mergeDialog.open || selectedPatient?.id !== source.id) return;
      mergePlan = plan;
      mergeContext.textContent = t('Unire la scheda di {0} in quella di {1}? I dati elencati passano alla scheda di destinazione; la scheda unita resta archiviata e non può essere riattivata. L’operazione non è reversibile.',
        summary(plan.source), summary(plan.target));
      const rows = Object.entries(plan.moved).map(([table, total]) => {
        const item = document.createElement('li');
        item.textContent = t(mergeLabels[table] ?? 'Altri dati') + ': ' + total;
        return item;
      });
      if (!rows.length) {
        const item = document.createElement('li');
        item.textContent = t('Nessun dato collegato da spostare.');
        rows.push(item);
      }
      mergeList.replaceChildren(...rows);
      mergeFilled.hidden = !plan.filled.length;
      mergeFilled.textContent = t('Campi vuoti completati nella destinazione: {0}', plan.filled.map(key => t(fieldLabels[key] ?? key)).join(', '));
      if (plan.blockers.length) message(mergeError, plan.blockers.join(' '));
      mergeSave.disabled = plan.blockers.length > 0;
    } catch (failure) {
      mergeContext.textContent = '';
      message(mergeError, failure.message);
    }
  }
  mergeClose.addEventListener('click', () => mergeDialog.close());
  mergeDialog.addEventListener('cancel', event => { if (mergeClose.disabled) event.preventDefault(); });
  mergeForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (mergeSave.disabled || !mergePlan) return;
    const { source, target } = mergePlan;
    mergeSave.disabled = true;
    mergeClose.disabled = true;
    message(mergeError);
    try {
      await request('/api/patients/' + source.id + '/merge', {
        method: 'POST', body: { targetId: target.id, version: source.version, targetVersion: target.version },
      });
      mergeDialog.close();
      await Promise.all([select(target.id), loadResults()]);
      onRegistrationChanged();
    } catch (failure) {
      message(mergeError, failure.message);
      mergeSave.disabled = false;
    } finally {
      mergeClose.disabled = false;
    }
  });

  return { select, refresh: () => selectedId ? select(selectedId) : undefined, find(text) {
    query.value = text;
    filter.value = 'all';
    loadResults();
    query.focus();
  } };
}
