import { createHash } from 'node:crypto';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const validId = value => typeof value === 'string' && uuid.test(value);
const validAmount = value => Number.isSafeInteger(value) && value > 0;

export function attachHouseholdPayments(db, { write, requireDate, requireNote, activeMethod, addShare, reverseShare, AccountEntryError }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_household_payments (
      id TEXT PRIMARY KEY NOT NULL,
      number TEXT NOT NULL UNIQUE,
      payer_id TEXT NOT NULL REFERENCES patients(id),
      payer_name TEXT NOT NULL,
      date TEXT NOT NULL,
      method TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      request_digest TEXT NOT NULL,
      created_at TEXT NOT NULL,
      actor TEXT NOT NULL,
      reversed_at TEXT,
      reverse_date TEXT,
      reverse_reason TEXT
    ) STRICT;
    CREATE INDEX IF NOT EXISTS account_household_payments_payer ON account_household_payments(payer_id);
    CREATE TABLE IF NOT EXISTS account_household_payment_shares (
      payment_id TEXT NOT NULL REFERENCES account_household_payments(id),
      entry_id TEXT PRIMARY KEY NOT NULL REFERENCES account_entries(id),
      patient_name TEXT NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS account_household_payment_shares_payment ON account_household_payment_shares(payment_id);
  `);
  const columns = `id, number, payer_id AS payerId, payer_name AS payerName, date, method, amount_cents AS amountCents,
    created_at AS createdAt, actor, reversed_at AS reversedAt, reverse_date AS reverseDate, reverse_reason AS reverseReason`;
  const payment = db.prepare(`SELECT ${columns} FROM account_household_payments WHERE id = ?`);
  const digest = db.prepare('SELECT request_digest AS value FROM account_household_payments WHERE id = ?');
  const insert = db.prepare(`INSERT INTO account_household_payments
    (id, number, payer_id, payer_name, date, method, amount_cents, request_digest, created_at, actor)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const last = db.prepare(`SELECT number FROM account_household_payments WHERE number LIKE ?
    ORDER BY length(number) DESC, number DESC LIMIT 1`);
  const insertShare = db.prepare('INSERT INTO account_household_payment_shares (payment_id, entry_id, patient_name) VALUES (?, ?, ?)');
  const sharesOf = db.prepare(`SELECT s.entry_id AS entryId, e.patient_id AS patientId, s.patient_name AS patientName, e.amount_cents AS amountCents
    FROM account_household_payment_shares s JOIN account_entries e ON e.id = s.entry_id WHERE s.payment_id = ? ORDER BY s.rowid`);
  const accessible = `(payer_id = $patient OR EXISTS (
    SELECT 1 FROM account_household_payment_shares s JOIN account_entries e ON e.id = s.entry_id
    WHERE s.payment_id = account_household_payments.id AND e.patient_id = $patient))`;
  const visible = db.prepare(`SELECT 1 FROM account_household_payments WHERE id = $id AND ${accessible}`);
  const recent = db.prepare(`SELECT ${columns} FROM account_household_payments WHERE ${accessible} ORDER BY rowid DESC LIMIT 30`);
  const markReverse = db.prepare('UPDATE account_household_payments SET reversed_at = ?, reverse_date = ?, reverse_reason = ? WHERE id = ?');
  const share = db.prepare('SELECT 1 FROM account_household_payment_shares WHERE entry_id = ?');

  const present = row => ({ ...row, shares: sharesOf.all(row.id) });
  const name = patient => patient.firstName + ' ' + patient.lastName;

  function create(memberId, body, getHousehold, actor) {
    const { requestId, householdVersion, payerId, date, amountCents, method, shares } = body ?? {};
    requireDate(date);
    if (!validId(requestId) || !validId(payerId) || !Number.isSafeInteger(householdVersion) || householdVersion < 1
      || !validAmount(amountCents) || typeof method !== 'string' || !Array.isArray(shares) || shares.length < 2 || shares.length > 50
      || shares.some(item => !validId(item?.patientId) || !validAmount(item.amountCents))
      || new Set(shares.map(item => item.patientId)).size !== shares.length) {
      throw new TypeError('Indica pagante, metodo e quote positive per almeno due membri diversi.');
    }
    if (shares.reduce((total, item) => total + BigInt(item.amountCents), 0n) !== BigInt(amountCents)) {
      throw new TypeError('La somma delle quote deve coincidere con il pagamento del nucleo.');
    }
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([memberId, householdVersion, payerId, date, amountCents, method, shares.map(item => [item.patientId, item.amountCents])]))
      .digest('hex');
    return write(() => {
      const previous = digest.get(requestId);
      if (previous) {
        if (previous.value !== fingerprint || !visible.get({ id: requestId, patient: memberId })) {
          throw new AccountEntryError(409, 'Il riferimento di questo pagamento del nucleo è già utilizzato.');
        }
        return present(payment.get(requestId));
      }
      const household = getHousehold(memberId);
      if (!household || household.version !== householdVersion) {
        throw new AccountEntryError(409, 'Il nucleo familiare è cambiato. Ricarica e riprova.');
      }
      const members = new Map(household.members.filter(member => !member.archivedAt).map(member => [member.id, member]));
      if (!members.has(payerId) || shares.some(item => !members.has(item.patientId)) || !activeMethod(method)) {
        throw new TypeError('Scegli un metodo valido e membri attivi dello stesso nucleo.');
      }
      if (memberId !== payerId && !shares.some(item => item.patientId === memberId)) {
        throw new TypeError('Il paziente del conto deve essere il pagante o ricevere una quota.');
      }
      const prefix = 'RF-' + date.slice(0, 4) + '-';
      const previousNumber = last.get(prefix + '%')?.number;
      const number = prefix + String(Number(previousNumber?.slice(prefix.length) ?? 0) + 1).padStart(5, '0');
      insert.run(requestId, number, payerId, name(members.get(payerId)), date, method, amountCents, fingerprint,
        new Date().toISOString(), actor?.name ?? 'Demo locale');
      for (const { patientId, amountCents: part } of shares) {
        const entry = addShare(patientId, { amountCents: part, date, method, number });
        insertShare.run(requestId, entry.id, name(members.get(patientId)));
      }
      return present(payment.get(requestId));
    });
  }

  function reverse(memberId, paymentId, body, today) {
    const note = requireNote(body?.note);
    const date = body?.date ?? today;
    if (!note) throw new TypeError('Indica la motivazione dello storno.');
    requireDate(date);
    return write(() => {
      if (!visible.get({ id: paymentId, patient: memberId })) throw new AccountEntryError(404, 'Pagamento del nucleo non trovato.');
      const original = payment.get(paymentId);
      if (original.reversedAt) throw new AccountEntryError(409, 'Il pagamento del nucleo è già stato stornato.');
      for (const { entryId, patientId } of sharesOf.all(paymentId)) reverseShare(patientId, entryId, { date, note });
      markReverse.run(new Date().toISOString(), date, note, paymentId);
      return present(payment.get(paymentId));
    });
  }

  return { create, reverse, list: patient => recent.all({ patient }).map(present), isShare: id => Boolean(share.get(id)),
    // Data del pagamento, se riguarda il conto del paziente: serve al limite sui giorni passati.
    dateOf: (patient, id) => visible.get({ id, patient }) ? payment.get(id).date : null };
}
