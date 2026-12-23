export class AllocationError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function attachAllocations(db, write, { lockDate = () => null } = {}) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS account_allocations (
      payment_id TEXT NOT NULL REFERENCES account_entries(id),
      debit_id TEXT NOT NULL REFERENCES account_entries(id),
      amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN 1 AND 9007199254740991),
      PRIMARY KEY (payment_id, debit_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS account_allocations_debit ON account_allocations(debit_id);
    -- Imputazioni che un pagamento aveva quando è stato stornato: servono solo ai report, che attribuiscono incasso e
    -- storno agli stessi operatori. Non coprono più gli addebiti.
    CREATE TABLE IF NOT EXISTS account_released_allocations (
      payment_id TEXT NOT NULL REFERENCES account_entries(id),
      debit_id TEXT NOT NULL REFERENCES account_entries(id),
      amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN 1 AND 9007199254740991),
      PRIMARY KEY (payment_id, debit_id)
    ) STRICT;
    -- Pagamenti di compagnia stornati: la pratica riaperta perde il collegamento con il pagamento.
    CREATE TABLE IF NOT EXISTS account_reversed_claim_payments (
      payment_id TEXT PRIMARY KEY NOT NULL REFERENCES account_entries(id),
      insurer TEXT NOT NULL
    ) STRICT;
  `);
  const entry = db.prepare(`SELECT e.kind, e.amount_cents AS amount, e.reverses_id AS reversesId, e.date,
    EXISTS (SELECT 1 FROM account_entries r WHERE r.reverses_id = e.id) AS reversed
    FROM account_entries e WHERE e.patient_id = ? AND e.id = ?`);
  const keepReleased = db.prepare(`INSERT INTO account_released_allocations (payment_id, debit_id, amount_cents)
    SELECT payment_id, debit_id, amount_cents FROM account_allocations WHERE payment_id = ?`);
  // Le pratiche appartengono a un modulo collegato dopo il conto, e possono mancare.
  let keepClaim;
  function keepClaimPayment(entryId) {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'insurance_claims'").get()) return;
    keepClaim ??= db.prepare(`INSERT INTO account_reversed_claim_payments (payment_id, insurer)
      SELECT c.payment_entry_id, i.insurer FROM insurance_claims c JOIN patient_insurance i ON i.id = c.coverage_id WHERE c.payment_entry_id = ? LIMIT 1`);
    keepClaim.run(entryId);
  }
  const releaseEntry = db.prepare('DELETE FROM account_allocations WHERE payment_id = ? OR debit_id = ?');
  const current = db.prepare('SELECT amount_cents AS amount FROM account_allocations WHERE payment_id = ? AND debit_id = ?');
  const paid = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS total FROM account_allocations WHERE payment_id = ?');
  const received = db.prepare('SELECT COALESCE(SUM(amount_cents), 0) AS total FROM account_allocations WHERE debit_id = ?');
  const put = db.prepare(`INSERT INTO account_allocations (payment_id, debit_id, amount_cents) VALUES (?, ?, ?)
    ON CONFLICT(payment_id, debit_id) DO UPDATE SET amount_cents = excluded.amount_cents`);
  const remove = db.prepare('DELETE FROM account_allocations WHERE payment_id = ? AND debit_id = ?');
  const list = db.prepare(`
    SELECT a.payment_id AS paymentId, a.debit_id AS debitId, a.amount_cents AS amountCents
    FROM account_allocations a JOIN account_entries e ON e.id = a.payment_id
    WHERE e.patient_id = ? ORDER BY a.payment_id, a.debit_id
  `);

  function apply(patientId, { paymentId, debitId, amountCents, expectedCents }) {
    if (![amountCents, expectedCents].every(value => Number.isSafeInteger(value) && value >= 0)
      || typeof paymentId !== 'string' || typeof debitId !== 'string') {
      throw new AllocationError(400, 'Indica un pagamento, un addebito e un importo validi.');
    }
    return write(() => {
      const payment = entry.get(patientId, paymentId);
      const debit = entry.get(patientId, debitId);
      if (payment?.kind !== 'payment' || debit?.kind !== 'debit') {
        throw new AllocationError(404, 'Pagamento o addebito non trovato nel conto del paziente.');
      }
      if (amountCents > 0 && [payment, debit].some(row => row.reversesId !== null || row.reversed)) {
        throw new AllocationError(409, 'Un movimento stornato o di storno non si può imputare.');
      }
      const previous = current.get(paymentId, debitId)?.amount ?? 0;
      if (previous === amountCents) return;
      // Nel periodo chiuso l'imputazione di un pagamento non cambia; un pagamento nuovo può coprire addebiti vecchi.
      const locked = lockDate();
      if (locked && payment.date <= locked) {
        throw new AllocationError(409, `Il pagamento è nel periodo contabile chiuso fino al ${locked}: l’imputazione non si può modificare.`);
      }
      if (previous !== expectedCents) throw new AllocationError(409, 'L’imputazione è cambiata. Aggiorna il conto e riprova.');
      if (amountCents > payment.amount - (paid.get(paymentId).total - previous)
        || amountCents > debit.amount - (received.get(debitId).total - previous)) {
        throw new AllocationError(409, 'L’importo supera il credito disponibile o il residuo dell’addebito.');
      }
      if (amountCents === 0) remove.run(paymentId, debitId);
      else put.run(paymentId, debitId, amountCents);
    });
  }

  // Imputa un pagamento agli addebiti indicati, nell'ordine, fino al residuo di ciascuno (pagamento di una pratica).
  // Chiamata nella transazione del chiamante; salta addebiti stornati o di altri pazienti.
  function allocateInOrder(patientId, paymentId, debitIds) {
    const payment = entry.get(patientId, paymentId);
    if (payment?.kind !== 'payment') return 0;
    let left = payment.amount - paid.get(paymentId).total;
    for (const debitId of debitIds) {
      if (left <= 0) break;
      const debit = entry.get(patientId, debitId);
      if (debit?.kind !== 'debit' || debit.reversesId !== null || debit.reversed) continue;
      const open = debit.amount - received.get(debitId).total;
      const amount = Math.min(open, left);
      if (amount <= 0) continue;
      put.run(paymentId, debitId, (current.get(paymentId, debitId)?.amount ?? 0) + amount);
      left -= amount;
    }
    return payment.amount - left;
  }

  // Chiamata nella transazione dello storno: il movimento stornato non copre più né riceve imputazioni.
  function release(entryId) {
    keepReleased.run(entryId);
    keepClaimPayment(entryId);
    return releaseEntry.run(entryId, entryId).changes;
  }

  return { apply, allocateInOrder, release, list: patientId => list.all(patientId) };
}
