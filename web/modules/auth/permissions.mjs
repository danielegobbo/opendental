import { addDays } from '../agenda/public/studio-zone.mjs';

// Catalogo dei permessi: i due di modulo (consultare e modificare) e quelli per funzione, che si sommano al permesso
// del modulo. Un gruppo senza il permesso di una funzione può usare il resto del modulo. Sul modello di GroupPermissions.
export const permissionCatalog = [
  ['patients', 'Pazienti', [['read', 'Consultare'], ['write', 'Modificare'],
    ['archive', 'Archiviare e riattivare schede'], ['merge', 'Unire schede duplicate'], ['delete', 'Eliminare schede senza dati collegati']]],
  ['agenda', 'Agenda', [['read', 'Consultare'], ['write', 'Modificare'], ['create', 'Creare appuntamenti'],
    ['edit', 'Spostare e modificare appuntamenti'], ['break', 'Disdire appuntamenti'], ['delete', 'Eliminare appuntamenti'],
    ['online', 'Gestire le prenotazioni online']]],
  ['clinical', 'Cartella clinica', [['read', 'Consultare'], ['write', 'Modificare'], ['sign', 'Validare le note cliniche'],
    ['void-procedure', 'Annullare una prestazione eseguita'], ['prescribe', 'Emettere e annullare prescrizioni']]],
  ['treatment', 'Piani di cura', [['read', 'Consultare'], ['write', 'Modificare'], ['accept', 'Accettare e rifiutare piani']]],
  ['workflow', 'Prestazioni della visita', [['read', 'Consultare'], ['write', 'Modificare'], ['complete', 'Completare la visita']]],
  ['documents', 'Documenti', [['read', 'Consultare'], ['write', 'Modificare'], ['create', 'Acquisire e inserire allegati'],
    ['export', 'Scaricare, copiare ed esportare allegati'], ['archive', 'Archiviare e ripristinare allegati'],
    ['sign', 'Raccogliere consensi firmati']]],
  ['account', 'Contabilità', [['read', 'Consultare'], ['write', 'Modificare'], ['adjust', 'Registrare rettifiche e rimborsi'],
    ['void-payment', 'Annullare un pagamento'], ['void-entry', 'Stornare altri movimenti'],
    ['past', 'Registrare e correggere movimenti di giorni passati'], ['invoice', 'Emettere fatture'],
    ['void-invoice', 'Annullare fatture'], ['payment-plan', 'Gestire i piani di rateizzazione'], ['close-day', 'Chiudere la giornata contabile'],
    ['deposit', 'Gestire le distinte di versamento']]],
  ['insurance', 'Assicurazioni', [['read', 'Consultare'], ['write', 'Modificare'], ['collect', 'Registrare i pagamenti delle compagnie'],
    ['plans', 'Modificare piani e tariffe assicurative']]],
  ['recalls', 'Richiami', [['read', 'Consultare'], ['write', 'Modificare'], ['campaign', 'Inviare campagne di richiamo']]],
  ['messages', 'Messaggi', [['read', 'Consultare'], ['write', 'Modificare'], ['send', 'Inviare messaggi ai pazienti']]],
  ['reports', 'Report', [['read', 'Consultare'], ['all-providers', 'Vedere la produzione di tutti gli operatori'],
    ['build', 'Comporre, salvare e approvare report']]],
  ['tasks', 'Attività', [['read', 'Consultare'], ['write', 'Creare e chiudere attività'],
    ['manage', 'Eliminare attività e gestire gli elenchi']]],
  ['intercom', 'Messaggi interni', [['read', 'Ricevere e confermare'], ['write', 'Inviare ai colleghi']]],
  ['timeclock', 'Timbrature', [['use', 'Timbrare e vedere il proprio cartellino'], ['manage', 'Vedere e correggere i cartellini di tutti']]],
  ['inventory', 'Magazzino', [['read', 'Consultare'], ['write', 'Modificare articoli, giacenze e segnalazioni'], ['order', 'Gestire gli ordini'],
    ['suppliers', 'Gestire i fornitori'], ['equipment', 'Gestire le attrezzature'], ['delete-equipment', 'Eliminare le attrezzature']]],
  ['exchange', 'Scambio dati', [['read', 'Consultare'], ['write', 'Importare e reinviare']]],
  ['backup', 'Copie di sicurezza', [['create', 'Creare e controllare le copie'], ['download', 'Scaricare una copia completa dell’archivio'],
    ['restore', 'Ripristinare ed eliminare le copie']]],
  ['data', 'Esportazioni', [['export', 'Esportare dati in file']]],
  ['programs', 'Programmi collegati', [['launch', 'Avviare i programmi collegati']]],
  ['tables', 'Gestione', [['read', 'Consultare'], ['write', 'Modificare'], ['fees', 'Modificare prestazioni e listini'],
    ['tokens', 'Gestire i token API']]],
  ['audit', 'Audit accessi', [['read', 'Consultare']]],
  ['users', 'Accesso', [['manage', 'Gestire utenti e gruppi']]],
].map(([id, label, entries]) => ({ id, label, permissions: entries.map(([action, name]) => ({ id: id + ':' + action, label: name })) }));
export const allPermissions = permissionCatalog.flatMap(module => module.permissions.map(permission => permission.id));
// Permessi con un limite in giorni: i movimenti più vecchi restano bloccati. Senza limite valgono per ogni data.
export const limitedPermissions = ['account:past'];
// Amministrazione: riservata alle persone, mai ai token dei sistemi esterni.
export const reservedPermissions = ['tables:read', 'tables:write', 'tables:fees', 'tables:tokens', 'audit:read', 'users:manage', 'timeclock:manage',
  'backup:create', 'backup:download', 'backup:restore'];
