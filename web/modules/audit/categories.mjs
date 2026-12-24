// Categorie di sicurezza dell'audit: ogni operazione registrata («risorsa:azione») ricade in una sola categoria.
// La categoria è derivata dall'operazione alla lettura: il registro e la sua catena di hash restano invariati.
const entries = [
  ['access', 'Accesso al sistema', 'Accessi, uscite, gestione di utenti e gruppi e modifiche al proprio profilo.', ['auth:*', 'users:*', 'profile:*']],
  ['patients-view', 'Consultazione pazienti', 'Ricerca, apertura e lettura delle schede dei pazienti.', ['patients:read']],
  ['patients-edit', 'Modifica pazienti', 'Registrazione, modifica e archiviazione dei pazienti, contatti, avvisi, nuclei familiari e garanti.', ['patients:*']],
  ['patients-merge', 'Unione pazienti', 'Unione di due schede dello stesso paziente.', ['patients:merge']],
  ['appointments-view', 'Consultazione agenda', 'Lettura dell’agenda, delle conferme e della lista d’attesa.', ['agenda:read']],
  ['appointments-edit', 'Modifica appuntamenti', 'Creazione, spostamento, disdetta ed eliminazione degli appuntamenti, richieste di prenotazione online.', ['agenda:*', 'booking:*']],
  ['tasks-view', 'Consultazione attività', 'Lettura dell’elenco attività e delle attività collegate alle visite.', ['tasks:read']],
  ['tasks-edit', 'Modifica attività', 'Creazione, modifica, chiusura ed eliminazione delle attività e dei loro elenchi.', ['tasks:*']],
  ['intercom-view', 'Consultazione messaggi interni', 'Lettura e conferma dei messaggi tra colleghi e postazioni.', ['intercom:read']],
  ['intercom-edit', 'Invio messaggi interni', 'Messaggi inviati a colleghi e postazioni.', ['intercom:*']],
  ['timeclock', 'Timbrature', 'Timbrature del personale, cartellini, correzioni, regole e periodi di paga.', ['timeclock:*']],
  ['inventory-view', 'Consultazione magazzino', 'Lettura di articoli, fornitori, ordini e attrezzature.', ['inventory:read']],
  ['inventory-edit', 'Modifica magazzino', 'Articoli, giacenze, segnalazioni, fornitori, ordini e attrezzature.', ['inventory:*']],
  ['visits-view', 'Consultazione prestazioni della visita', 'Lettura del piano e delle prestazioni collegate a un appuntamento.', ['workflow:read']],
  ['visits-edit', 'Completamento visite', 'Collegamento dei piani agli appuntamenti e registrazione delle prestazioni eseguite.', ['workflow:*']],
  ['clinical-view', 'Consultazione cartella clinica', 'Lettura di odontogramma, prestazioni, note, parodontologia, prescrizioni e laboratorio.', ['clinical:read']],
  ['clinical-edit', 'Modifica cartella clinica', 'Registrazione, completamento e annullamento di dati clinici e prescrizioni.', ['clinical:*']],
  ['treatment-view', 'Consultazione piani di cura', 'Lettura dei piani di cura, delle revisioni e delle firme.', ['treatment:read']],
  ['treatment-edit', 'Modifica piani di cura', 'Creazione, revisione, accettazione e rifiuto dei piani di cura e dei loro modelli.', ['treatment:*']],
  ['documents-view', 'Consultazione documenti', 'Elenco, apertura e scaricamento di documenti e immagini.', ['documents:read']],
  ['documents-edit', 'Modifica documenti', 'Caricamento, modifica e archiviazione di documenti, consensi e lettere.', ['documents:*']],
  ['account-view', 'Consultazione contabilità', 'Lettura di conti, estratti conto, rate e fatture.', ['account:read']],
  ['account-edit', 'Modifica contabilità', 'Addebiti, pagamenti, rettifiche, storni, fatture e chiusure di cassa.', ['account:*']],
  ['insurance-view', 'Consultazione assicurazioni', 'Lettura di coperture, stime e pratiche assicurative.', ['insurance:read']],
  ['insurance-edit', 'Modifica assicurazioni', 'Coperture, piani, pratiche, solleciti e pagamenti delle compagnie.', ['insurance:*']],
  ['recalls-view', 'Consultazione richiami', 'Lettura di richiami e storico delle comunicazioni.', ['recalls:read']],
  ['recalls-edit', 'Modifica richiami', 'Creazione e chiusura dei richiami, campagne e comunicazioni registrate.', ['recalls:*']],
  ['messages-view', 'Consultazione messaggi', 'Lettura delle conversazioni e della coda dei messaggi.', ['messages:read']],
  ['messages-edit', 'Invio e ricezione messaggi', 'Messaggi inviati ai pazienti, risposte ricevute e abbinamenti.', ['messages:*']],
  ['reports', 'Report', 'Esecuzione, esportazione e salvataggio dei report.', ['reports:*']],
  ['exchange-export', 'Esportazione dati', 'Esportazione di pazienti, agenda e cartelle, consultazione del registro HL7.', ['exchange:read', 'data:export', 'fhir:metadata', 'fhir:read', 'fhir:search']],
  ['exchange-import', 'Importazione e invio dati', 'Importazione di dati, messaggi HL7 ricevuti e rispediti.', ['exchange:*', 'hl7:*', 'fhir:create']],
  ['programs', 'Programmi esterni', 'Avvio dei collegamenti a programmi di terzi con i dati del paziente.', ['programs:*']],
  ['setup-view', 'Consultazione di Gestione', 'Lettura delle impostazioni di Gestione e delle definizioni.', ['tables:read', 'definitions:read']],
  ['setup-edit', 'Modifica di Gestione', 'Modifica di listini, definizioni, operatori, modelli, farmaci e impostazioni dello studio.', ['tables:*', 'definitions:*']],
  ['backup', 'Copie di sicurezza', 'Creazione, controllo, scaricamento, eliminazione e ripristino delle copie dell’archivio.', ['backup:*']],
  ['security-view', 'Consultazione audit', 'Lettura, riepilogo, verifica ed esportazione del registro degli accessi.', ['audit:*']],
  ['other', 'Altre operazioni', 'Richieste a percorsi sconosciuti e operazioni senza una categoria propria.', []],
];

