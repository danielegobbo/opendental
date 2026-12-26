// Costruttore di report: insiemi di dati con colonne ammesse, filtri per tipo, raggruppamento, totali e salvataggio.
// Le query si compongono solo da frammenti SQL fissi di questo file; i valori dei filtri sono sempre parametri.
import { randomUUID } from 'node:crypto';
import { localDate } from '../agenda/public/studio-zone.mjs';
import { studioClock } from '../studio/clock.mjs';

export class ReportBuilderError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const patientColumns = alias => [
  ['patient', 'Paziente', 'text', `${alias}.last_name || ' ' || ${alias}.first_name`],
  ['patientBirthDate', 'Data di nascita', 'date', `NULLIF(${alias}.birth_date, '')`],
];
const appointmentStatus = { scheduled: 'In programma', completed: 'Completato', broken: 'Disdetto' };
const procedureStatus = {
  done: 'Eseguita', planned: 'Da eseguire', existing: 'Esistente', 'existing-other': 'Eseguita altrove',
  referred: 'Riferita ad altro studio', condition: 'Condizione',
};
const entryKinds = { debit: 'Addebito', payment: 'Pagamento', adjustment: 'Rettifica', refund: 'Rimborso', reversal: 'Storno' };
const claimStatus = { draft: 'Bozza', sent: 'Inviata', paid: 'Pagata', denied: 'Respinta', cancelled: 'Annullata' };
const recallStatus = { pending: 'Da fare', completed: 'Completato', cancelled: 'Annullato' };
const yesNo = { yes: 'Sì', no: 'No' };

