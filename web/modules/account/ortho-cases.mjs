import { randomUUID } from 'node:crypto';

export class OrthoCaseError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const chargeLabels = { banding: 'Ortodonzia: bandaggio', visit: 'Ortodonzia: visita {0}', debond: 'Ortodonzia: rimozione' };

// Casi ortodontici (Ortho Cases del desktop): onorario totale con quota dell'assicurazione, date di bandaggio
// e di rimozione, scadenzario con importo del bandaggio, della visita e della rimozione. Gli addebiti del caso
// sono movimenti del conto collegati al caso; uno storno li esclude dai totali.
export function attachOrthoCases(db, { write, add, requireDate, today }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_ortho_cases (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patients(id),
      provider_id TEXT,
      fee_cents INTEGER NOT NULL CHECK (fee_cents BETWEEN 1 AND 9007199254740991),
      insurance_cents INTEGER NOT NULL DEFAULT 0 CHECK (insurance_cents >= 0),
      banding_cents INTEGER NOT NULL CHECK (banding_cents >= 0),
      visit_cents INTEGER NOT NULL CHECK (visit_cents >= 0),
      debond_cents INTEGER NOT NULL CHECK (debond_cents >= 0),
      banding_date TEXT NOT NULL,
      expected_debond_date TEXT,
      debond_date TEXT,
      is_transfer INTEGER NOT NULL DEFAULT 0 CHECK (is_transfer IN (0, 1)),
      active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      CHECK (insurance_cents <= fee_cents AND banding_cents + debond_cents <= fee_cents)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS account_ortho_cases_patient ON account_ortho_cases (patient_id, created_at);
    CREATE TABLE IF NOT EXISTS account_ortho_charges (
      entry_id TEXT PRIMARY KEY NOT NULL REFERENCES account_entries(id),
      case_id TEXT NOT NULL REFERENCES account_ortho_cases(id),
      kind TEXT NOT NULL CHECK (kind IN ('banding', 'visit', 'debond'))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS account_ortho_charges_case ON account_ortho_charges (case_id);
  `);
  const fields = `id, patient_id AS patientId, provider_id AS providerId, fee_cents AS feeCents, insurance_cents AS insuranceCents,
    banding_cents AS bandingCents, visit_cents AS visitCents, debond_cents AS debondCents, banding_date AS bandingDate,
    expected_debond_date AS expectedDebondDate, debond_date AS debondDate, is_transfer AS isTransfer, active, note, created_at AS createdAt, version`;
  const readAll = db.prepare(`SELECT ${fields} FROM account_ortho_cases WHERE patient_id = ? ORDER BY created_at DESC, rowid DESC`);
  const readOne = db.prepare(`SELECT ${fields} FROM account_ortho_cases WHERE patient_id = ? AND id = ?`);
  const activeCase = db.prepare('SELECT 1 FROM account_ortho_cases WHERE patient_id = ? AND active = 1');
  // Addebiti validi del caso (non stornati) con quanto vi è imputato.
  const charges = db.prepare(`SELECT c.kind, e.id AS entryId, e.date, e.label, e.amount_cents AS amountCents,
      COALESCE((SELECT SUM(a.amount_cents) FROM account_allocations a WHERE a.debit_id = e.id), 0) AS paidCents
    FROM account_ortho_charges c JOIN account_entries e ON e.id = c.entry_id
    WHERE c.case_id = ? AND NOT EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id)
    ORDER BY e.date, e.rowid`);
  const insert = db.prepare(`INSERT INTO account_ortho_cases (id, patient_id, provider_id, fee_cents, insurance_cents, banding_cents, visit_cents,
    debond_cents, banding_date, expected_debond_date, is_transfer, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update = db.prepare(`UPDATE account_ortho_cases SET provider_id = ?, insurance_cents = ?, expected_debond_date = ?, debond_date = ?,
    active = ?, note = ?, version = version + 1 WHERE patient_id = ? AND id = ? AND version = ?`);
  const link = db.prepare('INSERT INTO account_ortho_charges (entry_id, case_id, kind) VALUES (?, ?, ?)');
  const finish = db.prepare('UPDATE account_ortho_cases SET debond_date = COALESCE(debond_date, ?), active = 0, version = version + 1 WHERE id = ?');

  function describe(row) {
    const item = { ...row, isTransfer: row.isTransfer === 1, active: row.active === 1 };
    const posted = charges.all(item.id).map(charge => ({ ...charge }));
    const chargedCents = posted.reduce((sum, charge) => sum + charge.amountCents, 0);
    const visitsCharged = posted.filter(charge => charge.kind === 'visit').length;
    const visitBudget = item.feeCents - item.bandingCents - item.debondCents;
    const plannedVisits = item.visitCents > 0 ? Math.ceil(visitBudget / item.visitCents) : 0;
    const patientCents = item.feeCents - item.insuranceCents;
    return { ...item, charges: posted, chargedCents, remainingCents: item.feeCents - chargedCents,
      paidCents: posted.reduce((sum, charge) => sum + charge.paidCents, 0), visitsCharged, plannedVisits, patientCents,
      // Quota del paziente sugli addebiti già registrati, in proporzione all'onorario (come la stima del desktop).
      patientChargedCents: Math.round(chargedCents * patientCents / item.feeCents),
      bandingCharged: posted.some(charge => charge.kind === 'banding'), debondCharged: posted.some(charge => charge.kind === 'debond') };
  }

  const list = patientId => readAll.all(patientId).map(describe);

  function amount(value, label) {
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError(`Inserisci ${label} in centesimi interi.`);
    return value;
  }
  function optionalDate(value) {
    if (value === undefined || value === null || value === '') return null;
    requireDate(value);
    return value;
  }
  function note(value) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text.length > 300 || /[\u0000-\u001f\u007f]/.test(text)) throw new TypeError('Inserisci una nota di massimo 300 caratteri.');
    return text;
  }

  function create(patientId, body) {
    if (!body || typeof body !== 'object') throw new TypeError('Inserisci i dati del caso ortodontico.');
    const feeCents = amount(body.feeCents, 'l’onorario');
    if (feeCents < 1) throw new TypeError('Inserisci un onorario positivo.');
    const insuranceCents = amount(body.insuranceCents ?? 0, 'la quota dell’assicurazione');
    const bandingCents = amount(body.bandingCents ?? 0, 'l’importo del bandaggio');
    const debondCents = amount(body.debondCents ?? 0, 'l’importo della rimozione');
    const visitCents = amount(body.visitCents ?? 0, 'l’importo della visita');
    if (insuranceCents > feeCents) throw new TypeError('La quota dell’assicurazione supera l’onorario.');
    if (bandingCents + debondCents > feeCents) throw new TypeError('Bandaggio e rimozione superano l’onorario.');
    if (bandingCents + debondCents < feeCents && visitCents < 1) throw new TypeError('Indica l’importo della visita per il resto dell’onorario.');
    requireDate(body.bandingDate);
    const expected = optionalDate(body.expectedDebondDate);
    if (expected && expected < body.bandingDate) throw new TypeError('La rimozione prevista precede il bandaggio.');
    const providerId = body.providerId || null;
    if (providerId !== null && typeof providerId !== 'string') throw new TypeError('Scegli un operatore valido.');
    const text = note(body.note);
    return write(() => {
      if (activeCase.get(patientId)) throw new OrthoCaseError(409, 'Il paziente ha già un caso ortodontico attivo.');
      const id = randomUUID();
      insert.run(id, patientId, providerId, feeCents, insuranceCents, bandingCents, visitCents, debondCents, body.bandingDate,
        expected, body.isTransfer ? 1 : 0, text, new Date().toISOString());
      return id;
    });
  }

  function change(patientId, id, body) {
    if (!body || !Number.isSafeInteger(body.version)) throw new TypeError('Ricarica il caso ortodontico. La versione non è valida.');
    return write(() => {
      const current = readOne.get(patientId, id);
      if (!current) throw new OrthoCaseError(404, 'Caso ortodontico non trovato.');
      const insuranceCents = body.insuranceCents === undefined ? current.insuranceCents : amount(body.insuranceCents, 'la quota dell’assicurazione');
      if (insuranceCents > current.feeCents) throw new TypeError('La quota dell’assicurazione supera l’onorario.');
      const expected = body.expectedDebondDate === undefined ? current.expectedDebondDate : optionalDate(body.expectedDebondDate);
      const debond = body.debondDate === undefined ? current.debondDate : optionalDate(body.debondDate);
      for (const date of [expected, debond]) {
        if (date && date < current.bandingDate) throw new TypeError('La rimozione precede il bandaggio.');
      }
      const active = body.active === undefined ? current.active : body.active ? 1 : 0;
      if (active && !current.active && activeCase.get(patientId)) throw new OrthoCaseError(409, 'Il paziente ha già un caso ortodontico attivo.');
      const providerId = body.providerId === undefined ? current.providerId : body.providerId || null;
      const text = body.note === undefined ? current.note : note(body.note);
      if (!update.run(providerId, insuranceCents, expected, debond, active, text, patientId, id, body.version).changes) {
        throw new OrthoCaseError(409, 'Il caso ortodontico è cambiato. Aggiorna e riprova.');
      }
      return describe(readOne.get(patientId, id));
    });
  }

  // Addebito del caso: bandaggio (una volta, non nei casi trasferiti), visita (fino al budget delle visite)
  // o rimozione, che addebita il resto dell'onorario e chiude il caso.
  function charge(patientId, id, body) {
    const kind = body?.kind;
    if (!Object.hasOwn(chargeLabels, kind)) throw new TypeError('Scegli bandaggio, visita o rimozione.');
    const date = body.date ?? today();
    requireDate(date);
    return write(() => {
      const row = readOne.get(patientId, id);
      if (!row) throw new OrthoCaseError(404, 'Caso ortodontico non trovato.');
      const state = describe(row);
      if (!state.active) throw new OrthoCaseError(409, 'Il caso ortodontico non è attivo.');
      if (date < state.bandingDate) throw new TypeError('L’addebito precede il bandaggio.');
      let amountCents;
      let label = chargeLabels[kind];
      if (kind === 'banding') {
        if (state.isTransfer) throw new OrthoCaseError(409, 'Nel caso trasferito il bandaggio non si addebita.');
        if (state.bandingCharged) throw new OrthoCaseError(409, 'Il bandaggio è già stato addebitato.');
        amountCents = Math.min(state.bandingCents, state.remainingCents);
      } else if (kind === 'visit') {
        const visitsSoFar = state.charges.filter(item => item.kind === 'visit').reduce((sum, item) => sum + item.amountCents, 0);
        const budget = state.feeCents - state.bandingCents - state.debondCents - visitsSoFar;
        amountCents = Math.min(state.visitCents, budget, state.remainingCents);
        label = label.replace('{0}', String(state.visitsCharged + 1));
      } else {
        amountCents = state.remainingCents;
      }
      let entry = null;
      if (amountCents > 0) {
        entry = add(patientId, { kind: 'debit', amountCents, date, label, ...(row.providerId && { providerId: row.providerId }) });
        link.run(entry.id, id, kind);
      } else if (kind !== 'debond') {
        throw new OrthoCaseError(409, kind === 'visit' ? 'Le visite hanno già raggiunto il loro importo.' : 'Non resta nulla da addebitare.');
      }
      if (kind === 'debond') finish.run(date, id);
      return { entry, case: describe(readOne.get(patientId, id)) };
    });
  }

  return { list, create, change, charge };
}
