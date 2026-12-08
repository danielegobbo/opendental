// Formati di scambio: CSV delle anagrafiche e Bundle FHIR R4 di un paziente. Funzioni pure, senza accesso al database.
const csvColumns = ['firstName', 'lastName', 'birthDate', 'phone', 'email', 'address', 'city', 'postalCode', 'country', 'reference'];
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
    values: Object.fromEntries(header.map((name, column) => [name, (cells[column] ?? '').trim()])),
  }));
}

const appointmentStatus = { scheduled: 'booked', completed: 'fulfilled', broken: 'cancelled' };

// Bundle FHIR R4 di tipo collection. I codici delle prestazioni restano nel sistema locale della demo.
export function fhirBundle({ patient, exchange, allergies = '', baseUrl = 'urn:opendental-web' }) {
  const patientRef = 'urn:uuid:' + patient.id;
  const entries = [{
    fullUrl: patientRef,
    resource: {
      resourceType: 'Patient', id: patient.id,
      name: [{ family: patient.lastName, given: [patient.firstName] }],
      ...(patient.birthDate && { birthDate: patient.birthDate }),
      telecom: [
        ...(patient.phone ? [{ system: 'phone', value: patient.phone }] : []),
        ...(patient.email ? [{ system: 'email', value: patient.email }] : []),
      ],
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
const hl7Time = date => date.toISOString().replace(/[-:T]/g, '').slice(0, 14);

// Messaggio HL7 v2.5 ADT^A04 (registrazione paziente), segmenti separati da CR.
export function hl7Adt(patient, { now = new Date(), controlId } = {}) {
  const segments = [
    ['MSH', '^~\\&','OPENDENTAL-WEB', 'DEMO', '', '', hl7Time(now), '', 'ADT^A04^ADT_A01', controlId ?? hl7Time(now), 'P', '2.5'],
    ['EVN', 'A04', hl7Time(now)],
    ['PID', '1', '', hl7Escape(patient.id) + '^^^OPENDENTAL-WEB^PI' + (patient.reference ? '~' + hl7Escape(patient.reference) + '^^^OPENDENTAL-WEB^MR' : ''),
      '', hl7Escape(patient.lastName) + '^' + hl7Escape(patient.firstName), '', (patient.birthDate ?? '').replace(/-/g, ''), '', '', '',
      [patient.address, '', patient.city, '', patient.postalCode, patient.country].map(hl7Escape).join('^').replace(/\^+$/, ''),
      '', patient.phone ? '^PRN^PH^^^^^^^^^' + hl7Escape(patient.phone) : '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''],
  ];
  // MSH-1 è il separatore stesso: il primo campo dopo "MSH" è già MSH-2.
  return segments.map(([name, ...fields]) => name + '|' + fields.join('|').replace(/\|+$/, '')).join('\r') + '\r';
}