// [chiave, etichetta, tipo, espressione SQL, opzioni dell'elenco oppure origine della data ('minute' | 'iso')]
const datasets = {
  patients: {
    patient: 'p.id', label: 'Pazienti', permissions: ['patients:read'], table: 'patient_registration',
    from: 'patients p LEFT JOIN patient_registration r ON r.patient_id = p.id', where: 'r.merged_at IS NULL',
    columns: [
      ['lastName', 'Cognome', 'text', 'p.last_name'], ['firstName', 'Nome', 'text', 'p.first_name'],
      ['birthDate', 'Data di nascita', 'date', "NULLIF(p.birth_date, '')"],
      ['sex', 'Sesso', 'enum', "COALESCE(r.sex, '')",
        { female: 'Femmina', male: 'Maschio', other: 'Altro', unknown: 'Non indicato', '': 'Non registrato' }],
      ['phone', 'Telefono', 'text', 'p.phone'], ['email', 'E-mail', 'text', "COALESCE(r.email, '')"],
      ['city', 'Città', 'text', "COALESCE(r.city, '')"], ['postalCode', 'CAP', 'text', "COALESCE(r.postal_code, '')"],
      ['address', 'Indirizzo', 'text', "COALESCE(r.address, '')"],
      ['reference', 'Numero scheda', 'text', "COALESCE(r.reference, '')"],
      ['referral', 'Provenienza', 'text', "COALESCE(r.referral_source, '')"],
      ['billingType', 'Tipo di fatturazione', 'text',
        "COALESCE((SELECT d.name FROM studio_definitions d WHERE d.category = 'billing-type' AND d.id = r.billing_type_id), COALESCE(r.billing_type_id, ''))"],
      ['primaryProvider', 'Operatore primario', 'text',
        "COALESCE((SELECT pr.name FROM agenda_providers pr WHERE pr.id = r.primary_provider_id), '')", undefined, 'agenda:read'],
      ['balanceCents', 'Saldo', 'cents',
        "COALESCE((SELECT SUM(CASE e.kind WHEN 'payment' THEN -e.amount_cents ELSE e.amount_cents END) FROM account_entries e WHERE e.patient_id = p.id), 0)", undefined, 'account:read'],
      ['state', 'Stato della scheda', 'enum',
        "CASE WHEN r.archived_at IS NOT NULL THEN 'archived' WHEN COALESCE(r.deceased_on, '') <> '' THEN 'deceased' ELSE 'active' END",
        { active: 'Attivo', archived: 'Archiviato', deceased: 'Deceduto' }],
    ],
  },
  appointments: {
    patient: 'a.patient_id', label: 'Appuntamenti', permissions: ['agenda:read', 'patients:read'], table: 'appointments',
    from: `appointments a LEFT JOIN agenda_providers pr ON pr.id = a.provider_id
      LEFT JOIN studio_operatories o ON o.id = a.operatory_id LEFT JOIN studio_appointment_types t ON t.id = a.type_id`,
    columns: [
      ['date', 'Data', 'date', 'a.start_minute', 'minute'],
      ['patient', 'Paziente', 'text', 'a.patient_name'],
      ['status', 'Stato', 'enum', "CASE WHEN a.completed_at IS NOT NULL THEN 'completed' ELSE a.status END", appointmentStatus],
      ['operatory', 'Poltrona', 'text', "COALESCE(NULLIF(o.name, ''), a.operatory_id)"],
      ['provider', 'Operatore', 'text', "COALESCE(pr.name, '')"], ['type', 'Tipo di appuntamento', 'text', "COALESCE(t.name, '')"],
      ['minutes', 'Durata (minuti)', 'count', 'length(a.pattern) * 5'], ['note', 'Nota', 'text', "COALESCE(a.note, '')"],
    ],
  },
  procedures: {
    patient: 'c.patient_id', provider: 'c.provider_id', label: 'Prestazioni', permissions: ['clinical:read', 'patients:read'], table: 'clinical_procedures',
    from: 'clinical_procedures c JOIN patients p ON p.id = c.patient_id LEFT JOIN agenda_providers pr ON pr.id = c.provider_id',
    columns: [
      ['date', 'Data', 'date', 'c.date'], ...patientColumns('p'),
      ['code', 'Codice', 'text', 'c.code'], ['label', 'Prestazione', 'text', "COALESCE(c.label, c.code)"],
      ['tooth', 'Dente', 'text', "COALESCE(c.tooth, '')"], ['surfaces', 'Superfici', 'text', 'c.surfaces'],
      ['status', 'Stato', 'enum', 'c.status', procedureStatus], ['quantity', 'Quantità', 'count', 'c.quantity'],
      ['provider', 'Operatore', 'text', "COALESCE(pr.name, '')"],
      ['voided', 'Annullata', 'enum', "CASE WHEN c.voided_at IS NULL THEN 'no' ELSE 'yes' END", yesNo],
      ['charged', 'Addebitata', 'enum', "CASE WHEN c.charge_id IS NULL THEN 'no' ELSE 'yes' END", yesNo],
    ],
  },
  entries: {
    patient: 'e.patient_id', label: 'Movimenti contabili', permissions: ['account:read', 'patients:read', 'reports:all-providers'], table: 'account_entries',
    from: 'account_entries e JOIN patients p ON p.id = e.patient_id',
    columns: [
      ['date', 'Data', 'date', 'e.date'], ...patientColumns('p'),
      // Come nel conto: uno storno ha un tipo proprio, salvo i trasferimenti nel nucleo.
      ['kind', 'Tipo di movimento', 'enum',
        "CASE WHEN e.reverses_id IS NOT NULL AND e.transfer_id IS NULL THEN 'reversal' ELSE COALESCE(e.subtype, e.kind) END", entryKinds],
      ['label', 'Descrizione', 'text', 'e.label'], ['code', 'Codice prestazione', 'text', "COALESCE(e.procedure_code, '')"],
      ['method', 'Metodo di pagamento', 'text', `COALESCE((SELECT d.name FROM studio_definitions d WHERE d.category = 'payment-method' AND d.id = e.method), e.method, '')`],
      ['receipt', 'Ricevuta', 'text', "COALESCE(e.receipt_number, '')"],
      ['amountCents', 'Importo', 'cents', 'e.amount_cents'],
      ['signedCents', 'Importo con segno', 'cents', "CASE WHEN e.kind = 'payment' THEN -e.amount_cents ELSE e.amount_cents END"],
      ['reversed', 'Stornato o storno', 'enum', `CASE WHEN e.reverses_id IS NOT NULL
        OR EXISTS (SELECT 1 FROM account_entries s WHERE s.reverses_id = e.id) THEN 'yes' ELSE 'no' END`, yesNo],
    ],
  },
  claims: {
    patient: 'c.patient_id', label: 'Pratiche assicurative', permissions: ['insurance:read', 'patients:read'], table: 'insurance_claims',
    from: 'insurance_claims c JOIN patients p ON p.id = c.patient_id LEFT JOIN patient_insurance i ON i.id = c.coverage_id',
    columns: [
      ['serviceDate', 'Data delle prestazioni', 'date', 'c.service_date'], ...patientColumns('p'),
      ['insurer', 'Compagnia', 'text', "COALESCE(i.insurer, '')"], ['status', 'Stato', 'enum', 'c.status', claimStatus],
      ['sentDate', 'Inviata il', 'date', 'c.sent_at', 'iso'], ['feeCents', 'Totale prestazioni', 'cents', 'c.fee_cents'],
      ['estimateCents', 'Importo atteso', 'cents', 'c.estimate_cents'], ['paidCents', 'Pagato', 'cents', 'COALESCE(c.paid_cents, 0)'],
    ],
  },
  recalls: {
    patient: 'rc.patient_id', label: 'Richiami', permissions: ['recalls:read', 'patients:read'], table: 'patient_recalls',
    from: 'patient_recalls rc JOIN patients p ON p.id = rc.patient_id',
    columns: [
      ['dueDate', 'Scadenza', 'date', 'rc.due_date'], ...patientColumns('p'), ['phone', 'Telefono', 'text', 'p.phone'],
      ['title', 'Richiamo', 'text', 'rc.title'], ['status', 'Stato', 'enum', 'rc.status', recallStatus],
      ['intervalMonths', 'Intervallo (mesi)', 'count', 'COALESCE(rc.interval_months, 0)'],
    ],
  },
  treatmentPlans: {
    patient: 'tp.patient_id', label: 'Piani di cura', permissions: ['treatment:read', 'patients:read'], table: 'treatment_plans',
    from: 'treatment_plans tp JOIN patients p ON p.id = tp.patient_id LEFT JOIN patient_registration r ON r.patient_id = p.id',
    where: 'r.merged_at IS NULL',
    columns: [
      ['createdDate', 'Creato il', 'date', 'tp.created_at', 'iso'], ...patientColumns('p'),
      ['title', 'Piano di cura', 'text', 'tp.title'],
      ['status', 'Stato', 'enum', "CASE WHEN tp.declined_at IS NOT NULL THEN 'declined' WHEN tp.status = 'accepted' THEN 'accepted' ELSE 'proposed' END",
        { accepted: 'Accettato', proposed: 'In attesa', declined: 'Rifiutato' }],
      ['acceptedDate', 'Accettato il', 'date', 'tp.accepted_at', 'iso'],
      ['declinedDate', 'Rifiutato il', 'date', 'tp.declined_at', 'iso'],
      ['totalCents', 'Totale', 'cents', "(SELECT COALESCE(SUM(l.quantity * l.unit_cents), 0) FROM treatment_plan_lines l WHERE l.plan_id = tp.id)"],
    ],
  },
  prescriptions: {
    patient: 'pr.patient_id', label: 'Prescrizioni', permissions: ['clinical:read', 'patients:read'], table: 'clinical_prescriptions',
    from: 'clinical_prescriptions pr JOIN patients p ON p.id = pr.patient_id LEFT JOIN patient_registration r ON r.patient_id = p.id',
    where: 'r.merged_at IS NULL',
    columns: [
      ['date', 'Data', 'date', 'pr.date'], ...patientColumns('p'), ['drug', 'Farmaco', 'text', 'pr.drug'],
      ['sig', 'Posologia', 'text', 'pr.sig'], ['quantity', 'Quantità', 'text', 'pr.quantity'],
      ['refills', 'Ripetizioni', 'count', 'pr.refills'], ['prescriber', 'Prescrittore', 'text', 'pr.prescriber'],
      ['voided', 'Annullata', 'enum', "CASE WHEN pr.voided_at IS NULL THEN 'no' ELSE 'yes' END", yesNo],
    ],
  },
  referrals: {
    patient: 'rf.patient_id', label: 'Referenti', permissions: ['patients:read'], table: 'patient_referrals',
    from: `patient_referrals rf JOIN patients p ON p.id = rf.patient_id JOIN referrers f ON f.id = rf.referrer_id
      LEFT JOIN patient_registration r ON r.patient_id = p.id`,
    where: 'r.merged_at IS NULL',
    columns: [
      ['date', 'Data', 'date', 'rf.referred_on'], ...patientColumns('p'),
      ['referrer', 'Referente', 'text', "TRIM(f.last_name || ' ' || f.first_name)"],
      ['specialty', 'Specialità', 'text', 'f.specialty'],
      ['direction', 'Direzione', 'enum', 'rf.direction', { from: 'Ricevuto da', to: 'Inviato a', custom: 'Personalizzato' }],
      ['status', 'Stato', 'enum', 'rf.status', { open: 'Aperto', 'in-progress': 'In corso', closed: 'Chiuso' }],
      ['note', 'Note', 'text', 'rf.note'],
    ],
  },
  coverages: {
    patient: 'i.patient_id', label: 'Coperture', permissions: ['insurance:read', 'patients:read'], table: 'patient_insurance',
    from: `patient_insurance i JOIN patients p ON p.id = i.patient_id LEFT JOIN patient_registration r ON r.patient_id = p.id
      LEFT JOIN insurance_plans pl ON pl.id = i.shared_plan_id`,
    where: 'r.merged_at IS NULL',
    columns: [
      ...patientColumns('p'), ['insurer', 'Compagnia', 'text', 'i.insurer'],
      ['plan', 'Piano', 'text', 'COALESCE(pl.name, i.policy)'], ['policy', 'Polizza', 'text', 'i.policy'],
      ['ordinal', 'Ordine', 'enum', 'i.ordinal', { 1: 'Primaria', 2: 'Secondaria' }],
      ['coverageBps', 'Copertura %', 'text', "REPLACE(RTRIM(RTRIM(PRINTF('%.2f', i.coverage_bps / 100.0), '0'), '.'), '.', ',') || '%'"],
      ['annualMaxCents', 'Massimale annuo', 'cents', 'i.annual_max_cents'],
      ['deductibleCents', 'Franchigia annua', 'cents', 'i.deductible_cents'],
      ['limitCents', 'Massimale per prestazione', 'cents', 'i.limit_cents'],
      ['validFrom', 'Valida dal', 'date', 'i.valid_from'], ['validTo', 'Valida fino al', 'date', 'i.valid_to'],
    ],
  },
  carrierPayments: {
    patient: 'NULL', label: 'Pagamenti delle compagnie', permissions: ['insurance:read'], table: 'carrier_payments',
    from: 'carrier_payments cp',
    columns: [
      ['receivedOn', 'Ricevuto il', 'date', 'cp.received_on'], ['issuedOn', 'Emesso il', 'date', 'cp.issued_on'],
      ['carrierName', 'Compagnia', 'text', 'cp.carrier_name'], ['amountCents', 'Importo', 'cents', 'cp.amount_cents'],
      ['method', 'Metodo', 'text', "COALESCE((SELECT d.name FROM studio_definitions d WHERE d.category = 'payment-method' AND d.id = cp.method), cp.method, '')"], ['reference', 'Riferimento', 'text', 'cp.reference'],
      ['bankBranch', 'Sportello', 'text', 'cp.bank_branch'], ['note', 'Note', 'text', 'cp.note'],
      ['claimCount', 'Pratiche collegate', 'count', '(SELECT COUNT(*) FROM insurance_claims c WHERE c.carrier_payment_id = cp.id)'],
      ['attachedCents', 'Importo collegato', 'cents',
        '(SELECT COALESCE(SUM(c.paid_cents), 0) FROM insurance_claims c WHERE c.carrier_payment_id = cp.id)'],
      ['differenceCents', 'Differenza da quadrare', 'cents',
        'cp.amount_cents - (SELECT COALESCE(SUM(c.paid_cents), 0) FROM insurance_claims c WHERE c.carrier_payment_id = cp.id)'],
    ],
  },
  shifts: {
    patient: 'NULL', label: 'Turni', permissions: ['agenda:read'], table: 'agenda_windows',
    from: `(SELECT w.id, COALESCE(pr.name, '') AS person, 'provider' AS kind, w.start_minute AS startMinute, w.end_minute AS endMinute,
          COALESCE(w.reason, '') AS note FROM agenda_windows w LEFT JOIN agenda_providers pr ON pr.id = w.provider_id WHERE w.kind = 'shift'
        UNION ALL SELECT s.id, st.name, 'staff', s.start_minute, s.end_minute, COALESCE(s.note, '')
          FROM staff_shifts s JOIN studio_staff st ON st.id = s.staff_id) w`,
    columns: [
      ['date', 'Data', 'date', 'w.startMinute', 'minute'], ['endDate', 'Fine', 'date', 'w.endMinute', 'minute'],
      ['person', 'Persona', 'text', 'w.person'],
      ['kind', 'Ruolo', 'enum', 'w.kind', { provider: 'Operatore', staff: 'Personale' }],
      ['minutes', 'Durata (minuti)', 'count', 'w.endMinute - w.startMinute'], ['note', 'Note', 'text', 'w.note'],
    ],
  },
};
for (const dataset of Object.values(datasets)) {
  dataset.columns = new Map(dataset.columns.map(([key, label, kind, sql, extra, permission]) => [key, {
    key, label, kind, sql, ...(kind === 'enum' && { options: extra }), ...(kind === 'date' && { source: extra ?? 'text' }),
    ...(permission && { permission }),
  }]));
}