// Legati alla persona: un gruppo che li contiene si può dare a un token, che però non li riceve.
export const personalPermissions = ['timeclock:use'];

const modulePermissions = (id, excluded = []) => allPermissions.filter(permission => permission.startsWith(id + ':') && !excluded.includes(permission));
// Gruppi predefiniti: i ruoli delle versioni precedenti, con gli stessi effetti.
export const defaultGroups = new Map([
  // programs:launch avvia i collegamenti a programmi terzi (imaging, telecamere intraorali) con i dati del paziente.
  ['reception', { name: 'Reception', permissions: [...modulePermissions('patients', ['patients:merge', 'patients:delete']), ...modulePermissions('agenda'),
    ...modulePermissions('recalls'), ...modulePermissions('messages'), ...modulePermissions('tasks'), ...modulePermissions('intercom'), 'timeclock:use', 'inventory:read', 'inventory:write', 'inventory:order', 'programs:launch'] }],
  // Il clinico prenota e sposta le visite, anche dai piani di cura; disdette, eliminazioni e prenotazioni online restano alla reception.
  ['clinico', { name: 'Clinico', permissions: ['patients:read', 'agenda:read', 'agenda:write', 'agenda:create', 'agenda:edit', ...modulePermissions('clinical'), ...modulePermissions('treatment'),
    ...modulePermissions('documents'), ...modulePermissions('workflow'), ...modulePermissions('tasks'), ...modulePermissions('intercom'), 'timeclock:use', 'inventory:read', 'inventory:write', 'programs:launch'] }],
  ['contabilita', { name: 'Contabilità', permissions: ['patients:read', ...modulePermissions('account'), ...modulePermissions('insurance'), ...modulePermissions('intercom'), 'timeclock:use',
    ...modulePermissions('inventory'), ...modulePermissions('reports'), 'data:export'] }],
  // L'unione delle schede sposta dati clinici e contabili: permesso distinto, come in Open Dental.
  ['amministratore', { name: 'Amministratore', permissions: ['audit:read', ...modulePermissions('tables'), ...modulePermissions('intercom'), ...modulePermissions('timeclock'), ...modulePermissions('inventory'), ...modulePermissions('backup'), 'patients:merge', 'patients:delete', 'users:manage', 'data:export'] }],
  ['esportazione', { name: 'Esportazione', permissions: ['patients:read', 'exchange:read', 'exchange:write', 'data:export'] }],
]);

// Le Definizioni e i nomi dei listini servono a ogni schermata: lettura per chiunque abbia almeno un permesso.
export const withDefinitions = granted => granted.length ? [...granted, 'definitions:read'] : granted;

// Permessi dei soli gruppi predefiniti, senza le modifiche fatte in Gestione (quelle sono in access.mjs).
export function permissionsFor(groupIds) {
  return withDefinitions([...new Set(groupIds.flatMap(id => defaultGroups.get(id)?.permissions ?? []))]);
}

