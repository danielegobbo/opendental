import { randomUUID } from 'node:crypto';

export class AccountToolError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function addMonths(date, months, day) {
  const [year, month] = date.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.toISOString().slice(0, 10);
}

// Strumenti del conto: prestazioni rapide, addebiti ricorrenti, pagamento ripartito, acconti,
// riepilogo di fine visita ed estratto limitato o dei soli addebiti non pagati.
export function attachAccountTools(db, { write, add, allocations, requireDate, lockDate, today }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_repeating_charges (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      procedure_code TEXT NOT NULL,
      label TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN 1 AND 9007199254740991),
      start_date TEXT NOT NULL,
      stop_date TEXT,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS account_repeating_charges_patient ON account_repeating_charges (patient_id);
    CREATE TABLE IF NOT EXISTS account_repeating_postings (
      charge_id TEXT NOT NULL REFERENCES account_repeating_charges(id),
      due_date TEXT NOT NULL,
      entry_id TEXT NOT NULL REFERENCES account_entries(id),
      PRIMARY KEY (charge_id, due_date)
    ) STRICT;
  `);
  const tableExists = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
  const charges = db.prepare(`SELECT id, patient_id AS patientId, procedure_code AS procedureCode, label, amount_cents AS amountCents,
    start_date AS startDate, stop_date AS stopDate, note, version FROM account_repeating_charges WHERE patient_id = ? ORDER BY start_date, rowid`);
  const allCharges = db.prepare(`SELECT id, patient_id AS patientId, procedure_code AS procedureCode, label, amount_cents AS amountCents,
    start_date AS startDate, stop_date AS stopDate FROM account_repeating_charges WHERE stop_date IS NULL OR stop_date >= start_date`);
  const postings = db.prepare('SELECT due_date AS dueDate FROM account_repeating_postings WHERE charge_id = ?');
  const insertCharge = db.prepare(`INSERT INTO account_repeating_charges (id, patient_id, procedure_code, label, amount_cents, start_date, stop_date, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertPosting = db.prepare('INSERT INTO account_repeating_postings (charge_id, due_date, entry_id) VALUES (?, ?, ?)');
  const stopCharge = db.prepare(`UPDATE account_repeating_charges SET stop_date = ?, version = version + 1
    WHERE patient_id = ? AND id = ? AND version = ?`);
  const chargeExists = db.prepare('SELECT 1 FROM account_repeating_charges WHERE patient_id = ? AND id = ?');
  const procedurePrice = db.prepare('SELECT label, price_cents AS priceCents FROM account_procedure_prices WHERE code = ? AND active = 1');

  // Scadenze mensili dal giorno di inizio fino a oggi (e alla data di fine), escluse quelle già registrate.
  function dueDates(charge, until) {
    const day = Number(charge.startDate.slice(8));
    const end = charge.stopDate && charge.stopDate < until ? charge.stopDate : until;
    const done = new Set(postings.all(charge.id).map(row => row.dueDate));
    const dates = [];
    for (let index = 0; index < 600; index += 1) {
      const date = addMonths(charge.startDate, index, day);
      if (date > end) break;
      if (!done.has(date)) dates.push(date);
    }
    return dates;
  }

  function listRepeating(patientId) {
    const now = today();
    return charges.all(patientId).map(row => {
      const charge = { ...row };
      const posted = postings.all(charge.id).length;
      const day = Number(charge.startDate.slice(8));
      let next = null;
      for (let index = 0; index < 600; index += 1) {
        const date = addMonths(charge.startDate, index, day);
        if (charge.stopDate && date > charge.stopDate) break;
        if (date > now) { next = date; break; }
      }
      return { ...charge, posted, pending: dueDates(charge, now).length, nextDue: next,
        active: !charge.stopDate || charge.stopDate >= now };
    });
  }

  function createRepeating(patientId, body) {
    if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati dell’addebito ricorrente.');
    const { procedureCode, startDate, stopDate = null } = body;
    requireDate(startDate);
    if (stopDate !== null) {
      requireDate(stopDate);
      if (stopDate < startDate) throw new TypeError('La data di fine precede quella di inizio.');
    }
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (note.length > 300 || /[\u0000-\u001f\u007f]/.test(note)) throw new TypeError('Inserisci una nota di massimo 300 caratteri.');
    const procedure = typeof procedureCode === 'string' ? procedurePrice.get(procedureCode) : undefined;
    if (!procedure) throw new TypeError('Seleziona una prestazione valida per l’addebito.');
    const amountCents = body.amountCents ?? procedure.priceCents;
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new TypeError('Inserisci un importo positivo in centesimi interi.');
    return write(() => {
      const id = randomUUID();
      insertCharge.run(id, patientId, procedureCode, procedure.label, amountCents, startDate, stopDate, note, new Date().toISOString());
      return id;
    });
  }

  function stopRepeating(patientId, id, body) {
    const stopDate = body?.stopDate ?? today();
    requireDate(stopDate);
    if (!Number.isSafeInteger(body?.version)) throw new TypeError('Ricarica l’addebito ricorrente. La versione non è valida.');
    return write(() => {
      if (stopCharge.run(stopDate, patientId, id, body.version).changes) return 'stopped';
      return chargeExists.get(patientId, id) ? 'stale' : 'missing';
    });
  }

  // Registra gli addebiti scaduti (di un paziente o di tutti). Una scadenza nel periodo contabile chiuso si registra oggi.
  function postRepeating(patientId = null) {
    const now = today();
    return write(() => {
      const posted = [];
      const list = patientId ? charges.all(patientId) : allCharges.all();
      for (const row of list) {
        const charge = { ...row };
        for (const dueDate of dueDates(charge, now)) {
          const locked = lockDate();
          const date = locked && dueDate <= locked ? now : dueDate;
          const entry = add(charge.patientId, { kind: 'debit', amountCents: charge.amountCents, date,
            label: charge.label + ' (ricorrente)' });
          insertPosting.run(charge.id, dueDate, entry.id);
          posted.push({ chargeId: charge.id, patientId: charge.patientId, dueDate, entryId: entry.id });
        }
      }
      return posted;
    });
  }

  // Prestazioni rapide: una voce delle Definizioni con uno o più codici del listino, addebitati insieme.
  function quickCharges() {
    if (!tableExists.get('studio_definitions')) return [];
    return db.prepare("SELECT id, name, options FROM studio_definitions WHERE category = 'quick-charge' AND active = 1 ORDER BY position, name")
      .all().map(row => ({ id: row.id, name: row.name, codes: row.options ? JSON.parse(row.options).codes ?? [] : [] }))
      .filter(item => item.codes.length);
  }

  function quickCharge(patientId, body, resolve) {
    const item = quickCharges().find(entry => entry.id === body?.quickChargeId);
    if (!item) throw new AccountToolError(404, 'Prestazione rapida non trovata.');
    const date = body.date ?? today();
    requireDate(date);
    const providerId = body.providerId ?? undefined;
    return write(() => item.codes.map(code => {
      const procedure = resolve(code, { patientId, providerId: providerId ?? null });
      if (!procedure) throw new AccountToolError(409, `La prestazione ${code} non è più nel listino.`);
      return add(patientId, { kind: 'debit', procedureCode: code, amountCents: procedure.priceCents, date,
        ...(providerId && { providerId }) });
    }));
  }

  // Pagamento ripartito su più addebiti dello stesso paziente, nella stessa operazione.
  function splitPayment(patientId, body) {
    if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati del pagamento.');
    const { splits = [], ...payment } = body;
    if (!Array.isArray(splits) || splits.length > 100) throw new TypeError('Indica al massimo 100 addebiti.');
    if (new Set(splits.map(item => item?.debitId)).size !== splits.length) throw new TypeError('Ogni addebito compare una sola volta.');
    const total = splits.reduce((sum, item) => sum + (Number.isSafeInteger(item?.amountCents) ? item.amountCents : NaN), 0);
    if (Number.isNaN(total) || splits.some(item => item.amountCents <= 0)) throw new TypeError('Indica un importo positivo per ogni addebito.');
    if (total > payment.amountCents) throw new AccountToolError(409, 'La ripartizione supera l’importo del pagamento.');
    return write(() => {
      const entry = add(patientId, { ...payment, kind: 'payment' });
      for (const { debitId, amountCents } of splits) {
        allocations.apply(patientId, { paymentId: entry.id, debitId, amountCents, expectedCents: 0 });
      }
      return entry;
    });
  }

  // Acconti: pagamenti con il segno di acconto non ancora imputati; si applicano agli addebiti aperti dal più vecchio.
  const openPrepayments = db.prepare(`SELECT e.id, e.date, e.label, e.amount_cents - COALESCE((SELECT SUM(a.amount_cents)
      FROM account_allocations a WHERE a.payment_id = e.id), 0) AS openCents
    FROM account_entries e WHERE e.patient_id = ? AND e.prepayment = 1 AND e.reverses_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id) ORDER BY e.date, e.rowid`);
  const openDebits = db.prepare(`SELECT e.id FROM account_entries e WHERE e.patient_id = ? AND e.kind = 'debit'
      AND e.reverses_id IS NULL AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id)
      AND e.amount_cents > COALESCE((SELECT SUM(a.amount_cents) FROM account_allocations a WHERE a.debit_id = e.id), 0)
    ORDER BY e.date, e.rowid`);
  function prepayments(patientId) {
    const items = openPrepayments.all(patientId).filter(row => row.openCents > 0).map(row => ({ ...row }));
    return { items, totalCents: items.reduce((sum, row) => sum + row.openCents, 0) };
  }
  function applyPrepayments(patientId, body = {}) {
    const chosen = body.debitIds;
    if (chosen !== undefined && (!Array.isArray(chosen) || chosen.length > 100 || chosen.some(id => typeof id !== 'string'))) {
      throw new TypeError('Seleziona al massimo 100 addebiti.');
    }
    return write(() => {
      const open = openDebits.all(patientId).map(row => row.id);
      const debitIds = chosen ? open.filter(id => chosen.includes(id)) : open;
      const before = prepayments(patientId);
      for (const prepayment of before.items) allocations.allocateInOrder(patientId, prepayment.id, debitIds);
      return before.totalCents - prepayments(patientId).totalCents;
    });
  }

  // Riepilogo di fine visita (Walkout): movimenti del giorno, saldo e prossimo appuntamento.
  function walkout(patientId, date, account) {
    requireDate(date);
    const { entries, balanceCents } = account;
    const ofDay = entries.filter(entry => entry.date === date).reverse();
    const sum = kind => ofDay.filter(entry => entry.kind === kind).reduce((total, entry) => total + entry.amountCents, 0);
    let nextAppointment = null;
    if (tableExists.get('appointments')) {
      const minute = Math.floor(Date.now() / 60_000);
      nextAppointment = db.prepare(`SELECT id, start_minute AS startMinute FROM appointments
        WHERE patient_id = ? AND status = 'scheduled' AND start_minute > ? ORDER BY start_minute LIMIT 1`).get(patientId, minute) ?? null;
      if (nextAppointment) nextAppointment = { ...nextAppointment };
    }
    return { date, entries: ofDay, chargesCents: sum('debit'), creditsCents: sum('payment'), balanceCents, nextAppointment };
  }

  // Estratto limitato alle righe scelte oppure dei soli addebiti con residuo nel periodo.
  const residualOf = db.prepare(`SELECT e.kind, e.amount_cents - COALESCE((SELECT SUM(a.amount_cents) FROM account_allocations a
      WHERE a.debit_id = e.id OR a.payment_id = e.id), 0) AS openCents,
      (e.reverses_id IS NOT NULL OR EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id)) AS reversed
    FROM account_entries e WHERE e.id = ?`);
  function limitedStatement(account, { from, to, entryIds, unpaidOnly }) {
    let entries;
    if (entryIds) {
      if (!Array.isArray(entryIds) || entryIds.length < 1 || entryIds.length > 500) throw new TypeError('Seleziona da 1 a 500 righe.');
      entries = account.entries.filter(entry => entryIds.includes(entry.id));
      if (entries.length !== new Set(entryIds).size) throw new AccountToolError(404, 'Una delle righe scelte non è nel conto del paziente.');
    } else {
      requireDate(from);
      requireDate(to);
      if (to < from) throw new TypeError('La data finale precede quella iniziale.');
      entries = account.entries.filter(entry => entry.kind === 'debit' && entry.date >= from && entry.date <= to);
    }
    const rows = entries.reverse().map(entry => {
      const { openCents, reversed } = residualOf.get(entry.id);
      return { ...entry, openCents: reversed ? 0 : openCents };
    }).filter(entry => !unpaidOnly || (entry.kind === 'debit' && entry.openCents > 0));
    const signed = entry => entry.kind === 'debit' ? entry.amountCents : -entry.amountCents;
    return { mode: entryIds ? 'limited' : 'unpaid', ...(!entryIds && { from, to }), entries: rows,
      totalCents: rows.reduce((sum, entry) => sum + (unpaidOnly ? entry.openCents : signed(entry)), 0) };
  }

  return { listRepeating, createRepeating, stopRepeating, postRepeating, quickCharges, quickCharge, splitPayment,
    prepayments, applyPrepayments, walkout, limitedStatement };
}