export const reportOperators = {
  text: ['contains', 'notContains', 'equals', 'startsWith', 'empty', 'notEmpty'],
  enum: ['in', 'notIn'],
  date: ['equals', 'from', 'to', 'between', 'empty', 'notEmpty'],
  count: ['equals', 'notEquals', 'greater', 'atLeast', 'less', 'atMost', 'between'],
  cents: ['equals', 'notEquals', 'greater', 'atLeast', 'less', 'atMost', 'between'],
};
const numeric = kind => kind === 'count' || kind === 'cents';
const granularities = ['day', 'month', 'year'];
export const reportRowLimit = 5000;
const reportFold = value => value === null || value === undefined ? ''
  : String(value).normalize('NFD').replace(/\p{Diacritic}/gu, '').toLocaleLowerCase('it');
const dateValue = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
    || new Date(Date.parse(value + 'T00:00:00Z') || 0).toISOString().slice(0, 10) !== value) {
    throw new TypeError('Inserisci date valide nei filtri del report.');
  }
  return value;
};
const allowed = (dataset, permissions) => dataset.permissions.every(name => permissions.includes(name));

/** Insiemi di dati consultabili con i permessi indicati, con colonne e operatori per il costruttore. */
export function reportDatasets(permissions) {
  return Object.entries(datasets).filter(([, dataset]) => allowed(dataset, permissions))
    .map(([id, { label, columns }]) => ({ id, label, columns: [...columns.values()]
      .filter(column => !column.permission || permissions.includes(column.permission))
      .map(({ key, label, kind, options }) => ({
        key, label, kind, operators: reportOperators[kind],
        ...(options && { options: Object.entries(options).map(([value, name]) => ({ value, label: name })) }),
      })) }));
}