const id = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const patient = '^/api/patients/' + id;
export const procedureCatalogPath = /^\/api\/tables\/procedures(?:\/([^/]+))?$/;
export const procedureHistoryPath = /^\/api\/tables\/procedure-history\/([A-Z0-9][A-Z0-9._-]{0,63})$/;
export const agendaAvailabilityPath = new RegExp('^/api/tables/agenda(?:/(providers|windows|repeat|paste|clear|staff|staff-shifts|templates|apply-template)(?:/(' + id + '))?)?$');
export const agendaWaitlistPath = new RegExp('^/api/agenda/waitlist(?:/(' + id + '))?$');
export const agendaAsapOffersPath = new RegExp('^/api/agenda/asap-offers(?:/(' + id + '))?$');
export const agendaViewsPath = new RegExp('^/api/agenda/views(?:/(' + id + '))?$');
export const usersPath = new RegExp('^/api/tables/users(?:/(' + id + ')(?:/(password|totp-reset|sessions))?)?$');
export const groupsPath = new RegExp('^/api/tables/groups(?:/([a-z]{1,40}|' + id + ')(?:/(restore))?)?$');
export const providerGroupsPath = /^\/api\/tables\/provider-groups$/;
export const profilePath = /^\/api\/profile(?:\/(password|totp|sessions))?$/;
const resourceRules = [
  [usersPath, 'users', 'manage'], [groupsPath, 'users', 'manage'], [providerGroupsPath, 'users', 'manage'],
  [new RegExp(patient + '/merge$'), 'patients', 'merge'],
  // Eliminazione della scheda: l'anteprima dei dati collegati con la lettura, l'eliminazione con il permesso dedicato.
  [new RegExp(patient + '/deletion$'), 'patients', method => method === 'GET' ? 'read' : 'delete'],
  [/^\/api\/patients\/status-tool$/, 'patients'],
  [/^\/api\/patients\/options$/, 'patients'],
  [new RegExp('^/api/patients(?:/' + id + ')?$'), 'patients'],
  [new RegExp(patient + '/(?:registration-status|duplicates|photo|(?:household(?:/(?:members|share|guardians))?|super-family|fields|clones(?:/(?:sync|' + id + '))?)|relationships(?:/' + id + ')?|alerts(?:/' + id + ')?|referrals(?:/' + id + '(?:/slip)?)?|discount-plans(?:/' + id + ')?)$'), 'patients'],
  [new RegExp('^/api/agenda(?:/' + id + ')?$'), 'agenda'],
  [/^\/api\/agenda\/insurance-verification$/, 'insurance'],
  [new RegExp('^/api/agenda/(?:unscheduled|' + id + '/(?:reschedule|unscheduled-close))$'), 'agenda'],
  [new RegExp('^/api/agenda/(?:confirmations|' + id + '/confirmation)$'), 'agenda'],
  [new RegExp('^/api/agenda/' + id + '/(?:history|route-sheet)$'), 'agenda'],
  [new RegExp('^/api/agenda/' + id + '/reminder$'), 'agenda'],
  [new RegExp('^/api/agenda/' + id + '/contact$'), 'agenda'],
  [new RegExp('^/api/agenda/(?:arrivals|' + id + '/(?:arrival|checkin-code))$'), 'agenda'],
  [/^\/api\/agenda\/(?:openings|month|conflicts|planned|household-recall)$/, 'agenda'],
  [new RegExp('^/api/agenda/(?:planned-visits|notes)(?:/' + id + ')?$'), 'agenda'],
  [agendaWaitlistPath, 'agenda'],
  // Offerte ASAP: storico con agenda:read; invio e annullamento con agenda:create e messages:send.
  [agendaAsapOffersPath, 'agenda', method => method === 'GET' ? 'read' : 'create'],
  [new RegExp('^/api/agenda/online-requests(?:/' + id + ')?$|' + patient + '/booking-link$'), 'agenda'],
  [new RegExp(patient + '/messages$|^/api/communications/(?:outbox|inbox)(?:/' + id + ')?$'), 'messages'],
  [agendaViewsPath, 'agenda'],
  [/^\/api\/agenda\/configuration$/, 'agenda'],
  [/^\/api\/agenda\/waitlist-matches$/, 'agenda'],
  [/^\/api\/agenda\/waitlist-offers$/, 'agenda'],
  [new RegExp('^/api/agenda/' + id + '/treatment(?:/complete)?$'), 'workflow'],
  [new RegExp(patient + '/clinical(?:/(?:notes|teeth|timeline|summary|layout|odontogram|procedure-links|exam-sheets(?:/' + id + ')?|marks(?:/' + id + ')?|procedures(?:/' + id + ')?))?$'), 'clinical'],
  [new RegExp(patient + '/clinical/teeth/[0-9]{2}/history$'), 'clinical'],
  [new RegExp('^/api/clinical/(?:note-templates|chart-views|exam-templates)(?:/' + id + ')?$'), 'clinical'],
  [new RegExp(patient + '/clinical/notes/' + id + '/validation$'), 'clinical'],
  [new RegExp(patient + '/clinical/(?:perio|prescriptions|problems|medications|laboratory)(?:/' + id + ')?$'), 'clinical'],
  [new RegExp(patient + '/ortho-chart(?:/' + id + ')?$'), 'clinical'],
  [new RegExp('^/api/tables/ortho-columns(?:/' + id + ')?$'), 'tables'],
  [new RegExp('^/api/tables/patient-(?:fields|required-fields)(?:/' + id + ')?$'), 'tables'],
  [new RegExp(patient + '/treatment$'), 'treatment'],
  [new RegExp('^/api/treatment/templates(?:/' + id + ')?$'), 'treatment'],
  [new RegExp(patient + '/account(?:/(?:charge-completed|allocations|statement|payment-plans(?:/' + id + ')?|invoices(?:/' + id + '(?:/fatturapa[.]xml)?)?|adjustments|transfers|financial-note|communications|super-family|quick-charges|repeating-charges(?:/(?:post|' + id + '))?|payments|prepayments|walkout|statement-email|ortho-cases(?:/' + id + '(?:/charges)?)?|entries/' + id + '(?:/(?:reverse|not-performed|history))?))?$'), 'account'],
  [new RegExp(patient + '/account/household-payments(?:/' + id + '/reverse)?$'), 'account'],
  [new RegExp(patient + '/documents(?:/' + id + '(?:/(?:move|signature|history))?|/consents|/forms|/acquisition|/mounts(?:/' + id + '(?:/move)?)?)?$'), 'documents'],
  [new RegExp(patient + '/letters$'), 'documents'],
  // Preferenze dell'elenco: ogni utente che lo consulta salva le proprie.
  [/^\/api\/documents\/preferences$/, 'documents', 'read'],
  // Immagini ricevute dai dispositivi e non ancora abbinate a un paziente.
  [new RegExp('^/api/documents/captures(?:/scan|/' + id + ')?$'), 'documents'],
  [new RegExp('^/api/recalls(?:/communications|/campaign)?$|' + patient + '/(?:recalls(?:/' + id + ')?|communications)$'), 'recalls'],
  [/^\/api\/insurance\/(?:claims|remittance|carriers|plans|tariffs|submissions)$/, 'insurance'],
  [new RegExp(patient + '/insurance/(?:eligibility|claims/' + id + '/submission)$'), 'insurance'],
  [new RegExp(patient + '/account/invoices/' + id + '/sdi$'), 'account'],
  [/^\/api\/account\/sdi$/, 'account'],
  // Stampa ed etichette delle pratiche scelte: solo lettura, con gli identificativi nel corpo.
  [/^\/api\/insurance\/claims\/(?:print|labels)$/, 'insurance', 'read'],
  [/^\/api\/insurance\/claims\/(?:work|batch)$/, 'insurance', 'write'],
  [new RegExp('^/api/insurance/(?:claims/status|payments(?:/candidates|/' + id + '(?:/(?:attach|detach|files(?:/' + id + ')?))?)?)$'), 'insurance'],
  [new RegExp(patient + '/insurance(?:/estimate|/coordinated-estimate|/claims(?:/' + id + ')?|/preauths(?:/' + id + ')?|/' + id + ')?$'), 'insurance'],
  [/^\/api\/reports(?:\.csv|\/options)?$/, 'reports'],
  // I preferiti sono della persona: basta la lettura.
  [/^\/api\/reports\/favorites$/, 'reports', 'read'],
  [/^\/api\/reports\/list-actions$/, 'reports', 'read'],
  // Approvare e annullare i conteggi richiede anche tables:write e la produzione di tutti: lo controlla la rotta.
  [new RegExp('^/api/reports/compensation(?:/' + id + ')?$'), 'reports', 'read'],
  [/^\/api\/tables\/(?:reports|compensation)$/, 'tables'],
  // Segnare come letta e seguire un elenco riguardano solo l'utente: basta la lettura.
  [new RegExp('^/api/tasks/(?:' + id + '/read|lists/' + id + '/subscription)$'), 'tasks', 'read'],
  [new RegExp('^/api/tasks/lists(?:/' + id + ')?$'), 'tasks', 'manage'],
  [new RegExp('^/api/tasks(?:/options|/' + id + '(?:/(?:notes|copy|files(?:/' + id + ')?))?)?$'), 'tasks'],
  [/^\/api\/staff-messages(?:\/options)?$/, 'intercom'],
  [new RegExp('^/api/staff-messages/' + id + '$'), 'intercom', 'read'],
  // Timbrature: con «use» solo le proprie; correzioni, cartellini degli altri, regole e periodi con «manage».
  [new RegExp('^/api/timeclock(?:/(?:punch|day|notes/' + id + '))?$'), 'timeclock', 'use'],
  [new RegExp('^/api/timeclock/(?:card|staff(?:[.]csv)?|settings|rules|(?:events|adjustments|periods)(?:/' + id + ')?)$'), 'timeclock', 'manage'],
  [new RegExp('^/api/inventory/(?:suppliers|supplies|needs|orders|equipment)(?:/' + id + '(?:/items(?:/' + id + ')?)?|/(?:move|suggest|from-supplies|serial))?$'), 'inventory'],
  [new RegExp('^/api/mail(?:/options|/' + id + '(?:/files/' + id + '(?:/document)?)?)?$'), 'messages'],
  [new RegExp('^/api/tables/mail(?:/(?:addresses|texts)(?:/' + id + ')?)?$'), 'tables'],
  // Copie di sicurezza: il file completo si scarica solo con il permesso dedicato.
  [/^\/api\/maintenance\/backups\/[A-Za-z0-9._-]+\.sqlite$/, 'backup', method => method === 'DELETE' ? 'restore' : 'download'],
  [/^\/api\/maintenance\/backups\/(?:restore|[A-Za-z0-9._-]+\.sqlite\/restore)$/, 'backup', 'restore'],
  [/^\/api\/maintenance\/backups(?:\/[A-Za-z0-9._-]+\.sqlite\/check)?$/, 'backup', 'create'],
  // Avvisi della persona collegata: la risposta contiene solo quello che i suoi permessi consentono.
  [/^\/api\/staff-alerts$/, 'definitions', 'read'],
  [/^\/api\/agenda\/production$/, 'reports'],
  // Report personalizzati: eseguire e salvare definizioni richiede la lettura dei report; i dati restano soggetti ai permessi dei moduli.
  [new RegExp('^/api/reports/builder(?:/run(?:[.]csv)?|/' + id + '(?:/duplicate)?)?$'), 'reports', 'read'],
  // Grafici nel tempo e schede di grafici dello studio.
  [/^\/api\/reports\/charts(?:\.csv)?$/, 'reports', 'read'],
  [new RegExp('^/api/reports/dashboards(?:/' + id + ')?$'), 'reports', method => method === 'GET' ? 'read' : 'build'],
  [new RegExp(patient + '/exchange(?:[.]json|[.]fhir[.]json|[.]hl7|/preview|/import)$'), 'exchange'],
  [/^\/api\/exchange\/(?:agenda[.](?:csv|ics|hl7)|patients[.]csv|patients\/(?:preview|import))$/, 'exchange'],
  [/^\/api\/audit(?:\.csv|\/summary|\/verify)?$/, 'audit'],
  [procedureCatalogPath, 'tables'],
  [procedureHistoryPath, 'tables'],
  [/^\/api\/tables\/definitions(?:\/[a-z-]+)?$/, 'tables'],
  [/^\/api\/tables\/fee-schedules(?:\/(?:studio|[0-9a-f-]{36})(?:[.]csv|\/prices|\/(?:adjust|import)\/(?:preview|apply))?)?$/, 'tables'],
  [/^\/api\/definitions$/, 'definitions'],
  [new RegExp('^/api/tables/document-forms(?:/' + id + ')?$'), 'tables'],
  [new RegExp('^/api/tables/(?:document|prescription)-templates(?:/' + id + ')?$'), 'tables'],
  [/^\/api\/tables\/prescription-drugs(?:[.]csv|\/import\/(?:preview|apply)|\/[A-Za-z0-9-]{1,64})?$/, 'tables'],
  [/^\/api\/account\/definitions$/, 'account'],
  [new RegExp('^/api/account/billing(?:/(?:preview|generate|send|settings|collections|prepare|billing-type|(?:dunning|statements)(?:/' + id + ')?))?$'), 'account'],
  [new RegExp('^/api/account/deposits(?:/candidates|/' + id + '(?:[.]pdf|/email)?)?$'), 'account'],
  [/^\/api\/account\/(?:statements|daily-close|repeating-charges\/post)$/, 'account'],
  [/^\/api\/tables\/(?:agenda-views|agenda-preferences|operatories|providers|message-templates|communications|api-tokens|appointment-types|appointment-fields|appointment-rules|image-settings|mount-layouts|imaging-devices|studio|studio-profile|carriers(?:\/[^/]+)?|referrers|discount-plans|patient-summary|recall-rules(?:\/[^/]+)?|(?:price-tools|procedure-import)\/(?:preview|apply)|procedures[.]csv)$/, 'tables'],
  [agendaAvailabilityPath, 'tables'],
  // Interoperabilità: collegamenti a programmi terzi e interfaccia HL7 v2.
  [/^\/api\/program-links$/, 'programs', 'launch'],
  [new RegExp(patient + '/program-links/' + id + '/launch$'), 'programs', 'launch'],
  [new RegExp('^/api/tables/program-links(?:/' + id + ')?$'), 'tables'],
  [new RegExp('^/api/exchange/hl7(?:/deliver|/' + id + '(?:/resend)?)?$'), 'exchange'],
];
const firstId = new RegExp('/(' + id + ')(?:/|$)');