export const auditCategories = Object.freeze(entries.map(([id, label, description]) => Object.freeze({ id, label, description })));
const labels = new Map(auditCategories.map(({ id, label }) => [id, label]));
const exact = new Map();
const byResource = new Map();
for (const [id, , , patterns] of entries) for (const pattern of patterns) {
  if (pattern.endsWith(':*')) byResource.set(pattern.slice(0, -2), id);
  else exact.set(pattern, id);
}

/** Categoria di un'operazione. Un'azione sconosciuta di una risorsa nota ricade nella categoria di modifica. */
export function auditCategory(operation) {
  const [resource, firstAction = '', fhirAction] = String(operation ?? '').split(':');
  const action = resource === 'fhir' ? fhirAction ?? firstAction : firstAction;
  return exact.get(resource + ':' + action)
    // Permessi più fini della sola lettura («account:statement-read», «clinical:view») restano consultazioni.
    ?? (/(?:^|[-.])(?:read|view)$/.test(action) ? exact.get(resource + ':read') : undefined)
    ?? byResource.get(resource) ?? 'other';
}

export const isAuditCategory = id => labels.has(id);
export const auditCategoryLabel = id => labels.get(id) ?? labels.get('other');

/** Riepilogo completo: tutte le categorie, anche senza eventi, con i totali delle operazioni indicate. */
export function summarizeCategories(operations) {
  const totals = new Map(auditCategories.map(({ id }) => [id, { total: 0, denied: 0, errors: 0 }]));
  for (const { operation, total, denied, errors } of operations) {
    const sum = totals.get(auditCategory(operation));
    sum.total += total;
    sum.denied += denied;
    sum.errors += errors;
  }
  return auditCategories.map(category => ({ ...category, ...totals.get(category.id) }));
}