/** Controlla e normalizza la definizione: solo colonne, operatori e ordinamenti degli elenchi ammessi. */
export function readDefinition(input, permissions) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Definizione del report non valida.');
  if (typeof input.dataset !== 'string' || !Object.hasOwn(datasets, input.dataset)) throw new TypeError('Scegli un insieme di dati valido.');
  const dataset = datasets[input.dataset];
  if (!allowed(dataset, permissions)) throw new ReportBuilderError(403, 'Il tuo ruolo non consente di leggere questo insieme di dati.');
  const column = key => {
    const col = typeof key === 'string' ? dataset.columns.get(key) : undefined;
    if (!col || (col.permission && !permissions.includes(col.permission))) throw new TypeError('Colonna del report non valida.');
    return col;
  };
  const { columns = [], filters = [], groupBy = null, sort = [], limit = 500 } = input;
  if (!Array.isArray(columns) || columns.length < 1 || columns.length > 20 || new Set(columns).size !== columns.length) {
    throw new TypeError('Scegli da 1 a 20 colonne diverse.');
  }
  columns.forEach(column);
  if (!Array.isArray(filters) || filters.length > 20) throw new TypeError('Indica al massimo 20 filtri.');
  const readFilters = filters.map(filter => {
    const col = column(filter?.column);
    const { op } = filter;
    if (!reportOperators[col.kind].includes(op)) throw new TypeError('Operatore del filtro non valido per la colonna.');
    let { value = null } = filter;
    if (op === 'empty' || op === 'notEmpty') value = null;
    else if (col.kind === 'text') {
      if (typeof value !== 'string' || !value.trim() || value.length > 120 || /\p{Cc}/u.test(value)) {
        throw new TypeError('Inserisci un testo di filtro di massimo 120 caratteri.');
      }
      value = value.trim();
    } else if (col.kind === 'enum') {
      if (!Array.isArray(value) || !value.length || value.some(item => typeof item !== 'string' || !Object.hasOwn(col.options, item))) {
        throw new TypeError('Scegli almeno un valore valido per il filtro.');
      }
      value = [...new Set(value)];
    } else {
      const read = col.kind === 'date' ? dateValue : item => {
        if (!Number.isSafeInteger(item) || Math.abs(item) > 1e15) throw new TypeError('Inserisci numeri validi nei filtri del report.');
        return item;
      };
      if (op === 'between') {
        if (!Array.isArray(value) || value.length !== 2) throw new TypeError('Indica il valore iniziale e quello finale del filtro.');
        value = value.map(read);
        if (value[0] > value[1]) throw new TypeError('Il valore iniziale del filtro supera quello finale.');
      } else value = read(value);
    }
    return { column: filter.column, op, value };
  });
  let group = null;
  if (groupBy !== null && groupBy !== undefined) {
    const col = column(groupBy?.column);
    if (numeric(col.kind)) throw new TypeError('Raggruppa per una colonna di testo, data o elenco.');
    const granularity = col.kind === 'date' ? groupBy.granularity ?? 'day' : null;
    if (granularity !== null && !granularities.includes(granularity)) throw new TypeError('Scegli un raggruppamento per giorno, mese o anno.');
    group = { column: groupBy.column, ...(granularity && { granularity }) };
  }
  const outputs = group ? [group.column, 'count', ...columns.filter(key => numeric(column(key).kind))] : columns;
  if (!Array.isArray(sort) || sort.length > 3) throw new TypeError('Indica al massimo 3 ordinamenti.');
  const readSort = sort.map(item => {
    if (!outputs.includes(item?.column) || !['asc', 'desc'].includes(item.direction ?? 'asc')) {
      throw new TypeError('Ordina solo per colonne presenti nel report.');
    }
    return { column: item.column, direction: item.direction ?? 'asc' };
  });
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > reportRowLimit) throw new TypeError(`Indica un limite da 1 a ${reportRowLimit} righe.`);
  return { dataset: input.dataset, columns: [...columns], filters: readFilters, groupBy: group, sort: readSort, limit };
}