// Azioni con un permesso proprio, oltre a quello del modulo. `requires` è un permesso oppure una funzione che lo ricava
// dal corpo della richiesta (il terzo argomento legge dall'archivio i dati che servono a decidere).
// `{ permission: 'account:past', date }` chiede il permesso solo per una data passata ed entro i giorni concessi.
const isDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const onDate = date => isDate(date) ? [{ permission: 'account:past', date }] : [];
const exportPaths = /^\/api\/(?:reports(?:\/charts)?[.]csv|timeclock\/staff[.]csv|audit[.]csv|tables\/procedures[.]csv|tables\/fee-schedules\/[^/]+[.]csv|exchange\/(?:agenda[.](?:csv|ics|hl7)|patients[.]csv)|patients\/[^/]+\/exchange[.](?:json|fhir[.]json|hl7))$/;
const functionRules = [
  ['DELETE', new RegExp('^/api/tasks/' + id + '$'), 'tasks:manage'],
  ['GET', exportPaths, 'data:export'],
  ['POST', /^\/api\/reports\/builder\/run[.]csv$/, 'data:export'],
  // Un report salvato si esegue con il suo identificativo; una definizione libera richiede il permesso di comporne.
  ['POST', /^\/api\/reports\/builder\/run(?:[.]csv)?$/, body => Object.hasOwn(body, 'reportId') ? [] : ['reports:build']],
  ['POST', new RegExp('^/api/reports/builder(?:/' + id + '/duplicate)?$'), 'reports:build'],
  ...['PUT', 'DELETE'].map(method => [method, new RegExp('^/api/reports/builder/' + id + '$'), 'reports:build']),
  ['PATCH', new RegExp(patient + '/(?:registration-status|duplicates)$'), 'patients:archive'],
  ['POST', /^\/api\/patients\/status-tool$/, body => body.action === 'apply' ? ['patients:archive'] : []],
  ['POST', /^\/api\/agenda$/, 'agenda:create'],
  ['GET', /^\/api\/agenda\/planned$/, 'treatment:read'],
  ['POST', /^\/api\/agenda\/(?:planned-visits|notes)$/, 'agenda:create'],
  ['GET', /^\/api\/agenda\/insurance-verification$/, 'agenda:read'],
  ['POST', /^\/api\/agenda$/, body => Object.hasOwn(body, 'insurance') ? ['insurance:write'] : []],
  ['PATCH', new RegExp('^/api/agenda/' + id + '$'), body => Object.hasOwn(body, 'insurance') ? ['insurance:write'] : []],
  ['GET', /^\/api\/agenda\/household-recall$/, 'recalls:read'],
  ['POST', /^\/api\/agenda\/household-recall$/, 'agenda:create'],
  ['POST', /^\/api\/agenda\/household-recall$/, 'recalls:read'],
  ['POST', /^\/api\/agenda$/, body => Object.hasOwn(body, 'recallId') ? ['recalls:read'] : []],
  ['POST', new RegExp('^/api/agenda/' + id + '/reschedule$'), 'agenda:create'],
  ['POST', new RegExp('^/api/agenda/' + id + '/unscheduled-close$'), 'agenda:break'],
  ['PATCH', new RegExp('^/api/agenda/' + id + '$'), body => [Object.hasOwn(body, 'status') ? 'agenda:break' : 'agenda:edit']],
  ['DELETE', new RegExp('^/api/agenda/' + id + '$'), 'agenda:delete'],
  ['PATCH', new RegExp('^/api/agenda/online-requests/' + id + '$'), 'agenda:online'],
  // Con un canale il link parte subito come messaggio al paziente.
  ['POST', new RegExp(patient + '/booking-link$'), body => ['agenda:online', ...(body.channel ?? null) === null ? [] : ['messages:send']]],
  ['PUT', new RegExp('^/api/agenda/' + id + '/reminder$'), body => body.leadHours === null ? [] : ['messages:send']],
  ['POST', new RegExp(patient + '/messages$'), 'messages:send'],
  ['POST', /^\/api\/agenda\/waitlist-offers$/, 'messages:send'],
  ['POST', /^\/api\/agenda\/asap-offers$/, 'messages:send'],
  ['PATCH', new RegExp('^/api/agenda/asap-offers/' + id + '$'), 'messages:send'],
  // Chiamata: basta la scrittura sull'Agenda; SMS e SMS di conferma richiedono anche l'invio di messaggi.
  ['POST', new RegExp('^/api/agenda/' + id + '/contact$'), body => body.action === 'call' ? [] : ['messages:send']],
  ['PATCH', new RegExp('^/api/communications/outbox/' + id + '$'), body => body.action === 'cancel' ? [] : ['messages:send']],
  // Posta: scrivere richiede l'invio; un allegato dalla scheda del paziente è un'esportazione di quel documento.
  ['POST', /^\/api\/mail$/, body => ['messages:send', ...(Array.isArray(body.documentIds) && body.documentIds.length ? ['documents:read', 'documents:export'] : [])]],
  ['PATCH', new RegExp('^/api/mail/' + id + '$'), body => body.action === 'cancel' ? [] : ['messages:send']],
  ['POST', new RegExp('^/api/mail/' + id + '/files/' + id + '/document$'), 'documents:create'],
  ['POST', /^\/api\/recalls\/campaign$/, 'recalls:campaign'],
  ['POST', new RegExp(patient + '/clinical/notes/' + id + '/validation$'), 'clinical:sign'],
  ['PATCH', new RegExp(patient + '/clinical/procedures/' + id + '$'), 'clinical:void-procedure'],
  // Compilare una scheda di visita basta con la scrittura; firmarla o annullarla richiede la validazione.
  ['PATCH', new RegExp(patient + '/clinical/exam-sheets/' + id + '$'), body => body.action === 'save' ? [] : ['clinical:sign']],
  ['POST', new RegExp(patient + '/clinical/prescriptions$'), 'clinical:prescribe'],
  ['PATCH', new RegExp(patient + '/clinical/prescriptions/' + id + '$'), 'clinical:prescribe'],
  // Revisione, sconto, aggiornamento onorari, modifica della voce, intestazione e piano salvato bastano con treatment:write;
  // l'invio per e-mail richiede anche l'invio di messaggi; accettare e rifiutare richiedono treatment:accept.
  ['PATCH', new RegExp(patient + '/treatment$'), body => ['revise', 'discount', 'update-fees', 'edit-line', 'header', 'snapshot'].includes(body.action) ? []
    : body.action === 'email' ? ['messages:send'] : ['treatment:accept']],
  ['POST', new RegExp('^/api/agenda/' + id + '/treatment/complete$'), 'workflow:complete'],
  ['PATCH', new RegExp(patient + '/documents/' + id + '$'), body => Object.hasOwn(body, 'archived') ? ['documents:archive'] : []],
  ['DELETE', new RegExp(patient + '/documents/mounts/' + id + '$'), 'documents:archive'],
  // Nuovi allegati, da qualunque parte arrivino; i consensi hanno già il permesso di firma.
  ['POST', new RegExp(patient + '/(?:documents(?:/forms|/acquisition|/mounts/' + id + ')?|letters)$'), 'documents:create'],
  ['PATCH', new RegExp('^/api/documents/captures/' + id + '$'), body => body.action === 'assign' ? ['documents:create'] : []],
  // Lo spostamento toglie l'allegato da una scheda e lo inserisce in un'altra.
  ...['documents:archive', 'documents:create'].map(permission => ['POST', new RegExp(patient + '/documents/(?:mounts/)?' + id + '/move$'), permission]),
  ['PATCH', new RegExp(patient + '/documents/' + id + '/signature$'), body => body.signature === undefined ? [] : ['documents:sign']],
  ['POST', new RegExp(patient + '/documents/consents$'), body => body.action === 'preview' ? [] : ['documents:sign']],
  ['POST', new RegExp(patient + '/account$'), body => [
    ...['adjustment', 'refund'].includes(body.kind) ? ['account:adjust'] : [], ...onDate(body.date)]],
  // Storno: conta il tipo del movimento originale e la sua data, non quella dello storno.
  ['POST', new RegExp('^/api/patients/(' + id + ')/account/entries/(' + id + ')/reverse$'), (body, [, patientId, entryId], facts) => {
    const entry = facts.accountEntry(patientId, entryId);
    if (!entry) return ['account:void-entry'];
    return [entry.kind === 'payment' && !entry.subtype ? 'account:void-payment' : 'account:void-entry', ...onDate(entry.date), ...onDate(body.date)];
  }],
  // Rettifiche multiple; prestazione non eseguita (storno e rimborso); modifica dei campi non contabili nei giorni passati.
  ['POST', new RegExp(patient + '/account/adjustments$'), body => ['account:adjust', ...onDate(body.date)]],
  // Trasferimento di incassi tra pazienti del nucleo: è una coppia di rettifiche.
  ['POST', new RegExp(patient + '/account/transfers$'), body => ['account:adjust', ...onDate(body.date)]],
  ['POST', new RegExp(patient + '/account/(?:quick-charges|payments|ortho-cases/' + id + '/charges)$'), body => onDate(body.date)],
  ['POST', new RegExp(patient + '/account/statement-email$'), 'messages:send'],
  ['POST', new RegExp('^/api/patients/(' + id + ')/account/entries/(' + id + ')/not-performed$'), (body, [, patientId, entryId], facts) =>
    ['account:adjust', 'account:void-entry', ...onDate(facts.accountEntry(patientId, entryId)?.date), ...onDate(body.date)]],
  ['PATCH', new RegExp('^/api/patients/(' + id + ')/account/entries/(' + id + ')$'), (body, [, patientId, entryId], facts) =>
    ['account:write', ...onDate(facts.accountEntry(patientId, entryId)?.date)]],
  ['POST', new RegExp(patient + '/account/household-payments$'), body => onDate(body.date)],
  ['POST', new RegExp('^/api/patients/(' + id + ')/account/household-payments/(' + id + ')/reverse$'), (body, [, patientId, paymentId], facts) =>
    ['account:void-payment', ...onDate(facts.householdPaymentDate(patientId, paymentId)), ...onDate(body.date)]],
  ['PUT', new RegExp('^/api/patients/(' + id + ')/account/allocations$'), (body, [, patientId], facts) =>
    onDate(facts.accountEntry(patientId, body.paymentId)?.date)],
  ['POST', new RegExp(patient + '/account/invoices$'), body => ['account:invoice', ...onDate(body.date)]],
  ['PATCH', new RegExp(patient + '/account/invoices/' + id + '$'), 'account:void-invoice'],
  ['POST', new RegExp(patient + '/account/payment-plans$'), 'account:payment-plan'],
  ['PATCH', new RegExp(patient + '/account/payment-plans/' + id + '$'), 'account:payment-plan'],
  ['POST', /^\/api\/account\/daily-close$/, 'account:close-day'],
  ...['POST', 'PATCH', 'DELETE'].map(method => [method, new RegExp('^/api/account/deposits(?:/' + id + ')?$'), 'account:deposit']),
  ['POST', new RegExp('^/api/account/deposits/' + id + '/email$'), 'messages:send'],
  // Magazzino: articoli e segnalazioni bastano con la scrittura; ordini, fornitori e attrezzature hanno il loro permesso.
  ...['POST', 'PATCH', 'DELETE'].flatMap(method => [['orders', 'order'], ['suppliers', 'suppliers'], ['equipment', 'equipment']]
    .map(([resource, action]) => [method, new RegExp('^/api/inventory/' + resource + '(?:/|$)'), 'inventory:' + action])),
  ['DELETE', new RegExp('^/api/inventory/equipment/' + id + '$'), 'inventory:delete-equipment'],
  ['PATCH', new RegExp(patient + '/insurance/claims/' + id + '$'), body => body.action === 'pay' ? ['insurance:collect', ...onDate(body.date)] : []],
  ['POST', /^\/api\/insurance\/remittance$/, body => ['insurance:collect',
    ...(Array.isArray(body.payments) ? body.payments : []).flatMap(payment => onDate(payment?.date))]],
  // Pagamenti delle compagnie: registrarli e collegarli alle pratiche; riaprire una pratica storna l'incasso.
  ...['PATCH', 'DELETE'].map(method => [method, new RegExp('^/api/insurance/payments/' + id + '(?:/files/' + id + ')?$'), 'insurance:collect']),
  ['POST', new RegExp('^/api/insurance/payments(?:/' + id + '/(?:attach|files))?$'), body => ['insurance:collect',
    ...(Array.isArray(body.claims) && body.claims.length ? onDate(body.date ?? body.receivedOn) : [])]],
  ['POST', new RegExp('^/api/insurance/payments/' + id + '/detach$'), body => ['insurance:collect', ...(body.reopen ? ['account:void-payment'] : [])]],
  ['PUT', /^\/api\/insurance\/(?:plans|tariffs)$/, 'insurance:plans'],
  ...['POST', 'PUT', 'PATCH', 'DELETE'].map(method => [method,
    /^\/api\/tables\/(?:procedures(?:\/|$)|procedure-history\/|price-tools\/|procedure-import\/|fee-schedules(?:\/|$))/, 'tables:fees']),
  ...['POST', 'PATCH'].map(method => [method, /^\/api\/tables\/api-tokens$/, 'tables:tokens']),
];

