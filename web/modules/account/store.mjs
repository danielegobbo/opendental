import { studioClock } from '../studio/clock.mjs';
import { attachInvoices } from './invoices.mjs';
import { attachPaymentPlans } from './payment-plans.mjs';
import { randomUUID } from 'node:crypto';
import { demoProcedures } from './catalog.mjs';
import { attachAllocations } from './allocations.mjs';
import { roundingSteps } from '../agenda/public/currency.mjs';
import { readProcedureCsv } from './procedure-import.mjs';
import { attachProcedureRevisions } from './procedure-revisions.mjs';
import { attachStatementBatches } from './batches.mjs';
import { attachDailyClose } from './daily-close.mjs';
import { attachHouseholdPayments } from './household-payments.mjs';
import { attachFeeSchedules } from './fee-schedules.mjs';
import { actorContext } from '../agenda/history.mjs';
import { attachAccountSummary } from './summary.mjs';
import { attachAccountFamily } from './family.mjs';
import { attachAccountTools } from './tools.mjs';
import { attachOrthoCases } from './ortho-cases.mjs';

const maxBalance = BigInt(Number.MAX_SAFE_INTEGER);

export class AccountPriceChangedError extends Error {
  status = 409;

  constructor() {
    super('Il prezzo della prestazione è cambiato. Aggiorna il conto e riprova.');
  }
}

export class ProcedureCatalogError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function procedureValues(body) {
  const label = typeof body?.label === 'string' ? body.label.trim() : '';
  if (!label || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label)) {
    throw new TypeError('Inserisci una descrizione della prestazione di massimo 120 caratteri.');
  }
  const { priceCents } = body;
  if (!Number.isSafeInteger(priceCents) || priceCents <= 0) {
    throw new TypeError('Inserisci un prezzo positivo in centesimi interi.');
  }
  const { category } = body;
  if (category !== undefined && (typeof category !== 'string' || category.trim().length > 60 || /\p{Cc}/u.test(category))) {
    throw new TypeError('Inserisci una categoria di massimo 60 caratteri.');
  }
  return { label, priceCents, ...(category !== undefined && { category: category.trim().normalize('NFC') }) };
}

function requireProcedureCode(input) {
  const code = typeof input === 'string' ? input.trim().toUpperCase() : '';
  if (!/^[A-Z0-9][A-Z0-9._-]{0,63}$/.test(code)) {
    throw new TypeError('Usa un codice da 1 a 64 caratteri con lettere, numeri, punti, trattini o underscore.');
  }
  return code;
}

function requireVersion(version) {
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new TypeError('Versione della prestazione mancante o non valida.');
  }
}

function requireValidDate(date, today) {
  if (typeof date !== 'string' || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new TypeError('Inserisci una data di movimento valida.');
  }
  const timestamp = Date.parse(date + 'T00:00:00.000Z');
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date
    || date > today) {
    throw new TypeError('Inserisci una data di movimento valida e non futura.');
  }
}

function signedAmount({ kind, amountCents }) {
  return kind === 'payment' ? -BigInt(amountCents) : BigInt(amountCents);
}

function netAmount(entries) {
  let total = 0n;
  for (const entry of entries) total += signedAmount(entry);
  return total;
}

export const paymentMethods = ['cash', 'card', 'transfer', 'check', 'other'];