const nameOf = value => {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 80 || /\p{Cc}/u.test(name)) throw new TypeError('Il nome del report deve avere da 1 a 80 caratteri.');
  return name;
};

export function attachReportBuilder(db) {
  const clock = studioClock(db);
  db.exec(`CREATE TABLE IF NOT EXISTS report_definitions (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE,
    dataset TEXT NOT NULL,
    definition TEXT NOT NULL CHECK (json_valid(definition)),
    owner TEXT NOT NULL,
    owner_name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
  ) STRICT`);
  // Report approvati (Released del desktop): li esegue anche chi non può comporne.
  if (!db.prepare('PRAGMA table_info(report_definitions)').all().some(column => column.name === 'released')) {
    db.exec('ALTER TABLE report_definitions ADD COLUMN released INTEGER NOT NULL DEFAULT 0 CHECK (released IN (0, 1))');
  }
  // Il fuso dello studio è letto all'inizio di ogni esecuzione e usato per minuti e istanti UTC.
  let zone = 'UTC';
  const dayOf = (value, source) => value === null || value === undefined || value === '' ? null
    : source === 'minute' ? localDate(Number(value), zone)
      : source === 'iso' ? localDate(Math.floor(Date.parse(value) / 60_000), zone) : value;
  db.function('report_fold', { deterministic: true }, reportFold);
  db.function('report_minute_date', value => dayOf(value, 'minute'));
  db.function('report_iso_date', value => dayOf(value, 'iso'));
  const hasTable = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?");

  // `scope`: senza la produzione di tutti gli operatori, le prestazioni sono solo quelle dell'operatore collegato all'utente.
  function run(definition, scope = { all: true }) {
    const dataset = datasets[definition.dataset];
    if (!hasTable.get(dataset.table)) throw new ReportBuilderError(409, 'L’insieme di dati non è disponibile in questo archivio.');
    zone = clock.timeZone();
    const column = key => dataset.columns.get(key);
    const params = [];
    const bind = value => { params.push(value); return '?'; };
    // Le date registrate come minuti o istanti UTC si confrontano con i limiti del giorno locale dello studio.
    const bound = (col, date, end) => {
      if (col.source === 'text') return bind(date);
      const range = clock.dayRange(date);
      const minute = end ? range.end : range.start;
      return bind(col.source === 'minute' ? minute : new Date(minute * 60_000).toISOString());
    };
    const conditions = [dataset.where ?? '1'];
    if (dataset.provider && !scope.all) conditions.push(`${dataset.provider} = ${bind(scope.providerId ?? '')}`);
    for (const { column: key, op, value } of definition.filters) {
      const col = column(key);
      const sql = `(${col.sql})`;
      if (op === 'empty') conditions.push(`(${sql} IS NULL OR ${sql} = '')`);
      else if (op === 'notEmpty') conditions.push(`(${sql} IS NOT NULL AND ${sql} <> '')`);
      else if (col.kind === 'text') {
        const term = bind(reportFold(value));
        conditions.push({
          contains: `instr(report_fold(${sql}), ${term}) > 0`, notContains: `instr(report_fold(${sql}), ${term}) = 0`,
          startsWith: `instr(report_fold(${sql}), ${term}) = 1`, equals: `report_fold(${sql}) = ${term}`,
        }[op]);
      } else if (col.kind === 'enum') {
        conditions.push(`${sql} ${op === 'notIn' ? 'NOT ' : ''}IN (SELECT value FROM json_each(${bind(JSON.stringify(value))}))`);
      } else if (col.kind === 'date') {
        const [first, last] = op === 'between' ? value : [value, value];
        if (op !== 'to') conditions.push(`${sql} >= ${bound(col, first, false)}`);
        if (op !== 'from') conditions.push(`${sql} ${col.source === 'text' ? '<=' : '<'} ${bound(col, last, true)}`);
      } else if (op === 'between') conditions.push(`${sql} BETWEEN ${bind(value[0])} AND ${bind(value[1])}`);
      else conditions.push(`${sql} ${{ equals: '=', notEquals: '<>', greater: '>', atLeast: '>=', less: '<', atMost: '<=' }[op]} ${bind(value)}`);
    }
    const where = conditions.join(' AND ');
    const sums = definition.columns.filter(key => numeric(column(key).kind));
    const dateSql = col => col.source === 'minute' ? `report_minute_date(${col.sql})`
      : col.source === 'iso' ? `report_iso_date(${col.sql})` : col.sql;
    let select;
    let columns;
    let groupSql = '';
    let order;
    if (definition.groupBy) {
      const col = column(definition.groupBy.column);
      let expression = col.kind === 'date' ? dateSql(col) : col.sql;
      if (definition.groupBy.granularity === 'month') expression = `substr(${expression}, 1, 7)`;
      if (definition.groupBy.granularity === 'year') expression = `substr(${expression}, 1, 4)`;
      select = [`${expression} AS "${col.key}"`, 'COUNT(*) AS "count"', ...sums.map(key => `TOTAL(${column(key).sql}) AS "${key}"`)];
      groupSql = ' GROUP BY 1';
      columns = [
        { key: col.key, label: col.label, kind: col.kind === 'date' && definition.groupBy.granularity !== 'day' ? 'text' : col.kind,
          options: col.options },
        { key: 'count', label: 'Righe', kind: 'count' },
        ...sums.map(key => ({ key, label: column(key).label, kind: column(key).kind })),
      ];
      order = definition.sort.length
        ? definition.sort.map(({ column: key, direction }) => `"${key}" ${direction === 'desc' ? 'DESC' : 'ASC'}`).join(', ') : '1';
    } else {
      select = definition.columns.map(key => `${column(key).sql} AS "${key}"`);
      select.push(`${dataset.patient} AS "patient id"`);
      columns = definition.columns.map(key => ({ key, label: column(key).label, kind: column(key).kind, options: column(key).options }));
      order = definition.sort.map(({ column: key, direction }) => {
        const col = column(key);
        return `${col.kind === 'text' ? `report_fold(${col.sql})` : col.sql} ${direction === 'desc' ? 'DESC' : 'ASC'}`;
      }).concat('1').join(', ');
    }
    const plain = value => typeof value === 'bigint' ? Number(value) : value;
    db.exec('SAVEPOINT read_report_builder');
    try {
      const raw = db.prepare(`SELECT ${select.join(', ')} FROM ${dataset.from} WHERE ${where}${groupSql} ORDER BY ${order} LIMIT ?`)
        .all(...params, definition.limit + 1);
      const totalsRow = db.prepare(`SELECT COUNT(*) AS "count"${sums.map(key => `, TOTAL(${column(key).sql}) AS "${key}"`).join('')}
        FROM ${dataset.from} WHERE ${where}`).get(...params);
      const rows = raw.slice(0, definition.limit).map(row => Object.fromEntries(columns.map(col => {
        let value = plain(row[col.key]);
        if (typeof value === 'number' && !Number.isInteger(value)) value = Math.round(value);
        if (col.kind === 'date' && !definition.groupBy) value = dayOf(value, column(col.key).source);
        if (col.kind === 'enum') value = col.options[value ?? ''] ?? value;
        return [col.key, value ?? ''];
      })));
      return {
        type: 'builder', dataset: definition.dataset, datasetLabel: dataset.label, grouped: Boolean(definition.groupBy),
        columns: columns.map(({ options, ...col }) => col), rows,
        totals: { count: totalsRow.count, ...Object.fromEntries(sums.map(key => [key, Math.round(totalsRow[key])])) },
        // Scheda di ogni riga, nello stesso ordine: serve ad aprirla e non entra nel CSV.
        ...(!definition.groupBy && { patientIds: raw.slice(0, definition.limit).map(row => row['patient id']) }),
        matched: totalsRow.count, truncated: raw.length > definition.limit, limit: definition.limit,
      };
    } finally {
      db.exec('RELEASE read_report_builder');
    }
  }

  const fields = `id, name, dataset, definition, owner, owner_name AS ownerName, created_at AS createdAt,
    updated_at AS updatedAt, released, version`;
  const select = db.prepare(`SELECT ${fields} FROM report_definitions ORDER BY name_key, id`);
  const byId = db.prepare(`SELECT ${fields} FROM report_definitions WHERE id = ?`);
  const sameName = db.prepare('SELECT id FROM report_definitions WHERE name_key = ?');
  const insert = db.prepare(`INSERT INTO report_definitions
    (id, name, name_key, dataset, definition, owner, owner_name, created_at, updated_at, released) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update = db.prepare(`UPDATE report_definitions SET name = ?, name_key = ?, dataset = ?, definition = ?, updated_at = ?, released = ?,
    version = version + 1 WHERE id = ? AND version = ?`);
  const remove = db.prepare('DELETE FROM report_definitions WHERE id = ? AND version = ?');
  const nameKey = name => reportFold(name.normalize('NFC'));
  const present = ({ definition, released, ...row }) => ({ ...row, released: released === 1, definition: JSON.parse(definition) });
  const releasedOf = (body, fallback = false) => {
    const value = body?.released ?? fallback;
    if (typeof value !== 'boolean') throw new TypeError('Indica se il report è approvato.');
    return value;
  };
  function atomic(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const visible = (row, permissions) => Object.hasOwn(datasets, row.dataset) && allowed(datasets[row.dataset], permissions);
  const actorId = actor => actor?.sub ?? 'demo';
  // Modifica ed eliminazione: l'autore del report oppure chi gestisce Gestione.
  const editable = (row, actor, permissions) => row.owner === actorId(actor) || permissions.includes('tables:write');
  function found(id, permissions) {
    const row = typeof id === 'string' ? byId.get(id) : undefined;
    if (!row || !visible(row, permissions)) throw new ReportBuilderError(404, 'Report salvato non trovato.');
    return row;
  }
  function owned(id, version, actor, permissions) {
    const row = found(id, permissions);
    if (!editable(row, actor, permissions)) {
      throw new ReportBuilderError(403, 'Solo l’autore può modificare o eliminare questo report: duplicalo per crearne una copia.');
    }
    if (row.version !== version) throw new ReportBuilderError(409, 'Il report salvato è cambiato. Ricarica e riprova.');
    return row;
  }
  const requireVersion = version => {
    if (!Number.isSafeInteger(version) || version < 1) throw new TypeError('Versione del report non valida.');
    return version;
  };
  function freeName(name, id) {
    const other = sameName.get(nameKey(name));
    if (other && other.id !== id) throw new ReportBuilderError(409, 'Esiste già un report salvato con questo nome.');
  }
  function store(name, definition, actor, released = false) {
    const id = randomUUID();
    const now = new Date().toISOString();
    insert.run(id, name, nameKey(name), definition.dataset, JSON.stringify(definition), actorId(actor), actor?.name ?? 'Demo locale', now, now, Number(released));
    return present(byId.get(id));
  }

  return {
    run,
    datasets: reportDatasets,
    list: (permissions, actor) => select.all().filter(row => visible(row, permissions))
      .map(row => ({ ...present(row), editable: editable(row, actor, permissions) })),
    get: (id, permissions) => present(found(id, permissions)),
    create(body, actor, permissions) {
      const name = nameOf(body?.name);
      const definition = readDefinition(body?.definition, permissions);
      return atomic(() => {
        freeName(name);
        return store(name, definition, actor, releasedOf(body));
      });
    },
    update(id, body, actor, permissions) {
      const name = nameOf(body?.name);
      const definition = readDefinition(body?.definition, permissions);
      const version = requireVersion(body?.version);
      return atomic(() => {
        const before = present(owned(id, version, actor, permissions));
        freeName(name, id);
        update.run(name, nameKey(name), definition.dataset, JSON.stringify(definition), new Date().toISOString(), Number(releasedOf(body, before.released)), id, version);
        return { before, after: present(byId.get(id)) };
      });
    },
    remove(id, body, actor, permissions) {
      const version = requireVersion(body?.version);
      return atomic(() => {
        const row = owned(id, version, actor, permissions);
        remove.run(id, version);
        return present(row);
      });
    },
    // Copia con un nome libero («(copia)», «(copia 2)»…) intestata a chi la crea.
    duplicate(id, actor, permissions) {
      return atomic(() => {
        const source = found(id, permissions);
        let name = '';
        for (let index = 1; !name || sameName.get(nameKey(name)); index++) {
          name = source.name.slice(0, 66) + (index === 1 ? ' (copia)' : ` (copia ${index})`);
        }
        return store(name, JSON.parse(source.definition), actor);
      });
    },
  };
}