// Regola di una richiesta API. `permission` è il permesso del modulo e il nome dell'operazione nell'audit;
// `functions` e `requirements(corpo, archivio)` aggiungono i permessi delle singole funzioni. Senza regola la richiesta è respinta.
export function apiRule(path, method) {
  const match = resourceRules.find(([pattern]) => pattern.test(path));
  if (!match) {
    // Il proprio profilo: basta essere un utente autenticato.
    return profilePath.test(path) ? { permission: method === 'GET' ? 'profile:read' : 'profile:write', self: true, functions: [], targetId: null } : null;
  }
  const resource = match[1];
  const requestedAction = typeof match[2] === 'function' ? match[2](method) : match[2];
  const action = requestedAction
    ?? (method === 'GET' || /\/insurance\/(?:coordinated-)?estimate$|\/exchange\/(?:patients\/)?preview$/.test(path) ? 'read' : 'write');
  const rules = functionRules.filter(([verb, pattern]) => verb === method && pattern.test(path));
  const dynamic = rules.filter(([, , requires]) => typeof requires === 'function');
  return {
    permission: resource + ':' + action, targetId: firstId.exec(path)?.[1] ?? null,
    functions: rules.filter(([, , requires]) => typeof requires === 'string').map(([, , requires]) => requires),
    ...(dynamic.length && { requirements: (body, facts) => dynamic.flatMap(([, pattern, requires]) => requires(body, pattern.exec(path), facts)) }),
  };
}

// Primo requisito non soddisfatto oppure null. `limits` contiene i giorni concessi per i permessi con limite.
export function missingPermission(requirements, { permissions, limits = {}, today }) {
  for (const requirement of requirements) {
    const { permission, date } = typeof requirement === 'string' ? { permission: requirement } : requirement;
    if (date !== undefined && date >= today) continue;
    if (!permissions.includes(permission)) return { permission };
    const days = limits[permission];
    if (date !== undefined && Number.isInteger(days) && date < addDays(today, -days)) return { permission, days };
  }
  return null;
}