export class AccountEntryError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function attachAccountStore(db) {
  const clock = studioClock(db);
  const requireDate = date => requireValidDate(date, clock.today());
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS account_entries (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      kind TEXT NOT NULL CHECK (kind IN ('debit', 'payment')),
      amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN 1 AND 9007199254740991),
      date TEXT NOT NULL,
      label TEXT NOT NULL,
      created_at TEXT NOT NULL,
      procedure_code TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS account_entries_patient ON account_entries (patient_id, date, created_at);
    CREATE TABLE IF NOT EXISTS account_procedure_prices (
      code TEXT PRIMARY KEY NOT NULL,
      label TEXT NOT NULL,
      price_cents INTEGER NOT NULL CHECK (price_cents BETWEEN 1 AND 9007199254740991),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      category TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
  `);

  // Rientrante: dentro una transazione già aperta (rettifiche multiple, chiamanti di altri moduli) esegue e basta.
  function write(operation) {
    if (db.isTransaction) return operation();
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

  write(() => {
    const columns = db.prepare('PRAGMA table_info(account_entries)').all();
    if (!columns.some(column => column.name === 'procedure_code')) {
      db.exec('ALTER TABLE account_entries ADD COLUMN procedure_code TEXT');
    }
    // Sottotipo: adjustment = rettifica a credito, refund = rimborso. Lo storno collega il movimento originale.
    for (const [name, definition] of [
      ['subtype', "TEXT CHECK (subtype IN ('adjustment', 'refund'))"],
      ['method', 'TEXT'],
      ['receipt_number', 'TEXT'],
      ['reverses_id', 'TEXT REFERENCES account_entries(id)'],
      ['note', 'TEXT'],
      ['adjustment_type', 'TEXT'],
      // Operatore del movimento, addebito a cui si riferiscono rettifica o rimborso, versione per le modifiche.
      ['provider_id', 'TEXT'],
      ['related_entry_id', 'TEXT REFERENCES account_entries(id)'],
      ['version', 'INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)'],
      // Trasferimento di incassi tra pazienti del nucleo: due rettifiche collegate dallo stesso identificativo.
      ['transfer_id', 'TEXT'],
      // Acconto (Prepayment): pagamento anticipato tenuto da parte finché non si applica alle prestazioni.
      ['prepayment', 'INTEGER CHECK (prepayment = 1)'],
    ]) {
      if (!columns.some(column => column.name === name)) db.exec(`ALTER TABLE account_entries ADD COLUMN ${name} ${definition}`);
    }
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS account_entries_reverses ON account_entries (reverses_id) WHERE reverses_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS account_entries_receipt ON account_entries (receipt_number) WHERE receipt_number IS NOT NULL;
      CREATE INDEX IF NOT EXISTS account_entries_related ON account_entries (related_entry_id) WHERE related_entry_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS account_entries_transfer ON account_entries (transfer_id) WHERE transfer_id IS NOT NULL;
      CREATE TABLE IF NOT EXISTS account_entry_revisions (
        entry_id TEXT NOT NULL REFERENCES account_entries(id),
        version INTEGER NOT NULL CHECK (version > 1),
        changed_at TEXT NOT NULL,
        actor_sub TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        changes TEXT NOT NULL,
        PRIMARY KEY (entry_id, version)
      ) STRICT;`);
    const catalogColumns = db.prepare('PRAGMA table_info(account_procedure_prices)').all();
    if (!catalogColumns.some(column => column.name === 'active')) {
      db.exec('ALTER TABLE account_procedure_prices ADD COLUMN active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))');
    }
    if (!catalogColumns.some(column => column.name === 'version')) {
      db.exec('ALTER TABLE account_procedure_prices ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)');
    }
    if (!catalogColumns.some(column => column.name === 'category')) {
      db.exec("ALTER TABLE account_procedure_prices ADD COLUMN category TEXT NOT NULL DEFAULT ''");
    }
    const seed = db.prepare(`
      INSERT INTO account_procedure_prices (code, label, price_cents) VALUES (?, ?, ?)
      ON CONFLICT (code) DO NOTHING
    `);
    for (const { code, label, priceCents } of demoProcedures) seed.run(code, label, priceCents);
  });

  const readProcedures = db.prepare(`
    SELECT code, label, price_cents AS priceCents, version, category
    FROM account_procedure_prices WHERE active = 1 ORDER BY rowid
  `);
  const allProcedures = db.prepare('SELECT code, label, price_cents AS priceCents, version, active, category FROM account_procedure_prices ORDER BY rowid');
  const catalogEntry = db.prepare('SELECT label, price_cents AS priceCents, version, active, category FROM account_procedure_prices WHERE code = ?');
  const readInactive = db.prepare('SELECT version FROM account_procedure_prices WHERE code = ? AND active = 0');
  const restore = db.prepare('UPDATE account_procedure_prices SET active = 1, version = version + 1 WHERE code = ?');
  const findProcedure = db.prepare(`
    SELECT label, price_cents AS priceCents, version FROM account_procedure_prices WHERE code = ? AND active = 1
  `);
  const insertProcedure = db.prepare(`
    INSERT INTO account_procedure_prices (code, label, price_cents, category) VALUES (?, ?, ?, ?)
    ON CONFLICT (code) DO NOTHING
  `);
  const updateProcedure = db.prepare(`
    UPDATE account_procedure_prices SET label = ?, price_cents = ?, category = COALESCE(?, category), version = version + 1 WHERE code = ?
  `);
  const removeProcedure = db.prepare(`
    UPDATE account_procedure_prices SET active = 0, version = version + 1 WHERE code = ?
  `);
  const restoreSnapshot = db.prepare(`
    UPDATE account_procedure_prices SET label = ?, price_cents = ?, active = ?, category = ?, version = version + 1 WHERE code = ?
  `);
  const revisionLog = attachProcedureRevisions(db, write);
  const feeSchedules = attachFeeSchedules(db, {
    write, catalog: { list: () => readProcedures.all(), get: code => typeof code === 'string' ? findProcedure.get(code) : undefined },
  });
  const householdPayments = attachHouseholdPayments(db, {
    write, requireDate, requireNote, AccountEntryError,
    activeMethod: method => activeDefinition('payment-method', method),
    addShare: (patientId, { amountCents, date, method, number }) =>
      extras(record(patientId, { kind: 'payment', amountCents, date, label: 'Quota ' + number }), { method, issueReceipt: false }),
    reverseShare: (patientId, entryId, details) => reverseEntry(patientId, entryId, details, true),
  });
  const entryColumns = `id, kind, amount_cents AS amountCents, date, label, created_at AS createdAt,
      procedure_code AS procedureCode, subtype, method, adjustment_type AS adjustmentType, receipt_number AS receiptNumber, reverses_id AS reversesId, note,
      provider_id AS providerId, related_entry_id AS relatedEntryId, transfer_id AS transferId, prepayment, version,
      (SELECT r.id FROM account_entries r WHERE r.reverses_id = account_entries.id) AS reversedBy,
      (SELECT s.payment_id FROM account_household_payment_shares s WHERE s.entry_id = account_entries.id) AS householdPaymentId`;
  const read = db.prepare(`
    SELECT ${entryColumns}
    FROM account_entries WHERE patient_id = ? ORDER BY date DESC, created_at DESC, rowid DESC
  `);
  const readOne = db.prepare(`SELECT ${entryColumns} FROM account_entries WHERE patient_id = ? AND id = ?`);
  const readRange = db.prepare(`SELECT ${entryColumns} FROM account_entries WHERE patient_id = ? AND date BETWEEN ? AND ?
    ORDER BY date, created_at, rowid`);
  const readBefore = db.prepare('SELECT kind, amount_cents AS amountCents FROM account_entries WHERE patient_id = ? AND date < ?');
  const lastReceipt = db.prepare(`SELECT receipt_number AS number FROM account_entries WHERE receipt_number LIKE ?
    ORDER BY LENGTH(receipt_number) DESC, receipt_number DESC LIMIT 1`);
  const setExtras = db.prepare(`UPDATE account_entries SET subtype = ?, method = ?, receipt_number = ?, reverses_id = ?, note = ?, adjustment_type = ?,
    provider_id = ?, related_entry_id = ? WHERE id = ?`);
  // Metodi di pagamento e tipi di rettifica dalle definizioni dello studio; senza studio valgono i metodi storici.
  let definitionQuery;
  function activeDefinition(category, id) {
    if (typeof id !== 'string') return false;
    definitionQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_definitions'").get()
      ? db.prepare('SELECT 1 FROM studio_definitions WHERE category = ? AND id = ? AND active = 1') : undefined;
    if (definitionQuery) return Boolean(definitionQuery.get(category, id));
    return category === 'payment-method' && paymentMethods.includes(id);
  }
  // Categoria della prestazione: vuota oppure una voce attiva delle Definizioni (scritta come nella definizione).
  // Una categoria già assegnata e poi disattivata resta valida finché non cambia; senza Definizioni il testo è libero.
  let categoryQuery;
  function procedureCategory(value, current = '') {
    if (!value) return '';
    categoryQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_definitions'").get()
      ? db.prepare("SELECT name, active FROM studio_definitions WHERE category = 'procedure-category' AND name = ? COLLATE NOCASE ORDER BY name = ? DESC LIMIT 1")
      : false;
    if (!categoryQuery) return value;
    const row = categoryQuery.get(value, value);
    if (row?.active === 1 || (row && row.name === current)) return row.name;
    throw new TypeError('Scegli una categoria di prestazioni attiva dalle Definizioni.');
  }
  // Campi facoltativi solo quando valorizzati, per lasciare invariato il formato dei movimenti esistenti.
  const publicEntry = row => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null));
  const readAmounts = db.prepare(`
    SELECT kind, amount_cents AS amountCents FROM account_entries WHERE patient_id = ?
  `);
  const insert = db.prepare(`
    INSERT INTO account_entries (id, patient_id, kind, amount_cents, date, label, created_at, procedure_code)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  function get(patientId, { includeAllocations = false, includeSummary = false } = {}) {
    db.exec('SAVEPOINT read_patient_account');
    try {
      const entries = read.all(patientId).map(publicEntry);
      return {
        entries,
        balanceCents: Number(netAmount(entries)),
        ...(includeAllocations && { allocations: allocations.list(patientId) }),
        ...(includeSummary && { summary: summary(patientId) }),
      };
    } finally {
      db.exec('RELEASE read_patient_account');
    }
  }

  // Data di blocco contabile (impostazioni dello studio): nessun movimento nei periodi chiusi, da qualunque modulo arrivi.
  let lockQuery;
  function lockDate() {
    lockQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_settings'").get()
      ? db.prepare('SELECT lock_date AS lockDate FROM studio_settings WHERE id = 1')
      : false;
    return lockQuery ? lockQuery.get()?.lockDate ?? null : null;
  }

  function record(patientId, { kind, amountCents, date, label, procedureCode }) {
    if (!label || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label)) {
      throw new TypeError('Inserisci una descrizione del movimento di massimo 120 caratteri.');
    }
    const locked = lockDate();
    if (locked && date <= locked) {
      throw new AccountEntryError(409, `Il periodo contabile è chiuso fino al ${locked}: registra il movimento con una data successiva.`);
    }
    if (dailyClose.isClosed(date)) throw new AccountEntryError(409, 'La giornata contabile è chiusa. Scegli un’altra data.');
    const entry = { id: randomUUID(), kind, amountCents, date, label, createdAt: new Date().toISOString(), version: 1 };
    const balance = netAmount(readAmounts.iterate(patientId)) + signedAmount(entry);
    if (balance > maxBalance || balance < -maxBalance) {
      throw new TypeError('Questo movimento porterebbe il saldo oltre il limite consentito.');
    }
    insert.run(entry.id, patientId, kind, amountCents, date, label, entry.createdAt, procedureCode ?? null);
    if (procedureCode !== undefined) entry.procedureCode = procedureCode;
    return entry;
  }

  function nextReceipt(date) {
    const prefix = 'R-' + date.slice(0, 4) + '-';
    const last = lastReceipt.get(prefix + '%')?.number;
    return prefix + String((last ? Number(last.slice(prefix.length)) : 0) + 1).padStart(5, '0');
  }

  function extras(entry, { subtype = null, method = null, reversesId = null, note = null, adjustmentType = null, issueReceipt = true,
    providerId = null, relatedEntryId = null }) {
    const receiptNumber = issueReceipt && entry.kind === 'payment' && subtype === null ? nextReceipt(entry.date) : null;
    if (subtype || method || receiptNumber || reversesId || note || adjustmentType || providerId || relatedEntryId) {
      setExtras.run(subtype, method, receiptNumber, reversesId, note, adjustmentType, providerId, relatedEntryId, entry.id);
    }
    return publicEntry({ ...entry, subtype, method, adjustmentType, receiptNumber, reversesId, note, providerId, relatedEntryId });
  }

  function requireNote(value) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || value.trim().length > 300 || /[\u0000-\u001f\u007f]/.test(value)) {
      throw new TypeError('Inserisci una motivazione di massimo 300 caratteri.');
    }
    return value.trim() || null;
  }

  // Direzione del tipo di rettifica nelle Definizioni: a credito (sconto, stralcio) o in aumento (maggiorazione).
  let directionQuery;
  function typeDirection(id) {
    directionQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'studio_definitions'").get()
      ? db.prepare("SELECT options FROM studio_definitions WHERE category = 'adjustment-type' AND id = ?") : false;
    const options = directionQuery ? directionQuery.get(id)?.options : '';
    return options ? JSON.parse(options).direction ?? 'credit' : 'credit';
  }

  // Operatore del movimento: una voce della tabella degli operatori; per un movimento nuovo deve essere attiva.
  let providerQuery;
  function requireProvider(value, { current = null } = {}) {
    if (value === undefined || value === null || value === '') return null;
    if (typeof value !== 'string' || value.length > 64) throw new TypeError('Scegli un operatore valido.');
    if (value === current) return value;
    providerQuery ??= db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'agenda_providers'").get()
      ? db.prepare('SELECT active FROM agenda_providers WHERE id = ?') : false;
    const row = providerQuery ? providerQuery.get(value) : undefined;
    if (!row || row.active === 0) throw new TypeError('Scegli un operatore attivo.');
    return value;
  }

  let receivedQuery;
  const receivedBy = { get: id => (receivedQuery ??= db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS total FROM account_allocations WHERE debit_id = ?')).get(id) };
  // Addebito a cui si riferisce una rettifica o un rimborso: addebito ordinario del paziente, non stornato.
  function requireRelatedDebit(patientId, id) {
    const debit = typeof id === 'string' ? readOne.get(patientId, id) : undefined;
    if (!debit || debit.kind !== 'debit' || debit.subtype || debit.reversesId) {
      throw new AccountEntryError(404, 'Addebito di riferimento non trovato nel conto del paziente.');
    }
    if (debit.reversedBy) throw new AccountEntryError(409, 'L’addebito di riferimento è stato stornato.');
    return { ...debit, openCents: debit.amountCents - receivedBy.get(debit.id).total };
  }

  // Rettifica: la direzione viene dal corpo o dal tipo; se entrambi sono indicati devono coincidere.
  function adjustmentDirection(body, adjustmentType) {
    const requested = body.direction ?? null;
    if (requested !== null && requested !== 'credit' && requested !== 'charge') throw new TypeError('Scegli se la rettifica è a credito o in aumento.');
    const fromType = adjustmentType === null ? null : typeDirection(adjustmentType);
    if (requested && fromType && requested !== fromType) {
      throw new TypeError(fromType === 'charge' ? 'Il tipo di rettifica scelto aumenta il saldo.' : 'Il tipo di rettifica scelto riduce il saldo.');
    }
    return requested ?? fromType ?? 'credit';
  }

  function add(patientId, body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new TypeError('Inserisci i dati del movimento.');
    }
    const { amountCents, date, label, procedureCode } = body;
    // Rettifica (sconto, abbuono, maggiorazione) e rimborso sono movimenti di tipo pagamento o addebito con un sottotipo.
    const subtype = body.kind === 'adjustment' || body.kind === 'refund' ? body.kind : null;
    if (body.direction !== undefined && body.kind !== 'adjustment') throw new TypeError('La direzione vale solo per le rettifiche.');
    const method = body.method ?? null;
    if (method !== null && (body.kind !== 'payment' && body.kind !== 'refund' || !activeDefinition('payment-method', method))) {
      throw new TypeError('Scegli un metodo di pagamento valido.');
    }
    const adjustmentType = body.adjustmentType ?? null;
    if (adjustmentType !== null && (body.kind !== 'adjustment' || !activeDefinition('adjustment-type', adjustmentType))) {
      throw new TypeError('Scegli un tipo di rettifica valido.');
    }
    const direction = body.kind === 'adjustment' ? adjustmentDirection(body, adjustmentType) : null;
    const kind = body.kind === 'adjustment' ? (direction === 'charge' ? 'debit' : 'payment') : body.kind === 'refund' ? 'debit' : body.kind;
    if (kind !== 'debit' && kind !== 'payment') {
      throw new TypeError('Scegli un tipo di movimento valido.');
    }
    const note = requireNote(body.note);
    if (subtype && !note) throw new TypeError('Indica la motivazione della rettifica o del rimborso.');
    if (subtype && procedureCode !== undefined) throw new TypeError('Seleziona una prestazione valida per l’addebito.');
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
      throw new TypeError('Inserisci un importo positivo in centesimi interi.');
    }
    requireDate(date);
    if (procedureCode !== undefined && (kind !== 'debit' || typeof procedureCode !== 'string')) {
      throw new TypeError('Seleziona una prestazione valida per l’addebito.');
    }
    const relatedEntryId = body.relatedEntryId ?? null;
    if (relatedEntryId !== null && !subtype) throw new TypeError('Solo rettifiche e rimborsi si collegano a un addebito.');
    if (body.prepayment !== undefined && (typeof body.prepayment !== 'boolean' || (body.prepayment && body.kind !== 'payment'))) {
      throw new TypeError('Solo un pagamento può essere un acconto.');
    }

    const providerId = body.providerId ?? null;
    if (providerId !== null && typeof providerId !== 'string') throw new TypeError('Scegli un operatore valido.');
    return write(() => {
      requireProvider(providerId);
      let description = typeof label === 'string' ? label.trim() : '';
      if (procedureCode !== undefined) {
        // Prezzo del listino che vale per il paziente (o per l'operatore indicato), altrimenti dello studio.
        const procedure = feeSchedules.resolve(procedureCode, { patientId, providerId });
        if (!procedure) throw new TypeError('Seleziona una prestazione valida per l’addebito.');
        if (amountCents !== procedure.priceCents) throw new AccountPriceChangedError();
        description = procedure.label;
      }
      const related = relatedEntryId === null ? null : requireRelatedDebit(patientId, relatedEntryId);
      // Una rettifica a credito riferita a un addebito ne copre il residuo: non può superarlo e vi resta imputata.
      if (related && kind === 'payment' && amountCents > related.openCents) {
        throw new AccountEntryError(409, 'La rettifica supera il residuo dell’addebito di riferimento.');
      }
      const entry = extras(record(patientId, { kind, amountCents, date, label: description, procedureCode }),
        { subtype, method, note, adjustmentType, providerId, relatedEntryId });
      if (related && kind === 'payment') allocations.allocateInOrder(patientId, entry.id, [related.id]);
      if (body.prepayment) {
        setPrepayment.run(entry.id);
        entry.prepayment = 1;
      }
      return entry;
    });
  }
  const setPrepayment = db.prepare('UPDATE account_entries SET prepayment = 1 WHERE id = ?');

  // Rettifiche multiple (Add Multiple): una rettifica per ogni addebito scelto, con lo stesso tipo, data e motivazione.
  function addAdjustments(patientId, body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Inserisci i dati delle rettifiche.');
    const { items } = body;
    if (!Array.isArray(items) || items.length < 1 || items.length > 100) throw new TypeError('Seleziona da 1 a 100 addebiti.');
    if (new Set(items.map(item => item?.debitId)).size !== items.length) throw new TypeError('Ogni addebito compare una sola volta.');
    const common = { kind: 'adjustment', date: body.date, note: body.note,
      ...(body.direction !== undefined && { direction: body.direction }),
      ...(body.adjustmentType !== undefined && { adjustmentType: body.adjustmentType }),
      ...(body.providerId !== undefined && { providerId: body.providerId }) };
    return write(() => items.map(item => {
      if (!item || typeof item !== 'object') throw new TypeError('Indica addebito e importo per ogni rettifica.');
      const debit = requireRelatedDebit(patientId, item.debitId);
      const label = (typeof body.label === 'string' && body.label.trim() ? body.label.trim() : 'Rettifica') + ': ' + debit.label;
      return add(patientId, { ...common, amountCents: item.amountCents, relatedEntryId: debit.id, label: label.slice(0, 120) });
    }));
  }

  // Prestazione non eseguita: storno dell'addebito e rimborso di quanto vi era imputato, nella stessa transazione.
  function notPerformed(patientId, debitId, body) {
    const note = requireNote(body?.note);
    if (!note) throw new TypeError('Indica la motivazione.');
    const date = body?.date ?? clock.today();
    requireDate(date);
    const method = body?.method ?? null;
    return write(() => {
      const debit = requireRelatedDebit(patientId, debitId);
      // Si rimborsano solo i pagamenti imputati; le rettifiche a credito imputate all'addebito si stornano con lui.
      const covering = allocatedTo.all(debit.id);
      const paidCents = covering.filter(row => !row.subtype).reduce((total, row) => total + row.amountCents, 0);
      if (paidCents > 0 && !activeDefinition('payment-method', method)) {
        throw new TypeError('Scegli il metodo del rimborso.');
      }
      const reversal = reverseEntry(patientId, debit.id, { date, note });
      for (const row of covering) {
        if (row.subtype === 'adjustment' && !row.reversed && row.amountCents === row.entryCents) reverseEntry(patientId, row.id, { date, note });
      }
      setRelated.run(debit.id, reversal.id);
      const refund = paidCents > 0
        ? extras(record(patientId, { kind: 'debit', amountCents: paidCents, date, label: ('Rimborso: ' + debit.label).slice(0, 120) }),
          { subtype: 'refund', method, note, relatedEntryId: debit.id, providerId: debit.providerId ?? null })
        : null;
      return { reversal: { ...reversal, relatedEntryId: debit.id }, ...(refund && { refund }) };
    });
  }
  const setRelated = db.prepare('UPDATE account_entries SET related_entry_id = ? WHERE id = ?');
  let allocatedQuery;
  const allocatedTo = { all: debitId => (allocatedQuery ??= db.prepare(`SELECT p.id, p.subtype, p.amount_cents AS entryCents, a.amount_cents AS amountCents,
    EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = p.id) AS reversed
    FROM account_allocations a JOIN account_entries p ON p.id = a.payment_id WHERE a.debit_id = ? AND p.reverses_id IS NULL`)).all(debitId) };

  // Modifica dei campi non contabili (descrizione libera, motivazione, operatore, metodo, tipo di rettifica) con storico.
  // Importo, data e tipo non cambiano: per correggerli si storna il movimento.
  const editable = ['label', 'note', 'providerId', 'method', 'adjustmentType'];
  const updateEntry = db.prepare(`UPDATE account_entries SET label = ?, note = ?, provider_id = ?, method = ?, adjustment_type = ?,
    version = version + 1 WHERE id = ? AND version = ?`);
  const insertRevision = db.prepare(`INSERT INTO account_entry_revisions (entry_id, version, changed_at, actor_sub, actor_name, changes)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const readRevisions = db.prepare(`SELECT version, changed_at AS changedAt, actor_name AS actor, changes
    FROM account_entry_revisions WHERE entry_id = ? ORDER BY version DESC`);
  function update(patientId, entryId, body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Inserisci i dati del movimento.');
    if (!Number.isSafeInteger(body.version) || body.version < 1) throw new TypeError('Versione del movimento mancante o non valida.');
    const unknown = Object.keys(body).find(key => key !== 'version' && !editable.includes(key));
    if (unknown) throw new TypeError('Si possono modificare solo descrizione, motivazione, operatore, metodo e tipo di rettifica.');
    return write(() => {
      const entry = readOne.get(patientId, entryId);
      if (!entry) throw new AccountEntryError(404, 'Movimento non trovato nel conto del paziente.');
      if (entry.version !== body.version) throw new AccountEntryError(409, 'Il movimento è cambiato. Aggiorna il conto e riprova.');
      if (entry.reversesId) throw new AccountEntryError(409, 'Uno storno non si modifica.');
      const locked = lockDate();
      if (locked && entry.date <= locked) {
        throw new AccountEntryError(409, `Il periodo contabile è chiuso fino al ${locked}: il movimento non si può modificare.`);
      }
      const next = { label: entry.label, note: entry.note, providerId: entry.providerId, method: entry.method, adjustmentType: entry.adjustmentType };
      if (Object.hasOwn(body, 'label')) {
        if (entry.procedureCode || entry.subtype || householdPayments.isShare(entry.id)) {
          throw new AccountEntryError(409, 'La descrizione di questo movimento non si modifica.');
        }
        const label = typeof body.label === 'string' ? body.label.trim() : '';
        if (!label || label.length > 120 || /[\u0000-\u001f\u007f]/.test(label)) {
          throw new TypeError('Inserisci una descrizione del movimento di massimo 120 caratteri.');
        }
        next.label = label;
      }
      if (Object.hasOwn(body, 'note')) {
        next.note = requireNote(body.note);
        if (entry.subtype && !next.note) throw new TypeError('Indica la motivazione della rettifica o del rimborso.');
      }
      if (Object.hasOwn(body, 'providerId')) next.providerId = requireProvider(body.providerId, { current: entry.providerId });
      if (Object.hasOwn(body, 'method') && (body.method ?? null) !== entry.method) {
        const isPayment = entry.kind === 'payment' && !entry.subtype;
        if (!isPayment && entry.subtype !== 'refund') throw new AccountEntryError(409, 'Il metodo vale solo per pagamenti e rimborsi.');
        if (body.method !== null && !activeDefinition('payment-method', body.method)) throw new TypeError('Scegli un metodo di pagamento valido.');
        // Il metodo entra nei versamenti della giornata: chiusa la giornata non cambia più.
        if (dailyClose.isClosed(entry.date)) throw new AccountEntryError(409, 'La giornata contabile è chiusa: il metodo non si può modificare.');
        next.method = body.method;
      }
      if (Object.hasOwn(body, 'adjustmentType') && (body.adjustmentType ?? null) !== entry.adjustmentType) {
        if (entry.subtype !== 'adjustment' || entry.transferId) throw new AccountEntryError(409, 'Il tipo vale solo per le rettifiche.');
        if (body.adjustmentType !== null) {
          if (!activeDefinition('adjustment-type', body.adjustmentType)) throw new TypeError('Scegli un tipo di rettifica valido.');
          if (typeDirection(body.adjustmentType) !== (entry.kind === 'debit' ? 'charge' : 'credit')) {
            throw new TypeError('Il tipo di rettifica scelto ha una direzione diversa dal movimento.');
          }
        }
        next.adjustmentType = body.adjustmentType;
      }
      const changes = Object.fromEntries(editable.filter(field => (next[field] ?? null) !== (entry[field] ?? null))
        .map(field => [field, [entry[field] ?? null, next[field] ?? null]]));
      if (!Object.keys(changes).length) return publicEntry(entry);
      updateEntry.run(next.label, next.note, next.providerId, next.method, next.adjustmentType, entry.id, entry.version);
      const actor = actorContext.getStore()?.user;
      insertRevision.run(entry.id, entry.version + 1, new Date().toISOString(), actor?.sub ?? 'demo', actor?.name ?? 'Demo locale',
        JSON.stringify(changes));
      return publicEntry(readOne.get(patientId, entryId));
    });
  }

  function entryHistory(patientId, entryId) {
    const entry = readOne.get(patientId, entryId);
    if (!entry) throw new AccountEntryError(404, 'Movimento non trovato nel conto del paziente.');
    return { version: entry.version, revisions: readRevisions.all(entryId).map(row => ({ ...row, changes: JSON.parse(row.changes) })) };
  }

  // Storno: movimento opposto collegato all'originale. L'originale resta visibile e non si storna due volte.
  function reverse(patientId, entryId, body) {
    const note = requireNote(body?.note);
    if (!note) throw new TypeError('Indica la motivazione dello storno.');
    const date = body?.date ?? clock.today();
    requireDate(date);
    return write(() => reverseEntry(patientId, entryId, { date, note }));
  }

  function reverseEntry(patientId, entryId, { date, note }, allowShared = false) {
    const original = readOne.get(patientId, entryId);
    if (!original) throw new AccountEntryError(404, 'Movimento non trovato nel conto del paziente.');
    if (!allowShared && householdPayments.isShare(entryId)) {
      throw new AccountEntryError(409, 'Storna il pagamento completo dal riepilogo del nucleo.');
    }
    if (original.reversesId) throw new AccountEntryError(409, 'Uno storno non può essere stornato.');
    if (original.reversedBy) throw new AccountEntryError(409, 'Il movimento è già stato stornato.');
    if (date < original.date) throw new TypeError('La data dello storno non può precedere il movimento.');
    const kind = original.kind === 'debit' ? 'payment' : 'debit';
    allocations.release(original.id);
    const entry = record(patientId, { kind, amountCents: original.amountCents, date, label: 'Storno: ' + original.label.slice(0, 112) });
    // Lo storno di un trasferimento è una rettifica come l'originale; i due lati si stornano insieme.
    const reversal = extras(entry, { subtype: kind === 'payment' || original.transferId ? 'adjustment' : 'refund', reversesId: original.id, note });
    if (original.transferId) {
      setTransfer.run(original.transferId, reversal.id);
      const pair = transferPair.get(original.transferId, original.id);
      if (pair && !pair.reversed) reverseEntry(pair.patientId, pair.id, { date: date < pair.date ? pair.date : date, note }, true);
      return { ...reversal, subtype: 'adjustment', transferId: original.transferId };
    }
    return reversal;
  }
  const setTransfer = db.prepare('UPDATE account_entries SET transfer_id = ? WHERE id = ?');
  const transferPair = db.prepare(`SELECT e.id, e.patient_id AS patientId, e.date,
    EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id) AS reversed
    FROM account_entries e WHERE e.transfer_id = ? AND e.id <> ? AND e.reverses_id IS NULL`);
  const patientName = db.prepare("SELECT first_name || ' ' || last_name AS name FROM patients WHERE id = ?");
  let sourceCreditsQuery;
  const sourceCredits = { all: patientId => (sourceCreditsQuery ??= db.prepare(`SELECT e.id FROM account_entries e
    WHERE e.patient_id = ? AND e.kind = 'payment' AND e.reverses_id IS NULL AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id)
      AND e.amount_cents > COALESCE((SELECT SUM(a.amount_cents) FROM account_allocations a WHERE a.payment_id = e.id), 0)
    ORDER BY e.date, e.created_at, e.rowid`)).all(patientId) };

  // Trasferimento di incassi (Income Transfer): sposta il credito di un paziente a un altro del nucleo o della super famiglia.
  // Non è un incasso né una produzione: due rettifiche collegate, in aumento da chi cede e a credito per chi riceve.
  function transfer(patientId, body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TypeError('Inserisci i dati del trasferimento.');
    const { toPatientId, amountCents, date } = body;
    const note = requireNote(body.note);
    if (!note) throw new TypeError('Indica la motivazione del trasferimento.');
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new TypeError('Inserisci un importo positivo in centesimi interi.');
    requireDate(date);
    if (typeof toPatientId !== 'string' || toPatientId === patientId) throw new TypeError('Scegli un altro paziente del nucleo.');
    return write(() => {
      if (!family.relatedPatients(patientId).includes(toPatientId)) {
        throw new AccountEntryError(409, 'Il trasferimento è possibile solo tra pazienti dello stesso nucleo o della stessa super famiglia.');
      }
      const balance = netAmount(readAmounts.iterate(patientId));
      if (-balance < BigInt(amountCents)) throw new AccountEntryError(409, 'Il paziente non ha un credito sufficiente da trasferire.');
      const transferId = randomUUID();
      const from = patientName.get(patientId)?.name ?? '';
      const to = patientName.get(toPatientId)?.name ?? '';
      const out = extras(record(patientId, { kind: 'debit', amountCents, date, label: ('Trasferimento a ' + to).slice(0, 120) }),
        { subtype: 'adjustment', note });
      const incoming = extras(record(toPatientId, { kind: 'payment', amountCents, date, label: ('Trasferimento da ' + from).slice(0, 120) }),
        { subtype: 'adjustment', note });
      setTransfer.run(transferId, out.id);
      setTransfer.run(transferId, incoming.id);
      // Il credito ceduto copre il movimento in uscita, dal più vecchio.
      for (const credit of sourceCredits.all(patientId)) {
        if (allocations.allocateInOrder(patientId, credit.id, [out.id]) && receivedBy.get(out.id).total >= amountCents) break;
      }
      return { out: { ...out, transferId }, in: { ...incoming, transferId } };
    });
  }

  // Estratto conto del periodo: saldo iniziale, movimenti in ordine con saldo progressivo e saldo finale.
  function statement(patientId, { from, to, exact = false }) {
    requireDate(from);
    requireDate(to);
    if (to < from) throw new TypeError('La data finale precede quella iniziale.');
    db.exec('SAVEPOINT read_statement');
    try {
      const amount = exact ? String : Number;
      const opening = netAmount(readBefore.all(patientId, from));
      let running = opening;
      let charges = 0n;
      let credits = 0n;
      const entries = readRange.all(patientId, from, to).map(row => {
        const signed = signedAmount(row);
        running += signed;
        if (signed > 0n) charges += signed; else credits -= signed;
        return { ...publicEntry(row), balanceCents: amount(running) };
      });
      return { from, to, openingCents: amount(opening), chargesCents: amount(charges), creditsCents: amount(credits),
        closingCents: amount(running), entries };
    } finally {
      db.exec('RELEASE read_statement');
    }
  }

  // Con pricing ({ patientId, providerId }) i prezzi sono quelli del listino risolto, con il listino applicato.
  function listProcedures({ includeVersion = false, includeInactive = false, includeCategory = false, pricing } = {}) {
    const applied = pricing && feeSchedules.applies(pricing.patientId ?? null, pricing.providerId ?? null);
    return (includeInactive ? allProcedures : readProcedures).all().map(({ version, active, category, ...row }) => ({
      ...row, ...(includeVersion && { version }), ...(includeInactive && { active: Boolean(active) }),
      ...(includeCategory && category && { category }),
      ...(applied && (active ?? 1) && { priceCents: feeSchedules.resolve(row.code, pricing).priceCents, feeScheduleId: applied.id }),
    }));
  }

  function createProcedure(body, actor) {
    const code = requireProcedureCode(body?.code);
    const { label, priceCents, category: requested = '' } = procedureValues(body);
    write(() => {
      const category = procedureCategory(requested);
      if (!insertProcedure.run(code, label, priceCents, category).changes) {
        throw new ProcedureCatalogError(409, 'Il codice è già stato utilizzato. Scegli un altro codice.');
      }
      revisionLog.record(code, 'created', { actor });
    });
  }

  function procedureHistory(code, before = null) {
    if (before !== null) requireVersion(before);
    db.exec('SAVEPOINT read_procedure_history');
    try {
      const current = catalogEntry.get(code);
      if (!current) throw new ProcedureCatalogError(404, 'Prestazione non trovata nel listino.');
      return { version: current.version, ...revisionLog.list(code, before) };
    } finally {
      db.exec('RELEASE read_procedure_history');
    }
  }

  function restoreProcedureRevision(code, body, actor) {
    requireVersion(body?.version);
    requireVersion(body?.sourceVersion);
    return write(() => {
      const current = catalogEntry.get(code);
      if (!current) throw new ProcedureCatalogError(404, 'Prestazione non trovata nel listino.');
      if (current.version !== body.version) {
        throw new ProcedureCatalogError(409, 'La prestazione è cambiata. Aggiorna il listino e riprova.');
      }
      const snapshot = revisionLog.get(code, body.sourceVersion);
      if (!snapshot) throw new ProcedureCatalogError(404, 'Revisione del listino non trovata.');
      // Una categoria rinominata o non più esistente nelle Definizioni non torna in vigore: resta quella attuale.
      let category = current.category;
      try {
        category = procedureCategory(snapshot.category, current.category);
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
      }
      if (snapshot.label !== current.label || snapshot.priceCents !== current.priceCents
        || snapshot.active !== current.active || category !== current.category) {
        restoreSnapshot.run(snapshot.label, snapshot.priceCents, snapshot.active, category, code);
        revisionLog.record(code, 'restored', { sourceVersion: snapshot.version, actor });
      }
      return procedureHistory(code);
    });
  }

  function importProcedures(body, { apply = false, exportLabels = () => [], actor } = {}) {
    const imported = readProcedureCsv(body?.csv, { requireProcedureCode, procedureValues, currency: studioClock(db).currency() });
    const operation = () => {
      const expected = {};
      const totals = { create: 0, update: 0, unchanged: 0, skipped: 0, invalid: 0 };
      const items = imported.map(({ skip, label, ...item }) => {
        const current = item.error || skip ? null : catalogEntry.get(item.code);
        const catalogLabel = current && exportLabels(current.label).includes(label) ? current.label : label;
        let action = 'unchanged';
        if (item.error) action = 'invalid';
        else if (skip || (current && !current.active)) action = 'skipped';
        else if (!current) action = 'create';
        else if (current.label !== catalogLabel || current.priceCents !== item.priceCents) action = 'update';
        if (action !== 'invalid' && !skip) expected[item.code] = current?.version ?? null;
        totals[action]++;
        return { ...item, ...(label && { label: catalogLabel }), action,
          oldLabel: current?.label ?? null, oldCents: current?.priceCents ?? null };
      });
      if (apply) {
        if (totals.invalid) throw new TypeError('Correggi le righe non valide prima di applicare il CSV.');
        const versions = body.expected;
        if (!versions || typeof versions !== 'object' || Array.isArray(versions)
          || Object.keys(versions).length !== Object.keys(expected).length
          || Object.entries(expected).some(([code, version]) => !Object.hasOwn(versions, code) || versions[code] !== version)) {
          throw new ProcedureCatalogError(409, 'Il listino è cambiato. Ripeti l’anteprima.');
        }
        for (const { code, label, priceCents, action } of items) {
          if (action === 'create') insertProcedure.run(code, label, priceCents, '');
          else if (action === 'update') updateProcedure.run(label, priceCents, null, code);
          else continue;
          revisionLog.record(code, 'imported', { actor });
        }
      }
      return { items, totals, expected };
    };
    if (apply) return write(operation);
    db.exec('SAVEPOINT read_procedure_import');
    try {
      return operation();
    } finally {
      db.exec('RELEASE read_procedure_import');
    }
  }

  function changeProcedure(code, version, operation, action, actor) {
    requireVersion(version);
    write(() => {
      const current = findProcedure.get(code);
      if (!current) throw new ProcedureCatalogError(404, 'Prestazione non trovata nel listino.');
      if (current.version !== version) {
        throw new ProcedureCatalogError(409, 'La prestazione è cambiata. Aggiorna il listino e riprova.');
      }
      operation();
      revisionLog.record(code, action, { actor });
    });
  }

  // Variazione percentuale del listino con arrotondamento. L'anteprima non scrive; l'applicazione verifica le versioni.
  function adjustPrices(body, { apply = false, actor } = {}) {
    const { percentBps, roundCents = 1, codes } = body ?? {};
    if (!Number.isInteger(percentBps) || percentBps < -5000 || percentBps > 10000 || percentBps === 0) {
      throw new TypeError('Indica una variazione tra -50% e +100%, diversa da zero.');
    }
    if (roundCents !== 1 && !roundingSteps(studioClock(db).currency()).includes(roundCents)) throw new TypeError('Scegli un arrotondamento valido.');
    if (codes !== undefined && (!Array.isArray(codes) || codes.some(code => typeof code !== 'string'))) {
      throw new TypeError('Seleziona prestazioni valide.');
    }
    const run = () => {
      const selected = readProcedures.all().filter(item => !codes || codes.includes(item.code));
      if (!selected.length) throw new TypeError('Nessuna prestazione attiva selezionata.');
      const items = selected.map(({ code, label, priceCents, version }) => {
        const exact = BigInt(priceCents) * BigInt(10_000 + percentBps);
        const step = BigInt(roundCents) * 10_000n;
        let next = Number((exact + step / 2n) / step) * roundCents;
        if (next < 1) next = roundCents;
        if (next > 9_007_199_254_740_991) throw new TypeError('Il nuovo prezzo supera il limite consentito.');
        return { code, label, oldCents: priceCents, newCents: next, version };
      });
      if (apply) {
        if (!Array.isArray(body.versions)) throw new TypeError('Versione della prestazione mancante o non valida.');
        const expected = new Map(body.versions.map(item => [item?.code, item?.version]));
        if (expected.size !== items.length) throw new ProcedureCatalogError(409, 'Il listino è cambiato. Ripeti l’anteprima.');
        for (const item of items) {
          if (expected.get(item.code) !== item.version) {
            throw new ProcedureCatalogError(409, 'Il listino è cambiato. Ripeti l’anteprima.');
          }
          if (item.newCents !== item.oldCents) {
            updateProcedure.run(item.label, item.newCents, null, item.code);
            revisionLog.record(item.code, 'batch-price', { actor });
          }
        }
      }
      return { items, changed: items.filter(item => item.newCents !== item.oldCents).length };
    };
    return apply ? write(run) : run();
  }

  const allocations = attachAllocations(db, write, { lockDate });
  const paymentPlans = attachPaymentPlans(db, write, { today: clock.today });
  const invoices = attachInvoices(db, write, { lockDate, today: clock.today });
  const dailyClose = attachDailyClose(db, { write, requireDate, AccountEntryError });
  const statementBatches = attachStatementBatches(db, { write, requireDate, statement, AccountEntryError });
  const summary = attachAccountSummary(db, { today: clock.today });
  const family = attachAccountFamily(db, { write });
  const tools = attachAccountTools(db, { write, add, allocations, requireDate, lockDate, today: clock.today });
  const orthoCases = attachOrthoCases(db, { write, add, requireDate, today: clock.today });
  return {
    get, add, addAdjustments, notPerformed, update, entryHistory, reverse, transfer, family, tools, orthoCases, statement, listProcedures, createProcedure, adjustPrices, importProcedures,
    procedureHistory, restoreProcedureRevision,
    allocations, paymentPlans, invoices, dailyClose, statementBatches, householdPayments,
    feeSchedules,
    // Con il contesto ({ patientId, providerId }) il prezzo è quello del listino risolto.
    findActiveProcedure: (code, context) => typeof code !== 'string' ? undefined
      : context ? feeSchedules.resolve(code, context) : findProcedure.get(code),
    // Called within the insurance claim write transaction.
    recordInsurancePayment(patientId, { amountCents, date, label, method = null }) {
      requireDate(date);
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new TypeError('Inserisci un importo positivo in centesimi interi.');
      return extras(record(patientId, { kind: 'payment', amountCents, date, label }), { method, issueReceipt: false });
    },
    // Called within the appointment workflow's write transaction.
    recordCompletedCharge(patientId, { code, label, date, quantity, unitCents }) {
      requireDate(date);
      return record(patientId, { kind: 'debit', label, date, procedureCode: code, amountCents: quantity * unitCents });
    },
    updateProcedure(code, body, actor) {
      const { label, priceCents, category = null } = procedureValues(body);
      changeProcedure(code, body.version, () => updateProcedure.run(label, priceCents,
        category === null ? null : procedureCategory(category, catalogEntry.get(code)?.category), code), 'edited', actor);
    },
    removeProcedure(code, version, actor) {
      changeProcedure(code, version, () => removeProcedure.run(code), 'deactivated', actor);
    },
    restoreProcedure(code, version, actor) {
      requireVersion(version);
      write(() => {
        const inactive = readInactive.get(code);
        if (!inactive) throw new ProcedureCatalogError(404, 'Prestazione inattiva non trovata.');
        if (inactive.version !== version) throw new ProcedureCatalogError(409, 'La prestazione è cambiata. Aggiorna il listino e riprova.');
        restore.run(code);
        revisionLog.record(code, 'reactivated', { actor });
      });
    },
  };
}
