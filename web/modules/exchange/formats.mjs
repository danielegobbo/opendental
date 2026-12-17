// Formati di scambio: CSV delle anagrafiche e Bundle FHIR R4 di un paziente. Funzioni pure, senza accesso al database.
const csvColumns = ['firstName', 'lastName', 'birthDate', 'phone', 'email', 'address', 'city', 'postalCode', 'country', 'reference',
  'middleName', 'preferredName', 'title', 'salutation', 'phoneHome', 'phoneWork',
  'additionalEmail1', 'additionalEmail2', 'additionalEmail3', 'address2', 'province', 'addressNote',
  'firstVisit', 'deceasedOn', 'deceasedTime', 'arriveEarlyMinutes', 'billingTypeId',
  'primaryProviderId', 'secondaryProviderId', 'preferredPronoun'];
export const patientCsvColumns = csvColumns;

// Legge un CSV con intestazione, separatore virgola o punto e virgola e campi tra virgolette.
export function parseCsv(text) {
  if (typeof text !== 'string' || text.length > 512 * 1024) throw new TypeError('Carica un file CSV di massimo 512 KiB.');
  const source = text.replace(/^﻿/, '');
  const firstLine = source.split(/\r?\n/, 1)[0];
  const separator = (firstLine.match(/;/g) ?? []).length > (firstLine.match(/,/g) ?? []).length ? ';' : ',';
  const rows = [];
  let row = [];
  let value = '';
  let quoted = false;
  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') { value += '"'; index++; }
      else if (char === '"') quoted = false;
      else value += char;
    } else if (char === '"' && value === '') quoted = true;
    else if (char === separator) { row.push(value); value = ''; }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index++;
      row.push(value);
      rows.push(row);
      row = [];
      value = '';
    } else value += char;
  }
  if (quoted) throw new TypeError('Il CSV contiene un campo tra virgolette non chiuso.');
  if (value !== '' || row.length) { row.push(value); rows.push(row); }
  const filled = rows.filter(cells => cells.some(cell => cell.trim() !== ''));
  if (filled.length < 2) throw new TypeError('Il CSV deve contenere l’intestazione e almeno una riga.');
  const header = filled[0].map(cell => cell.trim());
  const unknown = header.filter(name => !csvColumns.includes(name));
  if (unknown.length) throw new TypeError('Colonne non riconosciute: ' + unknown.join(', ') + '.');
  if (!header.includes('firstName') || !header.includes('lastName')) throw new TypeError('Le colonne firstName e lastName sono obbligatorie.');
  if (filled.length - 1 > 500) throw new TypeError('Importa al massimo 500 pazienti per file.');
  return filled.slice(1).map((cells, index) => ({
    line: index + 2,
    // L'apostrofo aggiunto in esportazione davanti a = + - @ (protezione dalle formule) si toglie in lettura.
    values: Object.fromEntries(header.map((name, column) => [name, (cells[column] ?? '').trim().replace(/^'(?=[=+\-@])/, '')])),
  }));
}

const appointmentStatus = { scheduled: 'booked', completed: 'fulfilled', broken: 'cancelled' };

// Campi anagrafici aggiuntivi esportati come estensioni FHIR semplici e riletti in importazione.
const extraFhirFields = ['middleName', 'preferredName', 'title', 'salutation', 'addressNote', 'arriveEarlyMinutes',
  'billingTypeId', 'primaryProviderId', 'secondaryProviderId', 'preferredPronoun'];
export function patientExtensions(patient) {
  return extraFhirFields.filter(name => patient[name] !== undefined && patient[name] !== '' && patient[name] !== 0)
    .map(name => ({ url: 'urn:opendental-web/patient/' + name,
      ...(typeof patient[name] === 'number' ? { valueInteger: patient[name] } : { valueString: String(patient[name]) }) }));
}

export function patientTelecom(patient) {
  return [
    ...(patient.phone ? [{ system: 'phone', value: patient.phone }] : []),
    ...(patient.phoneHome ? [{ system: 'phone', value: patient.phoneHome, use: 'home' }] : []),
    ...(patient.phoneWork ? [{ system: 'phone', value: patient.phoneWork, use: 'work' }] : []),
    ...(patient.email ? [{ system: 'email', value: patient.email }] : []),
    ...(patient.additionalEmail1 ? [{ system: 'email', value: patient.additionalEmail1, use: 'home' }] : []),
    ...(patient.additionalEmail2 ? [{ system: 'email', value: patient.additionalEmail2, use: 'work' }] : []),
    ...(patient.additionalEmail3 ? [{ system: 'email', value: patient.additionalEmail3, use: 'temp' }] : []),
  ];
}

export function patientAddress(patient) {
  const lines = [patient.address, patient.address2].filter(Boolean);
  return [patient.address, patient.address2, patient.city, patient.province, patient.postalCode, patient.country].some(Boolean)
    ? [{ ...(lines.length && { line: lines }), ...(patient.city && { city: patient.city }),
      ...(patient.province && { state: patient.province }), ...(patient.postalCode && { postalCode: patient.postalCode }),
      ...(patient.country && { country: patient.country }) }] : [];
}

// Bundle FHIR R4 di tipo collection. I codici delle prestazioni restano nel sistema locale della demo.
export function fhirBundle({ patient, exchange, allergies = '', baseUrl = 'urn:opendental-web' }) {
  const patientRef = 'urn:uuid:' + patient.id;
  const extensions = patientExtensions(patient);
  const address = patientAddress(patient);
  const entries = [{
    fullUrl: patientRef,
    resource: {
      resourceType: 'Patient', id: patient.id,
      name: [{ family: patient.lastName, given: [patient.firstName], ...(patient.title && { prefix: [patient.title] }) }],
      ...(patient.birthDate && { birthDate: patient.birthDate }),
      ...(patient.deceasedOn && { deceasedDateTime: patient.deceasedOn + (patient.deceasedTime ? 'T' + patient.deceasedTime : '') }),
      telecom: patientTelecom(patient),
      ...(address.length && { address }),
      ...(extensions.length && { extension: extensions }),
      ...(patient.reference && { identifier: [{ system: baseUrl + '/patient-reference', value: patient.reference }] }),
    },
  }];
  for (const appointment of exchange.appointments) {
    const start = new Date(appointment.beginsAt);
    entries.push({
      fullUrl: 'urn:uuid:' + appointment.id,
      resource: {
        resourceType: 'Appointment', id: appointment.id,
        status: appointmentStatus[appointment.status] ?? 'booked',
        start: start.toISOString(),
        end: new Date(start.getTime() + appointment.durationMinutes * 60_000).toISOString(),
        minutesDuration: appointment.durationMinutes,
        participant: [
          { actor: { reference: patientRef }, status: 'accepted' },
          { actor: { display: appointment.operatoryId }, status: 'accepted', type: [{ text: 'location' }] },
        ],
      },
    });
  }
  for (const procedure of exchange.procedures) {
    entries.push({
      fullUrl: 'urn:uuid:' + procedure.id,
      resource: {
        resourceType: 'Procedure', id: procedure.id, status: 'completed',
        code: { coding: [{ system: baseUrl + '/procedure-code', code: procedure.code }] },
        subject: { reference: patientRef },
        performedDateTime: procedure.date,
        ...(procedure.tooth && { bodySite: [{ coding: [{ system: 'urn:iso:std:iso:3950', code: procedure.tooth }] }] }),
      },
    });
  }
  if (allergies.trim()) {
    entries.push({
      fullUrl: 'urn:uuid:' + patient.id + '-allergies',
      resource: {
        resourceType: 'AllergyIntolerance', patient: { reference: patientRef },
        clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical', code: 'active' }] },
        code: { text: allergies.trim() },
      },
    });
  }
  return { resourceType: 'Bundle', type: 'collection', timestamp: exchange.exportedAt, entry: entries };
}

const icsDate = iso => iso.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
const icsText = text => String(text).replace(/[\\;,]/g, match => '\\' + match).replace(/\r?\n/g, '\\n');
const icsStatus = { scheduled: 'CONFIRMED', completed: 'CONFIRMED', broken: 'CANCELLED' };

// Calendario iCalendar (RFC 5545) senza nominativi: titolo generico, poltrona come luogo.
export function icalendar(rows, { now = new Date(), title = 'Appuntamento' } = {}) {
  const stamp = icsDate(now.toISOString());
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//OpenDental Web//Agenda demo//IT', 'CALSCALE:GREGORIAN'];
  for (const row of rows) {
    const start = new Date(row.beginsAt);
    lines.push('BEGIN:VEVENT', 'UID:' + row.id + '@opendental-web', 'DTSTAMP:' + stamp,
      'DTSTART:' + icsDate(start.toISOString()),
      'DTEND:' + icsDate(new Date(start.getTime() + row.durationMinutes * 60_000).toISOString()),
      'SUMMARY:' + icsText(title), 'LOCATION:' + icsText(row.operatoryId), 'STATUS:' + (icsStatus[row.status] ?? 'CONFIRMED'),
      'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

const hl7Escape = value => String(value ?? '').replace(/\\/g, '\\E\\').replace(/\|/g, '\\F\\').replace(/\^/g, '\\S\\')
  .replace(/&/g, '\\T\\').replace(/~/g, '\\R\\').replace(/[\r\n]/g, ' ');
// Orari HL7 (DTM) in UTC con offset esplicito; l'identificativo del messaggio usa le sole cifre.
const hl7Digits = date => date.toISOString().replace(/[-:T]/g, '').slice(0, 14);
const hl7Time = date => hl7Digits(date) + '+0000';

const hl7Sex = { female: 'F', male: 'M', other: 'O', unknown: 'U' };
const segmentText = segments => segments.map(([name, ...fields]) => name + '|' + fields.join('|').replace(/\|+$/, '')).join('\r') + '\r';
// MSH-18: set di caratteri, indicato dall'interfaccia continua.
const charsetFields = charset => charset ? ['', '', '', '', '', charset] : [];
// Identificativo di controllo (MSH-10): al massimo 20 caratteri.
export function hl7ControlId(now = new Date()) {
  return 'ODW' + now.getTime().toString(36).toUpperCase() + Math.floor(Math.random() * 36 ** 4).toString(36).toUpperCase().padStart(4, '0');
}

// Segmento PID con identificativo interno (PI), numero scheda (MR), nome, nascita, sesso, indirizzo e telefono.
function pidSegment(patient) {
  return ['PID', '1', '', hl7Escape(patient.id) + '^^^OPENDENTAL-WEB^PI' + (patient.reference ? '~' + hl7Escape(patient.reference) + '^^^OPENDENTAL-WEB^MR' : ''),
    '', hl7Escape(patient.lastName) + '^' + hl7Escape(patient.firstName), '', (patient.birthDate ?? '').replace(/-/g, ''), hl7Sex[patient.sex] ?? '', '', '',
    [patient.address, '', patient.city, '', patient.postalCode, patient.country].map(hl7Escape).join('^').replace(/\^+$/, ''),
    '', patient.phone ? '^PRN^PH^^^^^^^^^' + hl7Escape(patient.phone) : ''];
}

// Messaggio HL7 v2.5 ADT^A04 (registrazione) o ADT^A08 (aggiornamento anagrafica), segmenti separati da CR.
export function hl7Adt(patient, { now = new Date(), controlId, event = 'A04', charset } = {}) {
  if (!['A04', 'A08'].includes(event)) throw new TypeError('Evento ADT non supportato.');
  // MSH-1 è il separatore stesso: il primo campo dopo "MSH" è già MSH-2.
  return segmentText([
    ['MSH', '^~\\&','OPENDENTAL-WEB', 'DEMO', '', '', hl7Time(now), '', `ADT^${event}^ADT_A01`, controlId ?? hl7Digits(now), 'P', '2.5', ...charsetFields(charset)],
    ['EVN', event, hl7Time(now)],
    pidSegment(patient),
  ]);
}

const importLimit = 500;
const rowsFrom = list => {
  if (list.length < 1) throw new TypeError('Il file non contiene pazienti.');
  if (list.length > importLimit) throw new TypeError('Importa al massimo 500 pazienti per file.');
  return list.map((values, index) => ({ line: index + 1, values }));
};
const clean = value => typeof value === 'string' ? value.trim() : '';

// Converte un Bundle FHIR R4 o una singola risorsa Patient nelle righe usate dall'importazione delle anagrafiche.
export function patientsFromFhir(input) {
  if (!input || typeof input !== 'object') throw new TypeError('Carica un JSON FHIR con risorse Patient.');
  const resources = input.resourceType === 'Bundle'
    ? (Array.isArray(input.entry) ? input.entry.map(entry => entry?.resource) : [])
    : [input];
  return rowsFrom(resources.filter(resource => resource?.resourceType === 'Patient').map(resource => {
    const name = (Array.isArray(resource.name) && (resource.name.find(item => item?.use === 'official') ?? resource.name[0])) || {};
    const telecom = Array.isArray(resource.telecom) ? resource.telecom : [];
    const address = (Array.isArray(resource.address) && resource.address[0]) || {};
    const identifier = Array.isArray(resource.identifier)
      ? (resource.identifier.find(item => /patient-reference$/.test(item?.system ?? '')) ?? resource.identifier[0]) : undefined;
    const phones = telecom.filter(item => item?.system === 'phone');
    const phoneUse = use => clean(phones.find(item => item?.use === use)?.value);
    const phoneMobile = phoneUse('mobile') || clean(phones.find(item => !item?.use)?.value);
    const phoneHome = phoneUse('home');
    const phoneWork = phoneUse('work');
    const emails = telecom.filter(item => item?.system === 'email').map(item => clean(item?.value)).filter(Boolean);
    const lines = Array.isArray(address.line) ? address.line.filter(item => typeof item === 'string') : [];
    const extensions = Array.isArray(resource.extension) ? resource.extension : [];
    const extensionField = field => {
      const found = extensions.find(item => typeof item?.url === 'string' && item.url.endsWith('/' + field));
      if (!found) return '';
      return clean(String(found.valueString ?? found.valueInteger ?? ''));
    };
    const deceased = clean(resource.deceasedDateTime);
    const [deceasedDate = '', deceasedTime = ''] = deceased.includes('T') ? deceased.split('T') : [deceased, ''];
    const record = {
      firstName: Array.isArray(name.given) ? name.given.filter(item => typeof item === 'string').join(' ').trim() : '',
      lastName: clean(name.family),
      birthDate: clean(resource.birthDate),
      phone: phoneMobile,
      email: emails[0] ?? '',
      address: lines[0] ?? '',
      city: clean(address.city), postalCode: clean(address.postalCode), country: clean(address.country),
      reference: clean(identifier?.value),
      ...(['female', 'male', 'other', 'unknown'].includes(resource.gender) && { sex: resource.gender }),
    };
    const optional = {
      phoneHome, phoneWork,
      additionalEmail1: emails[1] ?? '', additionalEmail2: emails[2] ?? '', additionalEmail3: emails[3] ?? '',
      address2: lines.slice(1).join(', '), province: clean(address.state).toUpperCase(),
      title: Array.isArray(name.prefix) ? clean(name.prefix[0]) : '',
      deceasedOn: /^\d{4}-\d{2}-\d{2}$/.test(deceasedDate) ? deceasedDate : '',
      deceasedTime: /^\d{2}:\d{2}/.test(deceasedTime) ? deceasedTime.slice(0, 5) : '',
      ...Object.fromEntries(extraFhirFields.filter(field => extensionField(field)).map(field => [field, extensionField(field)])),
    };
    for (const [key, value] of Object.entries(optional)) if (value !== '') record[key] = value;
    return record;
  }));
}

const hl7SexValues = { F: 'female', M: 'male', O: 'other', U: 'unknown', A: 'other', N: 'other' };

// Converte uno o più messaggi HL7 v2 (segmento PID) nelle righe di importazione. Separatori letti da MSH.
export function patientsFromHl7(text) {
  if (typeof text !== 'string' || !text.startsWith('MSH') || text.length > 512 * 1024) {
    throw new TypeError('Carica un messaggio HL7 v2 che inizi con MSH, di massimo 512 KiB.');
  }
  const field = text[3];
  const [component, repetition, escape, sub] = text.slice(4, 8);
  const escapes = { F: field, S: component, T: sub, R: repetition, E: escape };
  const unescape = value => value.split(escape).map((part, index) => index % 2 ? (escapes[part] ?? '') : part).join('');
  const pids = text.split(/\r\n|\r|\n/).filter(line => line.startsWith('PID' + field));
  return rowsFrom(pids.map(line => {
    const fields = line.split(field);
    const parts = (index, position) => unescape((fields[index] ?? '').split(repetition)[0].split(component)[position] ?? '').trim();
    const born = (fields[7] ?? '').slice(0, 8);
    const identifiers = (fields[3] ?? '').split(repetition).map(item => item.split(component));
    const record = identifiers.find(item => item[4] === 'MR');
    const phoneParts = (fields[13] ?? '').split(repetition)[0].split(component);
    return {
      firstName: parts(5, 1), lastName: parts(5, 0),
      birthDate: /^\d{8}$/.test(born) ? born.slice(0, 4) + '-' + born.slice(4, 6) + '-' + born.slice(6, 8) : '',
      phone: unescape(phoneParts[11] || phoneParts[0] || '').trim(),
      address: parts(11, 0), city: parts(11, 2), postalCode: parts(11, 4), country: parts(11, 5),
      reference: record ? unescape(record[0]).trim() : '',
      ...(hl7SexValues[(fields[8] ?? '').trim().toUpperCase()] && { sex: hl7SexValues[(fields[8] ?? '').trim().toUpperCase()] }),
    };
  }));
}

// CSV delle anagrafiche con le stesse colonne accettate in importazione: separatore punto e virgola, protezione dalle formule.
export function patientsCsv(patients) {
  const quote = value => {
    let text = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
    return /[;"\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  };
  return '﻿' + [csvColumns.join(';'), ...patients.map(patient => csvColumns.map(name => quote(patient[name])).join(';'))].join('\r\n') + '\r\n';
}

const siuEvents = { scheduled: ['S12', 'Booked'], completed: ['S14', 'Complete'], broken: ['S15', 'Cancelled'] };
const siuStatus = { S12: 'Booked', S14: 'Booked', S15: 'Cancelled', S17: 'Deleted' };

// Singolo messaggio SIU v2.5 per l'interfaccia continua: S12 nuovo, S14 modificato, S15 disdetto, S17 eliminato.
// Con il paziente il segmento PID riporta anche nome, nascita e sesso; AIP indica l'operatore.
export function hl7SiuMessage(row, { now = new Date(), controlId, event, patient, operatoryName, providerName, charset } = {}) {
  const [defaultEvent, defaultStatus] = siuEvents[row.status] ?? siuEvents.scheduled;
  const trigger = event ?? defaultEvent;
  if (!['S12', 'S14', 'S15', 'S17'].includes(trigger)) throw new TypeError('Evento SIU non supportato.');
  const status = event ? (row.status === 'completed' ? 'Complete' : siuStatus[trigger]) : defaultStatus;
  const start = new Date(row.beginsAt);
  return segmentText([
    ['MSH', '^~\\&', 'OPENDENTAL-WEB', 'DEMO', '', '', hl7Time(now), '', `SIU^${trigger}^SIU_S12`, controlId ?? hl7Digits(now), 'P', '2.5', ...charsetFields(charset)],
    ['SCH', hl7Escape(row.id), '', '', '', '', '', '', '', String(row.durationMinutes), 'min',
      `^^${row.durationMinutes}^${hl7Time(start)}^${hl7Time(new Date(start.getTime() + row.durationMinutes * 60_000))}`,
      '', '', '', '', '', '', '', '', '', '', '', '', '', status],
    ...(patient ? [pidSegment(patient)] : row.patientId ? [['PID', '1', '', hl7Escape(row.patientId) + '^^^OPENDENTAL-WEB^PI']] : []),
    ['RGS', '1'],
    ['AIL', '1', '', hl7Escape(operatoryName ?? row.operatoryId)],
    ...(row.providerId ? [['AIP', '1', '', hl7Escape(row.providerId) + (providerName ? '^' + hl7Escape(providerName) : '')]] : []),
  ]);
}

// Batch HL7 v2.5 SIU (S12 nuovo, S14 completato, S15 disdetto) per un intervallo dell'agenda, senza nominativi.
export function hl7Siu(rows, { now = new Date() } = {}) {
  return rows.map((row, index) => hl7SiuMessage({ ...row, providerId: undefined }, {
    now, controlId: hl7Digits(now) + String(index + 1).padStart(4, '0'),
  }).replace('\rRGS|1\r', '\r')).join('');
}
