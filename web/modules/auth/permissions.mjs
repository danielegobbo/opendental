const roles = new Map([
  // programs:launch avvia i collegamenti a programmi terzi (imaging, telecamere intraorali) con i dati del paziente.
  ['reception', ['patients:read', 'patients:write', 'agenda:read', 'agenda:write', 'recalls:read', 'recalls:write',
    'messages:read', 'messages:write', 'programs:launch']],
  ['clinico', ['patients:read', 'agenda:read', 'clinical:read', 'clinical:write', 'treatment:read', 'treatment:write',
    'documents:read', 'documents:write', 'workflow:read', 'workflow:write', 'programs:launch']],
  ['contabilita', ['patients:read', 'account:read', 'account:write', 'insurance:read', 'insurance:write', 'reports:read']],
  // L'unione delle schede sposta dati clinici e contabili: permesso distinto, come in Open Dental.
  ['amministratore', ['audit:read', 'tables:read', 'tables:write', 'patients:merge']],
  ['esportazione', ['patients:read', 'exchange:read', 'exchange:write']],
]);

export function permissionsFor(userRoles) {
  const granted = [...new Set(userRoles.flatMap(role => roles.get(role) ?? []))];
  // Le Definizioni e i nomi dei listini servono a ogni schermata: lettura per qualsiasi ruolo valido.
  return granted.length ? [...granted, 'definitions:read'] : granted;
}

