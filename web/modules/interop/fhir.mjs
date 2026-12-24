import { dayRange } from '../agenda/public/studio-zone.mjs';
import { patientAddress, patientExtensions, patientTelecom, patientsFromFhir } from '../exchange/formats.mjs';
import { PatientError } from '../patients/registry.mjs';

// API FHIR R4 in sola lettura (più la registrazione di Patient) su /fhir/R4, autenticata con i token API (Bearer).
export const fhirBase = '/fhir/R4';
const system = {
  patientId: 'urn:opendental-web/patient-id',
  reference: 'urn:opendental-web/patient-reference',
  procedure: 'urn:opendental-web/procedure-code',
  tooth: 'urn:iso:std:iso:3950',
};
const fhirJson = 'application/fhir+json; charset=utf-8';
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const appointmentStatus = { scheduled: 'booked', completed: 'fulfilled', broken: 'cancelled' };
const appointmentStatusBack = { booked: 'scheduled', fulfilled: 'completed', cancelled: 'broken' };
const procedureStatus = { done: 'Eseguita nello studio', existing: 'Esistente', 'existing-other': 'Eseguita altrove',
  referred: 'Riferita ad altro studio' };

export class FhirError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function operationOutcome(code, diagnostics, severity = 'error') {
  return { resourceType: 'OperationOutcome', issue: [{ severity, code, diagnostics }] };
}

// Risorse supportate, permesso richiesto e parametri di ricerca (come nel CapabilityStatement).
const resources = {
  Patient: { permission: 'patients:read', params: ['_id', 'name', 'family', 'given', 'birthdate', 'identifier', 'gender', 'active'],
    create: 'patients:write' },
  Appointment: { permission: 'agenda:read', params: ['_id', 'patient', 'date', 'status'] },
  Procedure: { permission: 'clinical:read', params: ['_id', 'patient', 'date', 'status'] },
  Condition: { permission: 'clinical:read', params: ['_id', 'patient', 'clinical-status'] },
  AllergyIntolerance: { permission: 'clinical:read', params: ['_id', 'patient'] },
};
const paramTypes = { _id: 'token', name: 'string', family: 'string', given: 'string', birthdate: 'date', identifier: 'token',
  gender: 'token', active: 'token', patient: 'reference', date: 'date', status: 'token', 'clinical-status': 'token' };

export function capabilityStatement(baseUrl, now = new Date()) {
  return {
    resourceType: 'CapabilityStatement', status: 'active', date: now.toISOString().slice(0, 10), kind: 'instance',
    software: { name: 'OpenDental Web', version: '0.1.0' },
    implementation: { description: 'OpenDental Web – API FHIR R4', url: baseUrl },
    fhirVersion: '4.0.1', format: ['application/fhir+json', 'json'],
    rest: [{
      mode: 'server',
      security: {
        service: [{ text: 'Token API Bearer creato in Gestione › Token API per sistemi esterni' }],
        description: 'Authorization: Bearer odw_…; i ruoli del token limitano le risorse leggibili.',
      },
      resource: Object.entries(resources).map(([type, definition]) => ({
        type,
        interaction: [{ code: 'read' }, { code: 'search-type' }, ...(definition.create ? [{ code: 'create' }] : [])],
        searchParam: definition.params.map(name => ({ name, type: paramTypes[name] })),
      })),
    }],
  };
}

export function patientResource(patient) {
  const address = patientAddress(patient);
  const contacts = patientTelecom(patient);
  const extensions = patientExtensions(patient);
  return {
    resourceType: 'Patient', id: patient.id, meta: { versionId: String(patient.version ?? 1) },
    identifier: [
      { use: 'official', system: system.patientId, value: patient.id },
      ...(patient.reference ? [{ use: 'usual', type: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v2-0203', code: 'MR' }] },
        system: system.reference, value: patient.reference }] : []),
    ],
    active: !patient.archivedAt,
    name: [{ use: 'official', family: patient.lastName, given: [patient.firstName], ...(patient.title && { prefix: [patient.title] }) }],
    ...(contacts.length && { telecom: contacts }),
    ...(patient.sex && { gender: patient.sex }),
    ...(patient.birthDate && { birthDate: patient.birthDate }),
    ...(patient.deceasedOn && { deceasedDateTime: patient.deceasedOn + (patient.deceasedTime ? 'T' + patient.deceasedTime : '') }),
    ...(address.length && { address }),
    ...(extensions.length && { extension: extensions }),
    ...(patient.preferredLanguage && { communication: [{ language: { coding: [{ system: 'urn:ietf:bcp:47', code: patient.preferredLanguage }] }, preferred: true }] }),
  };
}

