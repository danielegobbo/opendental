// Campagna di richiami: dalla lista in scadenza prepara i messaggi per SMS o e-mail secondo le preferenze del paziente.
// Funzione pura: il server registra gli invii come comunicazioni. La demo non invia messaggi reali.
const automatic = new Set(['sms', 'email']);
const dayMs = 86_400_000;

export function planCampaign(entries, patientFor, { today, channel = 'sms', minDaysSinceContact = 14, message }) {
  if (!automatic.has(channel)) throw new TypeError('Scegli SMS o e-mail come canale della campagna.');
  const send = [];
  const skipped = [];
  const seen = new Set();
  for (const entry of entries) {
    const patient = patientFor(entry.patientId);
    const base = { patientId: entry.patientId, recallId: entry.id, name: entry.firstName + ' ' + entry.lastName, title: entry.title, dueDate: entry.dueDate };
    if (!patient) continue;
    const preferred = patient.preferredRecallChannel || patient.preferredContactChannel || '';
    const chosen = automatic.has(preferred) ? preferred : channel;
    if (patient.deceasedOn) {
      skipped.push({ ...base, reason: 'deceased' });
      continue;
    }
    if (preferred && !automatic.has(preferred)) {
      skipped.push({ ...base, reason: 'preferred-manual', channel: preferred });
      continue;
    }
    if (entry.lastContactAt && Date.parse(today) - Date.parse(entry.lastContactAt.slice(0, 10)) < minDaysSinceContact * dayMs) {
      skipped.push({ ...base, reason: 'recent-contact' });
      continue;
    }
    // Un invio simulato non è un contatto, ma blocca un nuovo messaggio della campagna nello stesso intervallo.
    if (entry.lastCampaignAt && Date.parse(today) - Date.parse(entry.lastCampaignAt.slice(0, 10)) < minDaysSinceContact * dayMs) {
      skipped.push({ ...base, reason: 'recent-campaign' });
      continue;
    }
    // Consenso negato al canale scelto: nessun messaggio automatico.
    if ((chosen === 'sms' ? patient.consentSms : patient.consentEmail) === 'no') {
      skipped.push({ ...base, reason: 'no-consent', channel: chosen });
      continue;
    }
    const address = chosen === 'sms' ? patient.phone : patient.email;
    if (!address) {
      skipped.push({ ...base, reason: chosen === 'sms' ? 'missing-phone' : 'missing-email' });
      continue;
    }
    // Un solo messaggio per paziente: i richiami successivi dello stesso paziente vengono citati nel primo.
    if (seen.has(entry.patientId)) {
      skipped.push({ ...base, reason: 'same-patient' });
      continue;
    }
    seen.add(entry.patientId);
    send.push({ ...base, channel: chosen, address, message: message(patient, entry) });
  }
  return { send, skipped };
}