const id = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const patient = '^/api/patients/' + id;
export const procedureCatalogPath = /^\/api\/tables\/procedures(?:\/([^/]+))?$/;
export const procedureHistoryPath = /^\/api\/tables\/procedure-history\/([A-Z0-9][A-Z0-9._-]{0,63})$/;
export const agendaAvailabilityPath = new RegExp('^/api/tables/agenda(?:/(providers|windows|repeat)(?:/(' + id + '))?)?$');
export const agendaWaitlistPath = new RegExp('^/api/agenda/waitlist(?:/(' + id + '))?$');
export const agendaViewsPath = new RegExp('^/api/agenda/views(?:/(' + id + '))?$');
const resourceRules = [
  [new RegExp(patient + '/merge$'), 'patients', 'merge'],
  [new RegExp('^/api/patients(?:/' + id + ')?$'), 'patients'],
  [new RegExp(patient + '/(?:registration-status|duplicates|household|relationships(?:/' + id + ')?|alerts(?:/' + id + ')?)$'), 'patients'],
  [new RegExp('^/api/agenda(?:/' + id + ')?$'), 'agenda'],
  [new RegExp('^/api/agenda/(?:unscheduled|' + id + '/(?:reschedule|unscheduled-close))$'), 'agenda'],
  [new RegExp('^/api/agenda/(?:confirmations|' + id + '/confirmation)$'), 'agenda'],
  [new RegExp('^/api/agenda/' + id + '/history$'), 'agenda'],
  [new RegExp('^/api/agenda/' + id + '/reminder$'), 'agenda'],
  [new RegExp('^/api/agenda/(?:arrivals|' + id + '/arrival)$'), 'agenda'],
  [/^\/api\/agenda\/openings$/, 'agenda'],
  [agendaWaitlistPath, 'agenda'],
  [new RegExp('^/api/agenda/online-requests(?:/' + id + ')?$|' + patient + '/booking-link$'), 'agenda'],
  [new RegExp(patient + '/messages$|^/api/communications/(?:outbox|inbox)(?:/' + id + ')?$'), 'messages'],
  [agendaViewsPath, 'agenda'],
  [/^\/api\/agenda\/waitlist-matches$/, 'agenda'],
  [new RegExp('^/api/agenda/' + id + '/treatment(?:/complete)?$'), 'workflow'],
  [new RegExp(patient + '/clinical(?:/(?:notes|teeth|procedures(?:/' + id + ')?))?$'), 'clinical'],
  [new RegExp(patient + '/clinical/teeth/[0-9]{2}/history$'), 'clinical'],
  [new RegExp('^/api/clinical/note-templates(?:/' + id + ')?$'), 'clinical'],
  [new RegExp(patient + '/clinical/notes/' + id + '/validation$'), 'clinical'],
  [new RegExp(patient + '/clinical/(?:perio|prescriptions|problems|medications|laboratory)(?:/' + id + ')?$'), 'clinical'],
  [new RegExp(patient + '/treatment$'), 'treatment'],
  [new RegExp('^/api/treatment/templates(?:/' + id + ')?$'), 'treatment'],
  [new RegExp(patient + '/account(?:/(?:charge-completed|allocations|statement|payment-plans(?:/' + id + ')?|invoices(?:/' + id + '(?:/fatturapa[.]xml)?)?|entries/' + id + '/reverse))?$'), 'account'],
  [new RegExp(patient + '/account/household-payments(?:/' + id + '/reverse)?$'), 'account'],
  [new RegExp(patient + '/documents(?:/' + id + '|/consents|/mounts(?:/' + id + ')?)?$'), 'documents'],
  [new RegExp(patient + '/letters$'), 'documents'],
  [new RegExp('^/api/recalls(?:/communications|/campaign)?$|' + patient + '/(?:recalls(?:/' + id + ')?|communications)$'), 'recalls'],
  [/^\/api\/insurance\/(?:claims|remittance|carriers|plans|tariffs)$/, 'insurance'],
  [new RegExp(patient + '/insurance(?:/estimate|/coordinated-estimate|/claims(?:/' + id + ')?|/' + id + ')?$'), 'insurance'],
  [/^\/api\/reports(?:\.csv)?$/, 'reports'],
  [new RegExp(patient + '/exchange(?:[.]json|[.]fhir[.]json|[.]hl7|/preview|/import)$'), 'exchange'],
  [/^\/api\/exchange\/(?:agenda[.](?:csv|ics|hl7)|patients[.]csv|patients\/(?:preview|import))$/, 'exchange'],
  [/^\/api\/audit(?:\.csv|\/summary|\/verify)?$/, 'audit'],
  [procedureCatalogPath, 'tables'],
  [procedureHistoryPath, 'tables'],
  [/^\/api\/tables\/definitions(?:\/[a-z-]+)?$/, 'tables'],
  [/^\/api\/tables\/fee-schedules(?:\/(?:studio|[0-9a-f-]{36})(?:[.]csv|\/prices|\/(?:adjust|import)\/(?:preview|apply))?)?$/, 'tables'],
  [/^\/api\/definitions$/, 'definitions'],
  [new RegExp('^/api/tables/(?:document|prescription)-templates(?:/' + id + ')?$'), 'tables'],
  [/^\/api\/account\/definitions$/, 'account'],
  [/^\/api\/account\/(?:statements|daily-close)$/, 'account'],
  [/^\/api\/tables\/(?:operatories|providers|message-templates|communications|api-tokens|appointment-types|studio|studio-profile|carriers(?:\/[^/]+)?|recall-rules(?:\/[^/]+)?|(?:price-tools|procedure-import)\/(?:preview|apply)|procedures[.]csv)$/, 'tables'],
  [agendaAvailabilityPath, 'tables'],
  // Interoperabilità: collegamenti a programmi terzi e interfaccia HL7 v2.
  [/^\/api\/program-links$/, 'programs', 'launch'],
  [new RegExp(patient + '/program-links/' + id + '/launch$'), 'programs', 'launch'],
  [new RegExp('^/api/tables/program-links(?:/' + id + ')?$'), 'tables'],
  [new RegExp('^/api/exchange/hl7(?:/deliver|/' + id + '(?:/resend)?)?$'), 'exchange'],
];
const firstId = new RegExp('/(' + id + ')(?:/|$)');

export function apiRule(path, method) {
  const match = resourceRules.find(([pattern]) => pattern.test(path));
  if (!match) return null;
  const resource = match[1];
  if (match[2]) return { permission: resource + ':' + match[2], targetId: firstId.exec(path)?.[1] ?? null };
  const action = method === 'GET' || /\/insurance\/(?:coordinated-)?estimate$|\/exchange\/(?:patients\/)?preview$/.test(path) ? 'read' : 'write';
  return { permission: resource + ':' + action, targetId: firstId.exec(path)?.[1] ?? null };
}