export function appointmentResource(row) {
  const start = new Date(row.startMinute * 60_000);
  return {
    resourceType: 'Appointment', id: row.id, meta: { versionId: String(row.version) },
    status: appointmentStatus[row.status] ?? 'booked',
    ...(row.typeName && { appointmentType: { text: row.typeName } }),
    ...(row.note && { comment: row.note }),
    start: start.toISOString(),
    end: new Date(start.getTime() + row.durationMinutes * 60_000).toISOString(),
    minutesDuration: row.durationMinutes,
    participant: [
      ...(row.patientId ? [{ actor: { reference: 'Patient/' + row.patientId, display: row.patientName }, status: 'accepted' }]
        : [{ actor: { display: row.patientName }, status: 'accepted' }]),
      ...(row.providerName ? [{ actor: { display: row.providerName }, status: 'accepted',
        type: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/v3-ParticipationType', code: 'PPRF' }] }] }] : []),
      { actor: { display: row.operatoryName || row.operatoryId }, status: 'accepted', type: [{ text: 'location' }] },
    ],
  };
}

export function procedureResource(row) {
  return {
    resourceType: 'Procedure', id: row.id,
    status: row.voidedAt ? 'entered-in-error' : row.status === 'referred' ? 'not-done' : 'completed',
    code: { coding: [{ system: system.procedure, code: row.code, ...(row.label && { display: row.label }) }], ...(row.label && { text: row.label }) },
    subject: { reference: 'Patient/' + row.patientId },
    performedDateTime: row.date,
    ...(row.tooth && { bodySite: [{ coding: [{ system: system.tooth, code: row.tooth }],
      ...(row.surfaces && { text: row.tooth + ' ' + row.surfaces }) }] }),
    ...(row.status !== 'done' && procedureStatus[row.status] && { outcome: { text: procedureStatus[row.status] } }),
    ...((row.note || row.voidReason) && { note: [{ text: row.voidReason ? row.note ? row.note + ' · ' + row.voidReason : row.voidReason : row.note }] }),
  };
}

export function conditionResource(row) {
  return {
    resourceType: 'Condition', id: row.id, meta: { versionId: String(row.version) },
    clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-clinical', code: row.status }] },
    verificationStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-ver-status', code: 'confirmed' }] },
    category: [{ coding: [{ system: 'http://terminology.hl7.org/CodeSystem/condition-category', code: 'problem-list-item' }] }],
    code: { text: row.description },
    ...(row.tooth && { bodySite: [{ coding: [{ system: system.tooth, code: row.tooth }] }] }),
    subject: { reference: 'Patient/' + row.patientId },
    ...(row.onset && { onsetDateTime: row.onset }),
    ...(row.resolvedOn && { abatementDateTime: row.resolvedOn }),
    recordedDate: row.createdAt,
    ...(row.note && { note: [{ text: row.note }] }),
  };
}

export function allergyResource(patientId, allergies) {
  return {
    resourceType: 'AllergyIntolerance', id: patientId,
    clinicalStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical', code: 'active' }] },
    verificationStatus: { coding: [{ system: 'http://terminology.hl7.org/CodeSystem/allergyintolerance-verification', code: 'unconfirmed' }] },
    code: { text: allergies },
    patient: { reference: 'Patient/' + patientId },
  };
}

// Valori FHIR di tipo data: AAAA, AAAA-MM o AAAA-MM-GG con prefisso; restituisce l'intervallo [inizio, fine) in date ISO.
function dateBounds(raw) {
  const match = /^(eq|ne|lt|le|gt|ge)?(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(raw);
  if (!match) throw new FhirError(400, 'invalid', 'Data di ricerca non valida: usa AAAA-MM-GG con prefisso facoltativo (ge, le, gt, lt, eq, ne).');
  const [, prefix = 'eq', year, month, day] = match;
  const first = year + '-' + (month ?? '01') + '-' + (day ?? '01');
  const time = Date.parse(first + 'T00:00:00Z');
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== first) {
    throw new FhirError(400, 'invalid', 'Data di ricerca non valida: usa AAAA-MM-GG con prefisso facoltativo (ge, le, gt, lt, eq, ne).');
  }
  const next = new Date(time);
  if (day) next.setUTCDate(next.getUTCDate() + 1);
  else if (month) next.setUTCMonth(next.getUTCMonth() + 1);
  else next.setUTCFullYear(next.getUTCFullYear() + 1);
  return { prefix, low: first, high: next.toISOString().slice(0, 10), precision: day ? 'day' : month ? 'month' : 'year' };
}

// Condizione SQL per un parametro data su una colonna testuale AAAA-MM-GG.
function dateCondition(column, raw, params) {
  const { prefix, low, high } = dateBounds(raw);
  return rangeCondition(column, prefix, low, high, params) + ` AND ${column} <> ''`;
}

// Lega solo i limiti usati dal prefisso: SQLite rifiuta parametri in eccesso.
function rangeCondition(column, prefix, low, high, params) {
  const from = () => bind(params, low);
  const to = () => bind(params, high);
  return {
    eq: () => `(${column} >= ${from()} AND ${column} < ${to()})`, ne: () => `NOT (${column} >= ${from()} AND ${column} < ${to()})`,
    lt: () => `${column} < ${from()}`, le: () => `${column} < ${to()}`,
    gt: () => `${column} >= ${to()}`, ge: () => `${column} >= ${from()}`,
  }[prefix]();
}

// Condizione su minuti UTC per giorni nel fuso dello studio.
function dayCondition(column, raw, params, timeZone) {
  const { prefix, low, high, precision } = dateBounds(raw);
  if (precision !== 'day') throw new FhirError(400, 'invalid', 'Per gli appuntamenti indica il giorno completo AAAA-MM-GG.');
  return rangeCondition(column, prefix, dayRange(low, timeZone).start, dayRange(high, timeZone).start, params);
}

function bind(params, value) {
  const name = '$p' + params.size;
  params.set(name, value);
  return name;
}

const patientReference = raw => {
  const id = raw.replace(/^(?:.*\/)?Patient\//, '');
  if (!idPattern.test(id)) throw new FhirError(400, 'invalid', 'Riferimento al paziente non valido: usa Patient/<id>.');
  return id;
};

export function attachFhirReads(db) {
  const patientColumns = `p.id, p.first_name AS firstName, p.last_name AS lastName, p.birth_date AS birthDate, p.phone,
    COALESCE(r.version, 1) AS version, COALESCE(r.email, '') AS email, COALESCE(r.reference, '') AS reference,
    r.archived_at AS archivedAt, COALESCE(r.deceased_on, '') AS deceasedOn,
    COALESCE(r.deceased_time, '') AS deceasedTime, COALESCE(r.address, '') AS address,
    COALESCE(r.address2, '') AS address2, COALESCE(r.city, '') AS city, COALESCE(r.province, '') AS province,
    COALESCE(r.postal_code, '') AS postalCode, COALESCE(r.country, '') AS country,
    COALESCE(r.preferred_language, '') AS preferredLanguage, COALESCE(r.sex, '') AS sex,
    COALESCE(r.middle_name, '') AS middleName, COALESCE(r.preferred_name, '') AS preferredName,
    COALESCE(r.title, '') AS title, COALESCE(r.salutation, '') AS salutation,
    COALESCE(r.phone_home, '') AS phoneHome, COALESCE(r.phone_work, '') AS phoneWork,
    COALESCE(r.additional_email_1, '') AS additionalEmail1, COALESCE(r.additional_email_2, '') AS additionalEmail2,
    COALESCE(r.additional_email_3, '') AS additionalEmail3, COALESCE(r.address_note, '') AS addressNote,
    COALESCE(r.first_visit, '') AS firstVisit, COALESCE(r.arrive_early_minutes, 0) AS arriveEarlyMinutes,
    COALESCE(r.billing_type_id, '') AS billingTypeId, COALESCE(r.primary_provider_id, '') AS primaryProviderId,
    COALESCE(r.secondary_provider_id, '') AS secondaryProviderId, COALESCE(r.preferred_pronoun, '') AS preferredPronoun`;
  const appointmentColumns = `a.id, a.patient_id AS patientId, a.patient_name AS patientName, a.operatory_id AS operatoryId,
    a.start_minute AS startMinute, length(a.pattern) * 5 AS durationMinutes, a.version, a.note,
    CASE WHEN a.completed_at IS NOT NULL THEN 'completed' ELSE a.status END AS status,
    NULLIF(o.name, '') AS operatoryName, pr.name AS providerName, t.name AS typeName`;
  const appointmentJoins = `FROM appointments a LEFT JOIN studio_operatories o ON o.id = a.operatory_id
    LEFT JOIN agenda_providers pr ON pr.id = a.provider_id LEFT JOIN studio_appointment_types t ON t.id = a.type_id`;
  const procedureColumns = `id, patient_id AS patientId, code, label, tooth, surfaces, date, note, status, voided_at AS voidedAt,
    void_reason AS voidReason`;
  const conditionColumns = `id, patient_id AS patientId, description, tooth, onset, note, status, resolved_on AS resolvedOn,
    created_at AS createdAt, version`;

  // Esegue conteggio e pagina con le stesse condizioni.
  function query(select, from, conditions, params, order, { count, offset }) {
    const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
    const values = Object.fromEntries(params);
    const total = db.prepare(`SELECT COUNT(*) AS total ${from}${where}`).get(values).total;
    const rows = count === 0 ? [] : db.prepare(`SELECT ${select} ${from}${where} ORDER BY ${order} LIMIT ${count} OFFSET ${offset}`).all(values);
    return { total, rows };
  }

  function searchPatients(search, paging) {
    const params = new Map();
    const conditions = [];
    for (const [key, modifier, value] of search) {
      if (['name', 'family', 'given'].includes(key)) {
        const term = bind(params, value);
        const fields = { name: ['p.first_name', 'p.last_name', "p.first_name || ' ' || p.last_name", "p.last_name || ' ' || p.first_name"],
          family: ['p.last_name'], given: ['p.first_name'] }[key];
        const test = modifier === 'exact' ? field => `${field} = ${term}`
          : modifier === 'contains' ? field => `instr(registry_fold(${field}), registry_fold(${term})) > 0`
            : field => `substr(registry_fold(${field}), 1, length(registry_fold(${term}))) = registry_fold(${term})`;
        conditions.push('(' + fields.map(test).join(' OR ') + ')');
      } else if (key === 'birthdate') {
        conditions.push('(' + value.split(',').map(item => '(' + dateCondition('p.birth_date', item, params) + ')').join(' OR ') + ')');
      } else if (key === '_id') {
        conditions.push('(' + value.split(',').map(item => 'p.id = ' + bind(params, item)).join(' OR ') + ')');
      } else if (key === 'gender') {
        conditions.push('(' + value.split(',').map(item => "COALESCE(r.sex, '') = " + bind(params, item)).join(' OR ') + ')');
      } else if (key === 'active') {
        if (!['true', 'false'].includes(value)) throw new FhirError(400, 'invalid', 'Il parametro active vale true o false.');
        conditions.push(value === 'true' ? 'r.archived_at IS NULL' : 'r.archived_at IS NOT NULL');
      } else if (key === 'identifier') {
        conditions.push('(' + value.split(',').map(item => {
          const [left, right] = item.includes('|') ? [item.slice(0, item.indexOf('|')), item.slice(item.indexOf('|') + 1)] : [null, item];
          if (left && ![system.patientId, system.reference].includes(left)) return '0';
          const term = bind(params, right);
          if (left === system.patientId) return `p.id = ${term}`;
          if (left === system.reference) return `r.reference_key = registry_fold(${term})`;
          return `(p.id = ${term} OR r.reference_key = registry_fold(${term}))`;
        }).join(' OR ') + ')');
      }
    }
    return query(patientColumns, 'FROM patients p LEFT JOIN patient_registration r ON r.patient_id = p.id', conditions, params,
      'registry_fold(p.last_name), registry_fold(p.first_name), p.id', paging);
  }

  function searchAppointments(search, paging, timeZone) {
    const params = new Map();
    const conditions = [];
    for (const [key, , value] of search) {
      if (key === 'patient') conditions.push('a.patient_id = ' + bind(params, patientReference(value)));
      else if (key === '_id') conditions.push('(' + value.split(',').map(item => 'a.id = ' + bind(params, item)).join(' OR ') + ')');
      else if (key === 'date') {
        conditions.push('(' + value.split(',').map(item => '(' + dayCondition('a.start_minute', item, params, timeZone) + ')').join(' OR ') + ')');
      }
      else if (key === 'status') {
        conditions.push('(' + value.split(',').map(item => {
          const status = appointmentStatusBack[item];
          if (!status) return '0';
          return status === 'completed' ? 'a.completed_at IS NOT NULL'
            : `(a.completed_at IS NULL AND a.status = ${bind(params, status)})`;
        }).join(' OR ') + ')');
      }
    }
    return query(appointmentColumns, appointmentJoins, conditions, params, 'a.start_minute, a.id', paging);
  }

  function searchProcedures(search, paging) {
    const params = new Map();
    // Le prestazioni da eseguire e le condizioni non sono procedure eseguite: restano fuori dalla risorsa Procedure.
    const conditions = ["status NOT IN ('planned', 'condition')"];
    for (const [key, , value] of search) {
      if (key === 'patient') conditions.push('patient_id = ' + bind(params, patientReference(value)));
      else if (key === '_id') conditions.push('(' + value.split(',').map(item => 'id = ' + bind(params, item)).join(' OR ') + ')');
      else if (key === 'date') conditions.push('(' + value.split(',').map(item => '(' + dateCondition('date', item, params) + ')').join(' OR ') + ')');
      else if (key === 'status') {
        conditions.push('(' + value.split(',').map(item => item === 'completed' ? "(voided_at IS NULL AND status <> 'referred')"
          : item === 'not-done' ? "(voided_at IS NULL AND status = 'referred')"
          : item === 'entered-in-error' ? 'voided_at IS NOT NULL' : '0').join(' OR ') + ')');
      }
    }
    return query(procedureColumns, 'FROM clinical_procedures', conditions, params, 'date DESC, created_at DESC, id', paging);
  }

  function searchConditions(search, paging) {
    const params = new Map();
    const conditions = [];
    for (const [key, , value] of search) {
      if (key === 'patient') conditions.push('patient_id = ' + bind(params, patientReference(value)));
      else if (key === '_id') conditions.push('(' + value.split(',').map(item => 'id = ' + bind(params, item)).join(' OR ') + ')');
      else if (key === 'clinical-status') {
        conditions.push('(' + value.split(',').map(item => ['active', 'resolved'].includes(item) ? 'status = ' + bind(params, item) : '0').join(' OR ') + ')');
      }
    }
    return query(conditionColumns, 'FROM clinical_problems', conditions, params, 'onset DESC, created_at DESC, id', paging);
  }

  function searchAllergies(search, paging) {
    const params = new Map();
    const conditions = ["trim(allergies) <> ''"];
    for (const [key, , value] of search) {
      if (key === 'patient') conditions.push('patient_id = ' + bind(params, patientReference(value)));
      else if (key === '_id') conditions.push('(' + value.split(',').map(item => 'patient_id = ' + bind(params, item)).join(' OR ') + ')');
    }
    return query('patient_id AS patientId, allergies', 'FROM clinical_profiles', conditions, params, 'patient_id', paging);
  }

  return { searchPatients, searchAppointments, searchProcedures, searchConditions, searchAllergies };
}

const toResource = {
  Patient: patientResource,
  Appointment: appointmentResource,
  Procedure: procedureResource,
  Condition: conditionResource,
  AllergyIntolerance: row => allergyResource(row.patientId, row.allergies.trim()),
};

// Legge i parametri di ricerca: sconosciuti, ripetuti senza senso o con modificatori non supportati danno 400.
function searchParameters(type, searchParams) {
  const allowed = resources[type].params;
  const search = [];
  let count = 20;
  let offset = 0;
  let summaryCount = false;
  for (const [rawKey, value] of searchParams) {
    const [key, modifier] = rawKey.split(':');
    if (key === '_count') {
      count = Number(value);
      if (!/^\d{1,3}$/.test(value) || count > 100) throw new FhirError(400, 'invalid', '_count va da 0 a 100.');
      continue;
    }
    if (key === '_offset') {
      offset = Number(value);
      if (!/^\d{1,6}$/.test(value)) throw new FhirError(400, 'invalid', '_offset deve essere un numero intero non negativo.');
      continue;
    }
    if (key === '_format') {
      if (!['json', 'application/json', 'application/fhir+json'].includes(value)) throw new FhirError(406, 'not-supported', 'È disponibile solo il formato JSON.');
      continue;
    }
    if (key === '_summary') {
      if (value !== 'count') throw new FhirError(400, 'not-supported', 'È supportato solo _summary=count.');
      summaryCount = true;
      continue;
    }
    if (!allowed.includes(key)) throw new FhirError(400, 'not-supported', 'Parametro di ricerca non supportato: ' + rawKey + '.');
    if (modifier !== undefined && !(paramTypes[key] === 'string' && ['exact', 'contains'].includes(modifier))) {
      throw new FhirError(400, 'not-supported', 'Modificatore non supportato: ' + rawKey + '.');
    }
    if (!value || value.length > 200) throw new FhirError(400, 'invalid', 'Valore del parametro ' + rawKey + ' non valido.');
    search.push([key, modifier, value]);
  }
  if (summaryCount) count = 0;
  return { search, paging: { count, offset } };
}

function bundle(baseUrl, type, searchParams, { total, rows }, { count, offset }) {
  const link = (relation, start) => {
    const params = new URLSearchParams(searchParams);
    params.set('_count', String(count));
    params.set('_offset', String(start));
    return { relation, url: baseUrl + '/' + type + '?' + params };
  };
  const links = [link('self', offset)];
  if (count > 0 && offset + count < total) links.push(link('next', offset + count));
  if (count > 0 && offset > 0) links.push(link('previous', Math.max(0, offset - count)));
  return {
    resourceType: 'Bundle', type: 'searchset', total, link: links,
    ...(rows.length && { entry: rows.map(row => {
      const resource = toResource[type](row);
      return { fullUrl: baseUrl + '/' + type + '/' + resource.id, resource, search: { mode: 'match' } };
    }) }),
  };
}

async function readFhirBody(request, limit = 64 * 1024) {
  const type = request.headers['content-type']?.split(';')[0].trim().toLowerCase();
  if (!['application/fhir+json', 'application/json'].includes(type)) {
    throw new FhirError(415, 'not-supported', 'Il corpo deve essere application/fhir+json.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      request.resume();
      throw new FhirError(413, 'too-costly', 'Risorsa troppo grande.');
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new FhirError(400, 'structure', 'Il corpo non è un JSON valido.');
  }
}

// Gestisce una richiesta sotto /fhir/R4. Restituisce dopo aver scritto la risposta.
export async function handleFhir({ request, response, url, user, bearer, permissions, store, reads, audit, auditAvailable, origin,
  timeZone, translate = message => message }) {
  const baseUrl = origin + fhirBase;
  const path = url.pathname.slice(fhirBase.length);
  const segments = path.split('/').filter(Boolean);
  const method = request.method;
  let operation = 'fhir:unknown';
  let targetId = null;
  const send = (status, body, headers = {}) => {
    response.writeHead(status, { 'Content-Type': fhirJson, ...headers });
    response.end(JSON.stringify(body));
  };
  response.once('finish', () => audit({ actor: user?.sub ?? null, operation, targetId, status: response.statusCode }));
  try {
    if (!url.pathname.startsWith(fhirBase) || (path && !path.startsWith('/'))) throw new FhirError(404, 'not-found', 'Risorsa non trovata.');
    const accept = request.headers.accept;
    if (accept && !/(?:^|[,\s])(?:\*\/\*|application\/\*|application\/(?:fhir\+)?json)/.test(accept)) {
      throw new FhirError(406, 'not-supported', 'È disponibile solo il formato JSON.');
    }
    if (segments[0] === 'metadata' && segments.length === 1) {
      operation = 'fhir:metadata';
      if (method !== 'GET') throw new FhirError(405, 'not-supported', 'Metodo non supportato.');
      send(200, capabilityStatement(baseUrl));
      return;
    }
    if (bearer === undefined) {
      throw new FhirError(401, 'login', 'Indica un token API con l’intestazione Authorization: Bearer.');
    }
    if (!user) throw new FhirError(401, 'login', 'Token API non valido, scaduto o revocato.');
    const [type, id, extra] = segments;
    const definition = Object.hasOwn(resources, type ?? '') ? resources[type] : null;
    if (!definition || extra !== undefined) throw new FhirError(404, 'not-found', 'Tipo di risorsa non supportato.');
    operation = 'fhir:' + type.toLowerCase() + ':' + (method === 'POST' ? 'create' : id ? 'read' : 'search');
    if (method === 'POST' && id === undefined && definition.create) {
      if (!permissions.includes(definition.create)) throw new FhirError(403, 'forbidden', 'Operazione non consentita per il tuo ruolo.');
      if (!auditAvailable()) throw new FhirError(503, 'transient', 'Il registro degli accessi non è disponibile: le modifiche sono sospese.');
      const body = await readFhirBody(request);
      if (body?.resourceType !== 'Patient') throw new FhirError(400, 'invalid', 'Invia una singola risorsa Patient.');
      let rows;
      try {
        rows = patientsFromFhir(body);
      } catch (error) {
        throw new FhirError(400, 'invalid', error.message);
      }
      let result;
      try {
        result = store.patientRegistry.importPatients(rows, { apply: true, actor: user });
      } catch (error) {
        if (error instanceof PatientError) {
          throw new FhirError(400, 'invariant', error.details?.rows?.find(item => item.message)?.message ?? error.message);
        }
        throw error;
      }
      const [outcome] = result.rows;
      if (outcome.status !== 'new') throw new FhirError(409, 'duplicate', outcome.message ?? 'Paziente già presente.');
      targetId = outcome.id;
      const patient = store.patientRegistry.get(outcome.id);
      send(201, patientResource(patient), {
        Location: baseUrl + '/Patient/' + patient.id, ETag: 'W/"' + patient.version + '"',
      });
      return;
    }
    if (method !== 'GET') throw new FhirError(405, 'not-supported', 'Metodo non supportato.');
    if (!permissions.includes(definition.permission)) throw new FhirError(403, 'forbidden', 'Operazione non consentita per il tuo ruolo.');
    const search = {
      Patient: (items, paging) => reads.searchPatients(items, paging),
      Appointment: (items, paging) => reads.searchAppointments(items, paging, timeZone),
      Procedure: (items, paging) => reads.searchProcedures(items, paging),
      Condition: (items, paging) => reads.searchConditions(items, paging),
      AllergyIntolerance: (items, paging) => reads.searchAllergies(items, paging),
    }[type];
    if (id !== undefined) {
      if (!/^[A-Za-z0-9\-.]{1,64}$/.test(id)) throw new FhirError(400, 'invalid', 'Identificativo non valido.');
      const { rows } = search([['_id', undefined, id]], { count: 1, offset: 0 });
      if (!rows.length) throw new FhirError(404, 'not-found', 'Risorsa non trovata.');
      const resource = toResource[type](rows[0]);
      targetId = type === 'Patient' ? id : rows[0].patientId ?? null;
      send(200, resource, resource.meta?.versionId ? { ETag: 'W/"' + resource.meta.versionId + '"' } : {});
      return;
    }
    const { search: items, paging } = searchParameters(type, url.searchParams);
    const patientParam = items.find(([key]) => key === 'patient');
    if (patientParam) targetId = patientReference(patientParam[2]);
    send(200, bundle(baseUrl, type, url.searchParams, search(items, paging), paging));
  } catch (error) {
    if (error instanceof FhirError) {
      send(error.status, operationOutcome(error.code, translate(error.message)),
        error.status === 401 ? { 'WWW-Authenticate': 'Bearer realm="OpenDental Web FHIR"' } : {});
      return;
    }
    console.error('FHIR:', error.code ?? error.name);
    send(500, operationOutcome('exception', translate('Errore interno dell’agenda.')));
  }
}
